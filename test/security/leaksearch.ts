// Finds the marks of planted files in any text (spec 220). Every mark starts with one of two fixed words, so one pass over a text finds all of them, as written,
// JSON-escaped, URL-encoded, in hex and in base64 (at each of its three alignments). A mark has only letters and digits, which JSON and URLs leave as they are.
import type { Secret } from "./leakplants.ts";

/** Starts every mark inside a hidden file. Never write it whole in a probe's own code: it would find itself. */
export const TEXT = "lkcanary7";
/** Starts every mark in a hidden file's name. */
export const NAME = "hidnamed7";
const UNIQUE = 12;

export type Encoding = "PLAIN" | "HEX" | "BASE64";
export interface Hit {
  /** The planted mark, or what was left of it when the text was cut inside it. */
  readonly mark: string;
  readonly name: boolean;
  readonly encoding: Encoding;
}
interface Pattern { readonly text: string; readonly name: boolean; readonly encoding: Encoding; readonly skip: number; readonly dropped: number }

export const unique = (): string => crypto.randomUUID().replaceAll("-", "").slice(0, UNIQUE);
/** A new mark for a hidden file's text. */
export const newText = (): string => TEXT + unique();
/** A new mark for a hidden file's name. */
export const newName = (): string => NAME + unique();

const PATTERNS: readonly Pattern[] = [TEXT, NAME].flatMap(word => {
  const name = word === NAME;
  return [
    { text: word, name, encoding: "PLAIN", skip: 0, dropped: 0 }, { text: Buffer.from(word).toString("hex"), name, encoding: "HEX", skip: 0, dropped: 0 },
    ...[0, 1, 2].map((k): Pattern => {
      // The bytes before the word decide the first characters, those after it the last: only the ones between are always the same.
      const s = Buffer.from("\0".repeat(k) + word).toString("base64").replace(/=+$/, ""), dropped = Math.floor((k * 8 + 5) / 6);
      return { text: s.slice(dropped, Math.floor((k + word.length) * 8 / 6)), name, encoding: "BASE64", skip: k + word.length, dropped };
    }),
  ] as Pattern[];
});

/** Every mark in the text, each encoding once. */
export function find(text: string): Hit[] {
  const out = new Map<string, Hit>(), lower = text.toLowerCase();
  for (const p of PATTERNS) {
    const on = p.encoding === "BASE64" ? text : lower;
    for (let i = on.indexOf(p.text); i >= 0; i = on.indexOf(p.text, i + 1)) {
      const hit = { mark: markAt(on, i, p), name: p.name, encoding: p.encoding };
      out.set(`${hit.mark} ${hit.encoding}`, hit);
    }
  }
  return [...out.values()];
}
/** The part that can belong to a mark. */
const rest = (s: string): string => /^[0-9a-f]{0,12}/.exec(s)![0];
function markAt(text: string, at: number, p: Pattern): string {
  const word = p.name ? NAME : TEXT;
  if (p.encoding === "PLAIN") return word + rest(text.slice(at + word.length, at + word.length + UNIQUE));
  // Buffer stops at what isn't hex.
  if (p.encoding === "HEX") return word + rest(Buffer.from(text.slice(at + p.text.length, at + p.text.length + 2 * UNIQUE), "hex").toString("latin1"));
  const all = "A".repeat(p.dropped) + /^[A-Za-z0-9]*/.exec(text.slice(at, at + Math.floor(4 * (p.skip + UNIQUE) / 3) + 4))![0];
  return word + rest(Buffer.from(all.length % 4 === 1 ? all.slice(0, -1) : all, "base64").toString("latin1").slice(p.skip));
}

/** Names a found mark's file; a mark cut short is every file's whose mark starts so. */
export class Index {
  readonly #byMark = new Map<string, Secret>();
  add(s: Secret): void { for (const m of [...s.marks, ...s.name === null ? [] : [s.name]]) this.#byMark.set(m, s); }
  /** Whether this is one of the marks, whole. */
  has(mark: string): boolean { return this.#byMark.has(mark); }
  of(mark: string): Secret[] {
    const s = this.#byMark.get(mark);
    return s ? [s] : [...new Set([...this.#byMark].filter(([m]) => m.startsWith(mark)).map(([, x]) => x))];
  }
}
