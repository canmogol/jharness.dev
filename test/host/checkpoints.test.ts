import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync, closeSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync, writeSync,
} from "node:fs";
import { join } from "node:path";
import { EventBus, main, type Event } from "../../src/events/bus.ts";
import * as C from "../../src/host/checkpoints.ts";
import { bits, isLink, isThere, mkfifo, text, toLink, watching } from "../support/files.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { longestWait } from "../support/holds.ts";

const SRC = import.meta.dir + "/../../src";

let top = "", ws = "", root = "", cp: C.Checkpoints, events: Event[] = [];
beforeEach(() => {
  top = temp();
  ws = dir(top, "ws");
  events = [];
  const bus = new EventBus("s-cp");
  bus.subscribe(e => void events.push(e));
  root = C.rootFor(join(top, "home"), ws, "s-cp");
  cp = new C.Checkpoints(root, ws, bus, () => main(1));
});
afterEach(cleanUp);
const at = (name: string): string => join(ws, name);
const put = (name: string, content: string): string => file(at(name), content);
/** What HostApi does around a write. */
async function agentWrites(turn: number, name: string, content: string): Promise<void> {
  await cp.beforeChange(turn, at(name), name);
  put(name, content);
  await cp.afterChange(turn, at(name));
}
async function agentDeletes(turn: number, name: string): Promise<void> {
  await cp.beforeChange(turn, at(name), name);
  rmSync(at(name));
  await cp.afterChange(turn, at(name));
}
/** The file's text, or null when nothing has the name. */
const now = (name: string): string | null => isThere(at(name)) ? text(at(name)) : null;
/** Files that hold "v0", which the agent changes to "v1" in turn 1. */
async function changed(...names: string[]): Promise<void> {
  for (const n of names) { put(n, "v0"); await agentWrites(1, n, "v1"); }
}
const elsewhere = (content: string): string => file(join(top, "outside/o"), content);
const restoredEvents = (): Event[] => events.filter(e => e.type === "checkpoint.restored");

/**
 * Restores while a race goes on: once src/<after> is back to "v0", at the next open (the next file's folder, after its type was read)
 * the folder src is renamed away and a FIFO takes its name, so that open is refused; `release` puts the folder back.
 */
async function restoreHeld(keep: number, force: boolean, after: string): Promise<C.Restore> {
  let done = false;
  const start = performance.now();
  const r = await watching(() => {
    if (done || text(at("src/" + after)) !== "v0") return;
    done = true;
    renameSync(at("src"), at("src.held"));
    mkfifo(at("src"));
  }, () => cp.restore(keep, force));
  expect(performance.now() - start).toBeLessThan(3000);
  expect(done).toBe(true);
  return r;
}
function release(): void { rmSync(at("src")); renameSync(at("src.held"), at("src")); }

describe("CheckpointsTest", () => {
  /** What git does to a file: another one takes its place. */
  const replaced = (name: string, content: string): void => { rmSync(at(name)); put(name, content); };
  /** Another text of the same length in the same file: neither its identity nor its size shows it. */
  async function inPlace(name: string, content: string, timeBack: boolean): Promise<void> {
    const { size, atime, mtime } = statSync(at(name));
    expect(size, name).toBe(content.length);
    await Bun.sleep(20); // a file system may count time in steps of some milliseconds
    writeFileSync(at(name), content);
    // Only the time of the change itself still shows it.
    if (timeBack) utimesSync(at(name), atime, mtime);
  }
  const copies = (): number => isThere(root) ? readdirSync(root, { recursive: true }).filter(n => /blobs\/\d+$/.test(String(n))).length : 0;

  // Spec 234: after an interrupt the files git changed aren't read until something needs it; then the outcome is the same, and one that changed meanwhile isn't
  // taken for what git left.
  test.each([false, true].flatMap(interrupt => [false, true].flatMap(later => [false, true].map(timeBack => [interrupt, later, timeBack] as const))))(
    "afterAnInterruptFilesAreReadOnlyWhenNeeded %p %p %p", async (interrupt, later, timeBack) => {
      const names = ["same.txt", "git.txt", "place.txt", "back.txt"], stop = new AbortController();
      put("same.txt", "same");
      put("git.txt", "mine");
      put("place.txt", "mine");
      const before = new Map(names.map(n => [at(n), C.stampOf(at(n))]));
      for (const n of names) await cp.beforeChange(1, at(n), n);
      replaced("git.txt", "git's");
      await inPlace("place.txt", "gits", timeBack);
      put("back.txt", "git's");
      if (interrupt) stop.abort();
      expect(await cp.settle(1, before, new Set(before.keys()), stop.signal)).toEqual(["git.txt", "place.txt", "back.txt"]);
      expect(copies(), "the file that stayed needs none").toBe(2);
      if (later) {
        await inPlace("git.txt", "user!", timeBack);
        const r = await cp.restore(0, false);
        expect([r.done, r.conflicts, text(at("git.txt"))]).toEqual([false, ["git.txt"], "user!"]);
        expect((await cp.restore(0, true)).done).toBeTrue();
      } else expect(await cp.restore(0, false)).toMatchObject({ done: true, restored: ["git.txt", "place.txt", "back.txt"] });
      expect([text(at("git.txt")), text(at("place.txt")), isThere(at("back.txt"))]).toEqual(["mine", "mine", false]);
    });

  // The restore put back the very text the undo wants, so only the later turn's copy has the user's. What git left wasn't read before the file changed again.
  test.each(["touch", "chmod", "save"])("a text that only the copy of a stopped restore has is named after a %s", async how => {
    put("c.txt", "v0");
    await agentWrites(1, "c.txt", "v1");
    put("c.txt", "v1 and mine");
    const stamps = new Map([[at("c.txt"), C.stampOf(at("c.txt"))]]);
    await cp.beforeChange(2, at("c.txt"), "c.txt");
    replaced("c.txt", "v0");
    expect(await cp.settle(2, stamps, new Set(stamps.keys()), AbortSignal.abort())).toEqual(["c.txt"]);
    await Bun.sleep(20);
    if (how === "touch") utimesSync(at("c.txt"), new Date(), new Date());
    else if (how === "chmod") chmodSync(at("c.txt"), 0o600);
    else put("c.txt", "v0");
    const no = await cp.restore(0, false);
    expect(no).toMatchObject({ done: false, conflicts: ["c.txt"] });
    // Who changed it isn't known.
    expect(C.message(no)).toBe("Not undone: a git that was stopped, or somebody after it, changed c.txt. Use --force to restore them anyway.");
    expect(copies()).toBe(2);
    // One turn at a time the text comes back.
    const forced = await cp.restore(1, true);
    expect([forced.done, text(at("c.txt"))]).toEqual([true, "v1 and mine"]);
  });

  // A git that couldn't be ended may still write any of its files, also one that has its old text so far.
  test("every copy stays while a git that was told to stop goes on, and /undo asks", async () => {
    for (const f of ["done.txt", "to come.txt"]) put(f, "mine");
    const stamps = new Map(["done.txt", "to come.txt"].map(f => [at(f), C.stampOf(at(f))]));
    for (const f of ["done.txt", "to come.txt"]) await cp.beforeChange(1, at(f), f);
    cp.gitStarts(stamps);
    replaced("done.txt", "git's");
    const both = ["done.txt", "to come.txt"], undone = async (force = false): Promise<C.Restore> => cp.restore(0, force);
    expect((await undone()).conflicts, "while it is waited for").toEqual(both);
    const end = Promise.withResolvers<void>();
    expect(await cp.settle(1, stamps, new Set(stamps.keys()), AbortSignal.abort(), end.promise)).toBeNull();
    expect(copies()).toBe(2);
    const no = await undone();
    expect(no.conflicts).toEqual(both);
    // What is in the files isn't known to be a change of somebody's.
    expect(C.message(no)).toBe("Not undone: a git that was told to stop may still change done.txt, to come.txt: wait until it has ended. Use --force to restore them anyway.");
    // A later turn's file that git has nothing to do with is named as ever.
    put("other.txt", "v0");
    await agentWrites(2, "other.txt", "v1");
    put("other.txt", "mine");
    expect(C.message(await undone())).toBe("Not undone: these files changed since the agent wrote them: other.txt. "
      + "A git that was told to stop may still change done.txt, to come.txt: wait until it has ended. Use --force to restore them anyway.");
    const forced = await undone(true);
    expect(forced).toMatchObject({ done: true, restored: [...both, "other.txt"] });
    expect(both.map(f => text(at(f)))).toEqual(["mine", "mine"]);
    expect(forced.notes).toEqual(["Overwrote changes made since the agent's edit: done.txt, other.txt.",
      "A git that was told to stop may still change done.txt, to come.txt: look at them once it has ended."]);
    // Its end is heard of, and later turns are free of it.
    await agentWrites(3, "done.txt", "agent's");
    expect((await cp.restore(2, false)).conflicts).toEqual(["done.txt"]);
    end.resolve();
    await end.promise;
    expect(await cp.restore(2, false)).toMatchObject({ done: true, conflicts: [] });
  });
  test("a file that couldn't be read after a restore isn't laid to a git that was stopped", async () => {
    put("a.txt", "mine");
    const stamps = new Map([[at("a.txt"), C.stampOf(at("a.txt"))]]);
    await cp.beforeChange(1, at("a.txt"), "a.txt");
    replaced("a.txt", "git's");
    chmodSync(at("a.txt"), 0);
    await cp.settle(1, stamps, new Set(stamps.keys()));
    chmodSync(at("a.txt"), 0o644);
    expect(C.message(await cp.restore(0, false))).toBe("Not undone: these files changed since the agent wrote them: a.txt. Use --force to restore them anyway.");
  });
  test("a restore that ends after its turn was undone claims nothing", async () => {
    put("a.txt", "mine");
    const stamps = new Map([[at("a.txt"), C.stampOf(at("a.txt"))]]);
    await cp.beforeChange(1, at("a.txt"), "a.txt");
    cp.gitStarts(stamps);
    replaced("a.txt", "git's");
    expect((await cp.restore(0, true)).done).toBeTrue();
    expect(await cp.settle(1, stamps, new Set(stamps.keys()), AbortSignal.abort())).toBeNull();
    // It has ended, so the next turn's undo asks nobody.
    await agentWrites(2, "a.txt", "agent's");
    expect(await cp.restore(1, false)).toMatchObject({ done: true, conflicts: [] });
  });

  // Spec 234: a file whose save fails isn't changed then, so nothing of it stays, not even when only the list failed.
  test("aSaveThatFailsAtItsListLeavesNothing", async () => {
    put("a.txt", "v0");
    put("b.txt", "b");
    for (const turn of [1, 2]) {
      if (turn === 2) await agentWrites(turn, "a.txt", "v1");
      const had = copies(), list = join(root, String(turn), "manifest.json");
      rmSync(list, { force: true });
      mkdirSync(join(list, "in the way"), { recursive: true });
      await expect(cp.beforeChange(turn, at("b.txt"), "b.txt")).rejects.toThrow("cannot save checkpoint for b.txt");
      expect([copies(), cp.turns()]).toEqual([had, turn === 1 ? [] : [2]]);
      rmSync(list, { recursive: true });
    }
    // Their own edit of the file isn't the undo's business.
    put("b.txt", "mine");
    expect(await cp.restore(0, false)).toMatchObject({ done: true, restored: ["a.txt"] });
    expect(text(at("b.txt"))).toBe("mine");
  });

  test("a restore's late record that can't be written stops the undo, which then says so", async () => {
    put("a.txt", "v0");
    const stamps = new Map([[at("a.txt"), C.stampOf(at("a.txt"))]]), list = join(root, "1/manifest.json");
    await cp.beforeChange(1, at("a.txt"), "a.txt");
    replaced("a.txt", "git's own");
    await cp.settle(1, stamps, new Set(stamps.keys()), AbortSignal.abort());
    rmSync(list);
    mkdirSync(join(list, "in the way"), { recursive: true });
    await expect(cp.restore(0, false)).rejects.toThrow("Nothing was undone: the list of saved files can't be written. The turns are kept; run the same command again.");
    expect([now("a.txt"), cp.turns()]).toEqual(["git's own", [1]]);
    rmSync(list, { recursive: true });
    expect((await cp.restore(0, false)).done).toBe(true);
    expect(now("a.txt")).toBe("v0");
  });

  // The change that never came is none for who follows the user's text either.
  test("a restore that changed nothing leaves no trace of itself", async () => {
    put("a.txt", "v0");
    await agentWrites(1, "a.txt", "v1");
    const stamps = new Map([[at("a.txt"), C.stampOf(at("a.txt"))]]);
    for (const end of [() => cp.settle(1, stamps, new Set()), () => cp.unchanged(1, stamps.keys(), new Set())]) {
      expect(await cp.beforeChange(1, at("a.txt"), "a.txt")).toBeFalse();
      await end();
    }
    await agentWrites(2, "a.txt", "v2");
    expect(await cp.restore(0, false)).toMatchObject({ done: true, conflicts: [], restored: ["a.txt"] });
    expect(text(at("a.txt"))).toBe("v0");
  });

  // Spec 234: an interrupted save drops its own copies only; what the turn had stays, and can be undone.
  test("whatWasSavedForNothingIsDropped", async () => {
    put("a.txt", "v0");
    put("b.txt", "b");
    await agentWrites(1, "a.txt", "v1");
    expect(await cp.beforeChange(1, at("a.txt"), "a.txt")).toBeFalse();
    expect(await cp.beforeChange(1, at("b.txt"), "b.txt")).toBeTrue();
    expect(copies()).toBe(2);
    await cp.unchanged(1, [at("a.txt"), at("b.txt")], new Set([at("b.txt")]));
    expect(copies()).toBe(1);
    expect(JSON.parse(readFileSync(join(root, "1/manifest.json"), "utf8")).files).toHaveLength(1);
    expect(await cp.restore(0, false)).toMatchObject({ done: true, restored: ["a.txt"] });
    expect(text(at("a.txt"))).toBe("v0");
    await cp.beforeChange(2, at("b.txt"), "b.txt");
    await cp.unchanged(2, [at("b.txt")], new Set([at("b.txt")]));
    expect(cp.turns(), "a turn without entries is none").toEqual([]);
  });

  test("undoRestoresTheLastTurnAndRemovesCreatedFiles", async () => {
    put("a.txt", "v0");
    await agentWrites(1, "a.txt", "v1");
    await agentWrites(2, "a.txt", "v2");
    await agentWrites(2, "a.txt", "v2b");
    await agentWrites(2, "new.txt", "created");
    const r = await cp.restore(1, false);
    expect([r.done, r.restored, text(at("a.txt")), isThere(at("new.txt")), cp.turns()]).toEqual([true, ["a.txt", "new.txt"], "v1", false, [1]]);
    expect(C.message(r)).toBe("Undid turn 2. Restored a.txt, new.txt.");
    expect(restoredEvents().map(e => e.body)).toEqual([{ files: ["a.txt", "new.txt"], turns: [2], forced: false }]);
  });

  test("rewindRestoresSeveralTurns", async () => {
    put("a.txt", "v0");
    await agentWrites(1, "a.txt", "v1");
    await agentWrites(2, "b.txt", "b");
    await agentWrites(3, "a.txt", "v3");
    const r = await cp.restore(0, false);
    expect([r.done, r.turns, text(at("a.txt")), isThere(at("b.txt"))]).toEqual([true, [1, 2, 3], "v0", false]);
    expect(C.message(await cp.restore(0, false))).toBe("Nothing to undo.");
  });

  test("userEditsBlockUndoUnlessForced", async () => {
    await changed("a.txt");
    put("a.txt", "user edit");
    const r = await cp.restore(0, false);
    expect([r.done, r.conflicts, text(at("a.txt"))]).toEqual([false, ["a.txt"], "user edit"]);
    expect(C.message(r)).toContain("--force");
    expect((await cp.restore(0, true)).done).toBe(true);
    expect(text(at("a.txt"))).toBe("v0");
  });

  test("gitIsNotUndoneAndSaysSo", async () => {
    await agentWrites(1, "a.txt", "x");
    await cp.touchedGit(1, "commit");
    expect(C.message(await cp.restore(0, false))).toEndWith(" Git state was not undone (the undone turns ran git commit).");
  });

  test("largeFilesAreReportedNotSaved", async () => {
    writeFileSync(at("big.bin"), new Uint8Array(C.MAX_BYTES + 1));
    await cp.beforeChange(1, at("big.bin"), "big.bin");
    put("big.bin", "small now");
    await cp.afterChange(1, at("big.bin"));
    expect(await cp.diff(1)).toBe("big.bin: over 10 MB, no diff\n");
    const r = await cp.restore(0, false);
    expect([r.notRestorable, C.message(r)]).toEqual([["big.bin"], "Undid turn 1. No files to restore. Not restorable: big.bin. big.bin was over 10 MB, so it wasn't saved."]);
  });

  test("storageIsPrivateAndDiffShowsTheTurn", async () => {
    put("a.txt", "one\ntwo\n");
    await agentWrites(1, "a.txt", "one\nTWO\n");
    for (const [path, mode] of [["", 0o700], ["1", 0o700], ["1/blobs", 0o700], ["1/blobs/1", 0o600], ["1/manifest.json", 0o600]] as const) expect(bits(join(root, path)), path).toBe(mode);
    const sha = new Bun.CryptoHasher("sha256").update("one\nTWO\n").digest("hex");
    expect(text(join(root, "1/manifest.json"))).toBe(`{"files":[{"path":"a.txt","existed":true,"tooLarge":false,"blob":"1","after":"${sha}"}]}`);
    expect(await cp.diff(1)).toBe("--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n");
  });

  const blobOf = (name: string): string => join(root, "1/blobs", JSON.parse(text(join(root, "1/manifest.json"))).files.find((f: { path: string }) => f.path === name).blob);
  // An image or an old text file has no diff, and a file without one never ends /diff for the others.
  test("aFileThatHasNoDiffIsNamedAndTheOthersAreShown", async () => {
    const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff, 0xfe]), latin = Buffer.from("caf\u00e9\n", "latin1");
    const all = ["gone.png", "changed.png", "same.png", "latin.txt", "lost.txt", "new.png", "shut.txt"];
    for (const n of all.slice(0, 3)) writeFileSync(at(n), image);
    writeFileSync(at("latin.txt"), latin);
    put("lost.txt", "text\n");
    put("shut.txt", "text\n");
    for (const n of all) await cp.beforeChange(1, at(n), n);
    rmSync(at("gone.png"));
    writeFileSync(at("changed.png"), latin);
    put("latin.txt", "caf\u00e9\n");
    put("lost.txt", "other\n");
    writeFileSync(at("new.png"), image);
    for (const n of all) await cp.afterChange(1, at(n));
    await agentWrites(1, "brief.txt", "text\n");
    await agentDeletes(1, "brief.txt");
    await agentWrites(1, "grown.txt", "text\n");
    truncateSync(at("grown.txt"), C.MAX_BYTES + 1);
    await agentWrites(1, "z.txt", "last\n");
    rmSync(blobOf("lost.txt"));
    chmodSync(at("shut.txt"), 0);
    expect(await cp.diff(1)).toBe("gone.png: deleted, not UTF-8 text, no diff\nchanged.png: not UTF-8 text, no diff\nlatin.txt: not UTF-8 text, no diff\n"
      + "lost.txt: its saved copy can't be read, no diff\nnew.png: new, not UTF-8 text, no diff\nshut.txt: can't be read now, no diff\n"
      + "grown.txt: over 10 MB now, no diff\n--- /dev/null\n+++ b/z.txt\n@@ -0,0 +1 @@\n+last\n");
  });
  // A folder that can't be written holds up its own files only; the turn stays, and a second try finishes it.
  test("aFileThatCantBeWrittenKeepsTheTurnAndTheOthersGoBack", async () => {
    for (const n of ["dir/in.txt", "one.txt", "two.txt"]) { put(n, "old"); await agentWrites(1, n, "new"); }
    chmodSync(at("dir"), 0o555);
    let r = await cp.restore(0, false);
    chmodSync(at("dir"), 0o755);
    expect([r.done, r.restored, r.again, now("dir/in.txt")], C.message(r)).toEqual([false, ["one.txt", "two.txt"], ["dir/in.txt"], "new"]);
    expect(C.message(r)).toContain("dir/in.txt couldn't be put back (permission denied)");
    r = await cp.restore(0, false);
    expect([r.done, now("dir/in.txt")], C.message(r)).toEqual([true, "old"]);
  });
  /** Moves a file as the agent does. */
  async function agentMoves(from: string, to: string): Promise<void> {
    for (const n of [to, from]) await cp.beforeChange(1, at(n), n);
    renameSync(at(from), at(to));
    for (const n of [to, from]) await cp.afterChange(1, at(n));
  }
  // A move is undone old place first: when that can't be written, the file stays where the agent put it.
  test("aMovedFileIsNeverInNeitherPlace", async () => {
    put("old/notes.txt", "text");
    await agentMoves("old/notes.txt", "notes.txt");
    chmodSync(at("old"), 0o555);
    for (const force of [false, true]) {
      const r = await cp.restore(0, force), said = C.message(r);
      expect([r.done, r.again, now("notes.txt")], said).toEqual([false, ["notes.txt", "old/notes.txt"], "text"]);
      expect(said).toContain("old/notes.txt couldn't be put back (permission denied); it isn't there now");
      expect(said).toContain("Left as it is until the other files are back: notes.txt.");
    }
    chmodSync(at("old"), 0o755);
    expect((await cp.restore(0, false)).done).toBe(true);
    expect([now("old/notes.txt"), now("notes.txt")]).toEqual(["text", null]);
  });
  // The same when something stands at the old name; a new file that holds another text goes.
  test("aMovedFileStaysWhenItsOldNameIsTaken", async () => {
    put("notes.txt", "text");
    for (const n of ["notes.txt", "moved.txt"]) await cp.beforeChange(1, at(n), n);
    renameSync(at("notes.txt"), at("moved.txt"));
    for (const n of ["notes.txt", "moved.txt"]) await cp.afterChange(1, at(n));
    await agentWrites(1, "new.txt", "created");
    mkdirSync(at("notes.txt"));
    const r = await cp.restore(0, true);
    expect([r.done, r.again, now("moved.txt"), now("new.txt")], C.message(r)).toEqual([false, ["notes.txt", "moved.txt"], "text", null]);
    rmdirSync(at("notes.txt"));
    expect((await cp.restore(0, false)).done).toBe(true);
    expect([now("notes.txt"), now("moved.txt")]).toEqual(["text", null]);
  });
  // What can't be read stops an undo before anything is written, with the file's name, and the turn stays.
  test("aFileOrCopyThatCantBeReadStopsTheUndoBeforeItWrites", async () => {
    for (const n of ["a.txt", "b.txt"]) { put(n, "old"); await agentWrites(1, n, "new"); }
    const stops = async (force: boolean): Promise<void> => {
      await expect(cp.restore(0, force)).rejects.toThrow("Nothing was undone: b.txt, or its saved copy, can't be read.");
      expect(now("a.txt")).toBe("new");
    };
    chmodSync(at("b.txt"), 0);
    for (const force of [false, true]) await stops(force);
    chmodSync(at("b.txt"), 0o644);
    const blob = blobOf("b.txt"), copy = readFileSync(blob);
    rmSync(blob);
    await stops(false);
    writeFileSync(blob, copy);
    expect((await cp.restore(0, false)).done).toBe(true);
    expect([now("a.txt"), now("b.txt")]).toEqual(["old", "old"]);
  });

  // A file the agent wrote, swapped for a link to an outside file with the same text, counts as a link, not as the outside file; /undo
  // sees a conflict, and even forced never writes through the link.
  test("aLinkInPlaceOfAWrittenFileIsAConflictAndUndoNeverWritesThroughIt", async () => {
    await changed("a.txt");
    const outside = elsewhere("v1");
    toLink(at("a.txt"), outside);
    let r = await cp.restore(0, false);
    expect([r.done, r.conflicts]).toEqual([false, ["a.txt"]]);
    r = await cp.restore(0, true);
    expect([text(outside), isLink(at("a.txt")), r.restored, r.again, cp.turns()]).toEqual(["v1", true, [], ["a.txt"], [1]]);
    expect(C.message(r)).toBe("Not undone: nothing was restored, and the turns are kept as they were. Not restored until you act: a.txt: move away the link now at a.txt."
      + " Once you have done that, run the same command again to finish.");
  });

  test("undoOfACreatedFileSwappedForALinkLeavesTheTarget", async () => {
    await agentWrites(1, "new.txt", "created");
    const outside = elsewhere("keep");
    toLink(at("new.txt"), outside);
    const r = await cp.restore(0, true);
    expect([text(outside), isLink(at("new.txt")), r.restored, r.again]).toEqual(["keep", true, [], ["new.txt"]]);
    expect(C.message(r)).toContain("new.txt: move away the link now at new.txt");
    expect(C.message(r)).not.toContain("over 10 MB");
  });

  // A file the agent wrote that has a second name (a hard link, here outside) is restored by replacing this name only.
  test("undoRestoresAFileWithASecondNameWithoutWritingTheOther", async () => {
    await changed("a.txt");
    const other = join(dir(top, "outside"), "other");
    linkSync(at("a.txt"), other);
    const r = await cp.restore(0, false);
    expect([r.done, r.restored, r.notRestorable, text(at("a.txt")), text(other)]).toEqual([true, ["a.txt"], [], "v0", "v1"]);
    expect(C.message(r)).toContain("a.txt had a second name (a hard link); only a.txt was restored, and the other name keeps the text it had.");
  });

  // A build step leaves a FIFO where the folder of 20 checkpointed files was. /diff and a forced /undo refuse those files at once, and
  // an unrelated file is still checkpointed and written afterwards.
  test("aFifoAtAFolderNameCostsNothingAndOtherFilesStillWork", async () => {
    for (let i = 0; i < 20; i++) await agentWrites(1, `src/f${i}.txt`, "v1");
    put("other.txt", "o0");
    rmSync(at("src"), { recursive: true });
    mkfifo(at("src"));
    const start = performance.now();
    expect(await cp.diff(1)).toContain("src/f0.txt: not a plain file any more, or in a folder that can't be read, no diff\n");
    await agentWrites(2, "other.txt", "o1");
    expect((await cp.restore(1, false)).done).toBe(true);
    expect(text(at("other.txt"))).toBe("o0");
    // The files the agent created are gone with their folder, so a forced /undo has nothing to remove.
    const r = await cp.restore(0, true);
    expect([r.done, r.conflicts.length]).toEqual([true, 20]);
    expect(performance.now() - start).toBeLessThan(4000);
  });

  // The open is refused at once; /undo restores the files before it, never drops the turn while a file wasn't restored, keeps the turn
  // exactly as it was, and names what is in the way. The same /undo again, not forced, finishes it.
  test("aFifoSwappedInForAFolderDuringUndoKeepsTheTurnAsItWas", async () => {
    const names = ["src/a.txt", "src/b.txt", "src/c.txt", "src/d.txt", "src/e.txt"];
    await changed(...names);
    let r = await restoreHeld(0, false, "b.txt");
    expect([r.done, r.restored, r.again, cp.turns()]).toEqual([false, names.slice(0, 2), names.slice(2), [1]]);
    const said = C.message(r);
    for (const s of ["run the same command again", "kept as they were", "src/d.txt: move away what is now at src (it isn't a plain file)"]) expect(said).toContain(s);
    expect(said).not.toContain("--force");
    expect(restoredEvents().at(-1)!.body["again"]).toEqual(names.slice(2));
    release();
    r = await cp.restore(0, false);
    expect([r.done, names.map(n => text(at(n))), cp.turns()]).toEqual([true, names.map(() => "v0"), []]);
  });

  /** A rewind over two turns that ends in part. */
  async function partialRewindOfTwoTurns(): Promise<void> {
    put("src/a.txt", "v0");
    put("src/z.txt", "z0");
    await agentWrites(1, "src/a.txt", "v1");
    await agentWrites(2, "src/a.txt", "v2");
    await agentWrites(2, "src/z.txt", "z2");
    const r = await restoreHeld(0, false, "a.txt");
    expect([r.done, r.again]).toEqual([false, ["src/z.txt"]]);
    release();
  }

  // The next /undo (turn 2 only) sees a.txt as changed and writes nothing, so it never puts back turn 1's text; the same rewind again
  // finishes it.
  test("aPartialRewindIsKeptAsItWasAndNeverPutsBackWrongText", async () => {
    await partialRewindOfTwoTurns();
    expect([text(at("src/a.txt")), cp.turns()]).toEqual(["v0", [1, 2]]);
    let r = await cp.restore(1, false);
    expect([r.done, r.conflicts, text(at("src/a.txt")), text(at("src/z.txt"))]).toEqual([false, ["src/a.txt"], "v0", "z2"]);
    r = await cp.restore(0, false);
    expect([r.done, r.turns, text(at("src/a.txt")), text(at("src/z.txt"))]).toEqual([true, [1, 2], "v0", "z0"]);
    expect(C.message(r)).toContain("Undid turns 1, 2");
  });

  // A file left as it is (setuid) next to one not restored keeps its entry, so it doesn't show as changed.
  test("aFileLeftAsItIsKeepsItsEntry", async () => {
    await changed("src/s.txt", "src/a.txt", "src/z.txt");
    chmodSync(at("src/s.txt"), 0o4644);
    let r = await restoreHeld(0, false, "a.txt");
    expect(r.again).toEqual(["src/s.txt", "src/z.txt"]);
    release();
    r = await cp.restore(0, false);
    expect([r.done, r.conflicts, r.again, text(at("src/s.txt")), text(at("src/z.txt")), cp.turns()]).toEqual([false, [], ["src/s.txt"], "v1", "v0", [1]]);
    expect(C.message(r)).toContain("setuid");
    chmodSync(at("src/s.txt"), 0o644);
    expect((await cp.restore(0, false)).done).toBe(true);
    expect(text(at("src/s.txt"))).toBe("v0");
  });

  // A forced /undo leaves a link alone. The user then puts a plain file of their own where the link was; a plain /undo reports it as
  // changed and never overwrites it.
  test("aFileLeftAloneThatTheUserThenEditsIsNeverOverwritten", async () => {
    const outside = elsewhere("elsewhere");
    await changed("src/l.txt", "src/a.txt", "src/z.txt");
    toLink(at("src/l.txt"), outside);
    expect((await restoreHeld(0, true, "a.txt")).done).toBe(false);
    release();
    expect(isLink(at("src/l.txt"))).toBe(true);
    rmSync(at("src/l.txt"));
    put("src/l.txt", "mine");
    const r = await cp.restore(0, false);
    expect([r.done, r.conflicts, text(at("src/l.txt")), text(outside)]).toEqual([false, ["src/l.txt"], "mine", "elsewhere"]);
  });

  // After a partial undo the user edits a restored file and one not restored yet. A plain /undo names both as changed and writes
  // nothing; --force restores them and names the edits it overwrote.
  test("userEditsAfterAPartialUndoAreConflictsAndForceNamesThem", async () => {
    await changed("src/a.txt", "src/b.txt", "src/c.txt");
    expect((await restoreHeld(0, false, "a.txt")).again).toEqual(["src/b.txt", "src/c.txt"]);
    release();
    put("src/a.txt", "USER a");
    put("src/c.txt", "USER c");
    let r = await cp.restore(0, false);
    expect([r.done, r.conflicts, text(at("src/a.txt")), text(at("src/b.txt"))]).toEqual([false, ["src/a.txt", "src/c.txt"], "USER a", "v1"]);
    r = await cp.restore(0, true);
    expect([r.done, text(at("src/b.txt"))]).toEqual([true, "v0"]);
    expect(C.message(r)).toContain("Overwrote changes made since the agent's edit: src/a.txt, src/c.txt.");
  });

  // a.txt swapped for a link after its check and before its write: it isn't restored, so the turn is kept (its saved text stays
  // reachable); once a.txt is the agent's text again, the same /undo finishes.
  test("aFileSwappedBetweenCheckAndWriteKeepsTheTurn", async () => {
    const outside = elsewhere("elsewhere");
    await changed("a.txt", "b.txt");
    let calls = 0;
    let r = await watching(() => { if (++calls === 2) toLink(at("a.txt"), outside); }, () => cp.restore(0, false));
    expect([r.done, r.again, cp.turns(), text(outside)]).toEqual([false, ["a.txt"], [1], "elsewhere"]);
    rmSync(at("a.txt"));
    put("a.txt", "v1");
    r = await cp.restore(0, false);
    expect([r.done, text(at("a.txt")), text(at("b.txt"))]).toEqual([true, "v0", "v0"]);
  });

  // An entry with no "after" (the write failed) is undone only while the file is still as it was before.
  test("anEntryWithoutAnAfterIsAConflictOnceTheFileChanged", async () => {
    put("ro.txt", "v0");
    await cp.beforeChange(1, at("ro.txt"), "ro.txt");
    put("ro.txt", "USER EDIT");
    const r = await cp.restore(0, false);
    expect([r.done, r.conflicts, text(at("ro.txt"))]).toEqual([false, ["ro.txt"], "USER EDIT"]);
    put("ro.txt", "v0");
    expect((await cp.restore(0, false)).done).toBe(true);
    expect(text(at("ro.txt"))).toBe("v0");
  });

  // A file that can't be restored until the user acts is named with what to do first; the message never says a plain rerun finishes,
  // since it gives the same result.
  test("aFileOnlyTheUserCanUnblockSaysWhatToDoFirst", async () => {
    await changed("src/s.txt");
    await agentWrites(1, "src/new.txt", "created");
    chmodSync(at("src/s.txt"), 0o4644);
    rmSync(at("src/new.txt"));
    mkdirSync(at("src/new.txt"));
    let r = await cp.restore(0, false);
    expect([r.done, r.conflicts]).toEqual([false, ["src/new.txt"]]);
    expect(C.message(r)).toBe("Not undone: these files changed since the agent wrote them: src/new.txt. Even --force can't restore them until you act: src/new.txt: move away the folder now at src/new.txt.");
    for (let i = 0; i < 2; i++) {
      r = await cp.restore(0, true);
      expect([r.done, r.again, r.blocked.map(b => b.file)]).toEqual([false, ["src/s.txt", "src/new.txt"], ["src/s.txt", "src/new.txt"]]);
      const said = C.message(r);
      for (const s of ["src/s.txt: clear its setuid or setgid bit (chmod u-s,g-s src/s.txt)", "src/new.txt: move away the folder now at src/new.txt", "Once you have done that, run the same command again to finish."])
        expect(said).toContain(s);
      for (const s of ["kept as they were; run the same command again", "Not restored this time"]) expect(said).not.toContain(s);
    }
    expect(cp.turns()).toEqual([1]);
    chmodSync(at("src/s.txt"), 0o644);
    rmdirSync(at("src/new.txt"));
    expect((await cp.restore(0, false)).done).toBe(true);
    expect(text(at("src/s.txt"))).toBe("v0");
  });

  test("aLinkAtAFolderOnTheWayIsNamedAsWhatToMove", async () => {
    await changed("src/a.txt");
    renameSync(at("src"), at("src.real"));
    symlinkSync(at("src.real"), at("src"));
    const r = await cp.restore(0, true);
    expect([r.done, text(at("src.real/a.txt"))]).toEqual([false, "v1"]);
    expect(C.message(r)).toContain("src/a.txt: move away the link now at src");
    expect(C.message(r)).not.toContain("kept as they were; run the same command again");
  });

  // Turns 1 and 2 write src/a.txt, turn 2 src/z.txt; a partial /rewind 0 puts a.txt back and leaves z.txt; a forced /undo of turn 2 names
  // a.txt as overwritten without saying the user changed it.
  test("forceNeverBlamesTheUserForTextAnEarlierUndoPutBack", async () => {
    await partialRewindOfTwoTurns();
    const r = await cp.restore(1, true);
    expect([r.done, text(at("src/a.txt")), text(at("src/z.txt"))]).toEqual([true, "v1", "z0"]);
    expect(C.message(r)).toContain("Overwrote changes made since the agent's edit: src/a.txt.");
    expect(C.message(r)).not.toContain("your changes");
  });

  test("forceNamesTheUsersTextThoughATurnSavedIt", async () => {
    put("f.txt", "A");
    await agentWrites(1, "f.txt", "B");
    put("f.txt", "C");
    await agentWrites(2, "f.txt", "D");
    put("f.txt", "C");
    const r = await cp.restore(0, true);
    expect([r.done, text(at("f.txt"))]).toEqual([true, "A"]);
    expect(C.message(r)).toContain("Overwrote changes made since the agent's edit: f.txt.");
  });

  test("forceNamesADeletionThoughAKeptTurnCreatedTheFile", async () => {
    await agentWrites(1, "n.txt", "X");
    await agentWrites(2, "n.txt", "Y");
    rmSync(at("n.txt"));
    const r = await cp.restore(1, true);
    expect([r.done, text(at("n.txt"))]).toEqual([true, "X"]);
    expect(C.message(r)).toContain("Overwrote changes made since the agent's edit: n.txt.");
  });

  // An undo reads only the saved copies of the turns it undoes.
  test("aKeptTurnsMissingCopyNeverBreaksAnUndo", async () => {
    await partialRewindOfTwoTurns();
    for (const b of readdirSync(join(root, "1/blobs"))) rmSync(join(root, "1/blobs", b));
    const before = restoredEvents().length, r = await cp.restore(1, true);
    expect([r.done, text(at("src/a.txt")), text(at("src/z.txt")), restoredEvents().length]).toEqual([true, "v1", "z0", before + 1]);
  });

  // The browser can't force, so its message says to resolve the files or use --force in the terminal.
  test("theBrowsersConflictMessageSendsForceToTheTerminal", async () => {
    await changed("a.txt");
    put("a.txt", "user edit");
    const r = await cp.restore(0, false);
    expect(C.message(r)).toContain("Use --force to restore them anyway.");
    expect(C.browserMessage(r)).toBe("Not undone: these files changed since the agent wrote them: a.txt. Resolve them, or run the same command with --force in the terminal to restore them anyway.");
  });

  // Spec 231: undo names every change of the user's.

  /** Going back to `keep` names exactly `names`, and changes no file. */
  async function refusesFor(keep: number, ...names: string[]): Promise<C.Restore> {
    const before = names.map(now), turns = cp.turns(), r = await cp.restore(keep, false);
    expect([r.done, r.conflicts], C.message(r)).toEqual([false, names]);
    expect(names.map(now)).toEqual(before);
    expect(cp.turns()).toEqual(turns);
    return r;
  }
  const undone = async (keep: number, force = false): Promise<string> => {
    const r = await cp.restore(keep, force);
    expect(r.done, C.message(r)).toBe(true);
    return C.message(r);
  };
  const ONE_AT_A_TIME = "/undo, one turn at a time, may bring that text back";

  /** Text the user added between two undone turns is named, and one /undo at a time gives it back. */
  test("aChangeBetweenTwoUndoneTurnsIsNamed", async () => {
    put("a.txt", "v0");
    put("b.txt", "b0");
    await agentWrites(1, "a.txt", "v1");
    await agentWrites(1, "b.txt", "b1");
    put("a.txt", "v1 mine");
    await agentWrites(2, "a.txt", "v2");
    await agentWrites(2, "b.txt", "b2");
    const r = await refusesFor(0, "a.txt");
    expect(now("b.txt")).toBe("b2");
    expect(C.message(r)).toBe("Not undone: these files changed since the agent wrote them: a.txt. Use --force to restore them anyway."
      + " Someone else's text in a.txt was saved by a later turn: /undo, one turn at a time, may bring that text back.");
    expect(C.browserMessage(r)).toContain(ONE_AT_A_TIME);

    await undone(1);
    expect(now("a.txt")).toBe("v1 mine");
    expect(C.message(await refusesFor(0, "a.txt")), "it is in the file now").not.toContain(ONE_AT_A_TIME);
    expect(await undone(0, true)).toContain("Overwrote changes made since the agent's edit: a.txt.");
    expect(now("a.txt")).toBe("v0");
  });
  /** The same when a later turn deleted the file or wrote the first text again, so it already is as the undo leaves it. */
  test("aChangeBetweenTurnsIsNamedThoughTheFileIsAsBefore", async () => {
    put("a.txt", "v0");
    await agentWrites(1, "a.txt", "v1");
    await agentWrites(1, "new.txt", "n1");
    put("a.txt", "v1 mine");
    put("new.txt", "n1 mine");
    await agentWrites(2, "a.txt", "v0");
    await agentDeletes(2, "new.txt");
    await refusesFor(0, "a.txt", "new.txt");
    expect(await undone(0, true)).toContain("Overwrote changes made since the agent's edit: a.txt, new.txt.");
    expect([now("a.txt"), now("new.txt")]).toEqual(["v0", null]);
  });
  /** A file the user deleted, or created again after the agent deleted it, between two undone turns. */
  test("aDeletionOrANewFileBetweenTurnsIsNamed", async () => {
    put("gone.txt", "v0");
    put("back.txt", "v0");
    await agentWrites(1, "gone.txt", "v1");
    await agentDeletes(1, "back.txt");
    rmSync(at("gone.txt"));
    put("back.txt", "mine");
    await agentWrites(2, "gone.txt", "v2");
    await agentWrites(2, "back.txt", "v2");
    expect(C.message(await refusesFor(0, "gone.txt", "back.txt")), "gone.txt has no text to bring back").toContain("Someone else's text in back.txt was saved");
  });
  /** The change may lie between any two of the turns, and an entry whose write failed left what it found. */
  test("everyPairOfTurnsIsCompared", async () => {
    for (const changedAfter of [1, 2, 3]) {
      const f = `f${changedAfter}.txt`;
      put(f, "v0");
      for (let t = 1; t <= 4; t++) {
        await agentWrites(t, f, "v" + t);
        if (t === changedAfter) put(f, "mine");
      }
    }
    put("failed.txt", "v0");
    await agentWrites(1, "failed.txt", "v1");
    await cp.beforeChange(2, at("failed.txt"), "failed.txt");
    await agentWrites(3, "failed.txt", "v3");
    await refusesFor(0, "f1.txt", "f2.txt", "f3.txt");
    put("mine.txt", "v0");
    await cp.beforeChange(5, at("mine.txt"), "mine.txt");
    put("mine.txt", "mine");
    await agentWrites(6, "mine.txt", "v6");
    await refusesFor(4, "mine.txt");
  });
  /** Nothing is lost when the text found is the one the undo goes back to, or only the bits changed. */
  test("aChangeThatLosesNoTextIsNoConflict", async () => {
    put("a.txt", "v0");
    put("bits.txt", "v0");
    await agentWrites(1, "a.txt", "v1");
    await agentWrites(1, "bits.txt", "v1");
    await agentWrites(1, "new.txt", "n1");
    put("a.txt", "v0");
    chmodSync(at("bits.txt"), 0o700);
    rmSync(at("new.txt"));
    await agentWrites(2, "a.txt", "v2");
    await agentWrites(2, "bits.txt", "v2");
    await agentWrites(2, "new.txt", "n2");
    await undone(0);
    expect([now("a.txt"), now("bits.txt"), now("new.txt")]).toEqual(["v0", "v0", null]);
  });
  /** Once the user put the first text back by hand after the refusal, the same command finishes. */
  test("theFirstTextPutBackByHandCountsAsRestored", async () => {
    put("a.txt", "v0");
    await agentWrites(1, "a.txt", "v1");
    put("a.txt", "mine");
    await agentWrites(2, "a.txt", "v2");
    await refusesFor(0, "a.txt");
    put("a.txt", "v0");
    await undone(0);
    expect(now("a.txt")).toBe("v0");
  });
  /** A change between two edits of one turn is in the copy a later undone turn saved, so it is named even when that later turn deleted the file. */
  test("aChangeWithinATurnThatALaterTurnSavedIsNamed", async () => {
    await agentWrites(1, "a.txt", "v1\n");
    put("a.txt", "v1\nmine\n");
    await agentWrites(1, "a.txt", "v1b\nmine\n");
    await agentDeletes(2, "a.txt");
    expect(C.message(await refusesFor(0, "a.txt")), "the agent changed the text since").not.toContain(ONE_AT_A_TIME);
    await undone(1);
    expect(now("a.txt")).toBe("v1b\nmine\n");
    await refusesFor(0, "a.txt");
  });
  /** A text over 10 MB found by a later turn wasn't saved, so it can't be compared and is named. */
  test("aLargeFileFoundByALaterTurnIsNamed", async () => {
    put("a.txt", "v0");
    await agentWrites(1, "a.txt", "v1");
    writeFileSync(at("a.txt"), new Uint8Array(C.MAX_BYTES + 1));
    await agentWrites(2, "a.txt", "v2");
    expect(C.message(await refusesFor(0, "a.txt")), "no copy holds it").not.toContain(ONE_AT_A_TIME);
  });
  /** A file whose first text was too large to save isn't written, but the user's text in a later copy is named. */
  test("theUsersTextInALaterCopyOfALargeFileIsNamed", async () => {
    writeFileSync(at("big.txt"), new Uint8Array(C.MAX_BYTES + 1));
    await agentWrites(1, "big.txt", "v1");
    put("big.txt", "mine");
    await agentWrites(2, "big.txt", "v2");
    await refusesFor(0, "big.txt");
    const r = await cp.restore(0, true);
    expect([r.done, r.notRestorable], C.message(r)).toEqual([true, ["big.txt"]]);
  });
  /** The user's text in a file the agent created and deleted in one turn is gone; the undo runs and says so. */
  test("aChangeToAFileCreatedAndDeletedInOneTurnIsSaidToBeGone", async () => {
    await agentWrites(1, "a.txt", "v1");
    put("a.txt", "v1 mine");
    await agentDeletes(1, "a.txt");
    await agentWrites(1, "plain.txt", "v1");
    await agentDeletes(1, "plain.txt");
    const secret = at("hidden-name.key");
    await cp.beforeChange(1, secret, "vault/hidden-name.key", true);
    writeFileSync(secret, "k");
    await cp.afterChange(1, secret);
    writeFileSync(secret, "k mine");
    await agentDeletes(1, "hidden-name.key");
    const said = await undone(0);
    expect(said).toContain("a.txt, vault/(file on the deny list 1) changed before the agent deleted or replaced them in the same turn; that change wasn't saved.");
    expect(said).not.toContain("hidden-name");
  });
  const deleteCopies = (turn: number): void => { for (const b of readdirSync(join(root, `${turn}/blobs`))) rmSync(join(root, `${turn}/blobs`, b)); };
  /** Only the copy to be written back is read, so a later turn's missing copy stops no undo. */
  test("aLaterTurnsMissingCopyStopsNoUndo", async () => {
    put("a.txt", "v0");
    await agentWrites(1, "a.txt", "v1");
    await agentWrites(2, "a.txt", "v2");
    deleteCopies(2);
    await undone(0);
    expect(now("a.txt")).toBe("v0");

    await agentWrites(3, "a.txt", "v3");
    put("a.txt", "mine");
    await agentWrites(4, "a.txt", "v4");
    deleteCopies(4);
    await refusesFor(2, "a.txt");
    await undone(2, true);
    expect(now("a.txt")).toBe("v0");
  });
  /** A copy that must be written back and is missing stops the undo, forced or not, before any file is written. */
  test("aMissingCopyToWriteBackStopsTheUndoBeforeItWrites", async () => {
    await changed("a.txt", "b.txt");
    rmSync(join(root, "1/blobs/2"));
    for (const force of [false, true]) {
      await expect(cp.restore(0, force)).rejects.toThrow("Nothing was undone: b.txt, or its saved copy, can't be read. The turns are kept; when it can be read again, run the same"
        + " command again.");
      expect([now("a.txt"), now("b.txt"), cp.turns()]).toEqual(["v1", "v1", [1]]);
    }
  });
  /** No hint where one /undo at a time is known not to give the text back. */
  test("theHintIsGivenOnlyWhereItCanHold", async () => {
    const noHint = async (keep: number, ...names: string[]): Promise<void> => expect(C.message(await refusesFor(keep, ...names))).not.toContain(ONE_AT_A_TIME);
    // The user deleted the file after a later turn, so /undo stops there.
    put("a.txt", "v0");
    await agentWrites(1, "a.txt", "v1");
    put("a.txt", "mine");
    await agentWrites(2, "a.txt", "v2");
    rmSync(at("a.txt"));
    await agentWrites(3, "a.txt", "v3");
    await noHint(0, "a.txt");
    await undone(0, true);

    // The agent wrote over the text in the turn it was written in.
    await agentWrites(4, "b.txt", "v1");
    put("b.txt", "mine");
    await agentWrites(4, "b.txt", "v1 again");
    await agentWrites(5, "b.txt", "v2");
    await noHint(3, "b.txt");
    await undone(3, true);

    // Only the permission bits changed.
    await agentWrites(6, "c.txt", "v1");
    chmodSync(at("c.txt"), 0o700);
    await agentWrites(6, "c.txt", "v1 again");
    await agentWrites(7, "c.txt", "v2");
    await noHint(5, "c.txt");
    await undone(5, true);

    // Another file the user changed since makes the first /undo stop.
    await agentWrites(8, "d.txt", "v1");
    put("d.txt", "mine");
    await agentWrites(9, "d.txt", "v2");
    await agentWrites(9, "e.txt", "v2");
    put("e.txt", "mine");
    await noHint(7, "d.txt", "e.txt");
  });
  /** A change lost in the turn that created and deleted the file holds no later turn back. */
  test("aFileCreatedAgainAfterALostChangeIsNoConflict", async () => {
    await agentWrites(1, "a.txt", "v1");
    put("a.txt", "mine");
    await agentDeletes(1, "a.txt");
    await agentWrites(2, "a.txt", "v2");
    expect(await undone(0)).toContain("a.txt changed before the agent deleted or replaced it in the same turn; that change wasn't saved.");
    expect(now("a.txt")).toBeNull();
  });
  /** A text a later turn saved is named though the user then put the first text back, once a turn changed that. */
  test("aSavedTextIsNamedThoughTheFirstOneCameBackInBetween", async () => {
    put("a.txt", "v0");
    await agentWrites(1, "a.txt", "v1");
    put("a.txt", "mine");
    await agentWrites(2, "a.txt", "v2");
    put("a.txt", "v0");
    await agentWrites(3, "a.txt", "v3");
    await refusesFor(0, "a.txt");
  });
  /** What remains: a file from before the turn, changed by both and deleted by the agent, is still named. */
  test("anOlderFileBothChangedAndTheAgentDeletedIsNamed", async () => {
    put("a.txt", "v0");
    await agentWrites(1, "a.txt", "v1");
    put("a.txt", "mine");
    await agentDeletes(1, "a.txt");
    await refusesFor(0, "a.txt");
    expect(now("a.txt")).toBeNull();
  });
});

describe("CheckpointPruneTest", () => {
  const DAY = 86_400_000;
  test("oldSessionsGoAndTheCurrentOneStays", async () => {
    const home = join(top, "home"), all = (d: string): string[] => [d, ...readdirSync(d, { recursive: true }).map(n => join(d, String(n)))];
    const session = (workspace: string, id: string, days: number): string => {
      const d = C.rootFor(home, workspace, id);
      file(join(d, "1/blobs/1"), "saved");
      file(join(d, "1/manifest.json"), "{}");
      for (const p of all(d)) utimesSync(p, new Date(), new Date(Date.now() - days * DAY));
      return d;
    };
    const old = session(ws, "s-old", 31), kept = [session(ws, "s-recent", 29), session(ws, "s-current", 90)];
    // A session that was old but wrote one file yesterday is still in use.
    const touched = session(ws, "s-touched", 60);
    utimesSync(join(touched, "1/blobs/1"), new Date(), new Date(Date.now() - DAY));
    // Another project's old checkpoints are not this project's to remove, and a link in the project folder is never followed.
    kept.push(touched, session(dir(top, "other"), "s-other", 400));
    const outside = dir(top, "outside");
    file(join(outside, "keep.txt"));
    utimesSync(outside, new Date(), new Date(Date.now() - 100 * DAY));
    symlinkSync(outside, join(old, "../s-link"));

    expect(await C.prune(home, ws, "s-current", 0)).toEqual({ sessions: 0, bytes: 0 });
    expect(isThere(old)).toBe(true);
    expect(await C.prune(home, ws, "s-current", 30)).toEqual({ sessions: 1, bytes: 7 });
    expect([isThere(old), ...kept.map(isThere), isThere(join(outside, "keep.txt"))]).toEqual([false, true, true, true, true, true]);
    expect(await C.prune(home, dir(top, "fresh"), "s-x", 30)).toEqual({ sessions: 0, bytes: 0 });
  });
  test.skipIf(process.getuid!() === 0)("a session that can't be read all through stays whole", async () => {
    const home = join(top, "home"), d = C.rootFor(home, ws, "s-old"), old = new Date(Date.now() - 90 * DAY);
    file(join(d, "1/blobs/1"), "saved");
    dir(d, "2");
    for (const p of ["1/blobs/1", "1/blobs", "1", "2", ""]) utimesSync(join(d, p), old, old);
    chmodSync(join(d, "2"), 0);
    expect(await C.prune(home, ws, "s-current", 30)).toEqual({ sessions: 0, bytes: 0 });
    expect(text(join(d, "1/blobs/1"))).toBe("saved");
    chmodSync(join(d, "2"), 0o700);
    utimesSync(d, old, old);
    expect((await C.prune(home, ws, "s-current", 30)).sessions).toBe(1);
  });
});

describe("Checkpoints", () => {
  test("a hidden file is never named, nor its text shown", async () => {
    for (const n of ["build/.env", "build/key.pem"]) {
      put(n, "SECRET");
      await cp.beforeChange(1, at(n), n, true);
      rmSync(at(n));
      await cp.afterChange(1, at(n));
    }
    expect(await cp.diff(1)).toBe("build/(file on the deny list 1): on the deny list, no diff\nbuild/(file on the deny list 2): on the deny list, no diff\n");
    mkdirSync(at("build/.env"));
    const r = await cp.restore(0, true), everything = JSON.stringify([events, r]) + C.message(r) + text(join(root, "1/manifest.json"));
    expect(everything).not.toMatch(/\.env|key\.pem|SECRET/);
    expect(text(at("build/key.pem"))).toBe("SECRET");
  });
  // As in the original, whose diff ends in an error there.
  test("the diff of a turn that changed a file that wasn't text says so", async () => {
    writeFileSync(at("b"), Buffer.from([0xff, 0]));
    await agentWrites(1, "b", "x");
    expect(await cp.diff(1)).toBe("b: not UTF-8 text, no diff\n");
    expect((await cp.restore(0, false)).done).toBe(true);
    expect([...readFileSync(at("b"))]).toEqual([0xff, 0]);
  });
  // Spec 227: the agent's change of the bits is taken back; the user's stays.
  test("permission bits come back, but for the user's own", async () => {
    chmodSync(put("private", "k"), 0o600);
    await cp.beforeChange(1, at("private"), "private");
    rmSync(at("private"));
    await cp.afterChange(1, at("private"));
    await changed("a.txt");
    chmodSync(at("a.txt"), 0o755);
    expect((await cp.restore(0, false)).done).toBe(true);
    expect([bits(at("private")), bits(at("a.txt")), text(at("a.txt"))]).toEqual([0o600, 0o755, "v0"]);
  });
  test("forget, forgetUnchanged and changedSince", async () => {
    put("a", "1");
    expect(await cp.beforeChange(1, at("a"), "a")).toBe(true);
    expect(await cp.beforeChange(1, at("a"), "a")).toBe(false);
    expect(await cp.changedSince(1, at("a"))).toBe(true);
    await cp.afterChange(1, at("a"));
    expect(await cp.changedSince(1, at("a"))).toBe(false);
    put("a", "2");
    expect(await cp.changedSince(1, at("a"))).toBe(true);
    await cp.forgetUnchanged(1, at("a"));
    expect(cp.turns()).toEqual([1]);
    put("a", "1");
    await cp.forgetUnchanged(1, at("a"));
    expect([cp.turns(), isThere(join(root, "1/manifest.json")), isThere(join(root, "1/blobs/1"))]).toEqual([[], false, false]);
  });
  test("a change between two of the agent's makes the file a conflict", async () => {
    await changed("a.txt");
    put("a.txt", "user's");
    await agentWrites(1, "a.txt", "v2");
    expect((await cp.restore(0, false)).conflicts).toEqual(["a.txt"]);
    expect(await cp.changedSince(1, at("a.txt"))).toBe(true);
  });
  /** Files of 8 MB, which the agent makes small in turn 1. */
  const BIG = Buffer.alloc(8 << 20, "0123456789abcde\n");
  async function shrunk(count: number): Promise<void> {
    for (let i = 0; i < count; i++) {
      writeFileSync(at("b" + i), BIG);
      await cp.beforeChange(1, at("b" + i), "b" + i);
      put("b" + i, "x");
      await cp.afterChange(1, at("b" + i));
    }
  }
  // Calls wait for each other: a write that begins during an undo is saved after it, in a turn that then exists.
  test("a change during an undo is saved after it", async () => {
    await shrunk(6);
    const order: string[] = [], undo = cp.restore(0, false).then(r => { order.push("undo"); return r; });
    await new Promise(r => { setImmediate(r); });
    expect(order, "the undo needs several slices").toEqual([]);
    const saved = cp.beforeChange(1, at("b3"), "b3").then(r => { order.push("save"); return r; });
    expect([(await undo).done, await saved, order, cp.turns()]).toEqual([true, true, ["undo", "save"], [1]]);
    expect(readFileSync(join(root, "1/blobs/7")).equals(BIG)).toBe(true);
  });
  test("an undo of large files leaves the thread free", async () => {
    await shrunk(16);
    const start = performance.now(), { longest, turns } = await longestWait(async () => expect((await cp.restore(0, false)).done).toBe(true), true), took = performance.now() - start;
    expect(readFileSync(at("b5")).equals(BIG)).toBe(true);
    // One file is written in one call, and the others wait their turn. So half of the time, and at least what `fair` gives; what the disk takes isn't counted.
    expect(turns).toBeGreaterThan(5);
    expect(longest).toBeLessThan(Math.max(100, took / 2));
  });

  /** A file of `size` bytes that takes no room. */
  const sparse = (name: string, size: number): void => { put(name, ""); truncateSync(at(name), size); };
  // One that is as large as a file can be would hold up every undo and write.
  test("a file that grew beyond all reason is a conflict at once", async () => {
    await changed("a.txt");
    sparse("a.txt", 2 ** 42);
    const start = performance.now(), r = await cp.restore(0, false);
    expect([r.done, r.conflicts]).toEqual([false, ["a.txt"]]);
    expect(await cp.changedSince(1, at("a.txt"))).toBe(true);
    expect(await cp.diff(1)).toBe("a.txt: over 10 MB now, no diff\n");
    expect((await cp.restore(0, true)).done).toBe(true);
    expect([text(at("a.txt")), performance.now() - start < 2000]).toEqual(["v0", true]);
  });
  test("a large file that the agent left is undone, unless someone touched it since", async () => {
    for (const touched of [false, true]) {
      put("big", "v0");
      await cp.beforeChange(1, at("big"), "big");
      sparse("big", 200 << 20);
      await cp.afterChange(1, at("big"));
      expect(await cp.changedSince(1, at("big"))).toBe(false);
      if (touched) {
        // As large as before, and the old time put back.
        const { atime, mtime } = statSync(at("big")), fd = openSync(at("big"), "r+");
        writeSync(fd, "mine", 1000);
        closeSync(fd);
        utimesSync(at("big"), atime, mtime);
      }
      expect((await cp.restore(0, false)).conflicts).toEqual(touched ? ["big"] : []);
      await cp.restore(0, true);
      expect(text(at("big"))).toBe("v0");
    }
  });
  test("a moved file that was edited and can't go back is only in its copy too", async () => {
    put("a", "text a");
    put("b", "text b");
    await agentWrites(1, "b", "text a");
    await cp.beforeChange(1, at("a"), "a");
    rmSync(at("a"));
    await cp.afterChange(1, at("a"));
    await agentWrites(1, "b", "text a, edited");
    mkdirSync(at("a"));
    const r = await cp.restore(0, true);
    expect([r.done, r.restored, text(at("b"))]).toEqual([false, ["b"], "text b"]);
    expect(r.notes).toEqual(["What a had before is only in its saved copy until then."]);
  });
  test("a link where the agent's file would be is a conflict, though it was there before", async () => {
    symlinkSync("nowhere", at("h"));
    await cp.beforeChange(1, at("h"), "h");
    await cp.afterChange(1, at("h"));
    expect(await cp.restore(0, false)).toMatchObject({ done: false, conflicts: ["h"] });
    expect(isLink(at("h"))).toBeTrue();
  });
  test("an undo that couldn't finish says which texts are only in their copies", async () => {
    // Two files that swapped their texts: one goes back over the other's, which then can't.
    const old = { a: "text a", "d/b": "text b" };
    mkdirSync(at("d"));
    for (const [n, s] of Object.entries(old)) put(n, s);
    await agentWrites(1, "a", "text b");
    await agentWrites(1, "d/b", "text a");
    chmodSync(at("d"), 0o500);
    const r = await cp.restore(0, false);
    chmodSync(at("d"), 0o700);
    expect([r.done, r.restored, r.again, now("a"), now("d/b"), cp.turns()]).toEqual([false, ["a"], ["d/b"], "text a", "text a", [1]]);
    expect(C.message(r)).toBe("Restored a. Not restored this time: d/b. The undone turns are kept as they were; run the same command again to finish."
      + " d/b couldn't be put back (permission denied); it was left as it is. What d/b had before is only in its saved copy until then.");
    expect(C.message(await cp.restore(0, false))).toBe("Undid turn 1. Restored a, d/b.");
    expect([now("a"), now("d/b")]).toEqual(["text a", "text b"]);
    // A moved file that stays where it is has the text itself.
    put("d/c", "text c");
    await agentWrites(1, "c", "text c");
    await agentDeletes(1, "d/c");
    chmodSync(at("d"), 0o500);
    const moved = C.message(await cp.restore(0, false));
    chmodSync(at("d"), 0o700);
    expect(moved).toContain("Left as it is until the other files are back: c.");
    expect(moved).not.toContain("only in");
  });
  // In a folder that may not be searched nothing is "gone" or "changed": nobody can tell.
  test("a file in a folder that can't be read stops the undo, forced or not", async () => {
    for (const bits of [0, 0o600, 0o100]) for (const moved of [false, true]) {
      mkdirSync(at("d"), { recursive: true });
      if (moved) {
        put("a", "the user's");
        await agentWrites(1, "d/n", "the user's");
        await agentDeletes(1, "a");
      } else await agentWrites(1, "d/n", "agent");
      chmodSync(at("d"), bits);
      const what = `${bits.toString(8)} ${moved}`;
      for (const force of [false, true])
        // One that may be searched but not listed is opened to be read, which fails too.
        await expect(cp.restore(0, force), what).rejects.toThrow("Nothing was undone: d/n, or its saved copy, can't be read.");
      chmodSync(at("d"), 0o755);
      expect([now("d/n"), now("a"), cp.turns()], what).toEqual([moved ? "the user's" : "agent", null, [1]]);
      expect((await cp.restore(0, false)).done, what).toBe(true);
      expect([now("d/n"), now("a")], what).toEqual([null, moved ? "the user's" : null]);
      rmSync(at("a"), { force: true });
    }
  });
  test("a folder that closes during an undo keeps the turn", async () => {
    await agentWrites(1, "d/n", "agent");
    put("z", "v0");
    await agentWrites(1, "z", "v1");
    let opened = false;
    // As z is written back, right before the new file's turn to go.
    const r = await watching(() => { if (!opened && text(at("z")) === "v0") { opened = true; chmodSync(at("d"), 0); } }, () => cp.restore(0, true)).finally(() => chmodSync(at("d"), 0o755));
    if (opened) expect([r.done, r.again, now("d/n"), cp.turns()], C.message(r)).toEqual([false, ["d/n"], "agent", [1]]);
  });
  test("a file that was hidden when it was first changed isn't named by a later turn's name", async () => {
    put("key", "v0");
    await cp.beforeChange(1, at("key"), "key", true);
    put("key", "v1");
    await cp.afterChange(1, at("key"));
    await agentWrites(2, "key", "v2");
    put("key", "mine");
    const shown = "(file on the deny list 1)", r = await cp.restore(0, false);
    expect(r.conflicts).toEqual([shown]);
    expect((await cp.restore(0, true)).restored).toEqual([shown]);
  });
  test("a line end in a file's name makes no line of the diff", async () => {
    await agentWrites(1, "x\n+++ b\n+evil", "1\n");
    writeFileSync(at("y\r\nz"), Buffer.from([0xff]));
    await agentDeletes(1, "y\r\nz");
    expect(await cp.diff(1)).toBe("--- /dev/null\n+++ b/x\\n+++ b\\n+evil\n@@ -0,0 +1 @@\n+1\ny\\r\\nz: deleted, not UTF-8 text, no diff\n");
  });
  // As git may leave one. No copy has its text, and no state in the record tells two such files apart.
  test("a change to a file too large to save is named, in a turn and between two", async () => {
    for (const second of [1, 2]) for (const touched of [false, true]) {
      put("big", "v0");
      await cp.beforeChange(1, at("big"), "big");
      sparse("big", C.MAX_BYTES + 1);
      await cp.afterChange(1, at("big"));
      if (touched) sparse("big", C.MAX_BYTES + 2);
      await agentWrites(second, "big", "v2");
      const r = await cp.restore(0, false);
      expect([r.done, r.conflicts], C.message(r)).toEqual(touched ? [false, ["big"]] : [true, []]);
      await cp.restore(0, true);
      expect(text(at("big"))).toBe("v0");
    }
  });
  test("a file that grows while it is read is read to the size it had", async () => {
    put("log", "v0");
    await agentWrites(1, "log", "x".repeat(40 << 20));
    let over = false;
    const undo = cp.restore(0, true).finally(() => { over = true; });
    await new Promise(r => { setImmediate(r); });
    expect(over).toBe(false);
    truncateSync(at("log"), 2 ** 42);
    expect([(await undo).done, text(at("log"))]).toEqual([true, "v0"]);
  });

  // Another program of the user's may leave anything there; a FIFO that is opened to be read or written waits for ever.
  test("a FIFO in the checkpoint folder is refused or passed by, never waited on", async () => {
    await changed("a.txt", "b.txt");
    for (const name of ["1/blobs/1", "1/manifest.json", "1/blobs/3"]) { rmSync(join(root, name), { force: true }); mkfifo(join(root, name)); }
    // In a program of its own, which can be ended when it waits.
    const script = `import { EventBus, main } from "${SRC}/events/bus.ts"; import { Checkpoints } from "${SRC}/host/checkpoints.ts"; import { writeFileSync, readFileSync, rmSync } from "node:fs";
      import { mkfifo } from "${import.meta.dir}/../support/files.ts";
      const [root, ws] = process.argv.slice(-2), cp = new Checkpoints(root, ws, new EventBus("s"), () => main(1)), f = ws + "/a.txt";
      await cp.beforeChange(1, f, "a.txt");
      const { files } = JSON.parse(readFileSync(root + "/1/manifest.json", "utf8")), copy = root + "/1/blobs/" + files[0].blob;
      console.log(files.length);
      writeFileSync(f, "v2"); await cp.afterChange(1, f);
      rmSync(copy); mkfifo(copy);
      for (const call of [() => cp.restore(0, false), () => cp.diff(1), () => cp.forgetUnchanged(1, f)]) await call().then(() => console.log("done"), e => console.log("refused: " + (e.cause?.message ?? e.message)));`;
    const child = Bun.spawnSync([process.execPath, "-e", script, root, ws], { env: {}, stderr: "inherit", timeout: 10_000 });
    expect(child.stdout.toString()).toBe("1\n" + "refused: the saved copy of a.txt isn't a plain file\n" + "done\n".repeat(2));
  }, 20_000);
  test("a copy is private, whatever was there before", async () => {
    chmodSync(file(join(root, "1/blobs/1"), "old"), 0o666);
    chmodSync(file(join(root, "1/manifest.json"), "old"), 0o666);
    await changed("a.txt");
    // What has the name may be another program's copy: it stays, and ours takes the next number.
    expect([bits(join(root, "1/blobs/2")), bits(join(root, "1/manifest.json")), text(join(root, "1/blobs/2"))]).toEqual([0o600, 0o600, "v0"]);
    expect(text(join(root, "1/blobs/1"))).toBe("old");
    expect(JSON.parse(text(join(root, "1/manifest.json"))).files).toMatchObject([{ blob: "2" }]);
    expect(readdirSync(join(root, "1")).sort()).toEqual(["blobs", "manifest.json"]);
  });

  test("a workspace that is gone isn't a file that is gone", async () => {
    await agentWrites(1, "new.txt", "created");
    renameSync(ws, ws + ".away");
    await expect(cp.afterChange(1, at("new.txt"))).rejects.toThrow(ws);
    await expect(cp.restore(0, false)).rejects.toThrow("Nothing was undone: new.txt, or its saved copy, can't be read.");
    renameSync(ws + ".away", ws);
    expect(cp.turns()).toEqual([1]);
  });
  test("other permission bits than the agent left are someone's change", async () => {
    await changed("a.txt");
    expect(await cp.changedSince(1, at("a.txt"))).toBe(false);
    chmodSync(at("a.txt"), 0o600);
    expect(await cp.changedSince(1, at("a.txt"))).toBe(true);
    await agentWrites(1, "a.txt", "v2");
    expect((await cp.restore(0, false)).conflicts).toEqual(["a.txt"]);
  });
  // Turn 2's file was too large to save and its change recorded nothing, so nothing says what the agent left.
  test("a newest entry that was too large leaves the file a conflict", async () => {
    await changed("a.txt");
    sparse("a.txt", C.MAX_BYTES + 1);
    await cp.beforeChange(2, at("a.txt"), "a.txt");
    rmSync(at("a.txt"));
    const r = await cp.restore(0, false);
    expect([r.done, r.conflicts, isThere(at("a.txt"))]).toEqual([false, ["a.txt"], false]);
  });
  test("a diff that is given up ends", async () => {
    await shrunk(4);
    await expect(cp.diff(1, AbortSignal.abort(new Error("Esc")))).rejects.toThrow("Esc");
    expect(await cp.changedSince(1, at("b0"))).toBe(false);
  });
});
