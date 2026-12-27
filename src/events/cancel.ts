// Whether the call that runs now was cancelled (Esc), as Java's interrupt told each thread. It follows a chain of calls, so
// what lies between the api call and the process doesn't have to pass it on.
import { AsyncLocalStorage } from "node:async_hooks";

/** The user stopped the call (Esc): the program it waited for was ended, or the next one wasn't started. */
export class Interrupted extends Error {}

const signals = new AsyncLocalStorage<AbortSignal>();
export const Cancel = {
  /** Runs `body`, whose processes end when `signal` is aborted. */
  by: <T>(signal: AbortSignal, body: () => T): T => signals.run(signal, body),
  current: (): AbortSignal | undefined => signals.getStore(),
  cancelled: (): boolean => signals.getStore()?.aborted ?? false,
  /** Throws when the call was cancelled; `doing` is what isn't done then. */
  check(doing: string): void { if (Cancel.cancelled()) throw new Interrupted("interrupted before " + doing); },
  /** Runs `body` as if nobody had cancelled the call: the little that is still to do then. */
  aside: <T>(body: () => T): T => signals.run(new AbortController().signal, body),
};
