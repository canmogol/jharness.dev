// The simulated clock moves only when the test moves it, and wakes waiters in a set order (spec 183, D-219); and the real one.
import { describe, expect, test } from "bun:test";
import { Bell, instant, sleep, SYSTEM, within } from "../../src/events/clock.ts";
import { SimClock } from "../support/simclock.ts";

describe("SimClockTest", () => {
  test("timeStandsStillUntilMoved", () => {
    const c = new SimClock(), t0 = c.now();
    expect(c.millis()).toBe(SimClock.START_MILLIS);
    expect(c.now()).toBe(t0);
    c.advance(1500);
    expect(c.now()).toBe(t0 + 1500);
    expect(c.millis()).toBe(SimClock.START_MILLIS + 1500);
    expect(c.elapsed).toBe(1500);
    expect(() => c.advance(-1)).toThrow(RangeError);
  });
  test("aSleepEndsOnlyWhenTimeReachesIt", async () => {
    const c = new SimClock(), t = c.task("sleeper", () => sleep(c, 100));
    await c.awaitQuiet(undefined, t);
    expect(c.parked).toBe(1);
    c.advance(99);
    await c.awaitQuiet(undefined, t);
    expect(t.alive, "woke before its time").toBe(true);
    c.advance(1);
    await t.done;
    expect(t.alive).toBe(false);
    expect(c.parked).toBe(0);
  });
  test("waitsOnALockEndAtTheirTimeOrOnANotify", async () => {
    const c = new SimClock(), bell = new Bell(), seen: string[] = [];
    let flag = false;
    const t = c.task("waiter", async () => {
      for (const end = c.now() + 1000; !flag && c.now() < end;) await bell.wait(c, end - c.now());
      seen.push(flag ? "notified" : "timed out");
      for (const end = c.now() + 1000; c.now() < end;) await bell.wait(c, end - c.now());
      seen.push("timed out at +" + c.elapsed);
    });
    await c.awaitQuiet(undefined, t);
    flag = true;
    bell.ring();
    await c.awaitQuiet(() => seen.length === 1, t);
    expect(seen, "a notify ends the wait with no time passing").toEqual(["notified"]);
    expect(c.parked, "the first wait left nothing on the clock").toBe(1);
    expect(c.advanceToNext()).toBe(true);
    await t.done;
    expect(seen).toEqual(["notified", "timed out at +1000"]);
  });
  test("equalDeadlinesWakeInTheOrderTheyStarted", async () => {
    for (let run = 0; run < 20; run++) {
      const c = new SimClock(), order: string[] = [];
      const tasks = ["a", "b", "c"].map(name => c.task(name, async () => { await sleep(c, 50); order.push(name); }));
      await c.runUntil("the three to wake", () => order.length === 3, undefined, ...tasks);
      expect(order).toEqual(["a", "b", "c"]);
      expect(c.elapsed).toBe(50);
    }
  });
  test("stepToEndsEveryWaitDueOnTheWayThenSetsTheTime", async () => {
    const c = new SimClock(), woke: number[] = [];
    const t = c.task("ticker", async () => { for (let i = 0; i < 3; i++) { await sleep(c, 30); woke.push(c.elapsed); } });
    await c.stepTo(75, undefined, t);
    expect(woke).toEqual([30, 60]);
    expect(c.elapsed).toBe(75);
    await expect(c.stepTo(10, undefined, t)).rejects.toThrow(RangeError);
    await c.stepTo(90, undefined, t);
    await t.done;
    expect(woke).toEqual([30, 60, 90]);
  });
  test("aJoinEndsWhenTheThreadEndsOrAtItsTime", async () => {
    const c = new SimClock(), release = Promise.withResolvers<void>(), worker = c.task("worker", () => release.promise);
    const joiner = c.task("joiner", () => within(c, 500, worker.done));
    await c.awaitQuiet(undefined, joiner);
    release.resolve();
    expect(await joiner.done).toBe(true);
    expect(c.elapsed, "the task's end ended the join, not time").toBe(0);
    const second = c.task("joiner-2", () => within(c, 500, new Promise(() => {})));
    await c.runUntil("the join to time out", () => !second.alive, undefined, second);
    expect(await second.done).toBe(false);
    expect(c.elapsed).toBe(500);
  });
  test("anInterruptEndsAWait", async () => {
    const c = new SimClock(), stop = new AbortController(), t = c.task("interrupted", () => sleep(c, 60_000, stop.signal));
    await c.awaitQuiet(undefined, t);
    stop.abort(new Error("interrupted"));
    await expect(t.done).rejects.toThrow("interrupted");
    await c.awaitQuiet(() => !t.alive);
    expect(c.parked).toBe(0);
    await expect(sleep(c, 0, stop.signal), "stopped before it began").rejects.toThrow("interrupted");
  });
  test("runUntilFailsWhenNothingWaitsAndTheConditionNeverHolds", async () => {
    await expect(new SimClock().runUntil("a miracle", () => false)).rejects.toThrow("nothing waits");
  });
  test("theSystemClockIsTheRealOne", async () => {
    const t0 = SYSTEM.now();
    await sleep(SYSTEM, 0);
    const bell = new Bell();
    expect(await bell.wait(SYSTEM, 0)).toBe(false);
    expect(await bell.wait(SYSTEM, 1)).toBe(false);
    expect(SYSTEM.now()).toBeGreaterThan(t0);
    expect(Math.abs(SYSTEM.millis() - Date.now())).toBeLessThan(60_000);
    expect(await within(SYSTEM, 10_000, Promise.reject(new Error("over")))).toBe(true);
  });
  test("a wait longer than setTimeout can take doesn't end at once", async () => {
    let fired = false;
    const cancel = SYSTEM.after(2 ** 31 + 5, () => { fired = true; });
    await Bun.sleep(20);
    cancel();
    expect(fired).toBe(false);
  });
});

test("times are written as Instant.toString writes them", () => {
  expect(instant(SimClock.START_MILLIS)).toBe("2026-01-01T00:00:00Z");
  expect(instant(SimClock.START_MILLIS + 120)).toBe("2026-01-01T00:00:00.120Z");
});
