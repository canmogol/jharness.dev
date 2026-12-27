import { describe, expect, test } from "bun:test";
import { lock, locked } from "../../src/host/filelocks.ts";

const on = new AbortController().signal;
describe("the lock of files", () => {
  test("two that want the same files in another order don't block each other", async () => {
    const order: string[] = [], both = (name: string, ...paths: string[]) => locked(paths, on, async () => { order.push(name); await Bun.sleep(1);
      order.push(name);
      });
    await Promise.all([both("1", "/a", "/b"), both("2", "/b", "/a"), both("3", "/b", "/b"), both("4", "/a")]);
    expect(order.length).toBe(8);
    // Whoever has a file has it alone.
    const with12 = order.filter(n => n === "1" || n === "2");
    expect(with12[0]).toBe(with12[1]!);
  }, 5000);
  test("a wait ends with its run, and its turn goes to the next one", async () => {
    const first = await lock(["/b"], on), stop = new AbortController(), given = lock(["/a", "/b", "/c"], stop.signal), next = lock(["/a", "/b"], on);
    await Bun.sleep(1);
    stop.abort();
    await expect(given).rejects.toThrow("interrupted");
    // What it had already is free at once.
    let had = false;
    const a = next.then(go => { had = true; return go; });
    await Bun.sleep(5);
    expect(had).toBe(false);
    first();
    (await a)();
    (await lock(["/a", "/b", "/c"], on))();
    await expect(lock(["/a"], stop.signal)).rejects.toThrow("interrupted");
    (await lock(["/a"], on))();
  }, 5000);
  test("a file is free again after a failure, and letting go twice lets no one else's go", async () => {
    await expect(locked(["/a"], on, async () => { throw new Error("no"); })).rejects.toThrow("no");
    const first = await lock(["/a"], on);
    first();
    const second = await lock(["/a"], on);
    first();
    let third = false;
    const waiting = lock(["/a"], on).then(go => { third = true; return go; });
    await Bun.sleep(5);
    expect(third).toBe(false);
    second();
    (await waiting)();
  });
});
