// Spec 247: keeps all that runs in a container together within its memory limit. Past it the kernel ends a process of its choice, and in a pod the whole
// container, JHarness and its session too. So JHarness looks at what is in use while something runs, and ends the run that holds the most right before.
// One for the whole program: the engine and the process runner both start what it watches, and neither may import the other. The plan of spec 247 lists how it
// could do harm.
import { readdirSync, readFileSync, statfsSync, statSync } from "node:fs";
import { cpus, setPriority } from "node:os";
import { SYSTEM, type HostClock } from "./clock.ts";
import { MARKED } from "./kin.ts";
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
/** Who holds how much right now, in bytes. */
export interface Count {
  /** Each run that was asked about. */
  readonly runs: readonly number[];
  /** The largest run of another JHarness in the same container. */
  readonly theirs: number;
  /** With another JHarness there: whether a process is just going, so that its memory may still count though nobody holds it. */
  readonly leaving: boolean;
}
/** What it sees of the system. */
export interface Eyes {
  limit(): MemoryLimit | null;
  use(l: MemoryLimit): number | null;
  count(pids: readonly number[]): Count;
  oomKills(l: MemoryLimit): number;
  /** Lets a run's processes wait for JHarness when both want a processor. */
  yields(pid: number): void;
}

/**
 * How much memory programs may take in a millisecond at most. It has to be more than any machine gives: with too little the next look comes after the memory is
 * gone, and the more room there was, the later. 5 to 18 MB were measured with four processors, the most on ARM64.
 */
export const rateFor = (processors: number): number => Math.max(32, 4 * processors) * MB;
const LEAST_MS = 1, MOST_MS = 250;
/** How long after a look its answer has its effect: the next look, the count and the kill. What grows meanwhile has to have room too. */
const AHEAD_MS = 4;
/** How long it holds that others have so much that ending a run wouldn't help: counting what each run holds costs more than a look. */
const STUCK_MS = 250;
/** How long another JHarness gets to end its own run, which is larger than ours. It sees the same as we do, a moment earlier or later. */
const THEIRS_MS = 10;
/** An ended run gives its memory back at this rate at least, after a moment. */
const BACK = 2 * MB, BACK_MS = 100;
const AGAIN_MS = 10 * 60_000, LIMIT_MS = 1000;
const NEEDS = "It needs less memory, such as with fewer parallel jobs or a smaller heap, or the container more";
const may = (l: MemoryLimit): string => l.container ? `this container may use ${inMb(l.bytes)} of memory`
  : `programs in this session may use ${inMb(l.bytes)} of memory together`;

export class MemoryWatch {
  readonly #eyes: Eyes;
  readonly #clock: HostClock;
  #rate: number;
  readonly #runs = new Set<Run>();
  /** Those that were ended and aren't gone yet. */
  readonly #going = new WeakSet<Run>();
  readonly #yielding = new WeakSet<Run>();
  #on = false;
  #limit: MemoryLimit | null = null;
  #limitAt = 0;
  #cancel: (() => void) | null = null;
  /** The look before, for how fast the use grows. */
  #seen: { readonly at: number; readonly used: number } | null = null;
  /** The last end, and until when its memory may still be on its way back. */
  #last: { readonly used: number; readonly until: number } | null = null;
  /** While another JHarness may act: until when, and the use at the last look. */
  #theirs: { readonly used: number; readonly until: number } | null = null;
  #told = -Infinity;
  #stuck = -Infinity;
  /** @param rate for tests; else by the machine's processors */
  constructor(eyes: Eyes = { limit: limitNow, use, count, oomKills, yields }, clock: HostClock = SYSTEM, rate = 0) {
    this.#eyes = eyes;
    this.#clock = clock;
    this.#rate = rate;
  }

  /** From now on it looks. The engine says so once it knows that the system gives no run a limit of its own. */
  start(): void {
    if (this.#on) return;
    this.#on = true;
    this.#rate ||= rateFor(cpus().length);
    if (this.#runs.size > 0) this.#begin();
  }
  get on(): boolean { return this.#on; }
  /** For tests, each with a container of its own: what was seen and told before is of another. */
  forgetForTests(): void {
    this.#last = this.#theirs = this.#seen = null;
    this.#told = this.#stuck = -Infinity;
  }
  /** @returns what to call when the run is over; it says why, when the system ended it for want of memory */
  add(r: Run): { over(): string | null } {
    this.#runs.add(r);
    if (this.#on) this.#begin();
    const l = this.#limit, before = l === null ? 0 : this.#eyes.oomKills(l);
    return { over: () => {
      this.#runs.delete(r);
      if (this.#runs.size === 0) this.#stop();
      return l === null || this.#eyes.oomKills(l) <= before ? null
        : `${may(l)}, and all of it was used up, so the system ended ${r.name}. ${NEEDS}`;
    } };
  }
  /** Reads the limit, which may be another than for the last run, and looks. Without one nothing more happens until the next run. */
  #begin(): void {
    this.#stop();
    this.#readLimit();
    if (this.#limit === null) return;
    for (const r of this.#runs) {
      if (this.#yielding.has(r)) continue;
      this.#yielding.add(r);
      this.#eyes.yields(r.pid);
    }
    this.#next(0);
  }
  #readLimit(): void {
    this.#limit = this.#eyes.limit();
    this.#limitAt = this.#clock.now();
  }
  #stop(): void {
    this.#cancel?.();
    this.#cancel = null;
  }
  #next(ms: number): void {
    this.#cancel = this.#clock.after(ms, () => {
      let ms = MOST_MS;
      // Whatever goes wrong here, such as for want of a free descriptor, ends nothing.
      try {
        // A pod's may be changed while it runs.
        if (this.#clock.now() - this.#limitAt >= LIMIT_MS) this.#readLimit();
        if (this.#limit !== null) ms = this.#look(this.#limit);
      } catch { /* it looks again */ }
      if (this.#runs.size > 0) this.#next(ms); else this.#cancel = null;
    });
  }
  /** When to look again with so much left before the use matters. */
  #wait(left: number): number { return Math.max(LEAST_MS, Math.min(MOST_MS, left / this.#rate)); }
  /** One look; says when the next is due. */
  #look(l: MemoryLimit): number {
    const used = this.#eyes.use(l), now = this.#clock.now(), margin = MARGIN(l.bytes), base = l.fits - margin, high = base + margin / 2;
    if (used === null) return MOST_MS;
    // The faster it grows, the earlier: what comes until the kill works has to fit too.
    const before = this.#seen,
      grows = before === null ? 0 : Math.max(0, used - before.used) / Math.max(1, now - before.at);
    this.#seen = { at: now, used };
    const mark = base - Math.min(AHEAD_MS * Math.min(grows, this.#rate), l.bytes / 4);
    if (used <= mark) {
      this.#stuck = -Infinity;
      // What the last end gave back is back: whatever grows from now on is another.
      this.#last = this.#theirs = null;
      return this.#wait(mark - used);
    }
    const last = this.#last;
    if (used <= high && now < this.#stuck) return this.#wait(high - used);
    if (last !== null && now < last.until && used <= last.used + margin / 4) return LEAST_MS;
    const runs = [...this.#runs].filter(r => !this.#going.has(r)), { runs: has, theirs, leaving } = this.#eyes.count(runs.map(r => r.pid)),
      most = has.indexOf(Math.max(...has)), holds = has[most] ?? 0;
    // Another JHarness's run is larger, or it has just ended one: that is its to do. As long as the use falls it is doing it.
    // Above the second mark there is only time for one look, to see whether it falls.
    if (theirs > holds || leaving) {
      const w = this.#theirs, falls = w === null || used < w.used;
      if (falls) this.#theirs = { used, until: now + THEIRS_MS };
      if (falls || used <= high && now < w.until) return LEAST_MS;
    }
    // Where others hold so much that this wouldn't bring the use below one of the marks, a run would be ended for nothing, and the next one too.
    // By the marks that stay: the one that comes earlier says when to act, not how much there is room for.
    if (used - holds > base && (used <= high || used - holds > high)) {
      if (now - this.#told >= AGAIN_MS && runs.length > 0) {
        this.#told = now;
        runs[most]!.tell(`${l.container ? "This container's memory" : "The memory of this session"} is nearly used up: ${inMb(used)} of ${inMb(l.fits)}. `
          + `What this JHarness runs holds only ${inMb(has.reduce((a, b) => a + b, 0))} of it, so it ends nothing; the system may end everything here.`);
      }
      this.#stuck = now + STUCK_MS;
      return used <= high ? this.#wait(high - used) : STUCK_MS;
    }
    const r = runs[most]!;
    this.#going.add(r);
    this.#last = { used, until: now + BACK_MS + holds / BACK };
    this.#theirs = null;
    // It is said of what this JHarness runs, as other programs may hold more.
    const why = theirs > holds ? `before the system would end everything here: another JHarness's run holds more, ${inMb(theirs)}, and wasn't ended in time`
      : "the most of all that it runs, before the system would end everything here";
    r.end({ what: r.name, heldBytes: holds, usedBytes: used, limitBytes: l.bytes,
      reason: `${may(l)}, and only ${inMb(Math.max(0, l.fits - used))} of it were left. `
        + `JHarness ended ${r.name}, which held ${inMb(holds)}, ${why}. ${NEEDS}` });
    return LEAST_MS;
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
/** A process, by what /proc says of it. */
export interface Listed {
  readonly pid: number;
  readonly parent: number;
  /** Its own memory, in swap too, and what it shares. */
  readonly own: number;
  readonly shared: number;
  /** One that has let go of its memory, which may take the kernel a while; not a dead one that only waits to be asked about. */
  readonly going: boolean;
  /** Whether it is a JHarness, or a bubblewrap that one started (kin.ts), under the same limit as this one: in a pod several containers may see each other. */
  readonly jharness: boolean;
  readonly marked: boolean;
}
function listed(): Listed[] {
  const all: Listed[] = [], group = (pid: string): string => readFileSync(`/proc/${pid}/cgroup`, "latin1"), here = group("self"),
    own = readFileSync("/proc/self/comm", "latin1").trim();
  for (const pid of readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const s = readFileSync(`/proc/${pid}/status`, "latin1"), name = s.slice(6, s.indexOf("\n")),
        at = (field: string): number => { const i = s.indexOf(`\n${field}:`); return i < 0 ? -1 : i + field.length + 2; },
        kb = (field: string): number => { const i = at(field); return i < 0 ? 0 : parseInt(s.slice(i), 10); };
      all.push({ pid: Number(pid), parent: kb("PPid"), own: (kb("RssAnon") + kb("VmSwap")) * 1024, shared: kb("RssShmem") * 1024,
        going: at("RssAnon") < 0 && !/^\s*[ZX]/.test(s.slice(at("State"), at("State") + 4)),
        jharness: name === own && group(pid) === here,
        marked: name === "bwrap" && MARKED.test(readFileSync(`/proc/${pid}/cmdline`, "latin1")) && group(pid) === here });
    } catch { /* it has just ended */ }
  }
  return all;
}
/**
 * How many bytes each of these processes holds with all below it, from one pass over /proc: a run's own memory and swap, and what it shares, once. Files of
 * the disk that it has open don't count. And the same of the largest sandbox that another JHarness has started.
 */
export function count(pids: readonly number[], all: readonly Listed[] = pids.length === 0 ? [] : listed(), self = process.pid): Count {
  const below = Map.groupBy(all, p => p.parent);
  const tree = (pid: number): Listed[] => {
    const t = all.filter(p => p.pid === pid);
    for (const p of t) t.push(...below.get(p.pid) ?? []);
    return t;
  };
  const holds = (pid: number): number => {
    const t = tree(pid);
    // bubblewrap itself is outside.
    const inside = t[1]?.pid;
    return t.reduce((n, p) => n + p.own, 0) + Math.max(0, inside === undefined ? 0 : inFiles(inside), ...t.map(p => p.shared));
  };
  const ours = new Set(tree(self).map(p => p.pid)), others = all.filter(p => !ours.has(p.pid)), marked = others.filter(p => p.marked);
  return {
    runs: pids.map(holds), theirs: Math.max(0, ...marked.map(p => holds(p.pid))),
    // The kernel's own threads, which a container with the machine's processes sees, have no memory at all.
    leaving: others.some(p => p.marked || p.jharness) && others.some(p => p.going && p.parent !== 2 && p.pid !== 2),
  };
}

/**
 * The lowest priority for a run and all it starts, which gets it: with a part of a processor, or with more processes than processors, JHarness would come to
 * look too late. Only JHarness and others in the container go before it; the container's share of the machine stays the same.
 */
export function yields(pid: number): void {
  const one = (id: number): void => { try { setPriority(id, 19); } catch { /* it has ended */ } };
  // First the process, then what it has started already: whatever comes later gets it from its parent.
  one(pid);
  try {
    for (const t of readdirSync(`/proc/${pid}/task`)) {
      if (t !== String(pid)) one(Number(t));
      for (const c of readFileSync(`/proc/${pid}/task/${t}/children`, "latin1").split(" ")) if (c.trim() !== "") yields(Number(c));
    }
  } catch { /* as above */ }
}
