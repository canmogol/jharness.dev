// A yes-or-no question as Laya reads it, by the template in its header: [CLS]noul question: QUESTION[SEP][MASK] false: ...[MASK] true: ...[SEP]STATE[SEP].
// The model gives a score for each option at its [MASK].
//
// The options stand side by side: both start at the same position, and neither sees the other, so their order doesn't count. That is how ModelJars lays them
// out, and the reviewer's thresholds were measured with it (docs/local-reviewer.md).
import type { Tokenizer } from "./tokenizer.ts";

const OPTIONS = [" false: no, the statement does not hold", " true: yes, the statement holds"];

export interface Prompt {
  readonly ids: readonly number[];
  /** Where each option's [MASK] is: no first, then yes. */
  readonly markers: readonly number[];
  /** Each token's position, by which the model tells how far two are apart. */
  readonly positions: readonly number[];
  /** The option a token belongs to, from 1, or 0. */
  readonly options: readonly number[];
}

export class Prompter {
  readonly #marks: Readonly<Record<"start" | "end" | "mask", number>>;
  readonly #options: readonly (readonly number[])[];
  /** @param most the most tokens a question may have with its options */
  constructor(private readonly tokenizer: Tokenizer, private readonly most: number) {
    this.#marks = { start: tokenizer.id("[CLS]"), end: tokenizer.id("[SEP]"), mask: tokenizer.id("[MASK]") };
    this.#options = OPTIONS.map(o => tokenizer.encode(o));
  }
  of(question: string, state: string): Prompt {
    const { start, end, mask } = this.#marks, ids = [start, ...this.tokenizer.encode("noul question: " + question), end], markers: number[] = [];
    const positions = ids.map((_, i) => i), options = ids.map(() => 0), first = ids.length;
    this.#options.forEach((tokens, i) => {
      markers.push(ids.length);
      for (const [j, id] of [mask, ...tokens].entries()) { ids.push(id); positions.push(first + j); options.push(i + 1); }
    });
    if (ids.length + 1 > this.most) throw new Error(`the question has ${ids.length + 1} tokens with its options, more than ${this.most}`);
    // What follows goes on after the longest option.
    let next = first + 1 + Math.max(...this.#options.map(o => o.length));
    for (const id of [end, ...this.tokenizer.encode(state), end]) { ids.push(id); positions.push(next++); options.push(0); }
    return { ids, markers, positions, options };
  }
}
