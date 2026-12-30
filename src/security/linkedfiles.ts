// The files and folders that are hidden because a deny-listed link leads to them (D-257), for one session: its file policy, its subagents and its sandbox share
// one list. A folder on it counts with all that it holds. What is on it stays until this run ends, whatever becomes of the link: a build that removes the link
// must not uncover the file.
import * as P from "../events/paths.ts";
import * as Spelling from "./spelling.ts";

export interface Linked {
  /** Absolute, as the disk has it. */
  readonly path: string;
  /** The deny-listed link that was found first, relative to the workspace; for the user only, as the agent isn't told what leads where. */
  readonly link: string;
}
const key = (p: string): string => P.of(Spelling.key(p));

export class LinkedFiles {
  /** Every link that led to a path, as the first may be let go by a new deny list and another not. */
  readonly #links = new Map<string, Set<string>>();
  readonly #paths = new Map<string, Linked>();
  /** By `Spelling.key`: two files whose names differ only in case are two paths and one key. */
  readonly #keys = new Map<string, Linked>();

  /** @param path never the workspace or a folder above it: that would hide everything */
  add(path: string, link: string): void {
    const p = P.normalize(P.of(path)), links = this.#links.get(p);
    if (links) { links.add(link); return; }
    this.#links.set(p, new Set([link]));
    this.#put(p, link);
  }
  #put(p: string, link: string): void {
    const l = { path: p, link }, k = key(p);
    this.#paths.set(p, l);
    if (!this.#keys.has(k)) this.#keys.set(k, l);
  }
  /** For a deny list that was replaced: only what one of the links that `denied` still says leads to stays. */
  keep(denied: (link: string) => boolean): void {
    const all = [...this.#links];
    for (const m of [this.#links, this.#paths, this.#keys]) m.clear();
    for (const [p, links] of all) for (const l of links) if (denied(l)) this.add(p, l);
  }
  /** What hides an absolute path: its own entry or that of a folder above it, by name, in any spelling; null if none does. */
  over(absolute: string): Linked | null {
    if (this.#keys.size === 0) return null;
    for (let up: string | null = key(P.normalize(absolute)); up !== null; up = P.parent(up)) {
      const l = this.#keys.get(up);
      if (l) return l;
    }
    return null;
  }
  /** Told each time that an entry, and nothing else, hides something from a call or its result. */
  onHide: (l: Linked) => void = () => {};
  /** `over`, for who hides the path only for that. */
  hides(absolute: string): boolean {
    const l = this.over(absolute);
    if (l !== null) this.onHide(l);
    return l !== null;
  }
  get size(): number { return this.#paths.size; }
  all(): Linked[] { return [...this.#paths.values()]; }
}
