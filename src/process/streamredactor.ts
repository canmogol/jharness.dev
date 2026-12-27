import { MIN_SECRET } from "../events/redact.ts";

export const MASK = "***";
export { MIN_SECRET };

/**
 * Spec 193 (D-225): replaces secrets in a stream of output read in pieces, before anything cuts it. Every character that belongs
 * to an occurrence of any secret is replaced, a run of them by one ***; a secret split across two reads is replaced once whole,
 * since an end that a secret starts with waits for the next read. What `feed` returns holds no character of a secret's
 * occurrence, so a later cut, at any place, can't leave a prefix or a suffix of one.
 */
export class StreamRedactor {
  readonly #secrets: readonly string[];
  #pending = "";
  /** How many leading characters of #pending belong to an occurrence that started in an earlier read, whose MASK was returned already. */
  #carry = 0;
  /** Whether the last character returned so far was part of a MASK, so an adjacent occurrence joins it. */
  #masked = false;

  constructor(secrets: readonly string[]) {
    this.#secrets = [...new Set(secrets)].filter(s => s.length >= MIN_SECRET).sort((a, b) => b.length - a.length);
  }
  get none(): boolean { return this.#secrets.length === 0; }

  /** The redacted text that is safe to keep now; a possible start of a secret at the end waits for the next read. */
  feed(text: string): string { return this.#step(text, false); }
  /** The rest, once the stream ended: what waited is not a secret's start after all. */
  finish(): string { return this.#step("", true); }

  #step(text: string, end: boolean): string {
    if (this.none) return text;
    const p = this.#pending + text, n = p.length, h = end ? n : n - this.#heldBack(p);
    // The furthest end of an occurrence that starts before h; the carried one counts as starting before 0.
    let reach = this.#carry, covered: Uint8Array | null = null;
    if (reach > 0) covered = new Uint8Array(n).fill(1, 0, reach);
    for (const x of this.#secrets) {
      let marked = 0;
      for (let i = p.indexOf(x); i >= 0; i = p.indexOf(x, i + 1)) {
        (covered ??= new Uint8Array(n)).fill(1, Math.max(i, marked), i + x.length);
        marked = i + x.length;
        if (i < h) reach = Math.max(reach, i + x.length);
      }
    }
    this.#pending = p.slice(h);
    if (h === 0) return "";
    this.#carry = Math.max(0, reach - h);
    let out = "", from = 0;
    if (covered === null) this.#masked = false;
    else while (from < h) {
      // Runs of covered and of plain characters take turns.
      const secret = covered[from]!, next = covered.indexOf(secret ? 0 : 1, from), to = next < 0 || next > h ? h : next;
      if (!secret) out += p.slice(from, to);
      else if (!this.#masked) out += MASK;
      this.#masked = secret === 1;
      from = to;
    }
    return out + p.slice(from, h);
  }

  /**
   * The length of the longest end of p that a secret starts with. Every occurrence that starts before it ends inside p: one that
   * didn't would make a longer end that a secret starts with.
   */
  #heldBack(p: string): number {
    for (let k = Math.min(p.length, this.#secrets[0]!.length - 1); k > 0; k--)
      if (this.#secrets.some(x => x.length > k && x[0] === p[p.length - k] && p.endsWith(x.slice(0, k)))) return k;
    return 0;
  }
}

/** One whole text with every occurrence of each secret replaced; secrets shorter than the minimum stay. */
export function redact(text: string, secrets: readonly string[]): string {
  const r = new StreamRedactor(secrets);
  return r.feed(text) + r.finish();
}
