// The model's tokenizer, from its header: GPT-2's byte-level BPE, as ModernBERT declares it. The ids must be those that ModelJars gave, which JHarness ran the
// model with before; test/reviewer/tokenizer.test.ts holds some thousand texts to that.
import { BadWeights } from "./gguf.ts";
import type { Weights } from "./weights.ts";

/** What the header says of a token. Those that the vocabulary's makers added are cut out of any text; control tokens, such as [SEP], never are. */
const UNKNOWN = 2, ADDED = 4;
/** GPT-2's way of cutting a text into words, each of which is encoded alone. */
const WORDS = /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\p{White_Space}\p{L}\p{N}]+|\p{White_Space}+(?!\P{White_Space})|\p{White_Space}+/gu;
/** Words whose tokens are kept, and the longest that is: most of a request is the same from one to the next. */
const KEPT = 10_000, KEPT_LENGTH = 40;

/** The character that stands for each byte in the vocabulary: itself where it can be seen, else one from U+0100 on. */
const BYTES = ((): string[] => {
  let next = 0x100;
  return Array.from({ length: 256 }, (_, b) => String.fromCharCode(b > 0x20 && b < 0x7f || b > 0xa0 && b !== 0xad ? b : next++));
})();

export class Tokenizer {
  readonly #ids = new Map<string, number>();
  /** How early each pair of parts is joined. */
  readonly #ranks = new Map<string, number>();
  /** The added tokens, the longest first. */
  readonly #added: (readonly [text: string, id: number])[] = [];
  readonly #words = new Map<string, readonly number[]>();

  constructor(weights: Pick<Weights, "list">) {
    const tokens = weights.list<string>("tokenizer.ggml.tokens", "string"), kinds = weights.list<number>("tokenizer.ggml.token_type", "number");
    if (kinds.length !== tokens.length) throw new BadWeights("the weights file is damaged: its lists of tokens have different lengths");
    tokens.forEach((t, id) => {
      this.#ids.set(t, id);
      if (t !== "" && (kinds[id] === ADDED || kinds[id] === UNKNOWN)) this.#added.push([t, id]);
    });
    this.#added.sort(([a], [b]) => b.length - a.length);
    weights.list<string>("tokenizer.ggml.merges", "string").forEach((pair, rank) => this.#ranks.set(pair, rank));
    // So that no word is met later that has no tokens. The other bytes never come up in UTF-8, and the vocabulary leaves them out.
    BYTES.forEach((c, b) => { if (b < 0xc0 || b > 0xc1 && b < 0xf5) this.id(c); });
  }
  id(token: string): number {
    const id = this.#ids.get(token);
    if (id === undefined) throw new BadWeights(`the weights file's vocabulary has no ${JSON.stringify(token)}`);
    return id;
  }

  encode(text: string): number[] {
    let parts: (string | number)[] = [text];
    for (const [t, id] of this.#added)
      if (text.includes(t)) parts = parts.flatMap(p => typeof p === "number" ? [p] : p.split(t).flatMap((s, i) => i === 0 ? [s] : [id, s]));
    const out: number[] = [];
    for (const p of parts) {
      if (typeof p === "number") out.push(p);
      else for (const [word] of p.matchAll(WORDS)) for (const id of this.#word(word)) out.push(id);
    }
    return out;
  }
  #word(word: string): readonly number[] {
    const known = this.#words.get(word);
    if (known) return known;
    const ids = this.#join(Array.from(Buffer.from(word, "utf8"), b => BYTES[b]!));
    if (word.length <= KEPT_LENGTH) {
      if (this.#words.size >= KEPT) this.#words.clear();
      this.#words.set(word, ids);
    }
    return ids;
  }
  /** Joins the pair with the lowest rank, the first of equal ones, until no two neighbours are a pair. */
  #join(parts: string[]): number[] {
    const rank = (i: number): number => i < 0 || i + 1 >= parts.length ? Infinity : this.#ranks.get(`${parts[i]} ${parts[i + 1]}`) ?? Infinity;
    const ranks = parts.map((_, i) => rank(i));
    for (;;) {
      let best = Infinity, at = -1;
      for (let i = 0; i < ranks.length; i++) if (ranks[i]! < best) { best = ranks[i]!; at = i; }
      if (at < 0) return parts.map(p => this.id(p));
      parts.splice(at, 2, parts[at]! + parts[at + 1]!);
      ranks.splice(at, 1);
      ranks[at] = rank(at);
      if (at > 0) ranks[at - 1] = rank(at - 1);
    }
  }
}
