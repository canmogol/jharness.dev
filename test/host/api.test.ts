import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import shim from "../../src/engine/worker/shim.txt" with { type: "text" };
import { declaration } from "../../src/host/apidocs.ts";
import { METHODS } from "../../src/host/hostapi.ts";
import * as Reads from "../../src/host/reads.ts";
import { defaultGate } from "../../src/security/permissions.ts";
import { text } from "../support/files.ts";
import { Asked, Fixture } from "../support/fixture.ts";
import { sh } from "../support/git.ts";
import { cleanUp, dir, exists, file } from "../support/help.ts";

let fx: Fixture;
beforeEach(async () => { fx = await Fixture.create(); });
afterEach(() => { fx.close(); cleanUp(); });
const parsed = async (js: string, ...more: [Asked?]): Promise<any> => JSON.parse(await fx.ok(js, ...more));

describe("ApiContractTest", () => {
  const arity = (all: Iterable<RegExpMatchArray>): Record<string, number> =>
    Object.fromEntries([...all].map(m => [m[1]!, m[2]!.trim() === "" ? 0 : m[2]!.split(",").length]));
  test("declarationShimAndHostAgree", () => {
    const host = Object.fromEntries([...METHODS].map(([name, f]) => [name, f.length - 1]));
    expect(METHODS.size).toBe(44);
    expect(arity(declaration.slice(declaration.indexOf("declare const api")).matchAll(/^\s+(\w+)\(([^)]*)\):/gm))).toEqual(host);
    const inShim = arity((shim as string).matchAll(/^\s+(\w+): \(([^)]*)\) =>/gm));
    // Spec 054: only a stub that explains the removal is left of api.waitAgent.
    expect(inShim["waitAgent"]).toBe(0);
    delete inShim["waitAgent"];
    expect(shim).toContain("api.waitAgent was removed: end your turn instead");
    expect(inShim).toEqual(host);
  });
});

describe("ApiTest", () => {
  test("allEightMethods", async () => {
    const context = await parsed("api.readContext()");
    expect(context).toMatchObject({ workspace: fx.root, git: { branch: "main", dirty: true } });
    expect(context.files).toContain("src/");
    expect(await fx.ok("api.readFile('src/App.java')")).toContain("return 41");
    expect(await fx.ok("api.writeFile('notes/n.txt', 'hello')")).toBe('{"path":"notes/n.txt","bytes":5}');
    expect(text(fx.path("notes/n.txt"))).toBe("hello");
    expect(await fx.ok("api.editFile('src/App.java', 'return 41', 'return 42')")).toBe('{"path":"src/App.java","replacements":1}');
    expect(text(fx.path("src/App.java"))).toContain("return 42");
    expect((await parsed("api.listFiles({glob: '*.java'})")).files).toEqual(["src/App.java"]);
    expect((await parsed("api.grep(JSON.stringify({pattern: 'TODO', path: 'src'}))")).matches[0].line).toBe(2);
    expect((await parsed("api.git({op: 'status'})")).exitCode).toBe(0);
    await fx.ok("api.git({op: 'add', paths: ['src/App.java']})");
    expect((await parsed("api.git({op: 'commit', message: 'Fix answer'})")).exitCode).toBe(0);
    expect((await parsed("api.git({op: 'log', oneline: true})")).output).toContain("Fix answer");
    const id = await fx.ok("api.emit({type: 'agent.note', text: 'done'})");
    expect(fx.events.find(e => e.id === id)).toMatchObject({ source: "guest", type: "agent.note" });
  }, 20_000);
  test("everyCallEmitsPermissionAndCallEvents", async () => {
    await fx.ok("api.readFile('src/App.java')", defaultGate);
    expect(fx.of("permission.decided")).toEqual([{ api: "readFile", kind: "read", allowed: true, reason: "read-only", summary: "read src/App.java" }]);
    expect(fx.of("api.call")).toEqual([{ api: "readFile", status: "ok", summary: "read src/App.java", folders: ["src"] }]);
    // In the original's order, as the log shows them.
    expect(Object.keys(fx.of("permission.decided")[0]!)).toEqual(["api", "kind", "allowed", "reason", "summary"]);
    expect(Object.keys(fx.of("api.call")[0]!)).toEqual(["api", "status", "summary", "folders"]);
  });
  test("defaultGateDeniesStateChangesWithAClearError", async () => {
    const r = await fx.run("const x = 1;\napi.writeFile('a.txt', 'x');\n", defaultGate);
    expect([r.status, r.line]).toEqual(["error", 2]);
    expect(r.error).toContain("needs approval");
    expect(exists(fx.path("a.txt"))).toBe(false);
    for (const js of ["api.editFile('src/App.java', '41', '42')", "api.git({op: 'commit', message: 'x'})"]) expect(await fx.fails(js,
      defaultGate)).toContain("needs approval");
    await fx.ok("api.git({op: 'diff'})", defaultGate);
    expect(fx.of("api.call").some(e => e["status"] === "denied")).toBe(true);
    expect(await fx.ok("try { api.writeFile('a', 'b'); 'no' } catch (e) { e.message.split(',')[0] }",
      defaultGate)).toBe("permission denied: writeFile needs approval");
  });
  test("pathsOutsideTheWorkspaceAreRejected", async () => {
    file(join(fx.tmp, "secret.txt"), "s");
    symlinkSync(fx.tmp, fx.path("link"));
    for (const r of await fx.each(["api.readFile('../secret.txt')", `api.readFile('${fx.tmp}/secret.txt')`, "api.readFile('link/secret.txt')",
      "api.writeFile('../x.txt', 'x')",
      "api.writeFile('link/x.txt', 'x')", "api.listFiles({path: '..'})", "api.grep({pattern: 's', path: 'link'})",
        "api.git({op: 'add', paths: ['../secret.txt']})"]))
      expect(r.error, r.js).toContain("outside the workspace");
    expect(exists(join(fx.tmp, "x.txt"))).toBe(false);
  });
  test("argumentErrors", async () => {
    expect(await fx.fails("api.editFile('src/App.java', 'nope', 'x')")).toContain("not found");
    await fx.ok("api.writeFile('d.txt', 'a a')");
    expect(await fx.fails("api.editFile('d.txt', 'a', 'b')")).toContain("occurs 2 times");
    expect(await fx.fails("api.grep({})")).toContain("pattern");
    expect(await fx.fails("api.git({op: 'push'})")).toContain('no remote named "origin"');
    // Spec 114: switch is a git write; a pull request is refused before anyone is asked when it can't be sent.
    expect(await fx.fails("api.git({op: 'switch', branch: 'b1', create: true})", defaultGate)).toContain("needs approval");
    await fx.ok("api.git({op: 'switch', branch: 'b1', create: true})");
    expect((await parsed("api.git({op: 'status'})")).output).toContain(" b1");
    const asked = fx.of("permission.decided").length;
    // Spec 134: the remote is read first, to find the token for its repository.
    expect(await fx.fails("api.git({op: 'pr', title: 'T', base: 'main'})", defaultGate)).toMatch(/network access|GitHub token|no remote named/);
    expect(fx.of("permission.decided").length).toBe(asked);
    expect(await fx.fails("api.git({op: 'pr', base: 'main'})")).toContain("title");
    // Spec 114: project configuration may be staged and unstaged, never changed; secrets can't be staged.
    fx.write(".jharness/network.rules", "default ask\n");
    await fx.ok("api.git({op: 'add', paths: ['.jharness']})");
    expect((await parsed("api.git({op: 'status'})")).output).toContain("A  .jharness/network.rules");
    await fx.ok("api.git({op: 'restore', staged: true, paths: ['.jharness']})");
    expect(await fx.fails("api.git({op: 'restore', paths: ['.jharness']})")).toContain("project configuration");
    expect(await fx.fails("api.writeFile('.jharness/network.rules', 'default allow')")).toContain("project configuration");
    fx.write(".env", "K=1\n");
    await fx.fails("api.git({op: 'add', paths: ['.env']})");
    expect(await fx.fails("api.emit({type: 'api.call'})")).toContain("agent.*");
    expect(await fx.fails("api.readFile('src')")).toContain("folder");
    expect(await fx.fails("api.listFiles('not json')")).toContain("JSON");
  }, 30_000);
  /** Spec 017 AC-07: kinds, the prompt names the remote URL, and bad remotes fail before the gate. */
  test("gitNetworkOpsAskWithTheUrl", async () => {
    const no = new Asked();
    sh(fx.root, "remote", "add", "origin", "https://example.com/a/b.git");
    // The question names the branch that is sent, so there must be one.
    sh(fx.root, "add", "src");
    sh(fx.root, "commit", "-q", "-m", "first");
    for (const js of ["{op: 'push', ref: 'main'}", "{op: 'clone', url: 'https://example.com/a/lib.git'}",
      "{op: 'fetch'}"]) expect(await fx.fails(`api.git(${js})`, no)).toContain("denied");
    expect(no.summaries).toEqual(["git push origin main → https://example.com/a/b.git", "git clone https://example.com/a/lib.git into lib",
      "git fetch origin → https://example.com/a/b.git"]);
    expect(no.kinds).toEqual(["git-write", "git-write", "git-read"]);
    no.ops.length = 0;
    sh(fx.root, "remote", "set-url", "origin", "git@github.com:a/b.git");
    expect(await fx.fails("api.git({op: 'pull'})", no)).toContain("https:// remotes only");
    expect(await fx.fails("api.git({op: 'clone', url: 'https://example.com/x.git', dir: '../x'})", no)).toContain("outside");
    expect(no.ops).toEqual([]);
  }, 20_000);
  /** Spec 136: switch with update asks as a git write naming the fast-forward; one it can't do fails before asking. */
  test("switchWithUpdateAsksWithTheFastForward", async () => {
    const git = (...a: string[]): string => sh(fx.root, ...a), no = new Asked();
    git("add", "src");
    git("commit", "-q", "-m", "first");
    const first = git("rev-parse", "HEAD");
    fx.write("src/B.java", "class B {}\n");
    git("add", "src");
    git("commit", "-q", "-m", "second");
    git("remote", "add", "origin", "https://example.com/a/b.git");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("config", "branch.main.remote", "origin");
    git("config", "branch.main.merge", "refs/heads/main");
    git("switch", "-q", "-c", "side");
    git("update-ref", "refs/heads/main", first);
    expect(await fx.fails("api.git({op: 'switch', branch: 'main', update: true})", no)).toContain("denied");
    expect([no.summaries[0], no.kinds[0]]).toEqual(["git switch main (fast-forward to origin/main: 1 commit)", "git-write"]);
    expect(git("rev-parse", "main")).toBe(first);
    no.ops.length = 0;
    expect(await fx.fails("api.git({op: 'switch', branch: 'side', update: true})", no)).toContain("no upstream");
    expect(no.ops).toEqual([]);
    await fx.ok("api.git({op: 'switch', branch: 'main', update: true})");
    expect(git("rev-parse", "main")).toBe(git("rev-parse", "origin/main"));
    expect(git("rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  }, 20_000);
  test("readFileRejectsBinaryAndLargeFiles", async () => {
    writeFileSync(fx.path("b.bin"), Buffer.from([0xff, 0xfe, 0]));
    expect(await fx.fails("api.readFile('b.bin')", defaultGate)).toContain("UTF-8");
    writeFileSync(fx.path("big.txt"), Buffer.alloc(Reads.MAX + 1));
    expect(await fx.fails("api.readFile('big.txt')", defaultGate)).toContain("bytes");
  });

  // Spec 232: a clone's folder is checked as the agent wrote it, as a file's path is, not only where its links lead.
  test("aCloneIsRefusedWhereAWriteIs", async () => {
    for (const d of ["deep", "sub"]) {
      dir(fx.root, d, "conf");
      symlinkSync("conf", fx.path(d + "/.jharness"));
    }
    const clone = (d: string): string => `api.git({op: 'clone', url: 'https://example.invalid/a.git', dir: '${d}'})`;
    for (const d of ["./deep/.jharness/a/b", "sub/.jharness/new", "sub/../deep/.jharness/new"])
      for (const js of [`api.writeFile('${d}', 'x')`, clone(d)]) expect(await fx.fails(js), js).toContain("project configuration");
    expect(await fx.fails(clone("sub/new"))).not.toContain("project configuration");
  });
});

describe("ApiDocsTest", () => {
  test("agentCodeCallsIt", async () => {
    const all = new Asked(() => true), v = await fx.ok("api.help('saveCommand') + '\\n---\\n' + api.help({name: 'CommandRef'})", all);
    expect(v).toContain("interface CommandRequest");
    expect(v).toContain("interface CommandRef");
    expect(all.kinds).toEqual(["read", "read"]);
    expect(await fx.ok("try { api.help({name: 'x', extra: 1}) } catch (e) { e.message }")).toContain("extra");
  });
});

/** Spec 061: readFile by lines or bytes, and readBytes for binary files and other charsets. */
describe("ReadsApiTest", () => {
  const put = (name: string, b: Uint8Array | string): void => writeFileSync(fx.path(name), b);
  /** AC-01, AC-02: a 12 MB file is refused whole and read in parts by lines; past the end is empty. */
  test("aLargeFileIsReadByLines", async () => {
    const line = (i: number): string => `line ${i} ${"x".repeat(60)}\n`, lines: string[] = [];
    for (let i = 1, size = 0; size < 12 << 20; i++) size += lines[lines.push(line(i)) - 1]!.length;
    put("big.log", lines.join(""));
    expect(await fx.fails("api.readFile('big.log')")).toContain("read it in parts with {fromLine, lines} or {offset, length}");
    expect(await fx.ok("api.readFile('big.log', {fromLine: 3, lines: 2})")).toBe(line(3) + line(4));
    const first = await fx.ok("api.readFile('big.log', {fromLine: 1})");
    expect(first.length <= 1 << 20 && first.length > (1 << 20) - 100 && first.endsWith("\n")).toBe(true);
    expect(await fx.ok("api.readFile('big.log', {fromLine: 100000000, lines: 5})")).toBe("");
    put("one.txt", "y".repeat((1 << 20) + 10));
    expect(await fx.fails("api.readFile('one.txt', {fromLine: 1})")).toContain("line 1 is longer than");
  });
  /** AC-02: a byte range is cut to whole UTF-8 characters at both ends. */
  test("byteRangesAreCutToWholeCharacters", async () => {
    put("u.txt", "aé€😀b"); // 1 + 2 + 3 + 4 + 1 bytes
    expect(await fx.ok("api.readFile('u.txt', {offset: 0, length: 11})")).toBe("aé€😀b");
    expect(await fx.ok("api.readFile('u.txt', {offset: 0, length: 4})")).toBe("aé");
    expect(await fx.ok("api.readFile('u.txt', {offset: 2, length: 9})")).toBe("€😀b");
    put("bad.txt", Buffer.from([0x6f, 0x6b, 0xff, 0x78]));
    expect(await fx.fails("api.readFile('bad.txt')")).toContain("not UTF-8 text; api.readBytes reads it");
    expect(await fx.fails("api.readFile('bad.txt', {fromLine: 1})")).toContain("not UTF-8");
  });
  /** AC-03: readBytes returns any file's bytes as base64 or hex, in parts, with where to go on. */
  test("binaryFilesAsBase64OrHex", async () => {
    const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    put("b.bin", all);
    const r = await parsed("api.readBytes('b.bin')");
    expect(r).toMatchObject({ size: 256, length: 256, eof: true, encoding: "base64" });
    expect(Buffer.from(r.content, "base64").equals(all)).toBe(true);
    expect(await parsed("api.readBytes('b.bin', {offset: 254, length: 10, encoding: 'hex'})")).toMatchObject({ content: "feff", nextOffset: 256, length: 2 });
    expect(await parsed("api.readBytes('b.bin', {offset: 999})")).toMatchObject({ length: 0, eof: true });
    put("3mb.bin", Buffer.alloc(3 << 20));
    expect(await parsed("api.readBytes('3mb.bin', {offset: 1048576})")).toMatchObject({ length: 1 << 20, nextOffset: 2 << 20, eof: false });
  });
  /** AC-03: a charset decodes strictly; a character cut at the end of the range waits for the next call. */
  test("charsets", async () => {
    put("latin1.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    expect((await parsed("api.readBytes('latin1.txt', {encoding: 'ISO-8859-1'})")).content).toBe("café");
    put("cp.txt", Buffer.from([0x80, 0x35]));
    expect(await parsed("api.readBytes('cp.txt', {encoding: 'windows-1252'})")).toMatchObject({ content: "€5", encoding: "windows-1252" });
    put("u16.txt", Buffer.from("héllo", "utf16le"));
    expect(await parsed("api.readBytes('u16.txt', {encoding: 'UTF-16LE', length: 5})")).toMatchObject({ content: "hé", length: 4, nextOffset: 4 });
    put("bad.txt", Buffer.from([0x6f, 0xff, 0x6b]));
    expect(await fx.fails("api.readBytes('bad.txt', {encoding: 'UTF-8'})")).toContain("aren't valid UTF-8 near byte 1");
    expect(await fx.fails("api.readBytes('bad.txt', {encoding: 'klingon'})")).toContain("unknown charset");
  });
  /** AC-04: the usual file rules, and bad options. */
  test("rulesAndBadOptions", async () => {
    put(".env", "SECRET=1\n");
    put("a.txt", "a\n");
    const says: [string, string][] = [["api.readBytes('.env')", "deny list"], ["api.readFile('.env', {fromLine: 1})", "deny list"],
      [`api.readBytes('${fx.tmp}/outside.bin')`, "outside the workspace"], ["api.readBytes('src')", "is a folder"],
        ["api.readFile('a.txt', {fromLine: 1, offset: 0})", "not both"],
      ["api.readFile('a.txt', {encoding: 'hex'})", "doesn't take \"encoding\""],
        ["api.readBytes('a.txt', {length: 2000000})", '"length" must be a whole number from 1 to 1048576'],
      ["api.readFile('a.txt', {fromLine: 0})", '"fromLine" must be a whole number from 1'], ["api.readBytes('a.txt', {offset: -1})", '"offset"']];
    for (const [i, r] of (await fx.each(says.map(([js]) => js))).entries()) expect(r.error, r.js).toContain(says[i]![1]);
    expect(await fx.ok("api.readFile('a.txt')")).toBe("a\n");
  });
});
