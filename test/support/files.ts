// What the tests of file access share: FIFOs, swaps and permission bits.
import { expect } from "bun:test";
import { linkSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { watchOpens } from "../../src/events/safefs.ts";

export function mkfifo(path: string): string {
  expect(Bun.spawnSync(["mkfifo", path]).exitCode).toBe(0);
  return path;
}
/** The error that a call must end in. */
export function thrown(call: () => unknown, what = "the call"): Error {
  try { call(); }
  catch (e) { return e as Error; }
  throw new Error(what + " wasn't refused");
}
export const codeOf = (call: () => unknown, what?: string): string => (thrown(call, what) as { code?: string }).code ?? "";
/** Runs `call`, which must end well before a blocked open would. A blocked one holds the only thread, so the test's own limit ends it. */
export function atOnce<T>(call: () => T, limitMs = 3000): T {
  const start = performance.now(), result = call();
  expect(performance.now() - start).toBeLessThan(limitMs);
  return result;
}
export const text = (path: string): string => readFileSync(path, "utf8");
/** All permission bits, setuid and setgid too, of the name itself. */
export const bits = (path: string): number => lstatSync(path).mode & 0o7777;
export const isLink = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
export const isThere = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
export const moveOver = (from: string, to: string): void => renameSync(from, to);
export const toLink = (path: string, to: string): void => { rmSync(path, { recursive: true }); symlinkSync(to, path); };
export const toHardLink = (path: string, to: string): void => { rmSync(path); linkSync(to, path); };
export const temporaries = (dir: string): string[] => readdirSync(dir).filter(n => n.startsWith(".jh-") || n.endsWith(".tmp"));

/** Runs `call` with `w` right before each open of a name that was looked at. */
export function watching<T>(w: () => void, call: () => T): T {
  watchOpens(w);
  let result: T;
  try { result = call(); }
  catch (e) { watchOpens(null); throw e; }
  if (!(result instanceof Promise)) { watchOpens(null); return result; }
  return result.finally(() => watchOpens(null)) as T;
}
