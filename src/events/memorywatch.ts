// Spec 247: keeps all that runs in a container together within its memory limit. Past it the kernel ends a process of its choice, and in a pod the whole
// container, JHarness and its session too. So JHarness looks at what is in use while something runs, and ends the run that holds the most right before.
// One for the whole program: the engine and the process runner both start what it watches, and neither may import the other. The plan of spec 247 lists how it
// could do harm.
import { readdirSync, readFileSync, statfsSync, statSync } from "node:fs";
import { SYSTEM, type HostClock } from "./clock.ts";
import { inMb, limitNow, MARGIN, MB, oomKills, use, type MemoryLimit } from "./memorylimit.ts";

/** Why a run was ended, for its result, for the event memory.stopped, and for the user. */
export interface Ended { readonly what: string; readonly reason: string; readonly heldBytes: number; readonly usedBytes: number; readonly limitBytes: number }
export interface Run {
  /** For the user: npm, agent code. */
  readonly name: string;
  /** The process that holds all of it below: its bubblewrap. */
  readonly pid: number;
  /** Ends it at once; called once at most. */
  end(e: Ended): void;
  /** Tells the user something that isn't about this run. */
  tell(notice: string): void;
}
/** What it sees of the system. */
export interface Eyes {
  limit(): MemoryLimit | null;
  use(l: MemoryLimit): number | null;
  held(pids: readonly number[]): number[];
  oomKills(l: MemoryLimit): number;
}

/** The fastest that programs are expected to take memory, in a millisecond: four processes at once that do nothing else. */
const RATE = 8 * MB;
const LEAST_MS = 1, MOST_MS = 250;
const SOON_MS = 5;
/** How long it holds that others have so much that ending a run wouldn't help: counting what each run holds costs more than a look. */
const STUCK_MS = 250;
/** When to look again with so much left before the use matters. */
const wait = (left: number): number => Math.max(LEAST_MS, Math.min(MOST_MS, left / RATE));
/** An ended run gives its memory back at this rate at least, after a moment. */
const BACK = 2 * MB, BACK_MS = 100;
const AGAIN_MS = 10 * 60_000;
const NEEDS = "It needs less memory, such as with fewer parallel jobs or a smaller heap, or the container more";
const may = (l: MemoryLimit): string => l.container ? `this container may use ${inMb(l.bytes)} of memory` : `programs in this session may use ${inMb(l.bytes)} of memory together`;

export class MemoryWatch {
  readonly #eyes: Eyes;
  readonly #clock: HostClock;
  readonly #runs = new Set<Run>();
  /** Those that were ended and aren't gone yet. */
  readonly #going = new WeakSet<Run>();
  #on = false;
  #limit: MemoryLimit | null = null;
  #cancel: (() => void) | null = null;
  /** The last end, and until when its memory may still be on its way back. */
  #last: { readonly used: number; readonly until: number } | null = null;
  #told = -Infinity;
  #stuck = -Infinity;
  constructor(eyes: Eyes = { limit: limitNow, use, held, oomKills }, clock: HostClock = SYSTEM) { this.#eyes = eyes; this.#clock = clock; }

  /** From now on it looks. The engine says so once it knows that the system gives no run a limit of its own. */
  start(): void {
    if (this.#on) return;
    this.#on = true;
    if (this.#runs.size > 0) this.#begin();
  }
  /** @returns what to call when the run is over; it says why, when the system ended it for want of memory */
  add(r: Run): { over(): string | null } {
    this.#runs.add(r);
    if (this.#on) this.#begin();
    const l = this.#limit, before = l === null ? 0 : this.#eyes.oomKills(l);
    return { over: () => {
      this.#runs.delete(r);
      if (this.#runs.size === 0) this.#stop();
      return l === null || this.#eyes.oomKills(l) <= before ? null : `${may(l)}, and all of it was used up, so the system ended ${r.name}. ${NEEDS}`;
    } };
  }
  /** Reads the limit, which may be another than for the last run, and looks. */
  #begin(): void {
    this.#stop();
    this.#limit = this.#eyes.limit();
    if (this.#limit !== null) this.#next(0);
  }
  #stop(): void {
    this.#cancel?.();
    this.#cancel = null;
  }
  #next(ms: number): void {
    this.#cancel = this.#clock.after(ms, () => {
      let ms = MOST_MS;
      // Whatever goes wrong here, such as for want of a free descriptor, ends nothing.
      try { ms = this.#look(this.#limit!); } catch { /* it looks again */ }
      if (this.#runs.size > 0) this.#next(ms); else this.#cancel = null;
    });
  }
  /** One look; says when the next is due. */
  #look(l: MemoryLimit): number {
    const used = this.#eyes.use(l), margin = MARGIN(l.bytes), mark = l.fits - margin, high = mark + margin / 2;
    if (used === null) return MOST_MS;
    if (used <= mark) {
      this.#stuck = -Infinity;
      // What the last end gave back is back: whatever grows from now on is another.
      this.#last = null;
      return wait(mark - used);
    }
    const now = this.#clock.now(), last = this.#last;
    if (used <= high && now < this.#stuck) return wait(high - used);
    if (last !== null && now < last.until && used <= last.used + margin / 4) return SOON_MS;
    const runs = [...this.#runs].filter(r => !this.#going.has(r)), has = this.#eyes.held(runs.map(r => r.pid)), most = has.indexOf(Math.max(...has)), holds = has[most] ?? 0;
    // Where others hold so much that this wouldn't bring the use below one of the marks, a run would be ended for nothing, and the next one too.
    if (![mark, high].some(m => used > m && used - holds <= m)) {
      if (now - this.#told >= AGAIN_MS && runs.length > 0) {
        this.#told = now;
        runs[most]!.tell(`${l.container ? "This container's memory" : "The memory of this session"} is nearly used up: ${inMb(used)} of ${inMb(l.fits)}. What JHarness runs holds only `
          + `${inMb(has.reduce((a, b) => a + b, 0))} of it, so JHarness ends nothing; the system may end everything here.`);
      }
      this.#stuck = now + STUCK_MS;
      return used <= high ? wait(high - used) : STUCK_MS;
    }
    const r = runs[most]!;
    this.#going.add(r);
    this.#last = { used, until: now + BACK_MS + holds / BACK };
    r.end({ what: r.name, heldBytes: holds, usedBytes: used, limitBytes: l.bytes, reason: `${may(l)}, and only ${inMb(Math.max(0, l.fits - used))} of it were left. JHarness ended ${r.name}, `
      + `which held the most, ${inMb(holds)}, before the system would end everything here. ${NEEDS}` });
    return SOON_MS;
  }
}
/** The program's. */
export const memoryWatch = new MemoryWatch();

/** The kernel's number for a file system in memory. */
const TMPFS = 0x01021994;
/** What lies in the memory of a sandbox as files, by one of the processes in it: its own /tmp and /dev, not the machine's. */
function inFiles(pid: number): number {
  let sum = 0;
  for (const d of ["/tmp", "/dev"]) {
    try {
      const at = `/proc/${pid}/root${d}`, s = statfsSync(at);
      if (s.type === TMPFS && statSync(at).dev !== statSync(d).dev) sum += (s.blocks - s.bfree) * s.bsize;
    } catch { /* it has none, or nobody may look */ }
  }
  return sum;
}
/**
 * How many bytes each of these processes holds with all below it, from one pass over /proc: a run's own memory and swap, and what it shares, once. Files of
 * the disk that it has open don't count.
 */
export function held(pids: readonly number[]): number[] {
  if (pids.length === 0) return [];
  interface P { readonly pid: number; readonly own: number; readonly shared: number }
  const below = new Map<number, P[]>(), all = new Map<number, P>();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    let s: string;
    try { s = readFileSync(`/proc/${name}/status`, "latin1"); } catch { continue; } // it has just ended
    const kb = (field: string): number => { const at = s.indexOf(`\n${field}:`); return at < 0 ? 0 : parseInt(s.slice(at + field.length + 2), 10); };
    const p = { pid: Number(name), own: (kb("RssAnon") + kb("VmSwap")) * 1024, shared: kb("RssShmem") * 1024 }, parent = kb("PPid");
    all.set(p.pid, p);
    const of = below.get(parent);
    if (of) of.push(p); else below.set(parent, [p]);
  }
  return pids.map(pid => {
    const root = all.get(pid);
    if (root === undefined) return 0;
    const tree = [root];
    for (const p of tree) tree.push(...below.get(p.pid) ?? []);
    // bubblewrap itself is outside.
    const inside = tree[1]?.pid;
    return tree.reduce((n, p) => n + p.own, 0) + Math.max(inside === undefined ? 0 : inFiles(inside), ...tree.map(p => p.shared));
  });
}
