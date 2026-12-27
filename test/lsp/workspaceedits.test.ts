// A server's WorkspaceEdit becomes a plan of each file's text before and after, or is refused whole: outside the workspace, through a link,
// a delete, a folder, an overwrite, a stale version or text, bad ranges, limits.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, linkSync, lstatSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Edits } from "../../src/config/languageserversettings.ts";
import { parseExact } from "../../src/events/json.ts";
import { watchOpens } from "../../src/events/safefs.ts";
import { path, uri } from "../../src/lsp/documents.ts";
import type { Sent } from "../../src/lsp/lspserver.ts";
import { bytes, fileOf, isCreated, plan as planning, read, Refused, type Plan } from "../../src/lsp/workspaceedits.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { mkfifo } from "../support/files.ts";
import { cleanUp, dir, file, MAC, temp } from "../support/help.ts";
import { fair, longestWait } from "../support/holds.ts";
import { swapper } from "../support/swapper.ts";
import { settings } from "./help.ts";

const DEFAULTS = settings({}).get("go")!.edits, KB = 1024;
let tmp: string, ws: string, limits: Edits, deadline: number;
const open = new Map<string, Sent>();
beforeEach(() => {
  tmp = temp();
  ws = dir(tmp, "ws");
  file(join(ws, "a.txt"), "one two\nthree two\n");
  file(join(ws, "b.txt"), "two\n");
  open.clear();
  limits = DEFAULTS;
  deadline = Infinity;
});
afterEach(() => { watchOpens(null); cleanUp(); });

const plan = (json: string, sent: (f: string) => Sent | null = f => open.get(f) ?? null, mayBeOld?: (f: string) => boolean): Promise<Plan> =>
  planning(parseExact(json.replaceAll("{ws}", uri(ws).slice(0, -1))),
    { workspace: ws, sent, limits, deadline: Math.min(deadline, performance.now() + 60_000), ...mayBeOld && { mayBeOld } });
async function why(call: Promise<unknown>): Promise<string> {
  try { await call; }
  catch (e) { expect(e).toBeInstanceOf(Refused); return (e as Error).message; }
  throw new Error("it wasn't refused");
}
const refused = async (json: string, says: string): Promise<void> => expect(await why(plan(json)), json.slice(0, 200)).toContain(says);
const edit = (l1: number, c1: number, l2: number, c2: number, text: string): string =>
  `{"range": {"start": {"line": ${l1}, "character": ${c1}}, "end": {"line": ${l2}, "character": ${c2}}}, "newText": "${text}"}`;
const changes = (f: string, ...edits: string[]): string => `{"changes": {"{ws}/${f}": [${edits.join()}]}}`;
const documents = (...c: string[]): string => `{"documentChanges": [${c.join()}]}`;
const on = (f: string, version: number | null, ...edits: string[]): string =>
  `{"textDocument": {"uri": "{ws}/${f}", "version": ${version}}, "edits": [${edits.join()}]}`;
const after = async (json: string): Promise<string | null> => (await plan(json)).changes[0]!.after;
const ONE = edit(0, 0, 0, 3, "ONE");

describe("WorkspaceEditsTest", () => {
  test("changesAndDocumentChangesBecomeAPlan", async () => {
    expect(await plan(`{"changes": {"{ws}/a.txt": [${edit(0, 4, 0, 7, "2")}, ${edit(1, 6, 1, 9, "2")}], "{ws}/b.txt": [${edit(0, 0, 0, 3, "2")}]}}`)).toEqual({ edits: 3, changes: [
      { path: join(ws, "a.txt"), before: "one two\nthree two\n", after: "one 2\nthree 2\n", edits: 2, movedFrom: null },
        { path: join(ws, "b.txt"), before: "two\n", after: "2\n", edits: 1, movedFrom: null }] });
    expect(readFileSync(join(ws, "a.txt"), "utf8"), "planning writes nothing").toBe("one two\nthree two\n");
    for (const same of ["null", "{}", changes("a.txt", edit(0, 0, 0, 3, "one"))]) expect((await plan(same)).changes).toEqual([]);
  });

  test("createAndRenameAreFileOperations", async () => {
    const [c, gone, moved, ...rest] = (await plan(documents('{"kind": "create", "uri": "{ws}/new/c.txt"}', on("new/c.txt", null, edit(0, 0, 0, 0, "hi")),
      '{"kind": "rename", "oldUri": "{ws}/b.txt", "newUri": "{ws}/d.txt"}', on("d.txt", null, edit(0, 0, 0, 3, "four"))))).changes;
    expect(rest).toEqual([]);
    expect(isCreated(c!)).toBeTrue();
    expect(c).toMatchObject({ before: null, after: "hi" });
    expect(gone).toMatchObject({ path: join(ws, "b.txt"), after: null });
    expect(moved).toMatchObject({ movedFrom: join(ws, "b.txt"), after: "four\n" });
    expect(isCreated(moved!)).toBeFalse();
    expect((await plan(documents('{"kind": "create", "uri": "{ws}/a.txt", "options": {"ignoreIfExists": true}}'))).changes,
      "an existing target is skipped with ignoreIfExists").toEqual([]);
  });

  // Every path must be a file in the workspace, not through a link; one bad path refuses the whole edit.
  test("pathsOutsideTheWorkspaceOrThroughLinksAreRefused", async () => {
    const outside = file(join(tmp, "outside.txt"), "x\n"), y = edit(0, 0, 0, 1, "y");
    await refused(documents(on("a.txt", null, ONE), `{"textDocument": {"uri": "${uri(outside)}", "version": null}, "edits": [${y}]}`), "outside the workspace");
    await refused(changes("../outside.txt", y), "outside the workspace");
    await refused(`{"changes": {"untitled:x": [${y}]}}`, "isn't a file: URI");
    await refused(`{"changes": {"{ws}": [${y}]}}`, "outside the workspace");
    symlinkSync(tmp, join(ws, "out"));
    await refused(changes("out/outside.txt", y), "goes through a link");
    symlinkSync(join(ws, "a.txt"), join(ws, "link.txt"));
    await refused(changes("link.txt", y), "is a link");
    await refused(documents('{"kind": "create", "uri": "{ws}/out/new.txt"}'), "goes through a link");
    expect(readFileSync(outside, "utf8")).toBe("x\n");
  });

  test("deletesFoldersAndOverwritesAreRefused", async () => {
    dir(ws, "dir");
    const rename = (from: string, to: string, more = ""): string => documents(`{"kind": "rename", "oldUri": "{ws}/${from}", "newUri": "{ws}/${to}"${more}}`),
      over = ', "options": {"overwrite": true}';
    await refused(documents('{"kind": "delete", "uri": "{ws}/a.txt"}'), "doesn't let a server delete");
    await refused(rename("dir", "dir2"), "a folder");
    await refused(documents(`{"kind": "create", "uri": "{ws}/a.txt"${over}}`), "never overwrites");
    await refused(documents('{"kind": "create", "uri": "{ws}/a.txt"}'), "already exists");
    await refused(rename("a.txt", "b.txt", over), "never overwrites");
    await refused(rename("a.txt", "b.txt"), "already exists");
    await refused(rename("none.txt", "n2.txt"), "doesn't exist");
    await refused(documents('{"kind": "chmod", "uri": "{ws}/a.txt"}'), "doesn't apply");
    await refused(changes("dir", edit(0, 0, 0, 0, "x")), "a folder");
    await refused(changes("none.txt", edit(0, 0, 0, 0, "x")), "doesn't exist");
  });

  // An edit for another version or text than the server has from the host is stale.
  test("staleVersionsAndTextAreRefused", async () => {
    const a = join(ws, "a.txt");
    open.set(a, { version: 3, text: readFileSync(a, "utf8") });
    expect(await after(documents(on("a.txt", 3, ONE)))).toBe("ONE two\nthree two\n");
    await refused(documents(on("a.txt", 2, ONE)), "version 2 of");
    await refused(documents(on("b.txt", 1, ONE)), "doesn't have open");
    // The file changed on disk after the server got it: versioned or not, stale.
    writeFileSync(a, "changed\n");
    await refused(documents(on("a.txt", 3, ONE)), "stale");
    await refused(changes("a.txt", ONE), "stale");
  });

  test("rangesMustBeInsideTheTextAndNotOverlap", async () => {
    await refused(changes("a.txt", edit(9, 0, 9, 1, "x")), "past the file's 3 lines");
    await refused(changes("a.txt", edit(0, 0, 0, 5, "x"), edit(0, 3, 0, 7, "y")), "overlapping");
    await refused(changes("a.txt", edit(0, 5, 0, 1, "x")), "ends before");
    await refused(changes("a.txt", '{"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}}}'), "without newText");
    await refused(changes("a.txt", edit(-1, 0, 0, 0, "x")), "bad position");
    expect(await after(changes("a.txt", edit(0, 99, 0, 99, "!")))).toBe("one two!\nthree two\n");
    // Two inserts at one place keep their order; the end of the text is line count, character 0.
    expect(await after(changes("a.txt", edit(0, 0, 0, 0, "a"), edit(0, 0, 0, 0, "b"), edit(2, 0, 2, 0, "z")))).toBe("abone two\nthree two\nz");
    file(join(ws, "crlf.txt"), "a\r\nbc\r\n");
    expect(await after(changes("crlf.txt", edit(1, 1, 1, 2, "X")))).toBe("a\r\nbX\r\n");
    // UTF-16 columns: the emoji is two code units.
    file(join(ws, "u.txt"), "😀x\n");
    expect(await after(changes("u.txt", edit(0, 2, 0, 3, "y")))).toBe("😀y\n");
    writeFileSync(join(ws, "latin.txt"), Buffer.from([0xe9, 10]));
    await refused(changes("latin.txt", edit(0, 0, 0, 0, "x")), "isn't UTF-8");
  });

  test("limitsCapAnEdit", async () => {
    limits = { maxFiles: 2, maxEdits: 5000, maxBytes: 64 * KB, request: 5000 };
    await refused(documents(...[0, 1, 2].map(i => `{"kind": "create", "uri": "{ws}/n${i}.txt"}`)),
      "touches 3 files; at most 2 (languageServers.NAME.editFiles)");
    await refused(changes("a.txt", edit(0, 0, 0, 0, "x".repeat(70 * KB))), "editBytes");
    file(join(ws, "huge.txt"), "y".repeat(65 * KB));
    await refused(changes("huge.txt", edit(0, 0, 0, 0, "x")), "larger than");
  });

  // The number of changes is capped, not only the files, so many changes of one file are refused before any work; many rewrites of a large
  // file are refused by the text they would go through; and planning stops at its deadline.
  test("manyChangesOfOneFileAreCapped", async () => {
    limits = { maxFiles: 50, maxEdits: 100, maxBytes: 64 * KB, request: 5000 };
    const x = edit(0, 0, 0, 0, "x"), times = (n: number, f: string): string => documents(...Array.from({ length: n }, () => on(f, null, x)));
    await refused(times(101, "a.txt"), "more than 100 changes (languageServers.NAME.editCount)");
    await refused(changes("a.txt", ...Array.from({ length: 101 }, () => x)), "editCount");
    expect((await plan(times(50, "a.txt"))).edits).toBe(50);
    // A 60 KB file changed 9 times goes through over 8 times editBytes (64 KB) of text.
    limits = { ...limits, maxEdits: 5000 };
    file(join(ws, "big.txt"), "z".repeat(60 * KB));
    await refused(times(9, "big.txt"), "rewrites its files too often");
    expect((await plan(times(8, "big.txt"))).edits).toBe(8);
    deadline = performance.now() - 1;
    await refused(times(1, "a.txt"), "took longer than languageServers.NAME.request");
    const esc = new AbortController();
    esc.abort();
    expect(await Cancel.by(esc.signal, () => why(plan(times(1, "a.txt"))))).toBe("planning the edit was interrupted");
  });

  test("aFifoIsRefusedWithoutBlockingAndReadOnlyFilesAreRead", async () => {
    expect(await why(read(ws, mkfifo(join(ws, "pipe.txt")), KB))).toContain("not a plain file");
    const ro = file(join(ws, "ro.txt"), "x\n");
    chmodSync(ro, 0o444);
    expect(await read(ws, ro, KB)).toBe("x\n");
  });

  // A server's file: URI with a byte that isn't valid text (%E9) names its own file; planning never reads the decoy that its decoded text
  // names instead.
  test("aUriWithABadByteIsNeverReadAsAnotherFile", async () => {
    file(join(ws, "\ufffd.txt"), "decoy\n");
    expect(path(uri(ws) + "%E9.txt")).toBeNull();
    await refused(changes("%E9.txt", edit(0, 0, 0, 0, "x")), "isn't a file: URI");
  });

  test("aFolderSwappedForALinkIsNotReadThrough", async () => {
    file(join(tmp, "outside/secret.txt"), "outside\n");
    const inside = file(join(ws, "sub/secret.txt"), "inside\n");
    expect(await read(ws, inside, KB)).toBe("inside\n");
    rmSync(join(ws, "sub"), { recursive: true });
    symlinkSync(join(tmp, "outside"), join(ws, "sub"));
    expect(await why(read(ws, inside, KB))).toBe(join(ws, "sub") + " isn't a plain folder (a link?); api.code edits only plain files");
    expect(await read(ws, join(ws, "none/x.txt"), KB)).toBeNull();
  });

  // A FIFO swapped in after the plain-file check, right before the read's own open through the folders, is refused at once (not after a
  // wait), and the next read works.
  test("aFifoSwappedInRightBeforeTheOpenIsRefusedInTime", async () => {
    const f = file(join(ws, "sub/a.txt"), "x\n"), fifo = mkfifo(join(tmp, "pipe")), t0 = performance.now();
    let opens = 0;
    // The first open is the folder's.
    watchOpens(() => { if (++opens === 2) renameSync(fifo, f); });
    expect(await why(read(ws, f, KB))).toBe(f + " isn't a plain file (a FIFO now); api.code edits only files");
    expect(performance.now() - t0).toBeLessThan(3000);
    watchOpens(null);
    rmSync(f);
    writeFileSync(f, "y\n");
    expect(await read(ws, f, KB)).toBe("y\n");
  });
  test("a file replaced right before the open isn't read as the one that was checked", async () => {
    const f = join(ws, "a.txt");
    watchOpens(() => { writeFileSync(join(tmp, "other"), "other\n"); renameSync(join(tmp, "other"), f); });
    expect(await why(read(ws, f, KB))).toBe(f + " changed while it was read");
  });

  // A file swapped between a plain file and a FIFO by renames as fast as it goes, while it is read: every read ends at once (with the text
  // or refused), until one meets the FIFO at its open.
  test("readsRacedWithAFifoNeverHang", async () => {
    const stage = dir(tmp, "stage"), f = join(ws, "f");
    file(join(stage, "plain"), "hello\n");
    mkfifo(join(stage, "fifo"));
    linkSync(join(stage, "plain"), f);
    dir(ws, "d");
    await using _ = await swapper("fifos", stage, ws);
    for (let n = 0, met = false, end = performance.now() + 20_000; !met && n < 20_000 && performance.now() < end; n++) {
      const t0 = performance.now();
      try { expect(await read(ws, f, KB)).toBe("hello\n"); }
      catch (e) { if (!(e instanceof Refused)) throw e; met = e.message.includes("a FIFO now"); }
      expect(performance.now() - t0, `read ${n}`).toBeLessThan(2000);
    }
  }, 30_000);

  test("a file that grows while it is read isn't taken for its start", () => {
    const f = file(join(ws, "log.txt"), "x".repeat(600 * KB)), reading = bytes(ws, f, 1 << 20);
    expect(reading.next().done).toBeFalse();
    appendFileSync(f, "more");
    expect(() => { while (!reading.next().done); }).toThrow(f + " changed while it was read");
  });

  test("an edit that names too many files, or lists too many changes, is refused before they are read", async () => {
    limits = { maxFiles: 1, maxEdits: 100, maxBytes: 64 * KB, request: 5000 };
    for (let i = 0; i < 5; i++) file(join(ws, `n${i}.txt`));
    const named = (n: number): string => documents(...Array.from({ length: n }, (_, i) => on(`n${i}.txt`, null)));
    expect((await plan(named(4))).changes).toEqual([]);
    await refused(named(5), "names more than 1 files (languageServers.NAME.editFiles)");
    // Each of them would be refused for its own reason.
    await refused(documents(...Array.from({ length: 101 }, () => '{"kind": "delete", "uri": "{ws}/a.txt"}')), "more than 100 changes");
  });

  // gopls's version 0 for a file that isn't open counts as LSP's null, unless the text may be older.
  test("versionZeroOfAFileThatIsntOpenIsTheTextOnDisk", async () => {
    const zero = documents(on("b.txt", 0, edit(0, 0, 0, 3, "2"))), known = (f: string): Sent | null => open.get(f) ?? null;
    expect((await plan(zero, known, () => false)).changes[0]!.after).toBe("2\n");
    expect(await why(plan(zero, known, () => true))).toContain("may be for an older text");
    // Open in the server, 0 is a version the host never gave: stale as before.
    open.set(join(ws, "b.txt"), { version: 1, text: "two\n" });
    expect(await why(plan(zero, known, () => false))).toMatch(/version 0 of .* has version 1/);
    // A file the same edit creates has no older text.
    expect((await plan(documents('{"kind": "create", "uri": "{ws}/n.txt"}', on("n.txt", 0, edit(0, 0, 0, 0, "hi"))), known,
      () => true)).changes[0]!.after).toBe("hi");
  });

  // A file that is open in the server when its older texts are looked for and closed right after hasn't been looked at: version 0 isn't
  // taken as the text on disk for it.
  test("versionZeroOfAFileClosedMeanwhileIsRefused", async () => {
    let asked = 0;
    expect(await why(plan(documents(on("b.txt", 0, edit(0, 0, 0, 3, "2"))), () => asked++ === 0 ? { version: 1, text: "two\n" }
      : null))).toMatch(/b\.txt.*ask again/);
  });

  // A server's edit names no file by a path that starts with a name the system reserves.
  test.skipIf(!MAC)("aFileByAReservedNameIsRefused", () => {
    const f = join(ws, "a.txt"), { dev, ino } = lstatSync(f);
    for (const top of ["/.nofollow", "/.NoFollow", "/.nofollow/System/Volumes/Data", "/.resolve/1", "/.resolve/1/System/Volumes/Data"])
      expect(() => fileOf("file://" + top + f, "/"), top).toThrow(Refused);
    expect(() => fileOf(`file:///.vol/${dev}/${ino}`, "/")).toThrow(Refused);
  });

  test("large edits don't hold the thread, and hostile paths end at once", async () => {
    file(join(ws, "large.txt"), "some words on a line\n".repeat(190_000));
    limits = { ...DEFAULTS, maxEdits: 100_000, maxBytes: 8 << 20 };
    // From the last line to the first, so that they have to be sorted.
    const edits = Array.from({ length: 90_000 }, (_, i) => edit(2 * (90_000 - i), 5, 2 * (90_000 - i), 10, "text")), json = changes("large.txt", ...edits);
    const exact = parseExact(json.replaceAll("{ws}", uri(ws).slice(0, -1)));
    let p!: Plan;
    const { longest, took } = await longestWait(async () => { p = await planning(exact, { workspace: ws, sent: () => null, limits, deadline: Infinity }); });
    expect([p.edits, p.changes[0]!.after!.split("text").length]).toEqual([90_000, 90_001]);
    expect(longest).toBeLessThan(fair(took));
    const t0 = performance.now();
    await refused(changes("a/".repeat(4000) + "x", edit(0, 0, 0, 0, "")), "File name too long");
    await refused(changes("a/".repeat(1 << 20) + "x", edit(0, 0, 0, 0, "")), "isn't a file: URI");
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

// Spec 220: the server chose the file, not the agent. The canary suite tries the same through a whole session.
test("a hidden file that the server's edit names is neither read nor named", async () => {
  file(join(ws, "k.secret"), "two\n");
  let asked = 0;
  const why2 = (json: string): Promise<string> => why(planning(parseExact(json.replaceAll("{ws}", uri(ws).slice(0, -1))),
    { workspace: ws, sent: () => null, limits, deadline: performance.now() + 60_000, hidden: p => { asked++; return p.endsWith(".secret"); } }));
  const u = '"uri": "{ws}/k.secret"';
  for (const json of [changes("k.secret", ONE), documents(on("a.txt", null, ONE), on("k.secret", null, ONE)), documents(`{"kind": "create", ${u}}`),
    documents(`{"kind": "delete", ${u}}`), documents('{"kind": "rename", "oldUri": "{ws}/k.secret", "newUri": "{ws}/c.txt"}'),
    documents('{"kind": "rename", "oldUri": "{ws}/a.txt", "newUri": "{ws}/k.secret"}'), documents(on("k.secret", 0, ONE)), changes("none/../k.secret", ONE)]) {
    expect(await why2(json), json).toBe("the server's edit changes a file hidden from the agent; api.code doesn't apply that");
  }
  // One file in many changes is asked about once.
  asked = 0;
  await planning(parseExact(documents(...Array.from({ length: 50 }, () => on("b.txt", null))).replaceAll("{ws}", uri(ws).slice(0, -1))),
    { workspace: ws, sent: () => null, limits, deadline: performance.now() + 60_000, hidden: () => { asked++; return false; } });
  expect(asked).toBe(1);
});
