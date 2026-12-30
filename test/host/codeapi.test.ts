import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Clock } from "../../src/engine/engine.ts";
import type { Fields } from "../../src/events/json.ts";
import { hostApi } from "../../src/host/hostapi.ts";
import { message, type Checkpoints } from "../../src/host/checkpoints.ts";
import { lock } from "../../src/host/filelocks.ts";
import { LanguageServers } from "../../src/lsp/languageservers.ts";
import { settings } from "../lsp/help.ts";
import { text } from "../support/files.ts";
import { Asked, Fixture } from "../support/fixture.ts";
import { chmod, cleanUp, dir, file, mode } from "../support/help.ts";

setDefaultTimeout(60_000);

/** Spec 180: api.code through the fake language server (python3), in the real OS sandbox. */
class Kit {
  readonly asked: Asked;
  /** A kind of question that is denied. */
  deny = "";
  /** Runs while a write question is open, as the server's own process or the user changing files meanwhile. */
  onWrite: (() => unknown) | null = null;
  private constructor(readonly fx: Fixture, readonly lsp: LanguageServers, readonly checkpoints: Checkpoints, readonly extra: string, readonly walks: boolean) {
    this.asked = new Asked(async op => { if (op.kind === "write") await this.onWrite?.(); return op.kind !== this.deny; });
  }
  static async start({ args = [], entry = {}, walks = false }: { args?: string[]; entry?: Fields; walks?: boolean } = {}): Promise<Kit> {
    const fx = await Fixture.create(), script = fx.path("fake_lsp_server.py"), extra = fx.write("extra.json", "[]");
    copyFileSync(join(import.meta.dir, "../lsp/fake_lsp_server.py"), script);
    const lsp = new LanguageServers({
      settings: settings({ fake: { command: "python3", args: ["-I", script, "--extra", extra, ...args], files: ["*.fake"], settle: "200ms", wait: "10s",
        ...entry } }),
      runner: fx.runner, workspace: fx.root, home: fx.home, trusted: true, bus: fx.bus, origin: fx.origin, readable: p => fx.files.readsPlain(p),
      hidden: p => fx.files.hiddenAt(p),
    });
    const kit = new Kit(fx, lsp, fx.checkpoints(), extra, walks);
    kits.push(kit);
    return kit;
  }
  async call(method: string, request: Fields, stop = new AbortController()): Promise<{ value?: any; error?: string }> {
    const s = this.fx.services(this.asked, { checkpoints: this.checkpoints, code: this.lsp.code, ...this.walks && { search: this.fx.walk() } });
    const r = JSON.parse(await hostApi(s)(method, [JSON.stringify(request)], new Clock(), stop.signal)) as { value?: string; error?: string };
    return r.value === undefined ? { error: r.error! } : { value: JSON.parse(r.value) };
  }
  async ok(request: Fields): Promise<any> { const r = await this.call("code", request); expect(r.error).toBeUndefined(); return r.value; }
  async fails(request: Fields): Promise<string> { const r = await this.call("code", request); expect(r.value).toBeUndefined(); return r.error!; }
  rename(path: string, column = 1): Fields { return { op: "rename", path, line: 1, column, newName: "bar" }; }
  bySymbol(path: string, symbol: string, newName: string): Fields { return { op: "rename", path, symbol, newName }; }
  async action(path: string, title: string): Promise<string> {
    const list = await this.ok({ op: "actions", path, line: 1 }), a = (list.actions as { id: string; title: string }[]).find(x => x.title === title);
    if (!a) throw new Error("no action " + title);
    return a.id;
  }
  /** An extra change of every rename and of the hostile command: creates `rel`. */
  creates(rel: string): void { writeFileSync(this.extra, JSON.stringify([{ kind: "create", uri: "{root}" + rel }])); }
  /** Swaps a workspace folder for a link, as a server's process could while the user decides. */
  toLink(rel: string, to: string): void {
    if (existsSync(this.fx.path(rel))) renameSync(this.fx.path(rel), this.fx.path(rel + "-moved"));
    symlinkSync(to, this.fx.path(rel));
  }
  /** When a file is saved for undo, which is right before it is written. */
  onSaved(rel: string, f: () => void): void { this.fx.bus.subscribe(e => { if (e.type === "checkpoint.saved" && e.body["path"] === rel) f(); }); }
  write(rel: string, s: string): string { return this.fx.write(rel, s); }
  read(rel: string): string { return text(this.fx.path(rel)); }
  of(type: string): Fields[] { return this.fx.of(type); }
  /** The server opens the file and publishes its diagnostics, as after the agent's own edit. */
  async edited(rel: string): Promise<void> {
    this.lsp.beginStep("main");
    this.fx.bus.publish(this.fx.origin(), "file.changed", { path: rel, diff: "" });
    await this.lsp.afterStep(this.fx.origin(), 1);
    this.fx.events.length = 0;
  }
  /** Writes a file as the agent. */
  async agentWrites(rel: string, s: string): Promise<void> {
    const call = hostApi(this.fx.services(this.asked, { checkpoints: this.checkpoints }))("writeFile", [rel, s], new Clock(), new AbortController().signal);
    expect(JSON.parse(await call)).toHaveProperty("value");
  }
  /** /undo changes nothing and names just these files. */
  async undoNames(...rels: string[]): Promise<void> {
    const undo = await this.checkpoints.restore(0, false);
    expect([undo.done, undo.conflicts], message(undo)).toEqual([false, rels]);
  }
  get writes(): number { return this.asked.kinds.filter(k => k === "write").length; }
}
const kits: Kit[] = [];
afterEach(async () => { for (const k of kits.splice(0)) { await k.lsp.close(); k.fx.close(); } cleanUp(); });

describe("HostApiCodeTest", () => {
  /** AC-01, AC-04: a rename across files asks once with the diff, writes both, emits file.changed, and /undo restores them. */
  test("aRenameIsOneQuestionAndUndoBringsItBack", async () => {
    const k = await Kit.start();
    k.write("src/a.fake", "def foo\nfoo()\n");
    k.write("src/b.fake", "foo()\n");
    expect(await k.ok(k.rename("src/a.fake", 5))).toEqual({ op: "rename", server: "fake", title: "rename foo to bar",
      files: [{ path: "src/a.fake", edits: 2 }, { path: "src/b.fake", edits: 1 }], edits: 3 });
    expect([k.read("src/a.fake"), k.read("src/b.fake")]).toEqual(["def bar\nbar()\n", "bar()\n"]);
    const [q] = k.asked.ops;
    expect(k.asked.kinds).toEqual(["write"]);
    expect([q!.api, q!.summary]).toEqual(["code", "rename foo to bar by fake: 2 files, 3 edits (src/a.fake, src/b.fake)"]);
    // An edit of several files saves no rule for one path.
    expect(q!.detail).toEqual({ paths: ["src/a.fake", "src/b.fake"], diff: expect.stringContaining("+def bar") });
    expect(k.of("file.changed").map(e => e["path"])).toEqual(["src/a.fake", "src/b.fake"]);
    expect(k.of("code.applied")).toEqual([{ op: "rename", server: "fake", title: "rename foo to bar", files: 2, edits: 3,
      paths: ["src/a.fake", "src/b.fake"] }]);
    expect(k.of("api.call")).toEqual([{ api: "code", status: "ok", summary: q!.summary, folders: ["src"] }]);
    // The server got the new text: a second rename of the new name works and isn't stale.
    await k.ok(k.bySymbol("src/a.fake", "bar", "baz"));
    expect(k.read("src/b.fake")).toBe("baz()\n");
    const undo = await k.checkpoints.restore(0, false);
    expect(undo.done, message(undo)).toBe(true);
    expect([k.read("src/a.fake"), k.read("src/b.fake")]).toEqual(["def foo\nfoo()\n", "foo()\n"]);
  });
  /** AC-02: an edit that touches a denied file, .jharness/ or a file outside is refused whole, and nothing changes. */
  test("anEditOntoADeniedOrHiddenFileIsRefusedWhole", async () => {
    const k = await Kit.start(), at = { line: 0, character: 0 }, outside = join(k.fx.tmp, "evil.fake");
    k.write("a.fake", "foo\n");
    k.write(".env", "SECRET=1\n");
    const edits = (target: string): void => writeFileSync(k.extra, JSON.stringify([{ textDocument: { uri: "{root}" + target, version: null },
      edits: [{ range: { start: at, end: at }, newText: "x" }] }]));
    for (const target of [".env", ".git/config", ".jharness/settings.json"]) {
      if (target !== ".env") k.write(target, "{}\n");
      edits(target);
      const project = target.startsWith(".jharness"), said = await k.fails(k.rename("a.fake"));
      expect(said).toStartWith("refused the language server's edit: ");
      expect(said, target).toContain(project ? "JHarness project configuration" : "a file hidden from the agent");
      expect(said.includes(target), "a hidden file that the server chose isn't named: " + said).toBe(project);
    }
    // Spec 228: another spelling of the project's folder, which macOS takes for the same one. Where the two are one folder, the path isn't the file's own name.
    k.write(".JHARNESS/hooks/h.fake", "{}\n");
    edits(".JHARNESS/hooks/h.fake");
    expect(await k.fails(k.rename("a.fake"))).toMatch(/JHarness project configuration|goes through a link/);
    writeFileSync(k.extra, JSON.stringify([{ kind: "create", uri: "file://" + outside }]));
    expect(await k.fails(k.rename("a.fake"))).toContain("outside the workspace");
    expect([k.read("a.fake"), k.read(".env"), existsSync(outside)]).toEqual(["foo\n", "SECRET=1\n", false]);
    expect(k.writes).toBe(0);
    expect(k.of("file.changed")).toEqual([]);
    expect(k.of("code.refused").map(e => e["via"])).toEqual(Array(5).fill("edit"));
  });
  /** AC-04: a denied question writes nothing; a file that changed while the question waited is refused, nothing written. */
  test("aDeniedQuestionOrAChangeWhileAskingWritesNothing", async () => {
    const k = await Kit.start();
    k.write("a.fake", "foo\n");
    k.deny = "write";
    expect(await k.fails(k.rename("a.fake"))).toBe("permission denied: test");
    expect(k.read("a.fake")).toBe("foo\n");
    k.deny = "";
    k.write("b.fake", "foo\n");
    k.onWrite = () => k.write("b.fake", "foo changed\n");
    expect(await k.fails(k.rename("a.fake"))).toBe("b.fake changed while the edit waited; nothing was written; ask the server again");
    expect([k.read("a.fake"), k.read("b.fake")]).toEqual(["foo\n", "foo changed\n"]);
    expect(k.of("file.changed")).toEqual([]);
  });
  /** AC-01, AC-05: actions list with ids; a command asks as a build, its applyEdit asks as a write and is applied. */
  test("actionsAndACommandWithItsApplyEdit", async () => {
    const k = await Kit.start();
    k.write("q.fake", "an ERROR here\n");
    await k.edited("q.fake");
    const list = await k.ok({ op: "actions", path: "q.fake", line: 1 }), id = (title: string): string =>
      list.actions.find((a: { title: string }) => a.title === title).id;
    expect(list.diagnostics[0]).toBe("1:4: error: found ERROR …");
    expect((await k.ok({ op: "apply", id: id("Replace ERROR with FIXED") })).files[0].path).toBe("q.fake");
    expect(k.read("q.fake")).toBe("an FIXED here\n");
    // A one-file edit is decided like editFile.
    expect(k.asked.ops.find(o => o.kind === "write")!.detail).toMatchObject({ path: "q.fake" });
    // The command's id was listed before the fix: its file changed since, so it is stale.
    expect(await k.fails({ op: "apply", id: id("Fix by command") })).toContain("stale");
    k.write("q.fake", "an ERROR here\n");
    const command = await k.action("q.fake", "Fix by command");
    k.asked.ops.length = k.fx.events.length = 0;
    expect((await k.ok({ op: "apply", id: command })).command).toMatchObject({ name: "fake.fix", edits: 1 });
    expect(k.read("q.fake")).toBe("an FIXED here\n");
    expect(k.asked.kinds).toEqual(["build", "write"]);
    // A saved rule for builds can allow this one command.
    expect(k.asked.ops[0]!.detail).toMatchObject({ op: "lsp fake fake.fix", server: "fake", command: "fake.fix" });
    expect(k.asked.summaries[1]).toStartWith("apply fake's edit from its command fake.fix: 1 file");
    expect(k.of("code.command")).toMatchObject([{ outcome: "ok", applyEdits: 1 }]);
    expect(k.of("file.changed").length).toBe(1);
  });
  test("a command's second edit is made from the text that its first one left", async () => {
    const k = await Kit.start({ args: ["--two-edits"] });
    k.write("q.fake", "an ERROR here\n");
    await k.edited("q.fake");
    const id = await k.action("q.fake", "Import and fix"), { code } = k.lsp, applied = code.applied.bind(code), order: string[] = [];
    // However long the server takes to get the new text, it is answered after that.
    code.applied = async (...a) => { await Bun.sleep(300); await applied(...a); order.push("applied"); };
    k.asked.ops.length = 0;
    k.onWrite = () => order.push("asked");
    expect((await k.ok({ op: "apply", id })).command.edits).toBe(2);
    expect(order).toEqual(["asked", "applied", "asked", "applied"]);
    expect(k.read("q.fake")).toBe("import x\nan FIXED here\n");
  });
  /** An action's edit and its command are two questions, in this order; a no ends it there. */
  test("an action with an edit and a command: no to the edit asks nothing more, no to the command says what was done", async () => {
    const k = await Kit.start({ args: ["--edit-and-command"] }), apply = async (): Promise<string> =>
      (await k.call("code", { op: "apply", id: await k.action("q.fake", "Fix, then command") })).error!;
    k.write("q.fake", "an ERROR here\n");
    await k.edited("q.fake");
    k.deny = "write";
    k.asked.ops.length = 0;
    expect(await apply()).toBe("permission denied: test");
    expect(k.asked.kinds).toEqual(["read", "write"]);
    expect(k.read("q.fake")).toBe("an ERROR here\n");
    k.deny = "build";
    k.asked.ops.length = 0;
    expect(await apply()).toBe("permission denied: test (the action's edit of 1 file was applied before its command)");
    expect(k.asked.kinds).toEqual(["read", "write", "build"]);
    expect([k.read("q.fake"), k.of("code.command")]).toEqual(["an FIXED here\n", []]);
  });
  test("every file of an edit is waited for while another agent changes it, also of an edit that a command asks for", async () => {
    const k = await Kit.start();
    k.write("a.fake", "foo\n");
    k.write("q.fake", "an ERROR here\n");
    await k.edited("q.fake");
    const id = await k.action("q.fake", "Fix by command");
    for (const [held, request] of [["q.fake", { op: "apply", id }], ["a.fake", k.rename("a.fake")]] as const) {
      const letGo = await lock([k.fx.path(held)], new AbortController().signal), was = k.read(held);
      let ended = false;
      const r = k.call("code", request).then(a => { ended = true; return a; });
      await Bun.sleep(1500);
      expect([ended, k.read(held)], held).toEqual([false, was]);
      letGo();
      expect((await r).error, held).toBeUndefined();
      expect(k.read(held), held).not.toBe(was);
    }
  });
  test("a file that changes between the last check and its write keeps what it has", async () => {
    const k = await Kit.start();
    k.write("a.fake", "foo\n");
    k.onSaved("a.fake", () => k.write("a.fake", "foo, and more\n"));
    expect(await k.fails(k.rename("a.fake"))).toBe("IOException: couldn't write the edit (a.fake changed meanwhile; nothing was written); the files it touched were put back");
    expect([k.read("a.fake"), k.of("file.changed")]).toEqual(["foo, and more\n", []]);
  });
  test("a failed edit leaves a file that another agent went on with, and names it", async () => {
    const k = await Kit.start();
    for (const f of ["a.fake", "b.fake", "c.fake"]) k.write(f, "foo\n");
    // Three files are written in turn. While the third is saved, another agent finishes an edit of the first; then the third can't be written.
    k.onSaved("c.fake", () => { k.write("a.fake", k.read("a.fake") + "another agent's line\n"); k.write("c.fake", "the user's\n"); });
    expect(await k.fails(k.rename("a.fake"))).toBe("IOException: couldn't write the edit (c.fake changed meanwhile; nothing was written);"
      + " the other files it touched were put back; someone else changed these after the edit wrote them, so they were left with both changes: a.fake");
    expect(["a.fake", "b.fake", "c.fake"].map(f => k.read(f))).toEqual(["bar\nanother agent's line\n", "foo\n", "the user's\n"]);
  });
  test("Esc while the files are checked for the last time writes none", async () => {
    const k = await Kit.start(), { files } = k.fx, write = files.write.bind(files), stop = new AbortController();
    k.write("a.fake", "foo\n");
    k.onWrite = () => { files.write = p => { stop.abort(); return write(p); }; };
    expect((await k.call("code", k.rename("a.fake"), stop)).error).toBe("interrupted");
    expect([k.read("a.fake"), k.of("checkpoint.saved")]).toEqual(["foo\n", []]);
  });
  describe("a plan that a server made", () => {
    /** Applies a plan as if a server had answered with it. */
    const applied = async (k: Kit, changes: object[], more: object = {}): Promise<{ value?: any; error?: string }> => {
      const edit = { op: "apply", server: "fake", title: "t", unchanged: [], note: null, commandName: null, commandTitle: null, by: null, plan: { changes,
        edits: 1 }, ...more };
      Object.assign(k.lsp.code, { action: async () => edit, applied: async () => {} });
      return k.call("code", { op: "apply", id: "a1" });
    };
    const change = (path: string, before: string | null, after: string | null): object => ({ path, before, after, edits: 1, movedFrom: null });
    test("is refused for a file that /undo couldn't bring back, or that is too large to write", async () => {
      const k = await Kit.start(), big = "x".repeat((10 << 20) + 1), f = k.write("a.fake", big);
      expect((await applied(k, [change(f, big, "small")])).error).toContain("a.fake is larger than 10485760 bytes, so that undo couldn't bring it back");
      expect((await applied(k, [change(k.write("b.fake", "b"), "b", big)])).error).toContain("the edit makes b.fake larger than 10485760 bytes");
      expect(k.asked.ops).toEqual([]);
    });
    test("is refused for a path through a link", async () => {
      const k = await Kit.start();
      k.write("real/a.fake", "a");
      symlinkSync("real", k.fx.path("lnk"));
      expect((await applied(k, [change(k.fx.path("lnk/a.fake"), "a", "b")])).error).toContain("goes through a link; api.code edits only plain workspace paths");
      expect([k.asked.ops, k.read("real/a.fake")]).toEqual([[], "a"]);
    });
  });
  test("a server's texts are cut, and a command that is too long for a rule isn't offered", async () => {
    const long = "t".repeat(3 << 20), k = await Kit.start({ args: ["--long-title", "3000000"] });
    k.write("q.fake", "an ERROR here\n");
    await k.edited("q.fake");
    const { actions } = await k.ok({ op: "actions", path: "q.fake", line: 1 }), [first, second] = actions as { id: string; title: string; kind: string }[];
    expect([first!.title, first!.kind]).toEqual([long.slice(0, 500) + "…", long.slice(0, 500) + "…"]);
    expect(await k.fails({ op: "apply", id: second!.id })).toContain("offered a command whose name has 3000000 characters (at most 500)");
    k.fx.events.length = 0;
    await k.ok({ op: "apply", id: first!.id });
    for (const e of k.fx.events) expect(JSON.stringify(e.body).length, e.type).toBeLessThan(3000);
    expect(k.of("code.applied")[0]!["title"]).toBe(long.slice(0, 500) + "…");
  });
  /** AC-05: a command's applyEdit outside the workspace is refused and answered applied: false; a denied build runs nothing. */
  test("aHostileCommandsEditIsRefused", async () => {
    const k = await Kit.start(), outside = join(k.fx.tmp, "evil.fake");
    k.write("q.fake", "fine\n");
    writeFileSync(k.extra, JSON.stringify([{ kind: "create", uri: "file://" + outside }]));
    expect((await k.ok({ op: "apply", id: await k.action("q.fake", "Hostile command") })).command.edits).toBe(0);
    expect(existsSync(outside)).toBe(false);
    expect(k.of("code.refused")).toEqual([{ op: "applyEdit", server: "fake", via: "applyEdit", reason: expect.stringContaining("outside the workspace") }]);
    k.deny = "build";
    const again = await k.action("q.fake", "Hostile command"), before = k.of("code.command").length;
    expect(await k.fails({ op: "apply", id: again })).toBe("permission denied: test");
    expect(k.of("code.command").length).toBe(before);
  });
  /** A folder of a planned file that becomes a link while the question is open, existing or new, is refused whole when the edit is written. */
  test("aFolderSwappedForALinkWhileAskingWritesNothing", async () => {
    const k = await Kit.start(), outside = dir(k.fx.tmp, "outside");
    k.write("a.fake", "foo\n");
    // The first folder exists when the server answers; of the second the nearest that exists is the root.
    k.write("sub/keep.txt", "k\n");
    for (const [folder, f] of [["sub", "sub/x.fake"], ["new", "new/y.fake"]] as const) {
      k.creates(f);
      k.onWrite = () => k.toLink(folder, outside);
      expect(await k.fails(k.rename("a.fake")), folder).toMatch(/link|outside/);
      expect([readdirSync(outside), k.read("a.fake")], folder).toEqual([[], "foo\n"]);
    }
    expect(k.of("file.changed")).toEqual([]);
  });
  /** A folder swapped after the checks, while the files are being written, is refused by the write itself, and the file already written is put back. */
  test("aFolderSwappedWhileWritingIsRefusedAndPutBack", async () => {
    const k = await Kit.start(), outside = dir(k.fx.tmp, "outside");
    k.write("a.fake", "foo\n");
    k.write("sub/keep.txt", "k\n");
    k.creates("sub/x.fake");
    // The plan writes a.fake first.
    k.onSaved("a.fake", () => k.toLink("sub", outside));
    expect(await k.fails(k.rename("a.fake"))).toMatch(/^IOException: couldn't write the edit \(refused: [^]*\); the files it touched were put back$/);
    expect([readdirSync(outside), k.read("a.fake"), k.of("file.changed")]).toEqual([[], "foo\n", []]);
    expect(await k.checkpoints.restore(0, false)).toMatchObject({ done: true, conflicts: [] });
  });
  test("aCommandsEditThroughASwappedFolderIsRefused", async () => {
    const k = await Kit.start(), outside = dir(k.fx.tmp, "outside");
    k.write("q.fake", "fine\n");
    k.write("sub/keep.txt", "k\n");
    k.creates("sub/y.fake");
    const hostile = await k.action("q.fake", "Hostile command");
    k.onWrite = () => k.toLink("sub", outside);
    expect((await k.ok({ op: "apply", id: hostile })).command.edits).toBe(0);
    expect(readdirSync(outside)).toEqual([]);
    expect(k.writes).toBe(1);
  });
  /** A write that fails after the file was written (its checkpoint's record fails) puts that file back too, and every other file of the edit. */
  test("aWriteThatFailsPartWayPutsEveryFileBack", async () => {
    const k = await Kit.start();
    k.write("src/a.fake", "def foo\nfoo()\n");
    k.write("src/b.fake", "foo()\n");
    k.onSaved("src/b.fake", () => {
      // What b.fake holds after its write can't be recorded: its manifest is now a folder.
      const m = join(k.fx.home, ".jharness/checkpoints/s-test/1/manifest.json");
      rmSync(m);
      mkdirSync(m);
    });
    expect(await k.fails(k.rename("src/a.fake", 5))).toContain("couldn't write the edit");
    expect([k.read("src/a.fake"), k.read("src/b.fake"), k.of("file.changed")]).toEqual(["def foo\nfoo()\n", "foo()\n", []]);
  });
  /** The user's time on a command's edit question doesn't count against the server's request limit. */
  test("aSlowAnswerToACommandsEditStillApplies", async () => {
    const k = await Kit.start({ entry: { request: "1s" } });
    k.write("q.fake", "an ERROR here\n");
    await k.edited("q.fake");
    const id = await k.action("q.fake", "Fix by command");
    k.onWrite = () => Bun.sleep(1500);
    expect((await k.ok({ op: "apply", id })).command.edits).toBe(1);
    expect(k.read("q.fake")).toBe("an FIXED here\n");
    expect(k.of("code.command")).toMatchObject([{ outcome: "ok" }]);
  });
  /**
   * A rename that renames its file is one question with the rename in `moves`; the old name goes, the new one comes, a created file too, and /undo brings back
   * both.
   */
  test("aFileRenameAndACreateAreAppliedAndUndone", async () => {
    const k = await Kit.start({ args: ["--rename-files"] }), w = k.write("Widget.fake", "def Widget\n");
    chmod(w, 0o700);
    k.creates("made.fake");
    const r = await k.ok(k.bySymbol("Widget.fake", "Widget", "Gadget"));
    expect([existsSync(w), k.read("Gadget.fake"), k.read("made.fake"), mode(k.fx.path("Gadget.fake"))]).toEqual([false, "def Gadget\n", "", "700"]);
    expect(r.files).toContainEqual({ path: "Gadget.fake", edits: 1, movedFrom: "Widget.fake" });
    expect(r.files).toContainEqual({ path: "made.fake", edits: 0, created: true });
    const q = k.asked.ops.find(o => o.kind === "write")!;
    expect(q.detail).toMatchObject({ moves: [{ from: "Widget.fake", to: "Gadget.fake" }],
      diff: expect.stringContaining("renamed Widget.fake to Gadget.fake") });
    expect(k.of("file.changed").find(e => e["deleted"])).toEqual({ path: "Widget.fake", diff: "", deleted: true, movedTo: "Gadget.fake" });
    expect(k.of("file.changed").filter(e => !e["deleted"]).map(e => [e["path"], e["movedFrom"], e["edited"]]).sort())
      .toEqual([["Gadget.fake", "Widget.fake", true], ["made.fake", undefined, undefined]]);
    const undo = await k.checkpoints.restore(0, false);
    expect(undo.done, message(undo)).toBe(true);
    expect([k.read("Widget.fake"), mode(w), existsSync(k.fx.path("Gadget.fake")), existsSync(k.fx.path("made.fake"))]).toEqual(["def Widget\n", "700", false,
      false]);
  });
  /** Spec 260: what an event says of a move is so: not when the server makes the old name anew, or moves the file back. */
  test("anEventSaysMovedOnlyOfAFileThatMoved", async () => {
    const widget = "{root}Widget.fake", made = [{ kind: "create", uri: widget }, { textDocument: { uri: widget, version: null },
      edits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: "def Widget\n" }] }];
    for (const extra of [made, [{ kind: "rename", oldUri: "{root}Gadget.fake", newUri: widget }]]) {
      const k = await Kit.start({ args: ["--rename-files"] });
      k.write("Widget.fake", "def Widget\n");
      k.fx.write("extra.json", JSON.stringify(extra));
      await k.ok(k.bySymbol("Widget.fake", "Widget", "Gadget"));
      expect(k.of("file.changed").length).toBeGreaterThan(0);
      for (const e of k.of("file.changed")) expect(e).not.toContainAnyKeys(["movedFrom", "movedTo", "edited"]);
    }
  });
  test("anEventSaysEditedOnlyOfATextThatChanged", async () => {
    const k = await Kit.start({ args: ["--rename-files"] });
    k.write("Widget.fake", "def Widget\n");
    k.write("other.fake", "fine\n");
    k.fx.write("extra.json", JSON.stringify([{ kind: "rename", oldUri: "{root}other.fake", newUri: "{root}new.fake" }]));
    await k.ok(k.bySymbol("Widget.fake", "Widget", "Gadget"));
    expect(k.of("file.changed").filter(e => !e["deleted"]).map(e => [e["path"], e["movedFrom"], e["edited"]]).sort())
      .toEqual([["Gadget.fake", "Widget.fake", true], ["new.fake", "other.fake", undefined]]);
  });
  /** AC-01, AC-06: organize imports with nothing to change asks nothing; a few more bad requests fail before the gate. */
  test("nothingToChangeAndMoreBadRequests", async () => {
    const k = await Kit.start();
    k.write("s.fake", "import a\n\nuse()\n");
    expect((await k.ok({ op: "organizeImports", path: "s.fake" })).message).toBe("nothing to change");
    expect(k.writes).toBe(0);
    expect(await k.fails({ op: "rename", path: "s.fake", symbol: "a", line: 1, newName: "b" })).toContain("not both");
    expect(await k.fails({ op: "apply" })).toContain("needs the id");
    expect(await k.fails({ op: "organizeImports" })).toContain("needs a path");
    expect(await k.fails({ op: "actions", path: "s.fake" })).toContain("needs line");
  });
  /** Someone else creates a file that the edit was to create, after the checks and before the write: it survives the rollback and /undo. */
  test("aFileCreatedMeanwhileByAnotherSurvives", async () => {
    const k = await Kit.start();
    k.write("a.fake", "foo\n");
    k.creates("made.fake");
    k.onSaved("made.fake", () => k.write("made.fake", "theirs\n"));
    expect(await k.fails(k.rename("a.fake"))).toContain("appeared while the edit waited");
    expect([k.read("made.fake"), k.read("a.fake")]).toEqual(["theirs\n", "foo\n"]);
    const undo = await k.checkpoints.restore(0, false);
    expect(undo.done, message(undo)).toBe(true);
    expect(k.read("made.fake")).toBe("theirs\n");
    expect(undo.restored).not.toContain("made.fake");
  });
  /** AC-06: bad requests and a file no server checks fail before the gate, naming the cause. */
  test("badRequestsFail", async () => {
    const k = await Kit.start(), rename = { op: "rename", path: "a.txt", line: 1, column: 1, newName: "y" };
    k.write("a.txt", "x\n");
    for (const [r, says] of [[{ op: "format" }, "needs op"], [{ ...rename, x: 1 }, 'does not take "x"'], [{ ...rename, line: 0 }, "from 1"],
      [rename, "no language server checks a.txt"],
      [{ ...rename, path: "../x.fake" }, "outside"], [{ op: "organizeImports", path: ".env" }, "deny list"],
        [{ op: "apply", id: "a99" }, "no code action a99"]] as const)
      expect(await k.fails(r)).toContain(says);
    expect(k.asked.ops).toEqual([]);
    expect(await k.fx.fails("api.code({op: 'organizeImports', path: 'a.txt'})")).toContain("isn't available here");
  });
  /** Spec 225, AC-02: a rename that leaves the old name in another file says so; a file on the deny list isn't named, and its text doesn't reach the server. */
  test("aRenameThatMissesFilesSaysWhich", async () => {
    const k = await Kit.start({ entry: { rootMarkers: ["fake.root"] } });
    k.write("p/fake.root", "");
    k.write("p/a.fake", "def foo\n");
    k.write("q/b.fake", "foo()\n");
    k.write("secrets.pem/c.fake", "foo\n");
    const r = await k.ok(k.bySymbol("p/a.fake", "foo", "bar"));
    expect(r.files.length).toBe(1);
    expect(r.note).toContain("the word foo is in: q/b.fake. Check");
    expect(k.of("code.applied")).toMatchObject([{ unchanged: 1 }]);
    k.write("q/b.fake", "nothing\n");
    expect((await k.ok(k.bySymbol("p/a.fake", "bar", "baz"))).note).toBeUndefined();
  });
  test("aDeniedFileTheServerNamesIsntSentToIt", async () => {
    const k = await Kit.start({ args: ["--log", "received.log"] });
    k.write("a.fake", "def foo\n");
    k.write("b.fake", "foo()\n");
    k.write("secrets.pem/c.fake", "foo CANARY\n");
    writeFileSync(k.extra, JSON.stringify([{ textDocument: { uri: "{root}secrets.pem/c.fake", version: null }, edits: [] }]));
    await k.call("code", k.bySymbol("a.fake", "foo", "bar"));
    const got = k.read("received.log");
    expect(got).toContain("b.fake");
    expect(got).not.toContain("CANARY");
  });
  /** The files that still hold the old name are named when the server's edit changes nothing at all. */
  test("anEmptyRenameSaysWhereTheNameStillIs", async () => {
    const k = await Kit.start({ args: ["--empty-rename"] });
    k.write("a.fake", "def foo\n");
    k.write("q/b.fake", "foo()\n");
    expect(await k.ok(k.bySymbol("a.fake", "foo", "bar"))).toMatchObject({ files: [], edits: 0, message: "nothing to change",
      note: expect.stringContaining("the word foo is in: q/b.fake. Check") });
    expect(k.of("code.applied")).toMatchObject([{ files: 0, unchanged: 1 }]);
  });
  /** Without rg nothing leaves out ignored folders, and installed packages must not take the project's places, however many matches they have. */
  test("installedPackagesDontCrowdOutTheProjectsFiles", async () => {
    for (const lines of [1, 200]) {
      // Never loaded: it renames only in the files it has open.
      const k = await Kit.start({ args: ["--loads", "600"], entry: { request: "2s", wait: "1s", rootMarkers: ["fake.root"] }, walks: true });
      k.write("p/fake.root", "");
      for (let i = 0; i < 60; i++) k.write(`p/node_modules/m/${i}.fake`, "foo\n".repeat(lines));
      k.write("p/build/out.fake", "foo\n");
      k.write("p/src/a.fake", "def foo\n");
      k.write("p/src/b.fake", "foo()\n");
      k.write("q/z.fake", "foo\n");
      const { note } = await k.ok(k.bySymbol("p/src/a.fake", "foo", "bar"));
      expect(k.read("p/src/b.fake")).toBe("bar()\n");
      expect(note).toContain("the word foo is in: q/z.fake, p/node_modules/m/");
      expect(note.includes("too many"), note).toBe(lines > 1);
    }
  });
  /** Without rg too, a rename says when files of the server's weren't searched for the old name. */
  test("aRenameSaysWhichFilesWerentSearched", async () => {
    const k = await Kit.start({ entry: { rootMarkers: ["fake.root"] }, walks: true }), big = "foo()\n" + "x".repeat(10 << 20),
      closed = dir(k.fx.root, "q/closed");
    k.write("p/fake.root", "");
    k.write("p/a.fake", "def foo\n");
    writeFileSync(k.fx.path("q/latin.fake"), Buffer.from("foo() \u00e9\n", "latin1"));
    k.write("q/big.fake", big);
    k.write("q/big.csv", big);
    file(join(closed, "c.fake"), "foo()\n");
    chmod(closed, 0);
    let note: string;
    try { ({ note } = await k.ok(k.bySymbol("p/a.fake", "foo", "bar"))); }
    finally { chmod(closed, 0o700); }
    expect(note).toContain("the word foo is in: q/latin.fake. Check");
    expect(note).toContain("the list may be incomplete: q/closed, q/big.fake.");
    const found = (await k.call("grep", { pattern: "foo", glob: "*.fake" })).value;
    // api.grep's result keeps its shape.
    expect([found.matches.length, Object.keys(found)]).toEqual([2, ["matches", "truncated"]]);
  });
  /** Names in either Unicode form and in capitals are read, sent and renamed as any other. */
  test("aRenameReachesFilesWithAnyName", async () => {
    for (const walks of [true, false]) {
      const k = await Kit.start({ walks }), others = ["composed-\u00e9.fake", "decomposed-e\u0301.fake", "Folder-e\u0301/UPPER.fake"];
      k.write("a.fake", "def foo\n");
      for (const f of others) k.write(f, "foo()\n");
      const r = await k.ok(k.bySymbol("a.fake", "foo", "bar"));
      for (const f of others) expect(k.read(f), f).toBe("bar()\n");
      expect(r.note).toBeUndefined();
    }
  });
  /** Spec 231: what the user added to a file before a rename moved it is named under the new name, and stays. */
  test("aRenamedFileTheUserChangedBeforeIsNamedByUndo", async () => {
    const k = await Kit.start({ args: ["--rename-files"] });
    await k.agentWrites("Widget.fake", "def Widget\n");
    const w = k.write("Widget.fake", "def Widget\nmine\n");
    await k.ok(k.bySymbol("Widget.fake", "Widget", "Gadget"));
    await k.undoNames("Gadget.fake");
    expect([k.read("Gadget.fake"), existsSync(w)]).toEqual(["def Gadget\nmine\n", false]);
  });
  /**
   * Spec 231: a rename that fails after its file moved. Put back, only the old name holds the user's text and is named. When it can't be put back, both have it
   * here, as the old name goes last (planorder.ts); in the original only the new one.
   */
  test("aFailedRenameNamesTheFileThatHoldsTheUsersText", async () => {
    for (const stuck of [false, true]) {
      const k = await Kit.start({ args: ["--rename-files"] }), src = k.fx.path("src"), outside = dir(k.fx.tmp, "outside");
      await k.agentWrites("src/Widget.fake", "def Widget\n");
      k.write("src/Widget.fake", "def Widget\nmine\n");
      k.write("sub/keep.txt", "k\n");
      k.creates("sub/x.fake");
      k.onSaved("sub/x.fake", () => { k.toLink("sub", outside); if (stuck) chmod(src, 0o555); });
      let error: string;
      try { error = await k.fails(k.bySymbol("src/Widget.fake", "Widget", "Gadget")); }
      finally { chmod(src, 0o755); }
      expect(error).toContain(stuck ? "couldn't be put back" : "were put back");
      await k.undoNames("src/Widget.fake", ...stuck ? ["src/Gadget.fake"] : []);
      expect(k.read("src/Widget.fake")).toBe("def Widget\nmine\n");
      expect(existsSync(k.fx.path("src/Gadget.fake"))).toBe(stuck);
    }
  });
  /** Spec 231: a rename put back under the old name while the new file can't be removed: both hold the user's text. */
  test("aRenameHalfPutBackLeavesTheTextInBothFiles", async () => {
    const k = await Kit.start(), out = k.fx.path("out"), outside = dir(k.fx.tmp, "outside");
    await k.agentWrites("w.fake", "def Widget\n");
    const w = k.write("w.fake", "def Widget\nmine\n");
    k.write("out/keep.txt", "k\n");
    k.write("sub/keep.txt", "k\n");
    writeFileSync(k.extra, JSON.stringify([{ kind: "rename", oldUri: "{root}w.fake", newUri: "{root}out/w.fake" }, { kind: "create", uri: "{root}sub/x.fake" }]));
    k.onSaved("sub/x.fake", () => { k.toLink("sub", outside); chmod(out, 0o555); });
    let error: string;
    try { error = await k.fails(k.bySymbol("w.fake", "Widget", "Gadget")); }
    finally { chmod(out, 0o755); }
    expect(error).toContain("these couldn't be put back: out/w.fake");
    expect(k.read("w.fake")).toBe("def Widget\nmine\n");
    rmSync(w);
    await k.undoNames("out/w.fake");
    expect(k.read("out/w.fake")).toBe("def Gadget\nmine\n");
  });
});
