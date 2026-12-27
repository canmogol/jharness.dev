/**
 * How long anything else on the thread had to wait at most while `work` ran, in milliseconds, the gap after the last turn too; and how
 * many turns the others got. A wait counts for the processor time in it, as on a busy machine this program itself waits for a processor,
 * for 300 ms at times. One of over a second counts whole: that long only a call that blocks the thread takes, which uses none.
 */
export async function longestWait(work: () => Promise<unknown>): Promise<{ longest: number; turns: number; took: number }> {
  const start = performance.now();
  let last = start, longest = 0, turns = 0, over = false, used = process.cpuUsage();
  const look = (): void => {
    const now = performance.now(), all = process.cpuUsage(), gap = now - last, busy = (all.user - used.user + all.system - used.system) / 1000;
    longest = Math.max(longest, gap > 1000 ? gap : Math.min(gap, busy));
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
 * and never more than a quarter of a second.
 * Work that never pauses holds it for all its time, so it fails this, however fast the machine; how many pauses it makes says little.
 */
export const fair = (took: number): number => Math.min(250, Math.max(100, took / 3));
