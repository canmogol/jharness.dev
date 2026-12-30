import { Cancel } from "./cancel.ts";

/** Looks at the disk for the messages of one call. */
export const MAX_LOOKS = 10_000;
/**
 * The most steps of a call's checks, whatever a text is made of; about 3 s, or 5 s in a workspace below the repository's top, where a name is two paths. Three for each stretch tried and one for 64 characters of it, one for each
 * folder of a name that is taken apart, and ASK for each question to the file policy.
 */
export const MAX_STEPS = 4_000_000, ASK = 150;
/** The longest line that is checked, longer than any path git takes. */
const MAX_LINE = 4096;
/** Ends what stands for lines that couldn't be checked. */
export const NOT_SHOWN = " not shown: too much text to check for names of hidden files";
const notShown = (lines: number): string => `(${lines}${lines === 1 ? " line" : " lines"}${NOT_SHOWN})\n`;

/**
 * Checks the names in git's messages against the file policy within bounds. A server can put any amount of text into them, and each
 * check of a name looks at the disk. So answers are remembered, and past a number of looks, the call's time or a cancel (Esc) a
 * name counts as hidden: what wasn't checked is never shown.
 */
export class NameChecks {
  readonly #hides: (name: string) => boolean;
  readonly #deadline: number;
  readonly #maxLooks: number;
  readonly #known = new Map<string, boolean>();
  #steps = 0;
  /** Whether a name went unchecked. */
  missed = false;

  /** @param deadline when the call's time ends, as performance.now() */
  constructor(hides: (name: string) => boolean, deadline: number, maxLooks: number) {
    this.#hides = hides;
    this.#deadline = deadline;
    this.#maxLooks = maxLooks;
  }

  /** Whether the policy hides this name, or it can't be checked any more (`missed`). */
  hides(name: string): boolean {
    const known = this.#known.get(name), over = this.#steps > MAX_STEPS || performance.now() >= this.#deadline || Cancel.cancelled();
    if (known !== undefined && !over) return known;
    if (over || this.#known.size >= this.#maxLooks) return this.missed = true;
    const hidden = this.#hides(name);
    this.#known.set(name, hidden);
    return hidden;
  }

  /** Counts work; false when the call has done all it may, and what is left goes unchecked. */
  spend(steps: number): boolean {
    this.#steps += steps;
    return this.#steps <= MAX_STEPS || !(this.missed = true);
  }

  /**
   * The text with every line as `shown` gives it, null for one to leave out. Lines that couldn't be checked are replaced by their
   * number. The last lines go first: they are the ones the model gets of a long output.
   *
   * @param cutStart whether the text starts inside a line; that line can't be checked, since a name may be cut in two
   * @param cutEnd whether it ends inside one
   */
  *lines(text: string, cutStart: boolean, cutEnd: boolean, shown: (line: string, at: number) => string | null | Generator<void, string | null>): Generator<void, string> {
    const all = text.split(/(?<=\n)/), out: string[] = [];
    let unchecked = 0;
    const note = (): void => {
      if (unchecked > 0) out.push(notShown(unchecked));
      unchecked = 0;
    };
    for (let i = all.length - 1; i >= 0; i--) {
      const line = all[i]!, ends = line.endsWith("\n");
      if (line === "") continue;
      this.missed = cutStart && i === 0 || cutEnd && i === all.length - 1 && !ends;
      yield;
      const got = this.missed ? null : shown(ends ? line.slice(0, -1) : line, i), s = typeof got === "string" || got === null ? got : yield* got;
      if (this.missed) {
        unchecked++;
        continue;
      }
      note();
      if (s !== null) out.push(ends ? s + "\n" : s);
    }
    note();
    return out.reverse().join("");
  }

  /** Whether the line is short enough to check; one that isn't counts as unchecked. */
  fits(line: string): boolean {
    const fits = line.length <= MAX_LINE;
    if (!fits) this.missed = true;
    return fits;
  }
}
