// Follows the text someone else put into files between the agent's changes (spec 231), through the turns an undo goes back over: which file holds it now,
// whatever moves the agent made since, or whether only a copy does, which the undo would drop. A file's state is its hash or a word such as ABSENT; no text is
// read.
export const ABSENT = "absent", TOO_LARGE = "too large";

/** One change of a file by the agent. */
export interface Change {
  readonly path: string;
  /** The file's state right before. */
  readonly found: string;
  /** Whether this is the turn's first change of the file, whose copy was saved. */
  readonly first: boolean;
  /** Someone else changed the file since the agent's last change in the turn, but not its text: its permission bits. */
  readonly bits: boolean;
  /** The text is known to be someone else's though the states don't say so, as when both files were too large. */
  readonly others: boolean;
  /** The path as the disk had it right before: in another spelling, maybe, where the disk ignores letter case. */
  readonly as: string;
  /** When the file has the only copy of a text that someone else changed or removed elsewhere while it was moved here: the file it came from. */
  readonly only: Source | null;
  /** The state the agent left; null when the change failed and recorded nothing. */
  left: string | null;
  /** Its place among the turn's changes. */
  readonly nr: number;
  /** Whether the file's text was moved away, to where an Arrival says once the whole edit was done. */
  moved: boolean;
}
/** The end of a move, or of several made at once: the changes that took the files away, each with its new name, or with several that may have the text. */
interface Arrival { readonly arrived: ReadonlyMap<Change, readonly string[]> }
/** Files whose text is under a second name too, the old name to the new. */
interface Copies { readonly copies: Moves }

/** Old names and new. */
export type Moves = Iterable<readonly [from: string, to: string]>;
/** The file that a text came from: its path and its name as the user sees it. */
export interface Source { readonly path: string; readonly rel: string }

/** What the agent did in one turn, in order. Every question about one file takes the same time, however many there are. */
export class Steps {
  readonly #all = new Set<Change | Arrival | Copies>();
  #count = 0;
  readonly #of = new Map<string, Change[]>();

  add(c: Pick<Change, "path" | "found"> & Partial<Change>): void {
    const change = { first: false, bits: false, others: false, as: c.path, only: null, left: null, moved: false, nr: ++this.#count, ...c }, all = this.#of.get(c.path);
    this.#all.add(change);
    if (all) all.push(change);
    else this.#of.set(c.path, [change]);
  }
  arrived(arrived: ReadonlyMap<Change, readonly string[]>): void { if (arrived.size > 0) this.#all.add({ arrived }); }
  copied(copies: Moves): void { this.#all.add({ copies: [...copies] }); }
  /** The agent's last change of the file in the turn. */
  last(path: string): Change | undefined { return this.#of.get(path)?.at(-1); }
  forget(path: string): void {
    for (const c of this.#of.get(path) ?? []) this.#all.delete(c);
    this.#of.delete(path);
  }
  [Symbol.iterator](): Iterator<Change | Arrival | Copies> { return this.#all.values(); }
}

/** One change by someone else. */
interface Piece {
  /** The state they left; null when they deleted the file. */
  readonly text: string | null;
  /** The file that holds the text, or may; null when none does. */
  at: string | null;
  /** The file that held it last. */
  last: string;
  /** Whether a copy saved at a turn's start may have it, or it was too large for one. */
  saved: boolean;
  /** The file it came from, as in Change. */
  readonly only: Source | null;
  /** The newest turn whose copy is just this text; 0 when there is none. */
  copy: number;
}

export class OthersText {
  readonly #pieces = new Set<Piece>();
  readonly #at = new Map<string, Set<Piece>>();
  /** The state the agent left each file in. */
  readonly #expected = new Map<string, string>();
  /** The turn that changed each file last. */
  readonly #lastTurn = new Map<string, number>();
  readonly #onTheWay = new Map<Change, Piece[]>();
  readonly #bits = new Set<string>();
  /** The newest turn in which, and before which, someone else changed a file: undoing one turn at a time stops there. */
  #changedIn = 0;
  #changedBefore = 0;
  /** By the file that held each last, once all is followed. */
  readonly #held = new Map<string, Piece[]>();

  /** @param targets the state the undo gives each file */
  private constructor(private readonly targets: ReadonlyMap<string, string>, private readonly idOf: (path: string) => string) {}
  /**
   * @param undone the turns to undo, oldest first
   * @param idOf the one name of a file that the disk finds under several spellings; `targets` and every question use it
   */
  static *following(undone: Iterable<readonly [turn: number, Steps]>, targets: ReadonlyMap<string, string>, idOf = (path: string): string => path)
    : Generator<void, OthersText> {
    const o = new OthersText(targets, idOf);
    for (const [turn, steps] of undone) for (const s of steps) {
      yield;
      if ("arrived" in s) for (const [from, [to, ...more]] of s.arrived) for (const p of o.#onTheWay.get(from) ?? []) {
        o.#put(p, idOf(to!));
        for (const m of more.map(idOf)) o.#add(p.text, m, m, { saved: p.saved, copy: p.copy });
      }
      else if ("copies" in s) for (const [from, to] of s.copies) o.#copy(idOf(from), idOf(to));
      else o.#follow(turn, s);
    }
    for (const p of o.#pieces) {
      yield;
      const all = o.#held.get(p.last);
      if (all) all.push(p);
      else o.#held.set(p.last, [p]);
    }
    return o;
  }

  #in(file: string): Piece[] { return [...this.#at.get(file) ?? []]; }
  #put(p: Piece, file: string | null): void {
    if (p.at !== null) this.#at.get(p.at)?.delete(p);
    p.at = file;
    if (file === null) return;
    p.last = file;
    const there = this.#at.get(file);
    if (there) there.add(p);
    else this.#at.set(file, new Set([p]));
  }
  #add(text: string | null, last: string, at: string | null, { saved = false, copy = 0, only = null }: Partial<Piece> = {}): void {
    const p: Piece = { text, at: null, last, saved, copy, only };
    this.#pieces.add(p);
    this.#put(p, at);
  }
  #copy(from: string, to: string): void {
    // One that is there already would go the same way from here on, and copies back and forth would double them each time.
    for (const p of this.#in(from))
      if (!this.#in(to).some(o => o.text === p.text && o.saved === p.saved && o.copy === p.copy)) this.#add(p.text, to, to, { saved: p.saved, copy: p.copy });
  }

  #follow(turn: number, s: Change): void {
    const { found, first } = s, path = this.idOf(s.path), target = this.targets.get(path), before = this.#expected.get(path), left = s.left ?? found;
    if (s.bits) {
      this.#bits.add(path);
      this.#changedIn = turn;
    }
    // The second spelling's first change in a turn has a copy too, but undoing the turn gives back what the first one's has.
    const begins = first && this.#lastTurn.get(path) !== turn;
    this.#lastTurn.set(path, turn);
    if (before !== undefined && (before !== found || s.others)) {
      if (begins) this.#changedBefore = turn;
      else this.#changedIn = turn;
      this.#changed(s, path, target);
    }
    const held = this.#in(path);
    if (first && found !== ABSENT) for (const p of held) {
      p.saved = true;
      if (found === p.text && found !== TOO_LARGE) p.copy = turn;
    }
    if (s.moved) {
      for (const p of held) this.#put(p, null);
      this.#onTheWay.set(s, held);
    } else if (left !== found) {
      // A text no copy has stays with a file that the undo brings back: the file is named for it.
      for (const p of held) if (left === target || left === ABSENT && p.saved) this.#put(p, null);
    }
    if (left === target) this.#bits.delete(path);
    this.#expected.set(path, left);
  }
  /** Someone else changed the file since the agent's last change of it. */
  #changed({ found, first, only }: Change, path: string, target: string | undefined): void {
    const deleted = found === ABSENT;
    // They took out what the file held, so only a copy may have it still.
    if (deleted || found === target) for (const p of this.#in(path)) {
      this.#put(p, null);
      if (!p.saved) this.#pieces.delete(p);
    }
    if (found === target) return;
    if (!deleted) this.#add(found, path, path, { only });
    else if (first) this.#add(null, path, null, { saved: true });
    else this.#bits.add(path);
  }

  #any(file: string, what: (p: Piece) => boolean): boolean { return this.#held.get(file)?.some(what) ?? false; }
  /** Whether the file holds their text, or may. */
  heldBy(file: string): boolean { return this.#any(file, p => p.at === file); }
  /** When all that the file, in this state, holds of theirs is a text that was moved here and had no other place then: the file it came from; else null. */
  onlyFrom(file: string, now: string): Source | null {
    const all = this.#in(file);
    return all.length > 0 && all.every(p => p.only !== null && p.text === now) ? all.at(-1)!.only : null;
  }
  /** Whether the file was the last to hold a text of theirs that only a copy may have now, or they deleted it. */
  onlyInCopy(file: string): boolean { return this.#any(file, p => p.at === null && p.saved); }
  /** Whether a copy of the undone turns may have a text of theirs that the file held last. */
  saved(file: string): boolean { return this.#any(file, p => p.saved); }
  /** Whether the file was the last to hold a text of theirs that was never saved. */
  gone(file: string): boolean { return this.#any(file, p => p.at === null && !p.saved); }
  /** Whether someone else changed only the file's permission bits in a turn, or deleted it there and the agent made it again. */
  bitsChanged(file: string): boolean { return this.#bits.has(file); }
  /** Whether undoing one turn at a time gives back a text of theirs that the file held last, as far as is known. */
  undoMayBring(file: string): boolean { return this.#any(file, p => p.copy > 0 && this.#changedIn < p.copy && this.#changedBefore <= p.copy); }
}
