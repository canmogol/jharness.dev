// The charsets api.readBytes decodes. Bun's TextDecoder isn't used: under "ISO-8859-1" it decodes windows-1252, as browsers do, and it
// doesn't say where text is wrong or how much of a cut character is left. The tables are the JDK's own, so that a file reads as it
// did (compare/host/charsets.sh makes them).
import { readFileSync } from "node:fs";
import { atOnce, CHUNK } from "../events/slices.ts";
import packed from "../../assets/charsets.zst" with { type: "file" };

/** What decoding a range gave: `at` is where it stopped, `bad` whether at bytes that are no character rather than at the end or a cut one. */
export interface Decoded { text: string; at: number; bad: boolean }
export interface Charset { name: string; decode: (b: Buffer, from: number) => Decoded }

interface Scanned { at: number; units: number; bad: boolean }
/**
 * Goes over valid UTF-8 from `at` until `max` UTF-16 units, bytes that aren't valid, or a rest that may be a cut character. As the
 * JDK's decoder, it also reports bad bytes right after the last unit that fits.
 */
export function scanUtf8(b: Uint8Array, at: number, max = Infinity): Scanned {
  let units = 0;
  const end = b.length, stop = (bad: boolean): Scanned => ({ at, units, bad }), on = (i: number): boolean => (b[i]! & 0xc0) === 0x80;
  while (at < end) {
    const b1 = b[at]!, left = end - at;
    if (b1 < 0x80) {
      if (units >= max) return stop(false);
      at++; units++;
    } else if (b1 >= 0xc2 && b1 < 0xe0) {
      if (left < 2 || units >= max) return stop(false);
      if (!on(at + 1)) return stop(true);
      at += 2; units++;
    } else if (b1 >= 0xe0 && b1 < 0xf0) {
      if (left > 1 && (!on(at + 1) || (b1 === 0xe0 && b[at + 1]! < 0xa0))) return stop(true);
      if (left < 3 || units >= max) return stop(false);
      if (!on(at + 2) || (b1 === 0xed && b[at + 1]! >= 0xa0)) return stop(true);
      at += 3; units++;
    } else if (b1 >= 0xf0 && b1 < 0xf5) {
      if (left > 1 && (!on(at + 1) || (b1 === 0xf0 && b[at + 1]! < 0x90) || (b1 === 0xf4 && b[at + 1]! >= 0x90))) return stop(true);
      if (left > 2 && !on(at + 2)) return stop(true);
      if (left < 4 || units + 2 > max) return stop(false);
      if (!on(at + 3)) return stop(true);
      at += 4; units += 2;
    } else return stop(true);
  }
  return stop(false);
}

/** UTF-16 units being gathered into a text; there are never more than bytes. */
class Units {
  readonly #all: Uint16Array<ArrayBuffer>;
  #size = 0;
  constructor(most: number) { this.#all = new Uint16Array(most); }
  add(unit: number): void { this.#all[this.#size++] = unit; }
  text(): string { return Buffer.from(this.#all.buffer, 0, this.#size * 2).toString("utf16le"); }
}

/** @param big the byte order, or null to take it from a byte order mark, or else `otherwise` */
const utf16 = (big: boolean | null, otherwise = true) => (b: Buffer, from: number): Decoded => {
  let order = big, at = from, bad = false;
  const out = new Units(b.length), read = (i: number): number => order ? b.readUInt16BE(i) : b.readUInt16LE(i);
  if (order === null && b.length - at > 1) {
    const mark = b.readUInt16BE(at);
    order = mark === 0xfeff ? true : mark === 0xfffe ? false : otherwise;
    if (mark === 0xfeff || mark === 0xfffe) at += 2;
  }
  for (; at + 1 < b.length; at += 2) {
    const c = read(at);
    if (c < 0xd800 || c > 0xdfff) { out.add(c); continue; }
    if (c < 0xdc00 && b.length - at < 4) break;
    const low = c < 0xdc00 ? read(at + 2) : 0;
    if (low < 0xdc00 || low > 0xdfff) { bad = true; break; }
    out.add(c); out.add(low);
    at += 2;
  }
  return { text: out.text(), at, bad };
};
/** @param big the byte order whose mark is skipped at the start, or null for either */
const utf32 = (big: boolean | null) => (b: Buffer, from: number): Decoded => {
  const out = new Units(b.length);
  let order = big ?? true, at = from, bad = false;
  if (b.length - at > 3) {
    const mark = b.readUInt32BE(at);
    if (mark === 0xfeff && big !== false) at += 4;
    else if (mark === 0xfffe0000 && big !== true) { order = false; at += 4; }
  }
  for (; at + 3 < b.length; at += 4) {
    const c = order ? b.readUInt32BE(at) : b.readUInt32LE(at);
    if (c > 0x10ffff) { bad = true; break; }
    if (c < 0x10000) out.add(c);
    else { out.add(0xd800 + (c - 0x10000 >> 10)); out.add(0xdc00 + (c & 0x3ff)); }
  }
  return { text: out.text(), at, bad };
};
const UTF8: Charset = { name: "UTF-8", decode: (b, from) => { const { at, bad } = scanUtf8(b, from); return { text: b.toString("utf8", from, at), at, bad }; } };
const UNICODE: Record<string, Charset["decode"]> = {
  "UTF-8": UTF8.decode, "UTF-16": utf16(null), "UTF-16BE": utf16(true), "UTF-16LE": utf16(false), "x-UTF-16LE-BOM": utf16(null, false),
  "UTF-32": utf32(null), "UTF-32BE": utf32(true), "UTF-32LE": utf32(false), "X-UTF-32BE-BOM": utf32(true), "X-UTF-32LE-BOM": utf32(false),
};

/** Where a table has no character. */
const NONE = 0xfffd;
/**
 * A charset by its table: 256 characters for single bytes, then 256 for the second byte after each of `leads`. EUC-JP has 256 times
 * 256 more for what follows 0x8f, and GB18030 one for each of its first four-byte codes.
 */
function byTable(name: string, table: Uint16Array, leads: number[]): Charset["decode"] {
  const row = new Int32Array(256).fill(-1), oneByte = leads.length === 0, beyond = 256 + leads.length * 256;
  leads.forEach((lead, i) => { row[lead] = 256 + i * 256; });
  return (b, from) => {
    const out = new Units(b.length), done = (at: number, bad: boolean): Decoded => ({ text: out.text(), at, bad });
    let at = from;
    while (at < b.length) {
      const b1 = b[at]!, left = b.length - at;
      let c = table[b1]!, size = 1;
      if (c === NONE) {
        if (oneByte) return done(at, true);
        if (left < 2) return done(at, name === "GB18030" && (b1 === 0x80 || b1 === 0xff));
        const b2 = b[at + 1]!;
        size = 2;
        if (row[b1]! >= 0) c = table[row[b1]! + b2]!;
        if (name === "EUC-JP" && b1 === 0x8f) {
          if (left < 3) return done(at, false);
          size = 3;
          c = table[beyond + b2 * 256 + b[at + 2]!]!;
        } else if (name === "GB18030" && b1 > 0x80 && b1 < 0xff) {
          if (b2 >= 0x30 && b2 <= 0x39) {
            if (left < 4) return done(at, false);
            const b3 = b[at + 2]!, b4 = b[at + 3]!;
            if (b3 < 0x81 || b3 > 0xfe || b4 < 0x30 || b4 > 0x39) return done(at, true);
            const n = (((b1 - 0x81) * 10 + b2 - 0x30) * 126 + b3 - 0x81) * 10 + b4 - 0x30, wide = n - 0x2e248;
            size = 4;
            if (n < table.length - beyond) c = table[beyond + n]!;
            else if (wide >= 0 && wide < 0x100000) {
              out.add(0xd800 + (wide >> 10));
              c = 0xdc00 + (wide & 0x3ff);
            }
          } else if (b2 >= 0x40 && b2 !== 0x7f && b2 !== 0xff && c === NONE) {
            // The JDK gives this character here, where elsewhere it refuses the bytes.
            out.add(NONE);
            at += size;
            continue;
          }
        }
        if (c === NONE) return done(at, true);
      }
      out.add(c);
      at += size;
    }
    return done(at, false);
  };
}

let known: Map<string, Charset> | null = null;
/** Every charset by its names in lower case; unpacked when first asked for. */
function load(): Map<string, Charset> {
  const all = Buffer.from(Bun.zstdDecompressSync(readFileSync(packed))), end = all.indexOf("\n\n"), halves = all.subarray(end + 2), size = halves.length / 2;
  const characters = Uint16Array.from({ length: size }, (_, i) => halves[i]! | halves[size + i]! << 8), byName = new Map<string, Charset>();
  let at = 0;
  for (const line of all.toString("latin1", 0, end).split("\n")) {
    const [name, aliases, leads, length] = line.split("\t") as [string, string, string, string];
    const table = characters.subarray(at, at += Number(length));
    const c: Charset = { name, decode: UNICODE[name] ?? byTable(name, table, leads.split(" ").filter(Boolean).map(Number)) };
    for (const n of [name, ...aliases.split(" ").filter(Boolean)]) byName.set(n.toLowerCase(), c);
  }
  return byName;
}
/** The charset with this name or alias, in any case, or null. */
export const charset = (name: string): Charset | null => /^utf-?8$/i.test(name) ? UTF8 : (known ??= load()).get(name.toLowerCase()) ?? null;
export { UTF8 };

/** Bytes as UTF-8 text with U+FFFD for what isn't, as Java's `new String` has it: one for a whole encoded surrogate, not one a byte. */
export function* leniently(b: Buffer): Generator<void, string> {
  const out: string[] = [], on = (i: number): boolean => (b[i]! & 0xc0) === 0x80;
  for (let from = 0, end: number; from < b.length; from = end) {
    end = Math.min(from + CHUNK, b.length);
    // Not inside a character. Four bytes that only go on belong to none, so what comes after three of them may start a piece.
    for (let back = 0; end < b.length && on(end) && back < 3; back++) end--;
    if (end < b.length && on(end)) end += 3;
    out.push(piece(b.subarray(from, end)));
    yield;
  }
  return out.join("");
}
function piece(b: Buffer): string {
  if (!b.includes(0xed)) return b.toString();
  // U+FFFD takes three bytes, and an encoded surrogate at least two.
  const fixed = Buffer.allocUnsafe(Math.ceil(b.length * 1.5));
  let size = 0;
  for (let i = 0; i < b.length;) {
    if (b[i] !== 0xed || i + 1 >= b.length || b[i + 1]! < 0xa0 || b[i + 1]! > 0xbf) { fixed[size++] = b[i++]!; continue; }
    i += i + 2 < b.length && (b[i + 2]! & 0xc0) === 0x80 ? 3 : 2;
    fixed[size++] = 0xef; fixed[size++] = 0xbf; fixed[size++] = 0xbd;
  }
  return fixed.toString("utf8", 0, size);
}
/** The same without a pause, for a short text. */
export const lenient = (b: Buffer): string => atOnce(leniently(b));
