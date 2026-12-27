// Races with a second process that swaps files and folders for links to a folder outside the workspace, as fast as it can, while the host
// reads, writes, moves, deletes and undoes there. Nothing outside may ever be read or changed. The same races are won against careless
// code that looks at the path first and then uses it, which shows that they can be.
import { afterEach, describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventBus, main } from "../../src/events/bus.ts";
import { FileError, Folder } from "../../src/events/safefs.ts";
import { inSlices } from "../../src/events/slices.ts";
import { Checkpoints, rootFor } from "../../src/host/checkpoints.ts";
import * as Plain from "../../src/host/plainfiles.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { swapper } from "../support/swapper.ts";

afterEach(cleanUp);
const SECRET = "outside, never read or changed";
/** How long each race goes on; JHARNESS_RACE_MS makes it longer. */
const RACE_MS = Number(process.env["JHARNESS_RACE_MS"] ?? 600), CONTROL_MS = 60_000;
interface Place { ws: string; stage: string; f: string; outside: string }
function place(): Place {
  const top = temp(), stage = dir(top, "stage"), ws = dir(top, "ws"), outside = dir(stage, "outside");
  file(join(outside, "f"), SECRET);
  return { ws, stage, outside, f: file(join(ws, "d/f"), "plain") };
}
/** What is outside: every name, its text, bits and time. */
const outsideNow = ({ outside }: Place): string => JSON.stringify(readdirSync(outside).map(n => {
  const p = join(outside, n), s = lstatSync(p, { bigint: true });
  return [n, s.isFile() ? readFileSync(p, "utf8") : "", String(s.mode), String(s.mtimeNs)];
}));

type Step = (p: Place, i: number) => void | Promise<void>;
/** Whether an error is a refusal, or says that what was asked for is gone by now. */
function refusal(e: unknown): boolean {
  for (let x = e; x instanceof Error; x = x.cause) if (x instanceof Plain.NotPlain || x instanceof FileError || x.message.endsWith(" is gone")) return true;
  return false;
}
type Count = { went: number; refused: number };
/** How much longer a race may go on, on a machine where the two seldom meet. */
const MORE_MS = 15_000;
/** Runs `step` against the swapper for a while, and on until `enough`: what happened is asked of any machine, how often isn't. */
async function race(swap: string, step: Step, enough: (c: Count) => boolean): Promise<Count> {
  const p = place(), before = outsideNow(p), count = { went: 0, refused: 0 };
  await using _ = await swapper(swap, p.stage, p.ws);
  for (let i = 0, end = performance.now() + RACE_MS; performance.now() < end || !enough(count) && performance.now() < end + MORE_MS; i++) {
    try { await step(p, i); count.went++; }
    catch (e) { if (!refusal(e)) throw e; count.refused++; }
    if (i % 50 === 0) expect(outsideNow(p)).toBe(before);
  }
  expect(outsideNow(p)).toBe(before);
  return count;
}
const notSecret = (b: Uint8Array | string | null): void => expect(String(b)).not.toContain(SECRET);
const save: Step = ({ ws, f }, i) => Plain.save(ws, f, Buffer.from("new " + i), i % 2 ? null : 0o666);

describe("races", () => {
  const RACES: [what: string, swaps: string[], Step][] = [
    ["read", ["folder", "file", "both"], ({ ws, f }) => notSecret(Plain.read(ws, f))],
    ["keep", ["both"], ({ ws, f }) => notSecret(Plain.keep(ws, f)?.data ?? null)],
    ["open", ["both"], ({ ws, f }) => { using o = Plain.openForReading(ws, f); notSecret(o.read(0, 100)); }],
    ["save", ["folder", "file", "names", "temporaries"], save],
    ["write", ["both", "names", "temporaries"], ({ ws, f }, i) => void Plain.write(ws, f, Buffer.from("edit " + i), !Plain.exists(f), { permissions: 0o666 })],
    ["create, in new folders", ["folder"], ({ ws }, i) => { Plain.write(ws, join(ws, `d/n${i % 40}/m/x`), Buffer.from("x"), true); }],
    ["remove", ["folder", "file", "names"], (p, i) => i % 2 && Plain.exists(p.f) ? Plain.remove(p.ws, p.f, true) : save(p, i)],
    ["removeFolder", ["folder"], ({ ws }) => { mkdirSync(join(ws, "d/sub"), { recursive: true }); Plain.removeFolder(ws, join(ws, "d/sub")); }],
    ["move", ["both"], ({ ws, f }) => {
      const kept = Plain.keep(ws, f);
      if (kept === null) return;
      notSecret(kept.data);
      Plain.write(ws, join(ws, "d/moved"), kept.data, !Plain.exists(join(ws, "d/moved")), { permissions: kept.permissions });
      Plain.remove(ws, f, true);
    }],
  ];
  // removeFolder's own setting up goes by path, so it makes an empty folder outside now and then: only names that were there count.
  for (const [what, swaps, step] of RACES) for (const swap of swaps)
    test(`${what}, ${swap} swapped`, async () => {
      const least = swap === "names" || swap === "temporaries" ? 0 : 1;
      const { went, refused } = what === "removeFolder" ? await raceRemovingFolders() : await race(swap, step, c => c.went > 0 && c.refused >= least);
      expect(went).toBeGreaterThan(0);
      expect(refused).toBeGreaterThanOrEqual(least);
    }, RACE_MS + 20_000);

  /** Folders that lie both in `d` and outside, where they must stay. */
  async function raceRemovingFolders(): Promise<{ went: number; refused: number }> {
    const p = place(), count = { went: 0, refused: 0 }, names = Array.from({ length: 500 }, (_, i) => "s" + i);
    for (const n of names) { mkdirSync(join(p.ws, "d", n)); mkdirSync(join(p.outside, n)); }
    await using _ = await swapper("folder", p.stage, p.ws);
    for (const n of names) for (let done = false; !done;) {
      try { Plain.removeFolder(p.ws, join(p.ws, "d", n)); done = true; count.went++; }
      catch (e) { if (!refusal(e)) throw e; count.refused++; }
    }
    expect(names.filter(n => !lstatSync(join(p.outside, n), { throwIfNoEntry: false })?.isDirectory())).toEqual([]);
    return count;
  }

  test.each(["folder", "both", "names"])("checkpoints and undo, %s swapped", async swap => {
    let cp: Checkpoints | null = null, undone = 0;
    const { went } = await race(swap, async (p, i) => {
      cp ??= new Checkpoints(rootFor(join(p.stage, "home"), p.ws, "s"), p.ws, new EventBus("s"), () => main(1));
      try {
        await cp.beforeChange(1, p.f, "d/f");
        await save(p, i);
        await cp.afterChange(1, p.f);
        if (swap !== "names") notSecret(await cp.diff(1));
      } finally { if ((await cp.restore(0, true)).done) undone++; }
    }, c => c.went > 0 && undone > 0);
    expect(went).toBeGreaterThan(0);
    expect(undone).toBeGreaterThan(0);
  }, RACE_MS + 20_000);

  test("a tree being deleted", async () => {
    const p = place(), before = outsideNow(p);
    await using _ = await swapper("folder", p.stage, p.ws);
    for (let i = 0, end = performance.now() + RACE_MS; performance.now() < end; i++) {
      // It may take the link instead of the folder; then the folder is still with the swapper.
      try { for (let n = 0; n < 20; n++) writeFileSync(join(p.ws, "d", "t" + n), "", { flag: "wx" }); } catch { /* swapped away */ }
      for (let n = 0; n < 20; n++) rmSync(join(p.outside, "t" + n), { force: true });
      await inSlices(Folder.deletingTree(join(p.ws, "d")));
      try { mkdirSync(join(p.ws, "d")); } catch { /* the swapper has put it back */ }
    }
    expect(JSON.parse(outsideNow(p)).filter(([n]: string[]) => n === "f")).toEqual(JSON.parse(before));
  }, RACE_MS + 20_000);
});

describe("races against careless code", () => {
  /** Looks where the path leads, as the file policy does, and uses it a moment later: up to a fifth of a millisecond. */
  const careless = (p: Place, use: (path: string) => void): void => {
    if (realpathSync(p.f) !== p.f || !lstatSync(p.f).isFile()) return;
    for (const end = performance.now() + Math.random() / 5; performance.now() < end;);
    use(p.f);
  };
  const LOST: [what: string, swap: string, use: (path: string) => boolean, lost: (p: Place) => boolean][] = [
    ["read", "folder", path => readFileSync(path, "utf8") === SECRET, () => false],
    ["read", "file", path => readFileSync(path, "utf8") === SECRET, () => false],
    ["write", "folder", path => { writeFileSync(path, "changed"); return false; }, p => readFileSync(join(p.outside, "f"), "utf8") !== SECRET],
    ["write", "names", path => { writeFileSync(path, "changed"); return false; }, p => readFileSync(join(p.outside, "f"), "utf8") !== SECRET],
    ["delete", "folder", path => { unlinkSync(path); return false; }, p => !readdirSync(p.outside).includes("f")],
  ];
  test.each(LOST)("%s, %s swapped: something outside is reached", async (_, swap, use, lost) => {
    const p = place();
    await using _s = await swapper(swap, p.stage, p.ws);
    let reached = false;
    for (const end = performance.now() + CONTROL_MS; !reached && performance.now() < end;) {
      try { careless(p, path => { reached ||= use(path); }); }
      catch { /* swapped away, or deleted by the last round */ }
      try { if (!reached && !lstatSync(p.f, { throwIfNoEntry: false })) writeFileSync(p.f, "plain", { flag: "wx" }); } catch { /* the same */ }
      reached ||= lost(p);
    }
    expect(reached).toBe(true);
  }, CONTROL_MS + 10_000);
});
