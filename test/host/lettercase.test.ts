import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, linkSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import * as F from "../../src/events/files.ts";
import { sameFile } from "../../src/host/api/files.ts";
import { Checkpoints, message, stampOf, type Restore } from "../../src/host/checkpoints.ts";
import { anyCase, spelled } from "../support/anycase.ts";
import { text } from "../support/files.ts";
import { Fixture } from "../support/fixture.ts";
import { cleanUp, MAC, mode } from "../support/help.ts";

setDefaultTimeout(60_000);
const HOW = "; to change only the letter case of a name, move the file to another name first, then to the new one";

/**
 * Spec 234: a file whose name gets another letter case, on a disk that ignores it. That is macOS's own, and elsewhere the one of test/support/anycase.ts, which
 * takes in every look and write of JHarness's but not what git does. What only macOS shows: that its disk says a file's real name (`#nameOnDisk` in
 * checkpoints.ts) and gives it another spelling by a rename (`Plain.respell`), and what git's restore does (gitsSpellingIsntTakenForTheAgentsFile).
 */
describe("LetterCaseTest", () => {
  let fx: Fixture, root: string, cp: Checkpoints;
  beforeEach(async () => {
    fx = await Fixture.create();
    ({ root } = fx);
    cp = new Checkpoints(join(fx.home, ".jharness/checkpoints/s-234"), root, fx.bus, fx.origin);
    anyCase(root);
    expect(F.isThere(fx.path("SRC/app.JAVA")), "a disk that ignores letter case").toBe(true);
    chmodSync(fx.write("price.js", "text\n"), 0o700);
  });
  afterEach(() => { anyCase(null); fx.close(); cleanUp(); });

  const services = (): ReturnType<Fixture["services"]> => fx.services(undefined, { checkpoints: cp });
  const js = (code: string): Promise<string> => fx.ok(code, services()), refused = (code: string): Promise<string> => fx.fails(code, services());
  /** The files of the folder, but for the fixture's. */
  const names = (): string[] => readdirSync(root, { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name).sort();
  const isBack = (): void => expect([names(), text(fx.path("price.js")), mode(fx.path("price.js"))]).toEqual([["price.js"], "text\n", "700"]);
  const undo = async (keep: number, force = false): Promise<Restore> => {
    const r = await cp.restore(keep, force);
    expect(r.done, message(r)).toBe(true);
    return r;
  };
  /** It stops first; nothing is touched. Forced, it is all back. The original stops in three more of these tests, as it takes the two names for two files. */
  const stopsThenForced = async (keep: number): Promise<void> => {
    const before = names();
    expect((await cp.restore(keep, false)).done).toBe(false);
    expect(names()).toEqual(before);
    await undo(keep, true);
  };
  /** By a third name, as a plain move may take the two names for one file and do nothing. */
  const spell = (from: string, to: string): void => { renameSync(fx.path(from), fx.path("between.tmp")); renameSync(fx.path("between.tmp"), fx.path(to)); };
  const TWO_MOVES = "api.moveFile('price.js', 'tmp.js'); api.moveFile('tmp.js', 'Price.js');";

  test("/diff shows the old name as deleted and the new one as new", async () => {
    await js(TWO_MOVES);
    expect(names()).toEqual(["Price.js"]);
    const d = await cp.diff(cp.turns().at(-1)!);
    expect(d).toContain("-text\n");
    expect(d).toContain("+text\n");
    expect(d.indexOf("price.js")).toBeGreaterThanOrEqual(0);
    expect(d.indexOf("Price.js")).toBeGreaterThan(0);
  });
  test("/diff shows a change by another spelling once, as a change", async () => {
    await js("api.writeFile('PRICE.js', 'other\\n')");
    expect(await cp.diff(cp.turns().at(-1)!)).toMatch(/-text\n\+other\n/);
  });
  /** The names of a diff's files: old, new, each once. */
  const shown = async (): Promise<string[]> => [...(await cp.diff(cp.turns().at(-1)!)).matchAll(/^(?:---|\+\+\+) (.*)$/gm)].map(m => m[1]!);
  const moves = (...to: string[]): string => to.map((n, i) => `api.moveFile('${i === 0 ? "price.js" : to[i - 1]}', '${n}');`).join(" ");
  test("/diff names only what the disk has or had", async () => {
    await js(moves("tmp.js", "Price.js", "tmp.js", "price.js"));
    expect(names()).toEqual(["price.js"]);
    expect(await shown(), "back under its name").toEqual([]);
    await js("api.writeFile('price.js', 'other\\n')");
    expect(await shown(), "and changed").toEqual(["a/price.js", "b/price.js"]);
  });
  test("/diff shows the last of three spellings", async () => {
    await js(moves("tmp.js", "Price.js", "tmp.js", "PRICE.js"));
    expect(names()).toEqual(["PRICE.js"]);
    expect(await shown()).toEqual(["a/price.js", "/dev/null", "/dev/null", "b/PRICE.js"]);
  });
  test("/diff shows a file that was made and respelled in one turn once", async () => {
    await js("api.writeFile('new.js', 'new\\n'); api.moveFile('new.js', 'tmp.js'); api.moveFile('tmp.js', 'New.js')");
    expect(await shown()).toEqual(["/dev/null", "b/New.js"]);
    fx.turn = 2;
    await js("api.writeFile('one.js', 'one\\n'); api.writeFile('ONE.js', 'two\\n')");
    expect(await shown(), "written by another spelling").toEqual(["/dev/null", "b/one.js"]);
    expect(await cp.diff(2)).toContain("+two\n");
  });
  test("aMoveToAnotherLetterCaseOfItsNameSaysHow", async () => {
    expect(sameFile(fx.path("Price.js"), fx.path("price.js"))).toBe("from and to are the same file" + HOW);
    expect(await refused("api.moveFile('price.js', 'Price.js')")).toContain("from and to are the same file" + HOW);
    expect(cp.turns()).toEqual([]);
    isBack();
  });
  /** The way round helps none of these: they are the very name, another normalization of it, or a link. */
  test("anyOtherMoveToTheSameFileIsRefusedAsBefore", async () => {
    const file = fx.path("price.js"), said = "from and to are the same file";
    expect(sameFile(file, file)).toBe(said);
    expect(sameFile(fx.path("cafe\u0301.js"), fx.path("caf\u00e9.js"))).toBe(said);
    expect(await refused("api.moveFile('price.js', 'price.js')")).toContain(said);
    symlinkSync(file, fx.path("link.js"));
    const error = await refused("api.moveFile('price.js', 'link.js')");
    expect(error).toContain(said);
    expect(error).not.toContain(HOW);
    linkSync(file, fx.path("second.js"));
    expect(await refused("api.moveFile('price.js', 'second.js')")).toContain("already exists");
  });
  /** The two moves the message names. The new name must go before the old one is back, or the file goes with it. */
  test("twoMovesInOneTurnAreUndone", async () => {
    await js(TWO_MOVES);
    expect(names()).toEqual(["Price.js"]);
    expect((await undo(0)).restored).toEqual(["tmp.js", "price.js", "Price.js"]);
    isBack();
  });
  test("twoMovesInTwoTurnsAreUndone", async () => {
    for (const atOnce of [false, true]) {
      fx.turn = 1;
      await js("api.moveFile('price.js', 'tmp.js')");
      fx.turn = 2;
      await js("api.moveFile('tmp.js', 'Price.js')");
      if (!atOnce) {
        await undo(1);
        expect(names()).toEqual(["tmp.js"]);
      }
      await undo(0);
      isBack();
    }
  });
  test("twoMovesAndAnEditAreUndone", async () => {
    await js(TWO_MOVES + " api.writeFile('Price.js', 'edited\\n')");
    await undo(0);
    isBack();
  });
  /** With the same text only the name is another. */
  test("aFileMadeUnderTheOtherSpellingAfterADeleteIsUndone", async () => {
    await js("api.deleteFile('price.js'); api.writeFile('Price.js', 'text\\n')");
    chmodSync(fx.path("Price.js"), 0o700);
    await cp.afterChange(1, fx.path("Price.js"));
    await undo(0);
    isBack();
    await js("api.deleteFile('price.js'); api.writeFile('Price.js', 'another\\n')");
    await undo(0);
    isBack();
  });
  /** The files of a folder whose name got another letter case. The folder may keep the new one; the files are all there. */
  test("aFolderSpelledAnewLosesNoFile", async () => {
    fx.write("lib/a.js", "a\n");
    fx.write("lib/b.js", "b\n");
    await js("['a', 'b'].forEach(n => api.moveFile('lib/' + n + '.js', 'tmp/' + n + '.js'));");
    rmdirSync(fx.path("lib"));
    await js("['a', 'b'].forEach(n => api.moveFile('tmp/' + n + '.js', 'Lib/' + n + '.js'));");
    await undo(0);
    for (const n of ["a", "b"]) expect(text(spelled(root, fx.path(`lib/${n}.js`)))).toBe(n + "\n");
  });
  /** git's restore of the folder gives the file its index's name again, which the agent's new name then leads to. */
  test("gitsSpellingIsntTakenForTheAgentsFile", async () => {
    const git = (...args: string[]): void => expect(Bun.spawnSync(["git", ...args], { cwd: root }).exitCode).toBe(0);
    git("add", "price.js");
    git("commit", "-q", "-m", "price");
    await js(TWO_MOVES);
    if (MAC) {
      // git leaves a file alone, its name too, while the text is the index's; and in the turn of the moves api.git doesn't restore it, as it can't tell whose
      // change it is.
      await js("api.writeFile('Price.js', 'edited\\n')");
      fx.turn = 2;
      await js("api.git({op: 'restore', paths: ['.']})");
    } else {
      const p = fx.path("Price.js"), before = new Map([[p, stampOf(p)]]);
      await cp.beforeChange(1, p, "Price.js");
      spell("Price.js", "price.js");
      await cp.settle(1, before, new Set());
    }
    expect(names()).toEqual(["price.js"]);
    await undo(0);
    isBack();
  });
  /** The text is the same, so only the name tells that git changed something. */
  test("a restore that gave the file another spelling only is undone", async () => {
    const p = fx.path("Price.js"), stamps = new Map([[p, stampOf(p)]]);
    await cp.beforeChange(1, p, "Price.js");
    spell("price.js", "Price.js");
    await cp.settle(1, stamps, new Set([p]));
    expect((await undo(0)).restored).toEqual(["Price.js"]);
    isBack();
  });
  /** A spelling the user gave the file since: whose it is isn't known, so it isn't removed unasked. */
  test("theUsersSpellingIsAConflict", async () => {
    await js(TWO_MOVES);
    spell("Price.js", "PRICE.js");
    await stopsThenForced(0);
    isBack();
    fx.turn = 2;
    await js("api.writeFile('New.js', 'new\\n')");
    spell("New.js", "new.js");
    const r = await cp.restore(1, false);
    expect([r.done, r.conflicts], message(r)).toEqual([false, ["New.js"]]);
    expect(text(fx.path("new.js"))).toBe("new\n");
  });
  /** Run again, an undo that couldn't finish finds the old name back, which the new one leads to now. */
  test("anUndoThatStoppedPartWayIsFinished", async () => {
    fx.write("other.js", "other\n");
    await js(TWO_MOVES + " api.deleteFile('other.js')");
    mkdirSync(fx.path("other.js"));
    expect((await cp.restore(0, true)).done, "a folder is in the way").toBe(false);
    isBack();
    rmdirSync(fx.path("other.js"));
    await undo(0, true);
    expect(text(fx.path("other.js"))).toBe("other\n");
    rmSync(fx.path("other.js"));
    isBack();
  });

  // What the original's tests don't have: someone else's text under another spelling. One file of the disk's is one file for /undo, whatever its names.
  const NEW = "the user's new";
  test("a text someone wrote under the other spelling is named, and forced the oldest comes back", async () => {
    await js("api.deleteFile('price.js')");
    fx.write("Price.js", NEW);
    await js("api.deleteFile('Price.js')");
    const r = await cp.restore(0, false);
    expect([r.done, r.conflicts, names()], message(r)).toEqual([false, ["Price.js"], []]);
    expect(message(r), "it is in the copy that goes").not.toContain("one turn at a time");
    expect(message(await undo(0, true))).toBe("Undid turn 1. Restored price.js, Price.js. Overwrote changes made since the agent's edit: Price.js.");
    isBack();
  });
  test("the same over two turns, after a move", async () => {
    await js("api.moveFile('price.js', 'old.js')");
    fx.write("Price.js", NEW);
    fx.turn = 2;
    await js("api.writeFile('Price.js', 'agent')");
    const r = await cp.restore(0, false);
    expect([r.done, r.conflicts, names()], message(r)).toEqual([false, ["Price.js"], ["Price.js", "old.js"]]);
    expect(message(r)).toContain("/undo, one turn at a time, may bring that text back");
    await undo(1);
    expect(text(fx.path("Price.js"))).toBe(NEW);
    await stopsThenForced(0);
    expect(names().map(n => n.toLowerCase())).toEqual(["price.js"]);
    expect(text(spelled(root, fx.path("price.js")))).toBe("text\n");
  });
  test("a name someone respelled between two turns stays, with the oldest text", async () => {
    for (const second of ["text\\n", "agent 2"]) {
      fx.turn = 1;
      await js("api.writeFile('price.js', 'agent')");
      spell("price.js", "Price.js");
      fx.turn = 2;
      await js(`api.writeFile('Price.js', '${second}')`);
      expect((await undo(0)).restored).toEqual(["price.js", "Price.js"]);
      expect([names(), text(fx.path("Price.js"))]).toEqual([["Price.js"], "text\n"]);
      spell("Price.js", "price.js");
    }
  });
  test("an undo that stopped half way is finished by the very same command", async () => {
    fx.write("d/z", "z");
    await js(TWO_MOVES + " api.deleteFile('d/z')");
    chmodSync(fx.path("d"), 0o555);
    const r = await cp.restore(0, false);
    chmodSync(fx.path("d"), 0o755);
    expect([r.done, r.again], message(r)).toEqual([false, ["d/z"]]);
    isBack();
    expect(message(r)).toContain("run the same command again to finish");
    await undo(0);
    isBack();
    expect(text(fx.path("d/z"))).toBe("z");
  });
  /** Neither was there when the other was recorded, so nothing showed that both names are one file. */
  test("a name that leads to what is back already takes nothing away", async () => {
    const after = cp.afterChange.bind(cp);
    cp.afterChange = async (turn, file, left) => { if (file.endsWith("/Price.js")) rmSync(fx.path("Price.js")); return after(turn, file, left); };
    await js("api.deleteFile('price.js'); api.writeFile('Price.js', 'agent')");
    expect(names()).toEqual([]);
    await undo(0, true);
    isBack();
  });
  test("a file of the agent's that someone respelled goes when forced", async () => {
    await js("api.writeFile('New.js', 'new'); api.moveFile('New.js', 'tmp.js'); api.moveFile('tmp.js', 'NEW.js')");
    spell("NEW.js", "new.js");
    await stopsThenForced(0);
    isBack();
  });
  test("a folder that can't be written leaves the only file where it is, under its new name", async () => {
    fx.write("d/a.js", "a");
    await js("api.moveFile('d/a.js', 'd/tmp.js'); api.moveFile('d/tmp.js', 'd/A.js')");
    chmodSync(fx.path("d"), 0o555);
    const r = await cp.restore(0, false);
    chmodSync(fx.path("d"), 0o755);
    expect([r.done, readdirSync(fx.path("d")), text(fx.path("d/A.js"))], message(r)).toEqual([false, ["A.js"], "a"]);
    await undo(0);
    expect(readdirSync(fx.path("d"))).toEqual(["a.js"]);
  });
});
/** Where the disk minds the case, two spellings are two files, also when one is a link to the other or a second name of it. */
test.skipIf(MAC)("two files whose names differ in letter case only", async () => {
  const fx = await Fixture.create(), cp = fx.checkpoints(), js = (code: string): Promise<string> => fx.ok(code, fx.services(undefined, { checkpoints: cp }));
  try {
    fx.write("a", "a0");
    linkSync(fx.path("a"), fx.path("A"));
    fx.write("b", "b0");
    fx.write("B", "B0");
    await js("api.writeFile('a', 'a1'); api.writeFile('A', 'A1'); api.deleteFile('b'); api.writeFile('B', 'B1')");
    const r = await cp.restore(0, false);
    expect([r.done, r.restored, r.conflicts], message(r)).toEqual([true, ["a", "A", "b", "B"], []]);
    expect(["a", "A", "b", "B"].map(n => text(fx.path(n)))).toEqual(["a0", "a0", "b0", "B0"]);
  } finally { fx.close(); cleanUp(); }
});
