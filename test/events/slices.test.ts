import { AsyncLocalStorage } from "node:async_hooks";
import { expect, test } from "bun:test";
import { atOnce, inSlices } from "../../src/events/slices.ts";
import { longestWait } from "../support/holds.ts";

const busy = (ms: number): void => { for (const end = performance.now() + ms; performance.now() < end;); };
/** Work of `steps` steps of a millisecond; `each` sees every step. */
function* work(steps: number, each: () => void = () => {}): Generator<void, number> {
  for (let i = 0; i < steps; i++) { busy(1); each(); yield; }
  return steps;
}

test("short work is done before the call returns, and long work goes on later", async () => {
  await Bun.sleep(1);
  let steps = 0;
  const short = inSlices(work(2, () => { steps++; }));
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
  expect(longest).toBeLessThan(60);
});
test("short pieces one after another share it too", async () => {
  const { longest, turns } = await longestWait(async () => { for (let i = 0; i < 300; i++) await inSlices(work(1)); });
  expect(turns).toBeGreaterThan(5);
  expect(longest).toBeLessThan(60);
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
