// One change of a file at a time, over all agents: from the copy that /undo keeps, over the write, to the record of what it left. Between two of those steps
// another agent's change would get in, and /undo would then take the agents' own texts for someone else's.
import { Interrupted } from "../events/cancel.ts";
import { Mutex } from "../events/mutex.ts";

const waiting = new Map<string, { readonly mutex: Mutex; users: number }>();

/**
 * Waits until no one else changes any of these files, by their real paths; gives what lets them go. All in one order, so that two that want the same can't
 * block each other; so ask once, for all. A wait ends with its run, and then lets every file go whose turn has come or still comes.
 */
export async function lock(paths: Iterable<string>, signal: AbortSignal): Promise<() => void> {
  const all = [...new Set(paths)].sort(), asked: string[] = [], done = Promise.withResolvers<void>(), over = Promise.withResolvers<never>();
  const stop = (): void => over.reject(new Interrupted("interrupted"));
  let held = true;
  const letGo = (): void => {
    if (!held) return;
    held = false;
    done.resolve();
    for (const p of asked) if (--waiting.get(p)!.users === 0) waiting.delete(p);
  };
  // Nobody may wait for it.
  over.promise.catch(() => {});
  signal.addEventListener("abort", stop);
  if (signal.aborted) stop();
  try {
    for (const p of all) {
      const w = waiting.get(p) ?? { mutex: new Mutex(), users: 0 };
      waiting.set(p, w);
      w.users++;
      asked.push(p);
      await Promise.race([over.promise, new Promise<void>(mine => { void w.mutex.run(() => { mine(); return done.promise; }); })]);
    }
  } catch (e) {
    letGo();
    throw e;
  } finally { signal.removeEventListener("abort", stop); }
  return letGo;
}
export async function locked<T>(paths: Iterable<string>, signal: AbortSignal, body: () => Promise<T>): Promise<T> {
  const letGo = await lock(paths, signal);
  try { return await body(); }
  finally { letGo(); }
}
