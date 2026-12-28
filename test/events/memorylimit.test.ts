// Spec 247: what JHarness may use of the machine's memory, on made-up folders as the kernel, Docker and Kubernetes lay them out, and on the real ones.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { MARGIN, MB, memoryLimit, oomKills, OWN, use, type MemoryLimit } from "../../src/events/memorylimit.ts";
import { inFirstNamespace } from "../../src/events/pidnamespace.ts";
import { cleanUp, file, temp } from "../support/help.ts";

afterEach(cleanUp);
const LINUX = process.platform === "linux", HUGE = "9223372036854771712";
/** A system: its files under a folder, by their paths. A machine of 8 GB without swap, unless they say otherwise. */
function system(files: Record<string, string | number>): string {
  const root = temp();
  for (const [path, text] of Object.entries({ "proc/meminfo": "MemTotal:        8388608 kB\nMemFree: 1 kB\nSwapTotal: 0 kB\nSwapFree:               0 kB\n", ...files }))
    file(join(root, path), text + "\n");
  return root;
}
const V2 = "sys/fs/cgroup/", V1 = "sys/fs/cgroup/memory/", v2 = { [V2 + "cgroup.controllers"]: "cpu memory pids" };
const bytes = (files: Record<string, string | number>): number | null => memoryLimit(system(files))?.bytes ?? null;

describe("version 2", () => {
  test("in a cgroup namespace, as Docker and Kubernetes have it, the container's own file", () => {
    expect(bytes({ ...v2, "proc/self/cgroup": "0::/", [V2 + "memory.max"]: 512 * MB })).toBe(512 * MB);
  });
  test("without one, from its own folder upwards the smallest", () => {
    const at = { ...v2, "proc/self/cgroup": "0::/kubepods.slice/pod1/c1" }, own = V2 + "kubepods.slice/pod1/c1/memory.max", pod = V2 + "kubepods.slice/pod1/memory.max";
    expect(bytes({ ...at, [own]: 300 * MB, [pod]: 600 * MB })).toBe(300 * MB);
    expect(bytes({ ...at, [own]: 600 * MB, [pod]: 300 * MB })).toBe(300 * MB);
    expect(bytes({ ...at, [own]: "max", [pod]: 300 * MB }), "only a level above sets it").toBe(300 * MB);
    expect(bytes({ ...at, [own]: "max", [pod]: "max", [V2 + "kubepods.slice/memory.max"]: 700 * MB })).toBe(700 * MB);
    // The first folder has no such file.
    expect(bytes({ ...at, [own]: "max" })).toBeNull();
  });
  test("a path that isn't there, as one outside the container, is the folder's own", () => {
    for (const path of ["/docker/abc", "/../../other", "/"]) expect(bytes({ ...v2, "proc/self/cgroup": "0::" + path, [V2 + "memory.max"]: 256 * MB }), path).toBe(256 * MB);
  });
});

describe("version 1", () => {
  const cgroup = (path: string): Record<string, string> => ({ "proc/self/cgroup": `12:cpu,cpuacct:${path}\n5:memory:${path}\n1:name=systemd:${path}\n0::/system.slice` });
  test("the container's folder, mounted without its path", () => {
    expect(bytes({ ...cgroup("/kubepods/pod1/c1"), [V1 + "memory.limit_in_bytes"]: 512 * MB, [V1 + "memory.stat"]: "cache 0" })).toBe(512 * MB);
  });
  test("a level above, in sight or only in the kernel's sum of all levels", () => {
    expect(bytes({ ...cgroup("/a/b"), [V1 + "a/b/memory.limit_in_bytes"]: HUGE, [V1 + "a/memory.limit_in_bytes"]: 400 * MB, [V1 + "memory.limit_in_bytes"]: HUGE })).toBe(400 * MB);
    expect(bytes({ ...cgroup("/hidden"), [V1 + "memory.limit_in_bytes"]: HUGE, [V1 + "memory.stat"]: `cache 0\nhierarchical_memory_limit ${350 * MB}\ntotal_rss 5` })).toBe(350 * MB);
  });
  test("a path that leads out of the folder isn't followed", () => {
    expect(bytes({ ...cgroup("/.."), [V1 + "memory.stat"]: `hierarchical_memory_limit ${350 * MB}` })).toBe(350 * MB);
  });
  test("its number for no limit is none", () => {
    expect(bytes({ ...cgroup("/a"), [V1 + "a/memory.limit_in_bytes"]: HUGE, [V1 + "memory.limit_in_bytes"]: HUGE, [V1 + "memory.stat"]: `hierarchical_memory_limit ${HUGE}` })).toBeNull();
  });
});

describe("no limit", () => {
  test("max, more than the machine has, or files that say nothing", () => {
    const one = (max: string | number): number | null => bytes({ ...v2, "proc/self/cgroup": "0::/", [V2 + "memory.max"]: max });
    expect(one("max")).toBeNull();
    expect(one(8192 * MB + 4096)).toBeNull();
    // LXC tells a container its limit as the machine's memory.
    expect(one(8192 * MB)).toBe(8192 * MB);
    for (const odd of ["", "-1", "0", "12x", "NaN", "1e3"]) expect(one(odd), odd).toBeNull();
    expect(bytes({})).toBeNull();
    expect(bytes({ "proc/self/cgroup": "0::/" })).toBeNull();
    expect(bytes({ "proc/self/cgroup": "garbage\n\n5:memory" })).toBeNull();
  });
  test("a machine whose memory isn't known still has a limit", () => {
    const root = system({ ...v2, "proc/self/cgroup": "0::/", [V2 + "memory.max"]: 512 * MB });
    rmSync(join(root, "proc/meminfo"));
    expect(memoryLimit(root)?.bytes).toBe(512 * MB);
  });
});

describe("what is in use and can't be given back", () => {
  const limit = (files: Record<string, string | number>): MemoryLimit => memoryLimit(system(files))!;
  test("version 2: programs' memory, shared memory and the kernel's, not files", () => {
    const stat = `anon ${100 * MB}\nfile ${300 * MB}\nkernel ${20 * MB}\nshmem ${30 * MB}\nslab_reclaimable ${5 * MB}\nsock ${1 * MB}`,
      l = limit({ ...v2, "proc/self/cgroup": "0::/", [V2 + "memory.max"]: 512 * MB, [V2 + "memory.stat"]: stat });
    expect(use(l)).toBe((100 + 30 + 20 - 5 + 1) * MB);
    // Kernels before 5.18 have no sum of their own part.
    const old = `anon ${100 * MB}\nfile ${300 * MB}\nkernel_stack ${1 * MB}\npagetables ${2 * MB}\npercpu ${1 * MB}\nshmem ${30 * MB}\nslab_reclaimable ${5 * MB}\nslab_unreclaimable ${6 * MB}`;
    expect(use(limit({ ...v2, "proc/self/cgroup": "0::/", [V2 + "memory.max"]: 512 * MB, [V2 + "memory.stat"]: old }))).toBe(140 * MB);
  });
  test("version 1: the sums with the groups below", () => {
    const stat = `cache ${1 * MB}\nrss ${2 * MB}\nshmem 0\ntotal_cache ${200 * MB}\ntotal_rss ${90 * MB}\ntotal_shmem ${10 * MB}\ntotal_swap 0`;
    expect(use(limit({ "proc/self/cgroup": "5:memory:/x", [V1 + "memory.limit_in_bytes"]: 512 * MB, [V1 + "memory.stat"]: stat }))).toBe(100 * MB);
  });
  test("what fits: with swap that the group may use, more than the limit", () => {
    const meminfo = (free: number): Record<string, string> => ({ "proc/meminfo": `MemTotal: 8388608 kB\nSwapTotal: 4194304 kB\nSwapFree: ${free * 1024} kB` }),
      at = { ...v2, "proc/self/cgroup": "0::/", [V2 + "memory.max"]: 512 * MB, [V2 + "memory.stat"]: `anon ${100 * MB}\nshmem 0\nkernel 0\nslab_reclaimable 0`, [V2 + "memory.swap.current"]: 50 * MB };
    expect(limit(at).fits, "a machine without swap").toBe(512 * MB);
    expect(limit({ ...at, ...meminfo(4096), [V2 + "memory.swap.max"]: 0 }).fits).toBe(512 * MB);
    expect(limit({ ...at, ...meminfo(4096), [V2 + "memory.swap.max"]: 512 * MB }).fits).toBe(1024 * MB);
    expect(limit({ ...at, ...meminfo(4096), [V2 + "memory.swap.max"]: "max" }).fits, "what is free, and what it has already").toBe((512 + 4096 + 50) * MB);
    expect(limit({ ...at, ...meminfo(100), [V2 + "memory.swap.max"]: 512 * MB }).fits).toBe((512 + 100 + 50) * MB);
    expect(use(limit({ ...at, ...meminfo(4096), [V2 + "memory.swap.max"]: 512 * MB }))).toBe(150 * MB);
  });
  test("a file that is gone says nothing", () => {
    expect(use(limit({ ...v2, "proc/self/cgroup": "0::/", [V2 + "memory.max"]: 512 * MB }))).toBeNull();
  });
});

test("the kernel's kills are counted in the file of each version", () => {
  const v1 = memoryLimit(system({ "proc/self/cgroup": "5:memory:/x", [V1 + "memory.limit_in_bytes"]: 512 * MB, [V1 + "memory.oom_control"]: "oom_kill_disable 0\nunder_oom 0\noom_kill 3" }))!;
  expect(oomKills(v1)).toBe(3);
  const v2s = memoryLimit(system({ ...v2, "proc/self/cgroup": "0::/", [V2 + "memory.max"]: 512 * MB, [V2 + "memory.events"]: "low 0\nhigh 0\nmax 9\noom 5\noom_kill 2\noom_group_kill 1" }))!;
  expect(oomKills(v2s)).toBe(2);
});
test("whose limit it is shows in the process namespace", () => {
  const l = memoryLimit(system({ ...v2, "proc/self/cgroup": "0::/", [V2 + "memory.max"]: 512 * MB }))!;
  expect(l.container).toBe(!inFirstNamespace());
});
test("the parts of a limit", () => {
  expect(OWN).toBe(128 * MB);
  expect([200, 640, 1024, 8192].map(l => Math.round(MARGIN(l * MB) / MB))).toEqual([64, 64, 102, 819]);
});

// In a container, in a scope with a limit, or on a computer without: what the kernel's own files say, read by hand.
test("the real system's", () => {
  if (!LINUX) return expect(memoryLimit()).toBeNull();
  const l = memoryLimit(), path = readFileSync("/proc/self/cgroup", "utf8").trim().split("\n").at(-1)!.split(":")[2]!;
  if (l === null) return;
  expect(l.bytes).toBeGreaterThan(MB);
  expect(l.folder).toStartWith("/sys/fs/cgroup");
  expect(use(l)).toBeGreaterThan(MB);
  expect(use(l)!).toBeLessThan(l.fits);
  if (l.version === 2 && l.folder.endsWith(path)) expect(readFileSync(l.folder + "/memory.max", "utf8").trim()).toBe(String(l.bytes));
});
