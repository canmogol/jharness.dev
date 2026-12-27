// What the OS sandbox asks about the host's paths. Every path it compares or writes into a rule has one form: RealPath's.
import { accessSync, constants, lstatSync, type BigIntStats } from "node:fs";
import { userInfo } from "node:os";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { OperationException } from "./operationexception.ts";

export const TMP = "/tmp";
/** What bubblewrap replaces with its own, so that nothing of the host's under them is in a child's sight (spec 194). */
export const REPLACED = ["/dev", "/proc", "/sys"] as const;

export const underAny = (p: string, roots: readonly string[]): boolean => roots.some(r => P.startsWith(p, r));
export const underReplaced = (p: string): boolean => underAny(P.absolute(p), REPLACED);
export const depth = (p: string): number => P.names(p).length;
/** How many names the longest of `roots` at or above p has, or -1. */
export const deepest = (p: string, roots: readonly string[]): number =>
  roots.reduce((best, r) => P.startsWith(p, r) ? Math.max(best, depth(r)) : best, -1);

const encoder = new TextEncoder();
/** The order of java.nio.file.Path, by byte: a folder comes before what is in it. */
export const byBytes = (a: string, b: string): number => a === b ? 0 : Buffer.compare(encoder.encode(a), encoder.encode(b));
export const sorted = (paths: Iterable<string>): string[] => [...new Set(paths)].sort(byBytes);

/** RealPath's form of p, or its absolute form when it can't be read. A path that has neither refuses the run. */
export function realOrAbsolute(p: string): string {
  try { return RealPath.orAbsolute(p); }
  catch (e) {
    if (!(e instanceof RealPath.Reserved)) throw e;
    if (underReplaced(e.path)) return e.path; // the child's own there, not JHarness's
    throw new OperationException(`the OS sandbox can't hide or open ${p}: ${e.message}`);
  }
}
/** Whether p has no form to compare. */
export function unnamed(p: string): boolean {
  try { realOrAbsolute(p); return false; }
  catch (e) { if (e instanceof OperationException) return true; throw e; }
}
/** Its links resolved, or its absolute form; without RealPath's rules for macOS, for what only Linux asks. */
export function resolved(p: string): string {
  try { return F.toRealPath(p); }
  catch { return P.absolute(p); }
}
/** Each path, and where it leads when that differs: Seatbelt matches resolved paths. */
export const resolvedToo = (paths: readonly string[]): string[] => [...new Set(paths.flatMap(x => [x, realOrAbsolute(x)]))];

/** Whether r lies below `home`, as written, with no link from there down to it, itself included. */
export function linkFreeBelow(r: string, home: string): boolean {
  const rn = P.absolute(r), hn = P.absolute(home);
  if (rn === hn || !P.startsWith(rn, hn)) return false;
  let at = hn;
  for (const name of P.names(P.relativize(hn, rn))) if (F.isLink(at = P.resolve(at, name))) return false;
  return true;
}

/** The entry itself, not where it leads, or null when it can't be looked at. */
export function entry(p: string): BigIntStats | null {
  try { return lstatSync(p, { bigint: true }); }
  catch { return null; }
}
/** Whether nothing is there for sure: not when it can't be looked at. */
export function isGone(p: string): boolean {
  if (F.exists(p)) return false;
  try { accessSync(p, constants.F_OK); return false; }
  catch (e) { return F.isNotFound(e); }
}
export function isExecutable(p: string): boolean {
  try { accessSync(p, constants.X_OK); return true; }
  catch { return false; }
}
/** Neither a file, a folder nor a link: a socket, a pipe or a device. */
export function isSocket(p: string): boolean {
  const s = entry(p);
  return s !== null && !s.isFile() && !s.isDirectory() && !s.isSymbolicLink();
}

let user: string | null = null;
/** The real user's home, from the user database: every child gets it as HOME. */
export const userHome = (): string => user ??= P.absolute(userInfo().homedir);
/** For tests, which need a home of their own to make things missing in; null for the user's. */
export function userHomeForTests(home: string | null): void { user = home; }
