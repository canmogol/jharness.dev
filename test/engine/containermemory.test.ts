// Spec 247: in a container with a memory limit agent code gets what JHarness doesn't keep for itself, whoever it runs for, and never more than the settings say.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Engine, heapWithin, NO_SCOPE, noScope, PROFILES } from "../../src/engine/engine.ts";
import { MB, memoryLimitForTests, type MemoryLimit } from "../../src/events/memorylimit.ts";
import { memoryWatch } from "../../src/events/memorywatch.ts";
import { ENGINE, engine, files } from "../support/engine.ts";
import { cleanUp, temp } from "../support/help.ts";

const LINUX = process.platform === "linux";
const limited = (mb: number, container = true): MemoryLimit => ({ bytes: mb * MB, fits: mb * MB, version: 2, folder: "/nowhere", container });
afterEach(() => { memoryLimitForTests(undefined); cleanUp(); });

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
  /** A container of 1,000 MB, of which this much is in use from now on. */
  function container(): { uses: (mb: number) => void; folder: string } {
    const folder = temp(), uses = (mb: number): void => writeFileSync(join(folder, "memory.stat"), `anon ${Math.floor(mb * MB)}\nshmem 0\nkernel 0\n`);
    uses(100);
    writeFileSync(join(folder, "memory.events"), "oom_kill 0\n");
    memoryLimitForTests({ bytes: 1000 * MB, fits: 1000 * MB, version: 2, folder, container: true });
    memoryWatch.forgetForTests();
    return { uses, folder };
  }
  const HOLDS = "const a = new Array(4e6).fill(1.5); api.stat('a.txt'); for (;;) a[0]++;";
  test("is ended before the container's memory runs out, and says so; the next one works", async () => {
    const { uses } = container(), { e, events } = engine({}, {}, { cgroup: undefined, scopeProgram: "/no/such/program" });
    try {
      const r = await e.run(HOLDS, (...a) => { uses(901); return files(...a); });
      expect(r).toMatchObject({ status: "limit", limit: "container.memory", value: null });
      expect(r.error).toMatch(/^Stopped: this container may use 1,000 MB of memory, and only 99 MB of it were left\. JHarness ended agent code, which held \d+ MB, the most of all that it runs, /);
      const [stopped] = events.filter(x => x.type === "memory.stopped");
      expect(stopped!.body).toMatchObject({ what: "agent code", usedBytes: 901 * MB, limitBytes: 1000 * MB, reason: r.error!.slice("Stopped: ".length) });
      expect(Number(stopped!.body["heldBytes"])).toBeGreaterThan(30 * MB);
      expect(events.filter(x => x.type === "sandbox.limit_exceeded")).toHaveLength(1);
      uses(100);
      expect(await e.run("6 * 7", files)).toMatchObject({ status: "ok", value: "42" });
    } finally { e.close(); }
  }, 30_000);
  test("the user is told when others hold the memory", async () => {
    const { uses } = container(), said: string[] = [], { e } = engine({ cpuMs: 1000 }, {}, { cgroup: undefined, scopeProgram: "/no/such/program", onNotice: n => { said.push(n); } });
    try { expect(await e.run("api.stat('a.txt'); for (;;);", (...a) => { uses(999.9); return files(...a); })).toMatchObject({ limit: "sandbox.MaxCPUTime" }); } finally { e.close(); }
    expect(said.at(-1)).toStartWith("This container's memory is nearly used up: 999 MB of 1,000 MB. What this JHarness runs holds only ");
  }, 30_000);
  test("the process gets the smaller heap too, by which the collector sizes its steps", async () => {
    memoryLimitForTests(limited(200));
    for (const spare of [true, false]) {
      const e = new Engine(PROFILES.main, { program: ENGINE, cgroup: "none", spare });
      try { expect(readFileSync(`/proc/${(await e.idle()).pids[0]}/cmdline`, "latin1")).toContain(`\0BUN_JSC_forceRAMSize\0${2 * 72 * MB}\0`); } finally { e.close(); }
    }
  });
  // On ordinary computers. In a program of its own, as what is found out about systemd holds for all of it; the stand-in for systemd-run starts the rest.
  test("where systemd gives each engine a limit nothing is watched", async () => {
    const { folder } = container(), at = temp(), program = join(at, "systemd-run");
    writeFileSync(program, '#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n', { mode: 0o755 });
    const src = JSON.stringify(import.meta.dir + "/../../src/"), host = Bun.spawnSync([process.execPath, "-e", `
      const { Engine, PROFILES } = await import(${src} + "engine/engine.ts"), { memoryWatch } = await import(${src} + "events/memorywatch.ts"), { memoryLimitForTests } = await import(${src} + "events/memorylimit.ts");
      memoryLimitForTests({ bytes: 1000 * 2 ** 20, fits: 1000 * 2 ** 20, version: 2, folder: ${JSON.stringify(folder)}, container: false });
      const said = [];
      for (const scopeProgram of [${JSON.stringify(program)}, "/no/such/program"]) {
        const e = new Engine(PROFILES.main, { program: ${JSON.stringify(ENGINE)}, spare: false, scopeProgram, onNotice: () => said.push("told") });
        said.push((await e.run("6 * 7", () => "{}")).value, memoryWatch.on);
        e.close();
      }
      console.log(JSON.stringify(said));`], { env: { PATH: "/usr/bin:/bin" }, stderr: "inherit" });
    expect(JSON.parse(host.stdout.toString())).toEqual(["42", false, "told", "42", true]);
  }, 30_000);
  test("that the system killed names the container's limit, not one that nobody set", async () => {
    const { folder } = container(), { e } = engine({}, {}, { cgroup: undefined, scopeProgram: "/no/such/program" });
    try {
      const r = await e.run(HOLDS, (...a) => {
        writeFileSync(join(folder, "memory.events"), "oom_kill 1\n");
        for (const p of locked()) process.kill(p, "SIGKILL");
        return files(...a);
      });
      expect(r).toMatchObject({ status: "limit", limit: "container.memory" });
      expect(r.error).toStartWith("Stopped: this container may use 1,000 MB of memory, and all of it was used up, so the system ended agent code.");
    } finally { e.close(); }
  }, 30_000);
  /** The engines of this process that agent code may be running in. */
  function locked(): number[] {
    const ps = Bun.spawnSync(["/bin/ps", "-axww", "-o", "pid=,comm=,args="], { env: {} }).stdout.toString().split("\n");
    return ps.filter(l => /^\s*\d+ \S*\s+\/engine cpu=/.test(l)).map(l => parseInt(l, 10)).filter(p => above(p).includes(process.pid));
  }
  function above(pid: number): number[] {
    let p;
    try { p = Number(/^PPid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))![1]); } catch { return []; } // another test's, which has just ended
    return p <= 1 ? [p] : [p, ...above(p)];
  }
});
