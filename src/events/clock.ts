// The time that the host's timed waits read (HostClock, spec 183, D-219): the Esc watcher's bounds, a model request's retry
// back-off, the waiting line's seconds, a plugin's display gap. The product runs on SYSTEM; a test passes a SimClock
// (test/support/simclock.ts), whose time moves only when the test moves it, so that a wait ends at the step the test chose and
// not when a busy machine gets to it.
export interface HostClock {
  /** A monotonic time in milliseconds, with fractions, for deadlines. */
  now: () => number;
  /** The wall clock in milliseconds since the epoch. */
  millis(): number;
  /** Calls f once, `ms` from now; the answer cancels it. */
  after(ms: number, f: () => void): () => void;
}

/** setTimeout fires at once for more than this, about 24 days. */
const LONGEST = 2 ** 31 - 1;
export const SYSTEM: HostClock = {
  now: () => performance.now(),
  millis: () => Date.now(),
  after(ms, f) {
    let left = ms, t: ReturnType<typeof setTimeout>;
    const arm = (): void => {
      const step = Math.min(left, LONGEST);
      t = setTimeout(() => { left -= step; if (left > 0) arm(); else f(); }, step);
    };
    arm();
    return () => clearTimeout(t);
  },
};

/** Ends after `ms`, at once when that isn't above 0; rejects with the signal's reason when it aborts first. */
export function sleep(clock: HostClock, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    if (!(ms > 0)) return resolve();
    const stop = (): void => { cancel(); reject(signal!.reason); };
    const cancel = clock.after(ms, () => { signal?.removeEventListener("abort", stop); resolve(); });
    signal?.addEventListener("abort", stop, { once: true });
  });
}
/** Waits at most `ms` for a promise to settle, either way; says whether it did. For Thread.join with a time. */
export async function within(clock: HostClock, ms: number, promise: Promise<unknown>): Promise<boolean> {
  let cancel = (): void => {};
  const time = new Promise<boolean>(r => { cancel = clock.after(Math.max(0, ms), () => r(false)); });
  try { return await Promise.race([promise.then(() => true, () => true), time]); }
  finally { cancel(); }
}

/** What Java's wait and notifyAll on a lock become: `wait` ends at the next `ring` or after `ms`, so callers loop on their own deadline. */
export class Bell {
  #ring = Promise.withResolvers<void>();
  ring(): void {
    this.#ring.resolve();
    this.#ring = Promise.withResolvers<void>();
  }
  /** Says whether it was rung. */
  wait(clock: HostClock, ms: number): Promise<boolean> { return ms > 0 ? within(clock, ms, this.#ring.promise) : Promise.resolve(false); }
}
/** A wall-clock time as Instant.toString gives it: no fraction when it is zero, else three digits. */
export const instant = (millis: number): string => new Date(millis).toISOString().replace(".000Z", "Z");
