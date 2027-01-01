import { AsyncLocalStorage } from "node:async_hooks";
import { expect, test } from "bun:test";
import { Gathered } from "../../src/events/gathered.ts";
import { atOnce, inSlices } from "../../src/events/slices.ts";
import { Kept } from "../../src/cli/output.ts";
import { longestWait, objects } from "../support/holds.ts";

/** Processor time: a slice is 10, and without a share in it the two pieces of work below hold the thread for all their 1,000 and 300. */
const HELD = 150;
const busy = (ms: number): void => { for (const end = performance.now() + ms; performance.now() < end;); };
/** Work of `steps` steps of `ms` milliseconds; `each` sees every step. */
function* work(steps: number, each: () => void = () => {}, ms = 1): Generator<void, number> {
  for (let i = 0; i < steps; i++) { busy(ms); each(); yield; }
  return steps;
}

test("short work is done before the call returns, and long work goes on later", async () => {
  await Bun.sleep(1);
  let steps = 0;
  // Of no time at all, so that nothing but a very long stall ends the slice between the two.
  const short = inSlices(work(2, () => { steps++; }, 0));
  expect(steps).toBe(2);
  expect(await short).toBe(2);
  steps = 0;
  const long = inSlices(work(60, () => { steps++; }));
  expect(steps).toBeLessThan(60);
  expect(await long).toBe(60);
});
test("much work at once shares one slice", async () => {
  const { longest, turns } = await longestWait(() => Promise.all(Array.from({ length: 100 }, () => inSlices(work(10)))));
  expect(turns).toBeGreaterThan(20);
  expect(longest).toBeLessThan(HELD);
});
test("short pieces one after another share it too", async () => {
  const { longest, turns } = await longestWait(async () => { for (let i = 0; i < 300; i++) await inSlices(work(1)); });
  expect(turns).toBeGreaterThan(5);
  expect(longest).toBeLessThan(HELD);
});
test("short work isn't kept waiting by long work that began before", async () => {
  let ended = false;
  const long = inSlices(work(400)).then(() => { ended = true; });
  await Bun.sleep(1);
  await Promise.all(Array.from({ length: 5 }, () => inSlices(work(5))));
  expect(ended).toBe(false);
  await long;
});
test("an error is its own work's, and the rest goes on", async () => {
  function* fails(): Generator<void, void> { yield* work(30); throw new Error("mine"); }
  const all = await Promise.allSettled([inSlices(fails()), inSlices(work(40)), inSlices(fails())]);
  expect(all.map(r => r.status === "fulfilled" ? r.value : (r.reason as Error).message)).toEqual(["mine", 40, "mine"]);
});
test("work that is given up ends at its next pause, and closes what it holds", async () => {
  const stop = new AbortController();
  let steps = 0, closed = 0;
  function* holding(): Generator<void, void> { try { yield* work(10_000, () => { steps++; }); } finally { closed++; } }
  const given = inSlices(holding(), stop.signal);
  await Bun.sleep(30);
  stop.abort(new Error("Esc"));
  await expect(given).rejects.toThrow("Esc");
  expect([steps < 10_000, closed]).toEqual([true, 1]);
  await expect(inSlices(holding(), stop.signal)).rejects.toThrow("Esc");
  expect(atOnce(work(1))).toBe(1);
});
test("work goes on as the caller that started it, whoever shares its slice", async () => {
  const caller = new AsyncLocalStorage<string>();
  function* seen(): Generator<void, string[]> {
    const by = new Set<string>();
    for (let i = 0, until = performance.now() + 30; i < 100 || performance.now() < until; i++) { by.add(caller.getStore()!); yield; }
    return [...by];
  }
  expect(await Promise.all(["one", "two", "three"].map(c => caller.run(c, () => inSlices(seen()))))).toEqual([["one"], ["two"], ["three"]]);
});

test("a text in many small parts is the same text, asked for at any time", () => {
  for (const many of [0, 1, 2, 255, 256, 257, 1000, 100_000]) {
    const g = new Gathered();
    let want = "";
    for (let i = 0; i < many; i++) {
      const part = i % 7 === 0 ? "" : String(i) + "é😀\n".slice(i % 4);
      g.add(part);
      want += part;
      if (i % 9973 === 300) expect(g.text === want).toBeTrue();
    }
    expect([g.length, g.text === want, g.text === want]).toEqual([want.length, true, true]);
  }
});
test("very many parts are soon few", () => {
  for (const [to, add] of [[new Gathered(), (g, t) => (g as Gathered).add(t)], [new Kept(), (k, t) => (k as Kept).write(t)]] as [Gathered | Kept, (to: Gathered | Kept, t: string) => void][]) {
    const before = objects();
    for (let i = 0; i < 300_000; i++) add(to, "y" + i);
    expect(objects() - before, to.constructor.name).toBeLessThan(30_000);
    expect(to.text).toEndWith("y299998y299999");
  }
});
