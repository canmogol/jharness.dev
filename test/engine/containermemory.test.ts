// Spec 247: in a container with a memory limit agent code gets what JHarness doesn't keep for itself, whoever it runs for, and never more than the settings say.
import { afterEach, describe, expect, test } from "bun:test";
import { Engine, heapWithin, NO_SCOPE, noScope, PROFILES } from "../../src/engine/engine.ts";
import { MB, memoryLimitForTests, type MemoryLimit } from "../../src/events/memorylimit.ts";
import { ENGINE, files } from "../support/engine.ts";

const LINUX = process.platform === "linux";
export const limited = (mb: number, container = true): MemoryLimit => ({ bytes: mb * MB, fits: mb * MB, version: 2, folder: "/nowhere", container });
afterEach(() => memoryLimitForTests(undefined));

test("the heap limit is the smaller of the setting and what is left, and at least 64 MB", () => {
  const heap = (mb: number | null, setting: number): number => heapWithin(setting * MB, mb === null ? null : limited(mb)) / MB;
  expect([512, 384, 383, 300, 200, 192, 191, 150, 40].map(mb => heap(mb, 256))).toEqual([256, 256, 255, 172, 72, 64, 64, 64, 64]);
  expect([null, 100_000].map(mb => heap(mb, 256)), "nothing changes").toEqual([256, 256]);
  expect(heap(1024, 1500), "a setting above it").toBe(896);
  expect([heap(150, 16), heap(null, 16)], "a setting below 64 MB stays").toEqual([16, 16]);
});

describe.if(LINUX)("a run", () => {
  const BOMB = "const a = []; for (;;) a.push(new Array(1e4).fill(a.length));";
  const run = async (e: Engine, code = BOMB): Promise<string> => { const r = await e.run(code, files); return r.value ?? `${r.limit}: ${r.error}`; };
  test("ends at that limit, which it names; the next one works, and one after the pod got more has more", async () => {
    memoryLimitForTests(limited(200));
    const e = new Engine(PROFILES.main, { program: ENGINE, cgroup: "none" });
    try {
      expect(await run(e)).toBe(`sandbox.MaxHeapMemory: Maximum heap memory limit of ${72 * MB} bytes exceeded.`);
      expect(await run(e, "6 * 7")).toBe("42");
      memoryLimitForTests(limited(240));
      expect(await run(e)).toContain(`limit of ${112 * MB} bytes`);
      memoryLimitForTests(null);
      expect(await run(e)).toContain(`limit of ${256 * MB} bytes`);
    } finally { e.close(); }
  }, 60_000);
  test("without systemd it says whose limit holds, once, and what it said before where there is none", async () => {
    const said: string[] = [], e = (): Engine => new Engine(PROFILES.main, { program: ENGINE, spare: false, scopeProgram: "/no/such/program", onNotice: n => { said.push(n); } });
    for (const l of [limited(1024), limited(4096, false), null]) {
      memoryLimitForTests(l);
      const one = e();
      try { expect(await run(one, "6 * 7")).toBe("42"); await run(one, "1"); } finally { one.close(); }
    }
    expect(said).toEqual([
      "Agent code has no memory limit of its own from the system here. JHarness watches it, and the container's limit of 1,024 MB holds for all of it together.",
      "Agent code has no memory limit of its own from the system here. JHarness watches it, and the limit of 4,096 MB on this session holds for all of it together.",
      NO_SCOPE]);
    expect(noScope(null)).toBe(NO_SCOPE);
  });
});
