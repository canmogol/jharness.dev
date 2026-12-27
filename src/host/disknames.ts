// The names of files as the disk has them, where it ignores letter case. Only a folder's listing tells: macOS answers realpath from a cache, which keeps the name
// that was asked for when a file was renamed over one of another spelling, though the disk keeps the old one.
import { lstatSync, readdirSync } from "node:fs";
import * as P from "../events/paths.ts";
import { lookAt } from "../events/safefs.ts";
import * as Spelling from "../security/spelling.ts";

/** Whether the folder finds the name under another spelling too. Where none is found, as on most of Linux's disks, every name is as it is written. */
function ignoresCase(folder: string, name: string): boolean {
  const key = (n: string): string | null => { try { return lookAt(P.resolve(folder, n)).key; } catch { return null; } };
  const others = new Set([name.toUpperCase(), name.toLowerCase(), name.normalize("NFD"), name.normalize("NFC")]), own = key(name);
  others.delete(name);
  return own !== null && [...others].some(n => key(n) === own);
}

/** A folder whose names changed so short a time before it was listed may change again without another time to show for it. */
const SETTLED_MS = 100;
const MAX_FOLDERS = 64;
export class DiskNames {
  /** The listings of folders that no name changed in since. */
  readonly #listed = new Map<string, { readonly stamp: string; readonly names: ReadonlySet<string> }>();

  /** The path of a file in `root`, a real path, with every name as its folder lists it; as given where there is none. */
  of(root: string, path: string): string {
    return P.names(P.relativize(root, path)).reduce((folder, name) => P.resolve(folder, ignoresCase(folder, name) ? this.#listedAs(folder, name) : name), root);
  }
  #listedAs(folder: string, name: string): string {
    const names = this.#names(folder);
    return names.has(name) ? name : names.values().find(n => Spelling.same(n, name)) ?? name;
  }
  #names(folder: string): ReadonlySet<string> {
    try {
      const { mtimeNs, ctimeNs, ino } = lstatSync(folder, { bigint: true }), stamp = `${ino} ${mtimeNs} ${ctimeNs}`, had = this.#listed.get(folder);
      if (had?.stamp === stamp) return had.names;
      const names = new Set(readdirSync(folder));
      this.#listed.delete(folder);
      if (this.#listed.size >= MAX_FOLDERS) this.#listed.clear();
      if (Date.now() - Number(ctimeNs / 1_000_000n) > SETTLED_MS) this.#listed.set(folder, { stamp, names });
      return names;
    } catch { return new Set(); }
  }
}
