// The processes this program starts, for the guard that ends them when this program is gone (process/guard.ts). The engine and the process runner both start
// some, and neither may import the other.

/**
 * In the arguments of every bubblewrap that this program starts, as a variable to unset that nobody has: so the guard knows it, and the process that it clones,
 * from the first moment, whoever their parent is by then. It says nothing to what runs inside.
 */
export const MARK = "JHARNESS_RUN_" + crypto.randomUUID().replaceAll("-", "");
/** The mark of any JHarness in the arguments of a bubblewrap (guard.ts looks for its own). */
export const MARKED = /\0--unsetenv\0JHARNESS_RUN_[0-9a-f]{32}\0/;
/** bubblewrap's options for it. */
export const marked: readonly string[] = ["--unsetenv", MARK];

export interface Watcher { started(pid: number): void; ended(pid: number): void }
const alive = new Set<number>();
/** Whether a bubblewrap was ended by a signal that wasn't ours. */
let anyCut = false;
let last = Promise.withResolvers<void>();
let make: (() => Watcher | null) | null = null, watcher: Watcher | null = null;

/** From now on the first process has `start` called before it. Only the program itself does so: in tests nobody guards. */
export function guardWith(start: () => Watcher | null): void { make = start; }
/** Called right before a process starts, so that no moment of it is unguarded. */
export function starting(): void {
  const start = make;
  make = null;
  if (start) watcher = start();
}
/**
 * Called right after.
 *
 * @param cut whether it is a bubblewrap that a signal has ended which this program didn't send; asked once it has ended
 */
export function started(pid: number, ended: Promise<unknown>, cut: () => boolean): void {
  if (alive.size === 0) last = Promise.withResolvers();
  alive.add(pid);
  watcher?.started(pid);
  // Whoever kills one here takes along what it started. Another's signal does not: Ctrl-C before the terminal is ours goes to bubblewrap too, and one that is
  // ended in the middle of its start leaves its first process waiting for ever.
  const over = (): void => {
    if (cut()) anyCut = true;
    alive.delete(pid);
    watcher?.ended(pid);
    if (alive.size === 0) last.resolve();
  };
  void ended.then(over, over);
}
/** Whether the signal that ended a process, if any, is another's: Ctrl-C may come just before our own SIGKILL, and then it was that. */
export const foreign = (signal: string | number | null, killed: boolean): boolean => signal !== null && !(killed && signal === "SIGKILL");
/** Whether all have ended, as far as this program has heard, and none in a way that may have left something. */
export const allEnded = (): boolean => alive.size === 0 && !anyCut;
/** Ends when they have; at once when none runs. */
export const lastEnded = (): Promise<void> => alive.size === 0 ? Promise.resolve() : last.promise;
