// The parts of src/host/otherstext.ts that the undo tests (CheckpointsTest, UndoModelTest) don't reach: how it takes thousands of changes.
import { describe, expect, test } from "bun:test";
import { atOnce, inSlices } from "../../src/events/slices.ts";
import { ABSENT, OthersText, Steps, type Change } from "../../src/host/otherstext.ts";
import { fair, longestWait } from "../support/holds.ts";

const change = (all: Steps, path: string, found: string, left: string, more: Partial<Change> = {}): void => all.add({ path, found, left, ...more });

describe("OthersText", () => {
  test("a formatter's run over many files between two turns doesn't hold the thread", async () => {
    const FILES = 60_000, one = new Steps(), two = new Steps(), targets = new Map<string, string>(), names = Array.from({ length: FILES }, (_, i) => `src/${i}.ts`);
    for (const n of names) {
      targets.set(n, "v0");
      change(one, n, "v0", "v1", { first: true });
      change(two, n, "formatted", "v2", { first: true });
    }
    let o: OthersText | null = null;
    // The best of a few: a busy machine holds the thread too, and work that never pauses is never below its limit.
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      const { longest, took } = await longestWait(async () => { o = await inSlices(OthersText.following([[1, one], [2, two]], targets)); });
      waits.push(longest / fair(took));
    }
    expect(Math.min(...waits)).toBeLessThan(1);
    const start = performance.now();
    expect(names.every(n => o!.heldBy(n) && o!.undoMayBring(n) && !o!.gone(n))).toBe(true);
    // Each answer looks at its own file only; one that went through all would take minutes.
    expect(performance.now() - start).toBeLessThan(1000);
  });
  test("moves that stop half way, back and forth, don't double what is followed", () => {
    const all = new Steps();
    change(all, "a", ABSENT, "v1", { first: true });
    change(all, "a", "mine", "mine");
    for (let i = 0; i < 200; i++) all.copied(new Map([i % 2 === 0 ? ["a", "b"] : ["b", "a"]]));
    const o = atOnce(OthersText.following([[1, all]], new Map([["a", ABSENT], ["b", ABSENT]])));
    expect([o.heldBy("a"), o.heldBy("b")]).toEqual([true, true]);
  });
});
