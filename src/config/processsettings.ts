// The processes section (spec 092): background processes, such as a dev server started with
// api.tool(name, {op, background: true}), and what every process may read.
import { userInfo } from "node:os";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { fail, section, whole } from "./check.ts";
import { isText, type Node, write } from "./jsonread.ts";

export interface ProcessSettings {
  /** How many may run at once in a session. */
  readonly max: number;
  /** The characters of each one's output kept, the latest. */
  readonly outputChars: number;
  /**
   * Spec 197 (D-227): folders and files every process may read on Linux besides the system's and its toolchain's, as ~/PATH or
   * an absolute path; user settings only. The hidden credential paths stay hidden inside them.
   */
  readonly readable: readonly string[];
}
export const MAX_RUNNING = 16, MAX_OUTPUT_CHARS = 2_000_000, MAX_READABLE = 64;
export const DEFAULTS: ProcessSettings = { max: 4, outputChars: 200_000, readable: [] };

/** The readable paths made absolute. */
export const readablePaths = (s: ProcessSettings, home: string): string[] =>
  s.readable.map(r => P.normalize(r.startsWith("~/") ? P.resolve(home, r.slice(2)) : P.of(r)));

export function parse(n: Node | undefined, source: string): ProcessSettings {
  const p = { ...DEFAULTS };
  for (const [key, v] of section(n, source, "processes") ?? []) {
    const where = `${source}: processes.${key}`;
    switch (key) {
      case "max": p.max = whole(where, v, 0, MAX_RUNNING); break;
      case "outputChars": p.outputChars = whole(where, v, 1000, MAX_OUTPUT_CHARS); break;
      case "readable": p.readable = readable(where, v, userInfo().homedir); break;
      default: fail(where + " is not a known setting (known: max, outputChars, readable)");
    }
  }
  return p;
}

/**
 * Spec 197: a list of ~/PATH or absolute paths. `/`, the user's home, a folder above it and ~/.jharness are refused by any
 * spelling, links resolved. The hidden credential paths stay hidden inside a folder named here, as the sandbox hides them
 * after binding it.
 */
export function readable(where: string, v: Node, home: string): string[] {
  if (!Array.isArray(v) || v.length > MAX_READABLE) fail(`${where} must be a list of at most ${MAX_READABLE} folders, such as ["~/.sdkman", "/data/sdk"]`);
  return v.map(n => {
    const s = isText(n) ? n : "", inHome = s.startsWith("~/");
    if (!inHome && !s.startsWith("/") || s.length > 300 || /[\0\\]/.test(s) || !s.isWellFormed()) fail(`${where}: ${write(n)} must be a folder or file written as ~/PATH or /PATH`);
    const rel = s.slice(inHome ? 2 : 1), clean = P.withoutSlashes(rel);
    if (rel.split("/").some(part => part === ".." || part === ".")) fail(`${where}: ${s} can't hold . or .. parts`);
    if (clean === "") fail(`${where}: ${s} is the whole ${inHome ? "home" : "computer"}; name the folders tools need`);
    if (inHome && (clean === ".jharness" || clean.startsWith(".jharness/"))) fail(`${where}: ${s} holds JHarness's own settings and secrets; no process reads it`);
    const entry = (inHome ? "~/" : "/") + clean;
    refusePrivate(where, entry, inHome ? P.resolve(home, clean) : P.of(entry), home);
    return entry;
  });
}
/** Refuses p when it, or where its links lead, is the home, a folder above it or in ~/.jharness. */
function refusePrivate(where: string, entry: string, p: string, home: string): void {
  try { RealPath.ofExisting(P.absolute(p)); }
  catch (e) { if (e instanceof RealPath.Reserved) fail(`${where}: ${e.message}`); /* else compared as written below */ }
  const homes = [P.absolute(home), real(home)].flatMap(RealPath.bothNames);
  for (const x of [P.absolute(p), real(p)]) for (const h of homes) {
    if (P.startsWith(h, x)) fail(`${where}: ${entry} is your home or holds it; name the folders tools need`);
    if (P.startsWith(x, P.resolve(h, ".jharness"))) fail(`${where}: ${entry} holds JHarness's own settings and secrets; no process reads it`);
  }
}
/** p with the links of its deepest existing folder resolved, and the rest as written. */
function real(p: string): string {
  const a = P.absolute(p);
  for (let at: string | null = a; at !== null; at = P.parent(at)) {
    try { return P.resolve(RealPath.of(at), P.relativize(at, a)); } catch { /* not there: try the folder above */ }
  }
  return a;
}
