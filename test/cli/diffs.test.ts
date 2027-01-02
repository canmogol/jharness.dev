// How much of a file's change the terminal shows: /diffs and ui.diffs (spec 260).
import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { changeLine } from "../../src/cli/changeline.ts";
import { width } from "../../src/cli/width.ts";
import { EVENT_LEVELS } from "../../src/config/uisettings.ts";
import type { Fields } from "../../src/events/json.ts";
import * as Diffs from "../../src/host/diffs.ts";
import { js } from "../agent/opened.ts";
import { runsUntilLetGo } from "../support/agentwaits.ts";
import * as Golden from "../support/golden.ts";
import { cleanUp, file } from "../support/help.ts";
import { lets, times, Ui, type UiOptions } from "./ui.ts";

afterEach(cleanUp);
const lines = (n: number, of = "line"): string => Array.from({ length: n }, (_, i) => `${of} ${i}\n`).join("");
/** What the host publishes for a file with these texts. */
const change = async (path: string, before: string | null, after: string | null, more: Fields = {}): Promise<Fields> =>
  ({ path, diff: await Diffs.unified(path, before, after), ...after === null && { deleted: true }, ...more });
const line = async (path: string, before: string | null, after: string | null, more: Fields = {}): Promise<string | null> =>
  changeLine(await change(path, before, after, more), "", 0, null);
const EDIT = { path: "a.txt", diff: "--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+2\n" };

describe("the line of short", () => {
  test("each kind of change", async () => {
    expect(await line("a.txt", null, "one\ntwo\n")).toBe("▸ created a.txt (+2 −0)");
    expect(await line("a.txt", "one\ntwo\nthree\n", "one\n2\nthree\nfour\n")).toBe("▸ edited a.txt (+2 −1)");
    expect(await line("a.txt", "one\ntwo\n", null)).toBe("▸ deleted a.txt (+0 −2)");
    expect(await line("b.txt", null, "one\n", { movedFrom: "a.txt" })).toBe("▸ moved a.txt to b.txt");
    expect(await line("b.txt", null, "two\n", { movedFrom: "a.txt", edited: true })).toBe("▸ moved a.txt to b.txt, with edits");
    expect(changeLine({ path: "a.txt", diff: "", deleted: true, movedTo: "b.txt" }, "", 0, null), "its new name said so").toBeNull();
    expect(changeLine(EDIT, "[sub-1] ", 0, null)).toBe("▸ [sub-1] edited a.txt (+1 −1)");
  });
  test("a file without a text diff, and an empty one", async () => {
    expect(changeLine({ path: "logo.png", diff: "", deleted: true }, "", 0, null)).toBe("▸ deleted logo.png");
    expect(changeLine({ path: "b.png", diff: "", movedFrom: "a.png" }, "", 0, null)).toBe("▸ moved a.png to b.png");
    expect(await line("a.txt", null, "")).toBe("▸ created a.txt");
    expect(await line("a.txt", "", null)).toBe("▸ deleted a.txt");
    expect(await line("a.txt", "same\n", "same\n"), "nothing changed").toBeNull();
  });
  test("only a last line end", async () => expect(await line("a.txt", "one", "one\n")).toBe("▸ edited a.txt (+1 −1)"));
  test("a diff that was cut", async () => {
    expect(await line("a.txt", null, lines(1234))).toBe("▸ created a.txt (+1234 −0)");
    expect(await line("a.txt", lines(1234), null)).toBe("▸ deleted a.txt (+0 −1234)");
    // 200 lines of 503: two of the head, one of the hunk, all 100 removed ones, 97 of 400 added ones.
    expect(await line("a.txt", lines(100), lines(400, "new"))).toBe("▸ edited a.txt (+97 −100, 303 more diff lines)");
  });
  test("text that looks like a diff", async () => {
    expect(await line("a.txt", "-- /dev/null\n@@ -9,9 +9,9 @@\n[7 more diff lines]\n", "++ /dev/null\n[7 more diff lines]\n")).toBe("▸ edited a.txt (+1 −2)");
    expect(await line("a.txt", null, "@@ -0,0 +1,99 @@\n-x\n")).toBe("▸ created a.txt (+2 −0)");
  });
  test("one line in any window, with the counts and the file's own name", async () => {
    const long = "src/" + "deep/".repeat(40) + "app.ts";
    expect(changeLine({ ...EDIT, path: long }, "", 40, null)).toBe("▸ edited …eep/deep/deep/app.ts (+1 −1)");
    expect(changeLine({ ...EDIT, path: "漢字/".repeat(40) + "名.ts" }, "", 40, null), "by columns").toMatch(/^▸ edited ….*漢字\/名\.ts \(\+1 −1\)$/);
    for (const path of [long, "漢字/".repeat(40) + "名.ts", "\x1b[31mred\n".repeat(20) + "x"]) for (let columns = 2; columns < 150; columns++)
      for (const b of [{ ...EDIT, path }, { path, diff: "", movedFrom: path }, { path, diff: "", movedFrom: path, edited: true }]) {
        const l = changeLine(b, "[sub-1] ", columns, null)!;
        expect(l).not.toMatch(/[\x00-\x1f]/);
        expect(width(l, null), l).toBeLessThan(columns);
      }
    expect(changeLine({ ...EDIT, path: "a\nb\x1b[2J.ts" }, "", 200, null)).toBe("▸ edited a\\nb\\e[2J.ts (+1 −1)");
  });
});

describe("what a change prints", () => {
  /** A main view, and /follow of one and of all, at one choice. */
  const shown = (diffs: string, events: string, following: string | null, agent: string, bodies: readonly Fields[], o: UiOptions = {}): string => {
    const u = new Ui({ input: "", ...o });
    u.tui.setEvents(events);
    u.tui.diffs = diffs;
    u.tui.following = following;
    for (const b of bodies) u.event(agent, "file.changed", b);
    return u.screen.replace(/^· \[.*\n/gm, "");
  };
  test("a saved function of the project's shows as a file that was written, and the user's own doesn't", () => {
    const b: Fields = { name: "f", scope: "project", change: "saved", ...EDIT, path: ".jharness/functions/f.js" };
    for (const diffs of ["show", "short", "hide"]) {
      const u = new Ui({ input: "" }), [as, own] = ["function.changed", "file.changed"].map(type => { const v = new Ui({ input: "" }); v.tui.setEvents("none"); v.tui.diffs = diffs; v.event("main", type, b); return v.screen; });
      expect(as, diffs).toBe(own);
      expect(as!.includes("functions/f.js") || as!.includes("+"), diffs).toBe(diffs !== "hide");
      u.tui.setEvents("none");
      u.tui.diffs = diffs;
      const before = u.screen;
      u.event("main", "function.changed", { name: "f", scope: "user", change: "saved" });
      expect(u.screen).toBe(before);
    }
  });
  test("each choice, at each level and in each view", () => {
    for (const level of EVENT_LEVELS) for (const [following, agent, who] of [[null, "main", ""], ["sub-1", "sub-1", "[sub-1] "], ["all", "sub-1", "[sub-1] "],
      ["all", "main", ""]] as const) {
      const at = `${level}, following ${following}, ${agent}`, of = (d: string): string => shown(d, level, following, agent, [EDIT, EDIT]);
      expect(of("show"), at).toBe(`\n${EDIT.diff}\n${EDIT.diff}`);
      expect(of("short"), at).toBe(`▸ ${who}edited a.txt (+1 −1)\n`.repeat(2));
      expect(of("hide"), at).toBe("");
    }
    for (const d of ["show", "short", "hide"]) expect(shown(d, "steps", null, "sub-1", [EDIT]), "not followed").toBe("");
  });
  test("a file without a diff prints nothing at show, as before", () =>
    expect(shown("show", "steps", null, "main", [{ path: "a.png", diff: "", deleted: true }])).toBe(""));
  test("the line has the step color and the window's width", () => {
    const u = new Ui({ keys: [""], columns: 30 });
    u.tui.diffs = "short";
    u.event("main", "file.changed", { ...EDIT, path: "folder/".repeat(9) + "a.txt" });
    expect(u.plain).toMatch(/^▸ edited …\S*a\.txt \(\+1 −1\)\n$/);
    expect(width(u.plain.trimEnd(), null)).toBeLessThan(30);
    expect(u.screen).toContain("\x1b[36m▸ edited");
  });
  test("what isn't a diff stays at hide", () => {
    const u = new Ui({ input: "" });
    u.tui.diffs = "hide";
    u.event("main", "folder.deleted", { path: "old", files: 2, bytes: 5 });
    u.event("main", "code.refused", { server: "go", via: "edit", reason: "a.go changed meanwhile" });
    for (const s of ["▸ deleted folder old/ (2 files)", "▸ code refused go's edit: a.go changed meanwhile"]) expect(u.screen).toContain(s);
  });
});

describe("in a session", () => {
  const EDITS = '{"permissions": {"mode": "accept-edits"}, "ui": {"diffs": "DIFFS"}}', settings = (diffs: string): string => EDITS.replace("DIFFS", diffs);
  const WRITE = js("api.writeFile('a.txt', 'x\\n')"), MORE = js("api.writeFile('a.txt', 'y\\n')");
  test("the setting holds from the start, and the command changes it", async () => {
    const u = new Ui({ input: "go\n/diffs hide\ngo on\n/diffs show\nagain\n/diff\n/diffs\n/diffs short\n/diffs\n/diffs loud\n/diffs hide\n/exit\n" });
    const sc = await u.run({ settings: settings("short"), replies: [WRITE, "One.", MORE, "Two.", WRITE, "Three."] });
    const part = (from: string, to: string): string => sc.slice(sc.indexOf(from), sc.indexOf(to));
    expect(part("> go\n", "One.")).toContain("▸ created a.txt (+1 −0)\n");
    expect(part("> go\n", "One.")).not.toContain("+x");
    expect(part("One.", "Two.")).toContain("Diffs: hide (nothing; questions and /diff still show diffs)");
    expect(part("One.", "Two.")).not.toMatch(/▸ (created|edited)|^[+-]/m);
    expect(part("Two.", "Three.")).toContain("Diffs: show (each changed file's diff)");
    expect(part("Two.", "Three.")).toContain("-y\n+x\n");
    const rest = sc.slice(sc.indexOf("Three."));
    expect(rest.slice(0, rest.indexOf("Diffs:")), "/diff").toContain("-y\n+x\n");
    for (const s of ["Diffs: show (each changed file's diff). Also: short (one line for each changed file), hide (nothing; questions and /diff still show diffs)",
      "Diffs: short (one line for each changed file). Also: show (each changed file's diff), hide (nothing; questions and /diff still show diffs)", "Usage: /diffs [show|short|hide]"]) expect(rest.replace(/\s+/g, " ")).toContain(s);
  });
  test("a question shows the diff at each choice", async () => {
    for (const diffs of ["show", "short", "hide"]) {
      const sc = await new Ui({ input: `/diffs ${diffs}\ngo\ny\n/exit\n` }).run({ replies: [WRITE, "Done."] });
      expect([times(sc, "+x\n"), times(sc, "▸ created a.txt (+1 −0)\n")], diffs).toEqual([1, diffs === "short" ? 1 : 0]);
      expect(sc.indexOf("+x\n"), diffs).toBeLessThan(sc.indexOf("Allow writeFile"));
    }
  });
  test("a diff that a question showed counts for that change only", async () => {
    for (const diffs of ["short", "hide"]) {
      const sc = await new Ui({ input: `/diffs ${diffs}\ngo\ny\n/diffs show\n/mode accept-edits\ngo on\n/exit\n` }).run({ replies: [WRITE, "One.", MORE, "Two."] });
      expect(sc.slice(sc.indexOf("One.")), diffs).toContain("-x\n+y\n");
    }
  });
  // A question's diff stands for the change that the call then makes, and for no other: what nobody was asked about shows.
  for (const [how, answer] of [["was answered with no", "n"], ["was approved, but failed", "y"]] as const) for (const view of ["main", "/follow all", "/follow sub-1"])
    test(`a change after one that ${how} shows its diff (${view})`, async () => {
      // The text is there twice, so the edit fails once it is allowed.
      const code = js(`try { api.editFile('a.txt', 'x', 'y') } catch (e) {}\n${runsUntilLetGo()}\napi.writeFile('a.txt', 'unasked\\n')`), main = view === "main";
      const u: Ui = new Ui({ keys: [...view === "/follow all" ? ["/follow all\r", (): boolean => u.plain.includes("Following all")] : [], "go\r",
        () => u.plain.includes("Allow editFile"), () => !u.tui.prompter.idle && u.tui.reader.reading, `${answer}\r`,
        () => u.opened.events.some(e => e.type === "api.call" && e.body["api"] === "editFile"),
        () => { if (view === "/follow sub-1") u.tui.followOnly("sub-1"); u.session.switchMode("accept-edits", "user"); return lets(u)(); },
        () => u.plain.includes("All done."), "/exit\r"] });
      await u.run({ replies: [...main ? [] : [js("api.spawnAgent('one')")], code, ...main ? [] : ["Sub done."], "All done."],
        before: ({ root }) => file(join(root, "a.txt"), "x x\n") });
      expect(u.plain, "the question's").toContain("+y x");
      expect(u.plain).toContain("+unasked");
    });
  test("a question's diff stands for its own agent's change only", async () => {
    const u = new Ui({ input: "go\ny\n/exit\n" }), other: Fields = { path: "a.txt", diff: "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-x\n+from another\n" };
    await u.run({ replies: [WRITE, "Done."] }, { before: o => { o.session.bus.subscribe(e => {
      if (e.type === "permission.decided") { u.tui.following = "all"; u.event("sub-7", "file.changed", other); }
    }); } });
    expect(u.screen).toContain("+from another");
    expect(times(u.screen, "+x\n"), "its own shows once").toBe(1);
  });
  test("/diffs works during a turn", async () => {
    const code = `api.writeFile('a.txt', 'x\\n');\n${runsUntilLetGo()}\napi.writeFile('b.txt', 'z\\n')`;
    const u: Ui = new Ui({ keys: ["go\r", () => u.plain.includes("+x"), "/diffs short\r", () => u.plain.includes("Diffs: short"), (): boolean => lets(u)(),
      () => u.plain.includes("One."), (): boolean => u.settled()() || !u.tui.busy, "/exit\r"] });
    await u.run({ settings: settings("show"), replies: [js(code), "One."] });
    expect(u.plain).toContain("▸ created b.txt (+1 −0)");
    expect(u.plain).not.toContain("+z");
  });
  test("a session's lines", async () => {
    const u = new Ui({ input: "go\n/exit\n" });
    const code = ["api.writeFile('new.txt', 'one\\ntwo\\n')", "api.editFile('old.txt', 'b', 'B\\nBB')", "api.moveFile('old.txt', 'sub/moved.txt')",
      "api.moveFile('logo.png', 'sub/logo.png')", "api.deleteFile('gone.txt')", "api.deleteFile('gone.png')"].join(";\n");
    const sc = await u.run({ settings: settings("short"), replies: ["Working.\n" + js(code), "Done."], before: ({ root }) => {
      file(join(root, "old.txt"), "a\nb\nc\n");
      file(join(root, "gone.txt"), "x\ny\n");
      for (const f of ["logo.png", "gone.png"]) writeFileSync(join(root, f), Buffer.from([0x89, 0x50, 0, 0xff]));
    } });
    Golden.check(join(import.meta.dir, "golden/frames"), "diffs-short.txt", sc.slice(sc.indexOf("Working."), sc.indexOf("Done.")));
  });
});
