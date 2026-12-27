// The one form of a path that JHarness compares (jharness-events' RealPath). macOS keeps the user's files on a data volume
// and shows its folders at two paths, /Users and /System/Volumes/Data/Users; neither is a link, so realpath leaves both as
// they are. Here a path has its links resolved, and then the short form when both lead to the same file. What is only on
// the data volume, or is another folder at the short path, keeps its long form.
//
// Use it for whatever becomes a workspace, a mount, a home, a hidden place, or is compared with one.
import * as F from "./files.ts";
import * as P from "./paths.ts";

export interface Shown {
  /** The folder whose folders are also shown at `volume`. */
  readonly top: string;
  readonly volume: string;
  /** Whether two paths are one file. */
  same(a: string, b: string): boolean;
  /** What the disk says a file is, or null. */
  key(p: string): string | null;
}
/** macOS's names at the top of the disk, in capitals: a path that starts with one can stand for any other. */
const RESERVED = new Set([".NOFOLLOW", ".RESOLVE", ".VOL", ".FILE"]);

/** A path that starts with a reserved name, or a link that leads to one. */
export class Reserved extends Error {
  constructor(readonly path: string) {
    super(path + " starts with a name macOS keeps for itself, which can stand for any folder; use the plain path");
  }
}

function sameFile(a: string, b: string): boolean {
  try {
    const k = F.fileKey(a);
    // The short path itself, not a link there: /home is a link to the volume's own folder.
    return k !== null && k === F.fileKey(b) && F.toRealPath(b) === b;
  } catch { return false; }
}
const HOST: Shown | null = process.platform === "darwin"
  ? { top: "/", volume: "/System/Volumes/Data", same: sameFile, key: F.fileKey } : null;
let shown = HOST;
/** For tests, which show a folder of their own at a second path; null for the host's. */
export function forTests(s: Shown | null): void { shown = s ?? HOST; }

/** Whether an absolute path starts, in any case, with a name macOS keeps for itself, or is an open file's by number. */
export function reserved(p: string): boolean {
  if (!shown || !P.isAbsolute(p)) return false;
  const [first, second] = P.names(P.normalize(p)).slice(0, 2).map(n => n.toUpperCase());
  return first !== undefined && (RESERVED.has(first) || first === "DEV" && second === "FD");
}
function plain(p: string): string {
  if (reserved(p)) throw new Reserved(p);
  return p;
}
const real = (p: string): string => plain(F.toRealPath(plain(p)));

/** The path of an existing file or folder. */
export const of = (p: string): string => shorter(real(p));

/** `of` when that is in `root`; a root above the data volume, such as /System, has what is there by the long form. */
export function within(root: string, existing: string): string {
  const r = real(existing), one = shorter(r);
  return P.startsWith(one, root) ? one : r;
}
/** `of` for the longest part of an absolute path that exists, and the rest as written. */
export function ofExisting(absolute: string): string {
  const a = plain(P.normalize(absolute));
  const at = F.existing(a, F.exists);
  return P.normalize(P.resolve(of(at), P.relativize(at, a)));
}
/** `of`, or for what isn't there the absolute path as written, in its short form when the folders above are shown twice. */
export function orAbsolute(p: string): string {
  const a = plain(P.absolute(p));
  // By the path as given: normalising first would take a '..' behind a link away.
  try { return of(P.resolve(process.cwd(), p)); }
  catch (e) { if (e instanceof Reserved) throw e; }
  if (!shown) return a;
  const at = F.existing(a, F.exists);
  // Asked of the path as given too: Bun, unlike Java, has already left the volume in the real one.
  const on = (x: string): boolean => P.startsWith(x.toLowerCase(), shown!.volume.toLowerCase());
  return on(at) || on(real(at)) ? ofExisting(a) : a;
}
/** Without the volume's prefix when the short path is the same file; links are left as they are. */
export function shorter(absolute: string): string {
  if (!shown || !P.startsWith(absolute, shown.volume)) return absolute;
  const { top, volume } = shown;
  const short = (p: string): string => P.resolve(top, P.relativize(volume, p));
  // A link, and what is behind one, is reached through the folder that holds it, which decides.
  for (let at: string | null = F.existing(absolute); at !== null && at !== volume; at = P.parent(at))
    if (F.isThere(at) && shown.same(at, short(at))) return short(absolute);
  return absolute;
}
/** An absolute path and, when its folders are shown there too, its form on the data volume. */
export const bothNames = (absolute: string): string[] =>
  !shown || !P.startsWith(absolute, shown.top) || P.startsWith(absolute, shown.volume)
    ? [absolute] : [absolute, P.resolve(shown.volume, P.relativize(shown.top, absolute))];

/**
 * Existing folders by what the disk says they are, so that one is found by any path that leads to it: a mount that shows a
 * folder again, or a name for it that this file doesn't know.
 */
export class Places {
  readonly #byKey = new Map<string, string>();
  constructor(places: Iterable<string>) {
    for (const p of places) {
      const k = Places.#key(p);
      if (k !== null && !this.#byKey.has(k)) this.#byKey.set(k, p);
    }
  }
  static #key(p: string): string | null { return (shown?.key ?? F.fileKey)(p); }

  /** The path by the nearest of these places that it is or lies in, or null when it is in none. */
  by(absolute: string): string | null {
    // One that isn't there has no key, nor what would lie in it.
    for (let at: string | null = F.existing(absolute, F.exists); at !== null && at !== "/"; at = P.parent(at)) {
      const k = Places.#key(at), known = k === null ? undefined : this.#byKey.get(k);
      if (known !== undefined) return P.normalize(P.resolve(known, P.relativize(at, absolute)));
    }
    return null;
  }
}
