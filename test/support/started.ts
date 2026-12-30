// The processes that start while a test looks, and whether they have ended. Not kin.ts's own count: that is of the whole program, and `bun test` runs many files in
// one, any of which may still have an engine.
import { guardWith } from "../../src/events/kin.ts";

export interface Started {
  readonly pids: readonly number[];
  /** Whether all of them have ended, as this program has heard. */
  ended(): boolean;
}
/** Looks from the next process on, until another test does. */
export function started(): Started {
  const pids: number[] = [], over = new Set<number>();
  guardWith(() => ({ started: pid => { pids.push(pid); }, ended: pid => { over.add(pid); } }));
  return { pids, ended: () => pids.every(p => over.has(p)) };
}
