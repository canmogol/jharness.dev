// Spec 247: how much memory a container lets JHarness and all it starts use together, and how much of it is in use. The kernel keeps both in the files of
// control groups, of version 2 or 1. A container has a folder of its own there, or sees it as the top one. Without a limit, or with one that the machine's
// memory doesn't reach, nothing is found and nothing changes.
import { readFileSync, statSync } from "node:fs";
import { inFirstNamespace } from "./pidnamespace.ts";

export const MB = 1 << 20;
/** What JHarness keeps for itself: agent code gets no more than the rest. */
export const OWN = 128 * MB;
/** How much must stay free of a limit; closer than that the watch ends a run (memorywatch.ts). */
export const MARGIN = (limit: number): number => Math.max(64 * MB, limit / 10);

export interface MemoryLimit {
  readonly bytes: number;
  /** With the swap that the group may use on top. */
  readonly fits: number;
  readonly version: 1 | 2;
  /** The folder of the group that sets it. */
  readonly folder: string;
  /** Whether it is a container's, not one on a session or a service of the machine itself. */
  readonly container: boolean;
}
/** For the user: 1,024 MB. */
export const inMb = (bytes: number): string => Math.floor(bytes / MB).toLocaleString("en-US") + " MB";

const read = (path: string): string | null => { try { return readFileSync(path, "latin1"); } catch { return null; } };
/** A size in a file; "max", which is none, is Infinity. Null when it says nothing. */
function size(path: string): number | null {
  const s = read(path)?.trim();
  return s === "max" ? Infinity : s !== undefined && /^\d+$/.test(s) ? Number(s) : null;
}
/** A field of a file of names and numbers, as memory.stat and /proc/meminfo are; 0 when it isn't there. */
const field = (text: string, name: string): number => {
  const at = ("\n" + text).indexOf(`\n${name} `);
  return at < 0 ? 0 : parseInt(text.slice(at + name.length + 1), 10) || 0;
};

/** The group's folder and those above it, the nearest first; the top one alone when its path isn't there, as it is outside the container. */
function levels(top: string, path: string): string[] {
  const parts = path.split("/").filter(p => p !== ""), own = [top, ...parts].join("/");
  if (parts.includes("..") || !(statSync(own, { throwIfNoEntry: false })?.isDirectory() ?? false)) return [top];
  return [...parts.map((_, i) => [top, ...parts.slice(0, parts.length - i)].join("/")), top];
}

let forced: MemoryLimit | null | undefined;
/** For tests: this limit, or none; undefined asks the system again. */
export function memoryLimitForTests(l: MemoryLimit | null | undefined): void { forced = l; }
/** The one that holds now. */
export const limitNow = (): MemoryLimit | null => forced === undefined ? memoryLimit() : forced;

/**
 * The smallest limit that holds for this process, or null without one. Read anew each time, as a pod's can be changed while it runs.
 *
 * @param root for tests: the folder that stands for /
 */
export function memoryLimit(root = ""): MemoryLimit | null {
  if (process.platform !== "linux") return null;
  try {
    const groups = (read(root + "/proc/self/cgroup") ?? "").split("\n").flatMap(l => { const g = /^\d+:([^:]*):(\/.*)$/.exec(l); return g ? [{ controllers: g[1]!.split(","), path: g[2]! }] : []; });
    // Where both versions are mounted, memory belongs to one of them.
    const old = groups.find(g => g.controllers.includes("memory")), own = old ?? groups.find(g => g.controllers[0] === "");
    if (own === undefined) return null;
    const version = old ? 1 : 2, all = levels(root + "/sys/fs/cgroup" + (old ? "/memory" : ""), own.path), file = old ? "/memory.limit_in_bytes" : "/memory.max";
    let folder = all[0]!, bytes = Infinity;
    for (const f of all) {
      const n = size(f + file);
      if (n !== null && n > 0 && n < bytes) [folder, bytes] = [f, n];
    }
    // Version 1 also tells the smallest of all levels, those above the container too.
    const sum = old ? field(read(all[0]! + "/memory.stat") ?? "", "hierarchical_memory_limit") : 0;
    if (sum > 0 && sum < bytes) bytes = sum;
    const machine = read(root + "/proc/meminfo") ?? "", kb = (name: string): number => field(machine, name + ":") * 1024;
    if (bytes === Infinity || bytes > (kb("MemTotal") || Infinity)) return null;
    // Version 1's limit for both together isn't there where the kernel counts no swap.
    const swap = old ? (size(folder + "/memory.memsw.limit_in_bytes") ?? bytes) - bytes : size(folder + "/memory.swap.max") ?? 0;
    const free = kb("SwapFree") + swapped(version, folder);
    return { bytes, fits: bytes + Math.max(0, Math.min(swap, free)), version, folder, container: !inFirstNamespace() };
  } catch { return null; } // such as for want of a free descriptor
}
const swapped = (version: 1 | 2, folder: string, stat = version === 1 ? read(folder + "/memory.stat") ?? "" : ""): number =>
  version === 1 ? field(stat, "total_swap") : size(folder + "/memory.swap.current") ?? 0;

/**
 * How much of it is in use and can't be given back: what programs hold, memory they share and files in memory, and the kernel's own part. Files from the disk
 * don't count, as the kernel lets go of them first. Null when it can't be told.
 */
export function use(l: MemoryLimit): number | null {
  const s = read(l.folder + "/memory.stat");
  if (s === null) return null;
  const n = (name: string): number => field(s, name), swap = l.fits > l.bytes ? swapped(l.version, l.folder, s) : 0;
  // The kernel's part can't be told from what it could give back there.
  if (l.version === 1) return n("total_rss") + n("total_shmem") + swap;
  // "kernel" is there since Linux 5.18.
  const kernel = n("kernel") > 0 ? n("kernel") - n("slab_reclaimable") : n("kernel_stack") + n("pagetables") + n("percpu") + n("slab_unreclaimable");
  return n("anon") + n("shmem") + kernel + n("sock") + swap;
}
/** How many processes the kernel has killed there so far for want of memory. */
export const oomKills = (l: MemoryLimit): number => field(read(l.folder + (l.version === 1 ? "/memory.oom_control" : "/memory.events")) ?? "", "oom_kill");
