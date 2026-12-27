import { AsyncLocalStorage } from "node:async_hooks";

/** How long work may hold the one thread before the prompt gets a turn. */
const SLICE_MS = 10;
/** About how many characters such work handles between two places where it may pause; far less than a slice's worth. */
export const CHUNK = 64 * 1024;
/** And how many small things, such as the values of a list. */
export const STEP = 512;
/** The end of a chunk of a text that starts at `from`, not inside a surrogate pair. */
export function chunkEnd(text: string, from: number): number {
  const end = from + CHUNK;
  return end >= text.length ? text.length : text.codePointAt(end - 1)! > 0xffff ? end - 1 : end;
}

/** The least that one of several pieces of work gets in a turn, so that there is more work than changing over. */
const SHARE_MS = 1;
/** Work that waits for its next turn, in order. Each runs until about `end` and says whether it is over. */
const waiting: ((end: number) => boolean)[] = [];
/** When this turn of the event loop's slice ends, or 0 when nothing has run in it yet. */
let sliceEnd = 0;

function beginSlice(): void {
  sliceEnd = performance.now() + SLICE_MS;
  setImmediate(nextTurn);
}
function nextTurn(): void {
  sliceEnd = 0;
  if (waiting.length === 0) return;
  beginSlice();
  for (let now = performance.now(); waiting.length > 0 && now < sliceEnd; now = performance.now()) {
    const run = waiting.shift()!;
    if (!run(Math.min(sliceEnd, now + Math.max(SHARE_MS, (sliceEnd - now) / (waiting.length + 1))))) waiting.push(run);
  }
}

/**
 * Runs work that says with `yield` where it may pause, in slices, so that the prompt stays live. All such work shares one slice in
 * each turn of the event loop. The first begins before this returns, when the turn has time left and nothing else waits.
 * Work that `signal` gives up ends at its next pause, closing what it holds, with the signal's reason.
 */
export function inSlices<T>(work: Generator<void, T>, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    // Who the work is for goes with it: the turn that runs it may have begun for another caller.
    const own = AsyncLocalStorage.snapshot();
    const run = (end: number): boolean => own(() => {
      try {
        do {
          if (signal?.aborted) {
            work.return(undefined as never);
            throw signal.reason;
          }
          const step = work.next();
          if (step.done) {
            resolve(step.value);
            return true;
          }
        } while (performance.now() < end);
        return false;
      } catch (e) {
        reject(e);
        return true;
      }
    });
    if (sliceEnd === 0) beginSlice();
    if (waiting.length > 0 || performance.now() >= sliceEnd || !run(sliceEnd)) waiting.push(run);
  });
}
/** Runs it without a pause. */
export function atOnce<T>(work: Generator<void, T>): T {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}
/** For a loop that awaits what may be there already: `take` gives others a turn, and timers with them, once a slice is over. */
export class Breath {
  #since = performance.now();
  async take(): Promise<void> {
    if (performance.now() - this.#since <= SLICE_MS) return;
    await new Promise<void>(r => { setImmediate(r); });
    this.#since = performance.now();
  }
}
/** For work that waits for other things too, in the same slices: call it between two steps, and await it when it gives something to wait for. */
export function pacer(): () => Promise<void> | undefined {
  let until = 0;
  return () => {
    if (sliceEnd === 0) beginSlice();
    const now = performance.now();
    return now < sliceEnd || now < until ? undefined : inSlices(nothing()).then(() => { until = performance.now() + SHARE_MS; });
  };
}
function* nothing(): Generator<void, void> {}

/** The units of work between two places where counted work may pause; a unit is a step or a character, some ten nanoseconds. */
const UNITS = 50_000;
/** Counts the work of many small pieces, none of which alone is long enough to pause in. */
export class Meter {
  #done = 0;
  /** @param check called each time enough was done; it throws to end the work, when its time is over, say */
  constructor(private readonly check: () => void = () => {}) {}
  /** Adds work; true when it is time to `yield`. */
  add(units: number): boolean {
    this.#done += units;
    if (this.#done < UNITS) return false;
    this.#done = 0;
    this.check();
    return true;
  }
}
