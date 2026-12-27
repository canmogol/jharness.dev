// api.code's requests against the fake server (python3) in the real OS sandbox: rename by position and by symbol, organize imports, code
// actions and their ids, commands and their applyEdits, an applyEdit outside a command, hostile edits, and the failures when there is no
// server or capability.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { toLine } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { words } from "../../src/events/pieces.ts";
import { Failed, type Edit, type Project } from "../../src/lsp/codeedits.ts";
import type { LanguageServers } from "../../src/lsp/languageservers.ts";
import { refusedEdit } from "../../src/lsp/lspconnection.ts";
import { Refused, type Plan } from "../../src/lsp/workspaceedits.ts";
import { cleanUp, file } from "../support/help.ts";
import { fair, longestWait } from "../support/holds.ts";
import { failure } from "../support/sandbox.ts";
import { until } from "../support/until.ts";
import { Kit, wordSearch } from "./help.ts";

let k: Kit, extra: string;
beforeEach(async () => { k = await Kit.start(); extra = k.write("extra.json", "[]"); });
afterEach(async () => {
  const left = await k.close();
  cleanUp();
  expect(left, "no process is left").toEqual([]);
});
const servers = (args: readonly string[] = [], more: Fields = {}, trusted = true): LanguageServers => k.servers(more, ["--extra", extra, ...args], trusted);
/** Renames foo to bar where a.fake declares it, or as said. */
const rename = (l: LanguageServers, f = join(k.ws, "a.fake"), where: Parameters<LanguageServers["code"]["rename"]>[1] = { symbol: "foo" },
  to: string | null = "bar", project: Project = wordSearch(k.ws)) =>
  l.code.rename(f, where, to, project);
const step = (l: LanguageServers, rel: string, text: string): Promise<string> => k.step(l, 1, rel, text);
const after = (p: Plan, f: string): string | null => p.changes.find(c => c.path === f)!.after;
async function fails(kind: typeof Failed | typeof Refused, call: () => Promise<unknown>, says: string): Promise<void> {
  const e = await failure(call);
  expect(e).toBeInstanceOf(kind);
  expect(e.message).toContain(says);
}
type Listed = { id: string; title: string; kind: string; preferred: boolean; diagnostics: string[]; edit: boolean; command: boolean; disabled?: string };
const find = (r: Fields, title: string): Listed => (r["actions"] as Listed[]).find(a => a.title === title)!;
const describeAll = (l: LanguageServers): string => l.describe().map(words).join("\n");
const none: Project = () => ({ project: [], others: [], complete: true });

describe("CodeEditsTest", () => {
  test("renameByPositionOrSymbolAcrossFiles", async () => {
    const l = servers(), a = k.write("src/a.fake", "def foo\nfoo()\nfood\n"), b = k.write("src/b.fake", "x = foo()\n");
    const e = await rename(l, a, { line: 2, column: 2 });
    expect(e).toMatchObject({ op: "rename", title: "rename foo to bar", server: "fake", commandName: null, note: null, unchanged: [], plan: { edits: 3 } });
    expect(e.plan.changes).toHaveLength(2);
    expect(after(e.plan, a)).toBe("def bar\nbar()\nfood\n");
    expect(after(e.plan, b)).toBe("x = bar()\n");
    expect(readFileSync(a, "utf8"), "the host applies edits, not the planner").toBe("def foo\nfoo()\nfood\n");

    expect(after((await rename(l, a, { symbol: "foo" }, "baz")).plan, b)).toBe("x = baz()\n");
    await fails(Failed, () => rename(l, a, { symbol: "nope" }), "no symbol nope in src/a.fake (its symbols: foo)");
    await fails(Failed, () => rename(l, a, { line: 9, column: 1 }), "has 4 lines; line 9 isn't one");
    await fails(Failed, () => rename(l, a, { line: 1, column: 99 }), "line 1 of src/a.fake has 7 characters; column 99 isn't on it");
    await fails(Failed, () => rename(l, a, { line: 1, column: 1 }, "a\nb"), "one line");
    await fails(Failed, () => rename(l, a, { column: 1 }), "line and column");
  });

  test("aRenameCanRenameTheFile", async () => {
    const w = k.write("Widget.fake", "def Widget\n"), e = await rename(servers(["--rename-files"]), w, { line: 1, column: 5 }, "Gadget");
    expect(e.plan.changes).toMatchObject([{ path: w, after: null }, { path: join(k.ws, "Gadget.fake"), movedFrom: w, after: "def Gadget\n" }]);
  });

  test("organizeImports", async () => {
    const l = servers(), f = k.write("m.fake", "import b\nimport a\nimport b\n\nuse()\n"), e = await l.code.organizeImports(f);
    expect(after(e.plan, f)).toBe("import a\nimport b\n\nuse()\n");
    expect(e.title).toBe("Organize imports");
    expect(await l.code.organizeImports(k.write("s.fake", "import a\n\nuse()\n"))).toMatchObject({ plan: { changes: [] }, commandName: null,
      title: "organize imports in s.fake" });
    expect(await servers(["--organize-command"]).code.organizeImports(f)).toMatchObject({ plan: { changes: [] }, commandName: "fake.organize",
      commandTitle: "Organize imports" });
  });

  test("actionsAndApplyById", async () => {
    const l = servers(), f = join(k.ws, "q.fake");
    await step(l, "q.fake", "fine\nan ERROR here\n");
    const r = await l.code.actions(f, 2), fix = find(r, "Replace ERROR with FIXED");
    expect(r).toMatchObject({ server: "fake", path: "q.fake", diagnostics: ["2:4: error: found ERROR …"] });
    expect(fix).toMatchObject({ preferred: true, edit: true, command: false, kind: "quickfix", diagnostics: ["2:4: error: found ERROR …"] });
    expect(find(r, "Disabled one").disabled).toBe("not here");

    expect(after((await l.code.action(fix.id)).plan, f)).toBe("fine\nan FIXED here\n");
    await fails(Failed, () => l.code.action(fix.id), "lists them");
    expect(after((await l.code.action(find(r, "Resolve me").id)).plan, f)).toBe("# resolved\nfine\nan ERROR here\n");
    expect(await l.code.action(find(r, "Fix by command").id)).toMatchObject({ commandName: "fake.fix", plan: { changes: [] } });
    await fails(Failed, () => l.code.action(find(r, "Not offered").id), "isn't among the commands it runs");
    await fails(Failed, () => l.code.action(find(r, "Disabled one").id), "disabled: not here");
    await fails(Failed, () => l.code.actions(f, 2, null, null, null, "everything"), "quickfix, refactor or source");
    await fails(Failed, () => l.code.actions(f, 2, 3, 1), "the range ends before it starts");
  });

  test("aStaleActionIdIsRefused", async () => {
    const l = servers(), f = join(k.ws, "q.fake");
    await step(l, "q.fake", "an ERROR here\n");
    const { id } = find(await l.code.actions(f, 1, null, null, null, "quickfix"), "Replace ERROR with FIXED");
    writeFileSync(f, "an ERROR here\nmore\n");
    await fails(Refused, () => l.code.action(id), "stale");
  });

  // A command's applyEdit reaches the host's handler, which answers it; the plan has the usual checks.
  test("aCommandsEditsGoThroughTheHost", async () => {
    const l = servers(), f = join(k.ws, "q.fake"), plans: Plan[] = [], why: string[] = [];
    await step(l, "q.fake", "an ERROR here\n");
    const action = async (title: string): Promise<Edit> => l.code.action(find(await l.code.actions(f, 1), title).id);
    const run = (e: Edit) => l.code.runCommand(e, async edit => {
      try { plans.push(await l.code.plan(e, edit)); return { applied: true }; }
      catch (x) { if (!(x instanceof Refused)) throw x; why.push(x.message); return refusedEdit(x.message); }
    });
    const r = await run(await action("Fix by command"));
    expect(r.applyEdits).toBe(1);
    expect(r.result).toContain('"applied":true');
    expect(after(plans[0]!, f)).toBe("an FIXED here\n");
    expect(readFileSync(f, "utf8"), "the handler decides; nothing was written").toBe("an ERROR here\n");

    // A hostile command's edit outside the workspace is refused by the same plan checks.
    writeFileSync(extra,
      '[{"textDocument": {"uri": "file:///etc/passwd", "version": null}, "edits": [{"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}}, "newText": "x"}]}]');
    expect((await run(await action("Hostile command"))).result).toContain('"applied":false');
    expect(why[0]).toContain("outside the workspace");
  });

  // The second is made for the text after the first, which the server must have before it hears that the first was applied.
  test("a command's second edit finds the text that the first left", async () => {
    const l = servers(["--two-edits"]), f = join(k.ws, "q.fake");
    await step(l, "q.fake", "an ERROR here\nend\n");
    const e = await l.code.action(find(await l.code.actions(f, 1), "Import and fix").id);
    const r = await l.code.runCommand(e, async edit => {
      const p = await l.code.plan(e, edit);
      for (const c of p.changes) writeFileSync(c.path, c.after!);
      await l.code.applied(e, p);
      return { applied: true };
    });
    expect([r.applyEdits, readFileSync(f, "utf8")]).toEqual([2, "import x\nan FIXED here\nend\n"]);
  });

  // Without a version nothing says which text the second was made for, and it came before the server had the one that the first left.
  test("two edits of a command at once: the second is refused for the same file, but for a version, and not for another", async () => {
    const l = servers(["--at-once"]), f = join(k.ws, "q.fake"), other = join(k.ws, "other.fake");
    const run = async (title: string): Promise<Record<string, unknown>[]> => {
      await step(l, "other.fake", "ERROR there\n");
      await step(l, "q.fake", "an ERROR here\nend\n");
      const e = await l.code.action(find(await l.code.actions(f, 1), title).id);
      const r = await l.code.runCommand(e, async edit => {
        const p = await l.code.plan(e, edit);
        for (const c of p.changes) writeFileSync(c.path, c.after!);
        await l.code.applied(e, p);
        return { applied: true };
      });
      return JSON.parse(r.result).answers;
    };
    const why = `the server's edit of ${f} is stale: an edit before it changed the file since, and it gives no version; nothing of it was applied`;
    expect(await run("Twice at once")).toEqual([{ applied: true }, { applied: false, failureReason: why }]);
    expect(readFileSync(f, "utf8")).toBe("import x\nan ERROR here\nend\n");
    expect(k.of("code.refused"), "the user hears of it").toEqual([{ op: "applyEdit", server: "fake", via: "applyEdit", reason: why }]);

    expect(await run("Twice with versions")).toEqual([{ applied: true }, { applied: true }]);
    expect(readFileSync(f, "utf8")).toBe("import x\nan FIXED here\nend\n");

    expect(await run("Two files at once")).toEqual([{ applied: true }, { applied: true }]);
    expect([f, other].map(x => readFileSync(x, "utf8"))).toEqual(["import x\nan ERROR here\nend\n", "FIXED there\n"]);
  }, 20_000);

  test("an action of a server that started again since is refused", async () => {
    const l = servers(), f = join(k.ws, "q.fake");
    await step(l, "q.fake", "an ERROR here\n");
    const { id } = find(await l.code.actions(f, 1), "Replace ERROR with FIXED");
    await l.turn(false, "user");
    await l.turn(true, "user");
    await l.code.actions(f, 1);
    await fails(Failed, () => l.code.action(id), `fake (python3) restarted since action ${id} was listed`);
  });

  test("900,000 diagnostics of an action, and as many symbols of a name, are cut and don't hold the thread", async () => {
    const l = servers(["--many", "900000"], { wait: "1s" }), f = k.write("q.fake", "foo\n");
    let r!: Fields, why = "";
    await l.code.actions(f, 1); // it is up
    const listing = await longestWait(async () => { r = await l.code.actions(f, 1); });
    expect(find(r, "Many").diagnostics).toHaveLength(100);
    expect(listing.longest).toBeLessThan(fair(listing.took));
    const naming = await longestWait(async () => { why = (await failure(() => rename(l, f))).message; });
    expect(why).toBe(`foo names 900000 symbols in q.fake (lines ${Array.from({ length: 20 }, () => 1).join(", ")} and 899980 more); give line and column instead`);
    expect(naming.longest).toBeLessThan(fair(naming.took));
  }, 60_000);

  // A server that asks to edit a file by itself, outside a command, is told no, and the file stays.
  test("anApplyEditOutsideACommandIsRefused", async () => {
    const out = await step(servers(["--edit-on-open"]), "q.fake", "keep me\n");
    await until("the refusal", () => k.of("code.refused").length > 0);
    expect(k.of("code.refused")).toMatchObject([{ via: "applyEdit", server: "fake" }]);
    expect(readFileSync(join(k.ws, "q.fake"), "utf8")).toBe("keep me\n");
    // The server heard "applied": false; it says so in a diagnostic the step reports.
    expect(out).toContain('applyEdit answered {"applied": false');
  });

  test("aHostileRenameIsRefusedWhole", async () => {
    const l = servers(), a = k.write("a.fake", "foo\n"), at = { line: 1, column: 1 };
    writeFileSync(extra, '[{"kind": "delete", "uri": "{root}/a.fake"}]');
    await fails(Refused, () => rename(l, a, at), "doesn't let a server delete");
    writeFileSync(extra, '[{"kind": "create", "uri": "file:///tmp/jharness-180-evil.fake"}]');
    await fails(Refused, () => rename(l, a, at), "outside the workspace");
    expect(readFileSync(a, "utf8")).toBe("foo\n");
  });

  test("theServerGetsTheTextOnDiskBeforeARequest", async () => {
    const l = servers(), a = join(k.ws, "a.fake");
    await step(l, "a.fake", "foo\n");
    writeFileSync(a, "foo foo\n");
    expect(after((await rename(l, a, { line: 1, column: 1 })).plan, a)).toBe("bar bar\n");
  });

  test("failuresNameTheirCause", async () => {
    const a = k.write("a.fake", "foo\n"), l = servers(), at = { line: 1, column: 1 };
    await fails(Failed, () => rename(l, k.write("a.txt", "foo\n"), at), "no language server checks a.txt (languageServers in settings: ");
    await fails(Failed, () => rename(servers([], {}, false), a, at), "untrusted project");
    await l.turn(false, "user");
    await fails(Failed, () => rename(l, a, at), "/lsp off");
    const bare = servers(["--no-edits"]);
    await fails(Failed, () => rename(bare, a, at), "doesn't offer rename");
    await fails(Failed, () => bare.code.organizeImports(a), "doesn't offer code actions");
    await fails(Failed, () => rename(servers(["--slow-rename", "3"], { request: "1s" }), a, at),
      "textDocument/rename took longer than 1 s (languageServers.fake.request)");
    await fails(Failed, () => rename(servers(["--slow-init", "5"], { request: "1s" }), a, at), "is still starting after 1s (languageServers.fake.request)");
  }, 20_000);

  // A server that is still loading the project knows only the open files; the first use of it renames in every file all the same, and
  // leaves none of the others open.
  test("aRenameWaitsForAServerThatIsStillLoading", async () => {
    const l = servers(["--loads", "1"]);
    k.write("a.fake", "def foo\n");
    const b = k.write("b.fake", "foo()\n"), e = await rename(l);
    expect(e.plan.changes).toHaveLength(2);
    expect(after(e.plan, b)).toBe("bar()\n");
    expect(e.note).toBeNull();
    expect(describeAll(l)).toContain(", 1 file open");
  });

  test("aRenameThatMissesAFileSaysSo", async () => {
    // It never finishes loading, so it sees only what is open, and only this root's files are opened in it.
    const l = servers(["--loads", "600"], { request: "2s", wait: "1s", rootMarkers: ["fake.root"] }), a = k.write("p/a.fake", "def foo\n");
    for (const [f, text] of [["p/fake.root", ""], ["q/b.fake", "foo()\n"], ["q/other.fake", "food\n"], ["q/notes.txt", "foo\n"]] as const) k.write(f, text);
    const e = await rename(l, a);
    expect(e.plan.changes).toHaveLength(1);
    expect(e.unchanged, "only files this server checks, with the whole word").toEqual(["q/b.fake"]);
    expect(e.note).toStartWith("not changed, but the word foo is in: q/b.fake. Check whether");
    expect(e.note).toContain("may not have finished loading");
    expect((await rename(l, a, { symbol: "foo" }, "bar",
      () => { throw new Error("no search"); })).note).toContain("couldn't check whether other files still use foo");
  }, 20_000);

  // A server that gives version 0 for files that aren't open can rename in them.
  test("aRenameInFilesThatArentOpenIsntRefused", async () => {
    const l = servers(["--zero"]), a = k.write("a.fake", "def foo\n"), b = k.write("b.fake", "foo()\n");
    // The search misses b: the server's answer names it, so it is opened and asked again.
    expect(after((await rename(l, a, { symbol: "foo" }, "bar", none)).plan, b)).toBe("bar()\n");
    // A file the agent may not read is never sent to the server; the edit is then for the text on disk.
    const closed: Project = () => ({ project: [b], others: [], complete: true });
    k.readable = f => f !== b;
    await Bun.sleep(300); // real time: file times are compared with the server's start and what it was told
    writeFileSync(b, "\nfoo()\n");
    await fails(Refused, () => rename(l, a, { symbol: "foo" }, "bar", closed), "older text");
    expect(after((await rename(l, a, { symbol: "foo" }, "bar", closed)).plan, b)).toBe("\nbar()\n");
  });

  test("aLinkIsNeverOpenedInTheServer", async () => {
    const l = servers(), link = join(k.ws, "b.fake"), secret = file(join(k.box.home, "secret.txt"), "foo CANARY\n");
    k.write("a.fake", "def foo\n");
    symlinkSync(secret, link);
    try { await rename(l, undefined, undefined, undefined, () => ({ project: [link], others: [], complete: true })); }
    // The fake server can't read the link's target in the sandbox, and stops.
    catch (e) { expect(e instanceof Refused || e instanceof Failed).toBeTrue(); expect((e as Error).message).not.toContain("CANARY"); }
    expect(k.events.map(toLine).join()).not.toContain("CANARY");
    expect(describeAll(l)).not.toContain("2 files open");
  });

  test("aSymbolMatchesWithoutItsParameters", async () => {
    const a = k.write("a.fake", "def foo\nfoo()\n");
    expect(after((await rename(servers(["--signatures"]), a)).plan, a)).toBe("def bar\nbar()\n");
  });

  // A rename doesn't close a file that another agent changed, and so uses, while the rename ran.
  test("aRenameLeavesAFileAnotherAgentUsesOpen", async () => {
    const l = servers(["--slow-rename", "2"]), other = { agent: "sub-1", turn: 1 };
    k.write("a.fake", "def foo\n");
    k.write("b.fake", "foo()\n");
    const ends = rename(l).catch((e: unknown) => e); // its text of b.fake is old by now
    await until("the rename to open b.fake", () => describeAll(l).includes(", 2 files open"));
    l.beginStep("sub-1");
    k.write("b.fake", "foo() ERROR\n");
    k.changed("b.fake", other);
    expect(await l.afterStep(other, 1)).toContain("b.fake:1:7: error: found ERROR");
    await ends;
    expect(describeAll(l)).toContain(", 2 files open");
  }, 20_000);

  // When several files changed on disk, asking again once is enough.
  test("anEditForOlderTextsIsRefusedOnceForAllItsFiles", async () => {
    const l = servers(["--zero"]), a = k.write("a.fake", "def foo\n");
    k.readable = f => f === a; // so none of the others is opened, and the server gives version 0 for them
    await rename(l);
    for (let i = 1; i <= 4; i++) k.write(`b${i}.fake`, "foo()\n");
    const why = (await failure(() => rename(l))).message;
    expect(why).toContain("b1.fake");
    expect(why).toContain("3 more files");
    expect((await rename(l)).plan.changes).toHaveLength(5);
  });

  // A server that ends during a rename starts again without the files opened only for that rename.
  test("aRestartDoesntReopenARenamesFiles", async () => {
    k.write("c.fake", "x\n");
    const l = servers(["--swap", "c.fake=b0.fake", "--exit-after-swap"]);
    for (let i = 0; i < 20; i++) k.write(`b${i}.fake`, "foo()\n");
    await step(l, "a.fake", "def foo\n");
    expect(await failure(() => rename(l))).toBeInstanceOf(Failed);
    // The old server is still listed as running while it ends.
    await until("the restart", () => k.of("lsp.started").length === 2);
    await step(l, "a.fake", "def foo\n");
    expect(describeAll(l)).toContain(", 1 file open");
  });

  // A server that never publishes diagnostics holds up only the first rename.
  test("aServerWithoutDiagnosticsHoldsUpOnlyTheFirstRename", async () => {
    const l = servers(["--silent"], { request: "3s", wait: "2s" });
    k.write("a.fake", "def foo\n");
    const b = k.write("b.fake", "foo()\n");
    await rename(l);
    const t0 = performance.now(), e = await rename(l);
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(after(e.plan, b)).toBe("bar()\n");
    expect(e.note).toContain("may not have finished loading");
  }, 20_000);
});
