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
/** Called right after. */
export function started(pid: number, ended: Promise<unknown>): void {
  if (alive.size === 0) last = Promise.withResolvers();
  alive.add(pid);
  watcher?.started(pid);
  const over = (): void => { alive.delete(pid); watcher?.ended(pid); if (alive.size === 0) last.resolve(); };
  void ended.then(over, over);
}
/** Whether all have ended, as far as this program has heard. */
export const allEnded = (): boolean => alive.size === 0;
/** Ends when they have; at once when none runs. */
export const lastEnded = (): Promise<void> => alive.size === 0 ? Promise.resolve() : last.promise;
