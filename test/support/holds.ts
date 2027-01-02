import { gc } from "bun";
import { heapStats } from "bun:jsc";

/** The part of a time by the clock that this program worked in, all in milliseconds: on a busy machine it waits for a processor itself, for 300 ms at times. */
const worked = (gap: number, from: NodeJS.CpuUsage, to: NodeJS.CpuUsage): number => Math.min(gap, (to.user - from.user + to.system - from.system) / 1000);
/** The processor time in milliseconds of work that never pauses. It says nothing of a call that waits, for a disk or a lock. */
export function spent(work: () => unknown): number {
  const start = performance.now(), used = process.cpuUsage();
  work();
  return worked(performance.now() - start, used, process.cpuUsage());
}
/** How many objects and strings are alive, for a test that something holds few. */
export function objects(): number {
  gc(true);
  return heapStats().objectCount;
}
/**
 * How long anything else on the thread had to wait at most while `work` ran, in milliseconds, the gap after the last turn too; and how
 * many turns the others got. A wait counts for the processor time in it. One of over a second counts whole: that long only a call that
 * blocks the thread takes, which uses none.
 *
 * @param onDisk work whose calls each write a file, which a disk may hold up for seconds: only its processor time counts then, however long a wait is
 */
export async function longestWait(work: () => Promise<unknown>, onDisk = false): Promise<{ longest: number; turns: number; took: number }> {
  const start = performance.now();
  let last = start, longest = 0, turns = 0, over = false, used = process.cpuUsage();
  const look = (): void => {
    const now = performance.now(), all = process.cpuUsage(), gap = now - last;
    longest = Math.max(longest, gap > 1000 && !onDisk ? gap : worked(gap, used, all));
    last = now;
    used = all;
  };
  const turn = (): void => { if (over) return; look(); turns++; setImmediate(turn); };
  setImmediate(turn);
  try { await work(); }
  finally { over = true; look(); }
  return { longest, turns, took: last - start };
}
/**
 * How long work that `took` so long may have held the thread: a share of it, as a slow or busy machine takes longer for every step,
 * and never more than a quarter of a second. At least 100, ten slices of processor time: with less, a pause of the garbage collector would count.
 * Work that never pauses holds it for all its time, so it fails this, however fast the machine; how many pauses it makes says little.
 */
export const fair = (took: number): number => Math.min(250, Math.max(100, took / 3));
