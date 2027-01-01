// Where a run without a terminal writes. Nothing here waits for a reader that is slow: the run goes on, as Esc and signals must, and `flushed` waits at the
// end.
import { Gathered } from "../events/gathered.ts";
import type { Writable } from "node:stream";
import { utf8, write, writing } from "../events/json.ts";
import { CHUNK, inSlices } from "../events/slices.ts";
import { escapeJson } from "./terminalsafe.ts";

export interface Output {
  write(text: string): void;
  /** Ends when what was written has reached the reader, or nobody reads it any more. */
  flushed(): Promise<void>;
  /** Whether nobody reads it any more. */
  readonly gone?: boolean;
}
export function output(to: Writable): Output {
  /** The first half of a character whose second half is still to come: a model may send them apart, and each alone would be written as U+FFFD. */
  let half = "";
  let gone = false, open = 0, done = Promise.withResolvers<void>();
  // A reader that went away (`jharness -p … | head`) doesn't end the run, as in the original.
  to.on("error", () => { gone = true; done.resolve(); });
  return {
    write(text) {
      text = half + text;
      half = /[\ud800-\udbff]$/.exec(text)?.[0] ?? "";
      if (half !== "") text = text.slice(0, -1);
      if (gone || text === "") return;
      if (open++ === 0) done = Promise.withResolvers();
      to.write(utf8(text), () => { if (--open === 0) done.resolve(); });
    },
    flushed: async () => { if (open > 0 && !gone) await done.promise; },
    get gone() { return gone; },
  };
}
/** Keeps what is written, for tests. */
export class Kept implements Output {
  readonly #said = new Gathered();
  readonly gone = false;
  get text(): string { return this.#said.text; }
  write(text: string): void { this.#said.add(text); }
  async flushed(): Promise<void> {}
}

/** JSON values and events as lines, in the order they are given; a large one is written in slices, so that Esc and signals still get their turn. */
export class Lines {
  #last: Promise<void> | null = null;
  constructor(private readonly to: Output) {}
  add(v: unknown): void {
    if (this.#last === null && small(v)) { this.to.write(escapeJson(write(v)) + "\n"); return; }
    const mine: Promise<void> = (this.#last ?? Promise.resolve()).then(async () => {
      for (const part of await inSlices(writing(v))) this.to.write(escapeJson(part));
      this.to.write("\n");
      if (this.#last === mine) this.#last = null;
    });
    this.#last = mine;
    // Told to who waits for the end; it isn't waited for before.
    mine.catch(() => {});
  }
  async done(): Promise<void> { await this.#last; }
}
/** Whether a value's own texts are short. What lies deeper in it is short, but for a list of denied calls. */
function small(v: unknown): boolean {
  let n = 0;
  for (const x of v instanceof Map ? v.values() : Object.values(v as object)) n += typeof x === "string" ? x.length : Array.isArray(x) ? x.length * 64 : 8;
  return n < CHUNK;
}
