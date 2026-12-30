import { longestWait } from "../support/holds.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FileError } from "../../src/events/safefs.ts";
import { Clock } from "../../src/engine/engine.ts";
import { Call } from "../../src/host/api/call.ts";
import { NotPlain } from "../../src/host/plainfiles.ts";
import { atOnce, inSlices } from "../../src/events/slices.ts";
import { find, instant } from "../../src/host/api/files.ts";
import type { Checkpoints } from "../../src/host/checkpoints.ts";
import type { Operation } from "../../src/security/operation.ts";
import { ProjectRules } from "../../src/security/projectrules.ts";
import { PermissionEngine, type Answer, type Mode } from "../../src/security/permissions.ts";
import { isThere, text } from "../support/files.ts";
import { Fixture } from "../support/fixture.ts";
import { chmod, cleanUp, dir, file, Gen } from "../support/help.ts";

let fx: Fixture, cp: Checkpoints, asked: Operation[];
beforeEach(async () => { fx = await Fixture.create(); cp = fx.checkpoints(); asked = []; });
afterEach(() => { fx.close(); cleanUp(); });
/** The api with the session's own permissions: this mode, and this answer to each question. */
const api = (mode: Mode = "ask", answer: Answer = "once") => fx.services(
  new PermissionEngine(mode, ProjectRules.load(fx.home, fx.root), async op => { asked.push(op); return { answer }; }, fx.bus, fx.origin), { checkpoints: cp });
const there = (p: string): boolean => isThere(fx.path(p));

/** Spec 079: api.stat, api.moveFile, and one request object for each file method. */
describe("FileCallsTest", () => {
  /** AC-09: stat says whether a path exists, its type, size and time; a missing path is a result, a denied one an error. */
  test("stat", async () => {
    fx.write("a.txt", "abc");
    fx.write(".env", "SECRET=1");
    expect(await fx.ok("['a.txt', 'src', 'nope.txt'].map(p => { const x = JSON.parse(api.stat(p)); return p + ' ' + x.exists + ' ' + x.type + ' ' + x.bytes; }).join('\\n')", api()))
      .toBe("a.txt true file 3\nsrc true folder undefined\nnope.txt false null undefined");
    expect(await fx.ok("JSON.parse(api.stat({path: 'a.txt'})).modified", api())).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3}){0,3}(\d{3}){0,2}Z$/);
    expect(await fx.fails("api.stat('.env')", api())).toContain("deny list");
    expect(asked).toEqual([]);
  });
  /** AC-09: a move is a write of both paths; the target must not exist; /undo brings both back; events say so. */
  test("moveFile", async () => {
    fx.write("a.txt", "hello\n");
    fx.write("c.txt", "see\n");
    expect(await fx.ok("api.moveFile('a.txt', 'docs/b.txt')", api())).toBe('{"from":"a.txt","to":"docs/b.txt","bytes":6}');
    expect([text(fx.path("docs/b.txt")), there("a.txt")]).toEqual(["hello\n", false]);
    expect(asked[0]).toMatchObject({ kind: "write", summary: "move a.txt to docs/b.txt (6 bytes)", detail: { path: "docs/b.txt", from: "a.txt", bytes: 6 } });
    const bad = [["docs/b.txt", "c.txt"], ["docs", "d"], ["nope.txt", "x.txt"], ["c.txt", "c.txt"], ["c.txt", ".jharness/x.txt"], ["c.txt", "../out.txt"]];
    expect((await fx.each(bad.map(([f, t]) => `api.moveFile('${f}', '${t}')`), api())).map(r => r.error)).toEqual([
      "c.txt already exists; delete it first or pick another name", "docs is a folder; moveFile moves one file", "no such file: nope.txt",
        "from and to are the same file",
      ".jharness/x.txt is JHarness project configuration, which the agent can't change", "../out.txt is outside the workspace"]);
    await fx.ok("api.moveFile({from: 'c.txt', to: 'e.txt'})", api());
    expect(there("e.txt")).toBe(true);
    expect(asked.length).toBe(2);
    expect((await cp.restore(0, false)).done).toBe(true);
    expect(["a.txt", "c.txt", "docs/b.txt", "e.txt"].map(there)).toEqual([true, true, false, false]);
    expect(fx.of("file.changed").slice(0, 2)).toEqual([{ path: "docs/b.txt", diff: expect.stringContaining("+hello"), movedFrom: "a.txt" },
      { path: "a.txt", diff: "", deleted: true, movedTo: "docs/b.txt" }]);
  });
  /** AC-09: accept-edits allows a move; an "always" for a move saves no rule, so the next move still asks. */
  test("movesAndSavedRules", async () => {
    fx.write("a.txt", "a");
    await fx.ok("api.moveFile('a.txt', 'b.txt')", api("accept-edits"));
    expect(asked).toEqual([]);
    const s = api("ask", "always");
    await fx.ok("api.moveFile('b.txt', 'c.txt'); api.moveFile('c.txt', 'b.txt')", s);
    expect(asked.length).toBe(2);
    expect(there("b.txt")).toBe(true);
  });
  /** AC-10: each file method takes one request object too; a field it doesn't know is an error. */
  test("requestObjects", async () => {
    const s = api("accept-edits");
    expect(await fx.ok(`api.writeFile({path: 'a.txt', content: 'one\\ntwo\\n'}); api.editFile({path: 'a.txt', oldText: 'two', newText: 'TWO'});
      [api.readFile({path: 'a.txt', fromLine: 2, lines: 1}), JSON.parse(api.readBytes({path: 'a.txt', encoding: 'hex', length: 2})).content].join(
        ' ')`, s)).toBe("TWO\n 6f6e");
    expect(await fx.ok("api.deleteFile({path: 'a.txt'}); JSON.parse(api.stat({path: 'a.txt'})).exists", s)).toBe("false");
    expect(await fx.fails("api.writeFile({path: 'b.txt', content: 'x', mode: 'append'})", s)).toContain('unknown field "mode"; expected path, content');
    expect(there("b.txt")).toBe(false);
  });
  /** Spec 090: options after a request object are merged, never dropped; other request objects take nothing more. */
  test("nothingAfterARequestObjectIsDropped", async () => {
    const s = api("accept-edits");
    expect(await fx.ok(`api.writeFile('a.txt', 'one\\ntwo\\n');
      [JSON.parse(api.readBytes({path: 'a.txt'}, {encoding: 'hex', length: 2})).content,
        api.readFile({path: 'a.txt'}, {fromLine: 2, lines: 1})].join(' ')`, s)).toBe("6f6e two\n");
    const bad = await fx.each(["api.readBytes({path: 'a.txt', length: 1}, {length: 2})", "api.readBytes({path: 'a.txt'}, {path: 'b.txt'})",
      "api.readFile({path: 'a.txt'}, 'fromLine')",
      "api.writeFile({path: 'a.txt', content: 'x'}, 'y')", "api.editFile({path: 'a.txt', oldText: 'one', newText: 'ONE'}, 'two')",
        "api.moveFile({from: 'a.txt', to: 'c.txt'}, 'd.txt')"], s);
    for (const [i, says] of ['readBytes: "length" is given twice', 'readBytes: "path" is given twice',
      "readFile: the second argument must be an options object",
      "writeFile takes its request object alone", "editFile takes its request object alone",
        "moveFile takes its request object alone"].entries()) expect(bad[i]!.error).toContain(says);
    expect([text(fx.path("a.txt")), there("c.txt")]).toEqual(["one\ntwo\n", false]);
  });
});

/** Spec 056: api.deleteFile and api.deleteFolder. */
describe("DeleteTest", () => {
  beforeEach(() => {
    fx.write("a.txt", "alpha\n");
    dir(fx.root, "build/classes/empty");
    fx.write("build/out.txt", "one\n");
    fx.write("build/classes/App.class", "two\n");
  });
  /** AC-01, AC-02, AC-04: both deletes, their results and events, the diff, and undo. */
  test("deletesAreSavedAndUndone", async () => {
    expect(await fx.ok("[api.deleteFile('a.txt'), api.deleteFolder('build')].join()",
      api("auto"))).toBe('{"path":"a.txt","bytes":6},{"path":"build","files":2,"bytes":8}');
    // A folder always asks, but in auto mode.
    expect([there("a.txt"), there("build")]).toEqual([false, false]);
    expect(fx.of("file.changed")).toEqual([{ path: "a.txt", diff: expect.stringContaining("-alpha"), deleted: true }]);
    expect(fx.of("folder.deleted")).toEqual([{ path: "build", files: 2, bytes: 8 }]);
    expect(fx.of("checkpoint.saved").length).toBe(3);
    expect((await cp.restore(0, false)).done).toBe(true);
    expect(["a.txt", "build/out.txt", "build/classes/App.class"].map(p => text(fx.path(p)))).toEqual(["alpha\n", "one\n", "two\n"]);
    expect(there("build/classes/empty")).toBe(false);
  });
  /** AC-03: refused before any question. */
  test("refusals", async () => {
    fx.write(".env", "SECRET=1\n");
    dir(fx.root, ".jharness");
    fx.write("conf/.env", "SECRET=2\n");
    dir(fx.root, "linked");
    symlinkSync(fx.tmp, fx.path("linked/out"));
    symlinkSync(fx.tmp, join(dir(fx.root, "links"), "a.key"));
    for (let i = 0; i <= 1000; i++) fx.write("many/f" + i, "");
    file(fx.path("big/blob.bin"), "");
    writeFileSync(fx.path("big/blob.bin"), Buffer.alloc((10 << 20) + 1));
    fx.write("sub/.git/HEAD", "ref\n");
    Bun.spawnSync(["mkfifo", join(dir(fx.root, "pipes"), "p")]);
    const says: [string, string][] = [["deleteFolder('.')", "the workspace itself"], ["deleteFolder('')", "path is empty"],
      [`deleteFolder('${fx.tmp}')`, "outside the workspace"],
      ["deleteFile('../x')", "outside the workspace"], ["deleteFolder('.git')", "deny list"], ["deleteFile('.git/config')", "deny list"],
        ["deleteFolder('.jharness')", "project configuration"],
      ["deleteFile('.env')", "deny list"], ["deleteFolder('conf')", "conf holds something hidden from the agent, which is off limits; the folder can't be deleted"],
        ["deleteFolder('links')", "links holds something hidden from the agent, which is off limits; the folder can't be deleted"],
      ["deleteFolder('linked')", "linked holds the link linked/out; delete it with api.deleteFile first"],
        ["deleteFolder('many')", "many has more than 1000 files; delete smaller folders"],
      ["deleteFolder('big')", "big/blob.bin is 10485761 bytes; a folder can be deleted only if"],
        ["deleteFile('big/blob.bin')", "deleteFile deletes up to 10485760"],
      ["deleteFolder('sub')", "sub holds sub/.git, which is off limits"], ["deleteFolder('sub/.git')", "deny list"],
        ["deleteFile('build')", "build is a folder; use api.deleteFolder"],
      ["deleteFolder('a.txt')", "a.txt is not a folder; use api.deleteFile"], ["deleteFile('nope.txt')", "no such file: nope.txt"],
        ["deleteFolder('nope')", "no such folder: nope"],
      ["deleteFolder('pipes')", "pipes holds pipes/p, which is not a file or folder"]];
    for (const [i, r] of (await fx.each(says.map(([c]) => "api." + c), api())).entries()) expect(r.error, r.js).toContain(says[i]![1]);
    expect(asked).toEqual([]);
    for (const p of [".env", ".git/config", ".jharness", "conf/.env", "linked/out", "many/f0", "big/blob.bin", "sub/.git/HEAD", "build/out.txt",
      "a.txt"]) expect(there(p), p).toBe(true);
    expect(isThere(fx.home)).toBe(true);
  });
  /** AC-01, AC-02: deleteFile follows the write rules; deleteFolder asks even in accept-edits; "always" saves a delete rule. */
  test("approvals", async () => {
    await fx.ok("api.deleteFile('a.txt'); api.deleteFolder('build/classes'); api.writeFile('build/classes/B.class', 'b'); api.deleteFolder('build/classes')",
      api("accept-edits", "always"));
    expect(asked.map(o => [o.kind, o.summary])).toEqual([["delete", "delete folder build/classes/ and its 1 file (4 bytes): build/classes/App.class"]]);
    const rules = readFileSync(ProjectRules.fileFor(fx.home, fx.root), "utf8");
    expect(rules).toContain('"kind":"delete"');
    expect(rules).toContain('"path":"build/classes"');
    // Plan mode refuses both; auto asks neither.
    fx.write("x.txt", "x");
    dir(fx.root, "d");
    const both = ["api.deleteFile('x.txt')", "api.deleteFolder('d')"];
    for (const r of await fx.each(both, api("plan"))) expect(r.error).toContain("plan mode is read-only");
    expect([there("x.txt"), there("d")]).toEqual([true, true]);
    await fx.each(both, api("auto"));
    expect(asked.length).toBe(1);
    expect([there("x.txt"), there("d")]).toEqual([false, false]);
  });
});

/** Spec 163: the file system failing under the agent. Its code gets an error that names the file, and nothing is half changed. */
describe("FileChaosTest", () => {
  test("aReadOnlyWorkspaceRefusesTheWriteWithTheReason", async () => {
    chmod(fx.root, 0o555);
    try { expect(await fx.fails("api.writeFile('new.txt', 'x')", fx.services())).toBe("Error: AccessDeniedException: new.txt"); }
    finally { chmod(fx.root, 0o700); }
    expect(there("new.txt")).toBe(false);
    await fx.ok("api.writeFile('new.txt', 'x')", api());
    expect(text(fx.path("new.txt"))).toBe("x");
    expect(fx.of("file.changed").length).toBe(1);
  });
  test("aReadOnlyFileKeepsItsContent", async () => {
    chmod(fx.write("ro.txt", "old"), 0o444);
    expect(await fx.fails("api.writeFile('ro.txt', 'new')", api())).toBe(`Error: AccessDeniedException: ${fx.path("ro.txt")}: the file isn't writable`);
    expect(text(fx.path("ro.txt"))).toBe("old");
  });
  test("filesDeletedBetweenTurnsGiveErrorsThatNameThem", async () => {
    fx.write("a.txt", "one");
    await fx.ok("api.readFile('a.txt')", api());
    rmSync(fx.path("a.txt"));
    rmSync(fx.path("src"), { recursive: true });
    const r = await fx.each(["api.readFile('a.txt')", "api.editFile('a.txt', 'one', 'two')", "api.listFiles({path: 'src'})", "api.deleteFile('a.txt')"], api());
    expect(r.map(x => x.error)).toEqual(["no such file: a.txt", "no such file: a.txt", "src is not a folder", "no such file: a.txt"]);
  });
  test("aCheckpointThatCannotBeSavedRefusesTheWrite", async () => {
    fx.write("a.txt", "old");
    // The turn's checkpoint folder is taken by a file: nothing can be saved there.
    file(join(fx.home, ".jharness/checkpoints/s-test/1"), "in the way");
    expect(await fx.fails("api.writeFile('a.txt', 'new')", api())).toBe("Error: UncheckedIOException: cannot save checkpoint for a.txt");
    expect(text(fx.path("a.txt"))).toBe("old");
    expect(fx.of("file.changed")).toEqual([]);
  });
});

describe("texts and times", () => {
  test("a text is found in time that agent code can't make long", async () => {
    const naive = (t: string, p: string): { first: number; count: number } =>
      { let count = 0; for (let i = t.indexOf(p); i >= 0; i = t.indexOf(p, i + 1)) count++; return { first: t.indexOf(p), count }; };
    const g = new Gen(7), some = (n: number): string => Array.from({ length: n }, () => "ab"[g.below(2)]).join("");
    for (let i = 0; i < 300; i++) {
      const part = some(1 + g.below(12)), t = some(g.below(60)) + part.repeat(g.below(3)) + some(g.below(20)), pad = "ab".repeat(1 << 19);
      expect(atOnce(find(t, part))).toEqual(naive(t, part));
      if (i % 30 === 0) expect(atOnce(find(pad + t, part))).toEqual(naive(pad + t, part));
    }
    // The same characters in another order at the end: what a search that starts anew at each place reads millions of times.
    const n = 3 << 20;
    const { longest, took } = await longestWait(async () => expect(await inSlices(find("b".repeat(2 * n), "b".repeat(n) + "ac"))).toEqual({ first: -1, count: 0 }));
    expect(took).toBeLessThan(5000);
    expect(longest).toBeLessThan(200);
  }, 20_000);
  test("a time has as many digits as Java's Instant shows", () => {
    for (const [ns, want] of [[0n, "1970-01-01T00:00:00Z"], [1_500_000_000n, "1970-01-01T00:00:01.500Z"], [1_000_001_000n, "1970-01-01T00:00:01.000001Z"],
      [1_000_000_010n, "1970-01-01T00:00:01.000000010Z"], [-1n, "1969-12-31T23:59:59.999999999Z"],
        [100_000_000n, "1970-01-01T00:00:00.100Z"]] as const) expect(instant(ns)).toBe(want);
  });
});

// Spec 220: the agent may not have named the file that an error of the system's is about.
test("an error's path is left out when it is a hidden file's", () => {
  const c = new Call(api(), "stat", new Clock(), new AbortController().signal), at = (p: string): string => fx.path(p);
  const system = (code: string, path: string, dest?: string): Error => Object.assign(new Error("x"), { code, path, dest });
  const HIDDEN = "a file hidden from the agent";
  for (const [e, says] of [
    [system("EACCES", at("a b/.env")), "AccessDeniedException: " + HIDDEN], [system("ENOENT", "x/k.key"), "no such file: " + HIDDEN],
    [system("EACCES", at("a.txt")), "AccessDeniedException: " + at("a.txt")], [new FileError("EACCES", at("a b/.env")), "AccessDeniedException: " + HIDDEN],
    [new FileError("EIO", at("my k.key") + ": Input/output error"), `FileSystemException: ${HIDDEN}: Input/output error`],
    [new NotPlain(at("c d.key") + "'s new text was swapped"), `NotPlain: ${HIDDEN}'s new text was swapped`],
    [new NotPlain(at("c d.txt") + " is gone"), `NotPlain: ${at("c d.txt")} is gone`],
    [new Error("cannot list " + at(".git/x"), { cause: system("EACCES", at(".git/x")) }), "UncheckedIOException: cannot list " + HIDDEN],
  ] as const) expect(c.said(e)).toBe(says);
});

// Bun writes half a surrogate pair as U+FFFD, so the file touched would be another than the one the agent, the policy and the question named.
test("half a surrogate pair is no path, and a question mark in a file", async () => {
  fx.write("a.txt", "hello\n");
  // What a name with a half in it would lead to, were it written as Bun writes it.
  fx.write("q\ufffd", "decoy\n");
  const bad = "'q\\ud800'", calls = [`readFile(${bad})`, `readFile({path: ${bad}})`, `readBytes(${bad})`, `writeFile(${bad}, 'x')`, `writeFile({path: 'q\\ud800/x', content: 'x'})`,
    `editFile(${bad}, 'decoy', 'x')`, `moveFile(${bad}, 'n.txt')`, `moveFile('a.txt', ${bad})`, `deleteFile(${bad})`, `deleteFolder(${bad})`, `stat(${bad})`,
    `listFiles({path: ${bad}})`, `grep({pattern: 'decoy', path: ${bad}})`, `git({op: 'add', paths: [${bad}]})`];
  for (const r of await fx.each(calls.map(c => "api." + c), api()))
    expect(r).toEqual({ js: r.js, error: "invalid path q\ud800" + (r.js.includes("/x") ? "/x" : "") });
  expect([text(fx.path("q\ufffd")), there("n.txt"), text(fx.path("a.txt"))]).toEqual(["decoy\n", false, "hello\n"]);
  expect(await fx.ok("api.writeFile('t.txt', 'a\\ud800b\\udc00\\ufffd\\ud83d\\ude00')", api())).toBe('{"path":"t.txt","bytes":11}');
  expect(text(fx.path("t.txt"))).toBe("a?b?\ufffd\u{1f600}");
  await fx.ok("api.editFile('a.txt', 'hello', 'x\\udc00')", api());
  expect(text(fx.path("a.txt"))).toBe("x?\n");
  // The text on the disk has no half to find, nor a U+FFFD that wasn't asked for.
  fx.write("u.txt", "a\ufffd\n");
  expect(await fx.fails("api.editFile('u.txt', 'a\\ud800', 'x')", api())).toBe("Error: oldText was not found in u.txt");
  // Counted as it is written, and named as it was given.
  expect(await fx.ok("api.writeFile('big.txt', '\\ud800'.repeat(4 << 20))", api())).toBe('{"path":"big.txt","bytes":4194304}');
  // An answer names what was given.
  expect((await fx.each([`api.help(${bad})`], api()))[0]!.error).toStartWith('api.help knows no "q\ud800"');
});

// The question names the first ones, so who compares it with the original's sees the same.
test("a folder's files are named from the disk's last to its first, as the original does", async () => {
  for (const n of ["b.txt", "a.txt", "c/d.txt", "c/e.txt"]) fx.write("some/" + n, "x");
  const on = (d: string): string[] => readdirSync(fx.path(d), { withFileTypes: true }).reverse().flatMap(e => e.isDirectory() ? on(`${d}/${e.name}`) : [`${d}/${e.name}`]);
  const expected = on("some");
  await fx.fails("api.deleteFolder('some')", api("ask", "deny"));
  expect(asked.map(o => o.summary)).toEqual([`delete folder some/ and its 4 files (4 bytes): ${expected.join(", ")}`]);
});
// A Mac's disk takes no such name.
test.skipIf(process.platform === "darwin")("a folder with a name that isn't valid Unicode is refused with that reason, and a hidden name isn't told", async () => {
  const raw = (rel: string): Buffer => Buffer.from(fx.path(rel).replaceAll("?", "\xff"), "latin1"), odd = ": a name that isn't valid text here; refused";
  for (const d of ["d1", "d1/in", "d1/in/b?", "d2", "d3", "o?"]) mkdirSync(raw(d));
  for (const f of ["d2/f?.txt", "d3/k?.pem"]) writeFileSync(raw(f), "x");
  const says = async (f: string): Promise<string | undefined> => (await fx.each([`api.deleteFolder('${f}')`], api("auto")))[0]!.error;
  expect(await says("d1")).toBe("FileSystemException: b\ufffd" + odd);
  expect(await says("d2")).toBe("FileSystemException: f\ufffd.txt" + odd);
  expect(await says("d3")).toBe("d3 holds something hidden from the agent, which is off limits; the folder can't be deleted");
  expect(await says("o\ufffd"), "the folder itself, by the name that api.listFiles gives it").toBe("FileSystemException: o\ufffd" + odd);
  expect(await says("d1/in/b\ufffd")).toBe("FileSystemException: b\ufffd" + odd);
  expect(await says("p\ufffd")).toBe("no such folder: p\ufffd");
  expect(readdirSync(fx.root, { encoding: "buffer" }).filter(n => /^[do]/.test(n.toString()))).toHaveLength(4);
  fx.write("e/b\ufffd/x");
  expect(await fx.ok("api.deleteFolder('e')", api("auto")), "a name that has the mark itself").toContain('"files":1');
});
