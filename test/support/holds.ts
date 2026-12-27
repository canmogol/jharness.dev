/**
 * How long anything else on the thread had to wait at most while `work` ran, in milliseconds, the gap after the last turn too; and how
 * many turns the others got.
 */
export async function longestWait(work: () => Promise<unknown>): Promise<{ longest: number; turns: number; took: number }> {
  const start = performance.now();
  let last = start, longest = 0, turns = 0, over = false;
  const look = (): void => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; };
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
