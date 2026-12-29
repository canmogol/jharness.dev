// Parts of files for api.readFile(path, options) and api.readBytes (spec 061): by lines or bytes, as text in a charset, or as base64
// or hex. One call returns at most MAX bytes of the file; the file may be any size.
import type { Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import type { OpenFile } from "../events/safefs.ts";
import { inSlices } from "../events/slices.ts";
import { type Charset, charset as find, scanUtf8, UTF8 } from "./charsets.ts";

/** The most bytes of a file that one call returns: the original's HostApi.MAX_READ_BYTES. */
export const MAX = 1 << 20;
/** The most lines one call may ask for. */
const MAX_LINES = 100_000;
/** The largest number there is for an offset or a line: Java's long. */
const MAX_LONG = 2 ** 63;

/** A call the agent made with a wrong argument, or for a file it can't read that way. */
export class ReadError extends Error {}

/** Throws for options readFile doesn't take. */
export function checkTextOptions(o: Fields): void {
  onlyKeys(o, ["fromLine", "length", "lines", "offset"], "readFile");
  if (byLines(o) && byBytes(o)) throw new ReadError("readFile takes {fromLine, lines} or {offset, length}, not both");
  checkNumber(o, "fromLine", 1);
  checkNumber(o, "lines", 1, MAX_LINES);
  checkNumber(o, "offset", 0);
  checkNumber(o, "length", 1, MAX);
}
/** Throws for options readBytes doesn't take. */
export function checkByteOptions(o: Fields): void {
  onlyKeys(o, ["encoding", "length", "offset"], "readBytes");
  checkNumber(o, "offset", 0);
  checkNumber(o, "length", 1, MAX);
  if (!has(o, "encoding")) return;
  const name = o["encoding"];
  if (typeof name !== "string" || P.isBlank(name)) throw new ReadError('"encoding" must be base64, hex or a charset name such as ISO-8859-1');
  if (!/^(base64|hex)$/i.test(name)) charset(name);
}
const has = (o: Fields, k: string): boolean => o[k] !== undefined;
const byLines = (o: Fields): boolean => has(o, "fromLine") || has(o, "lines");
const byBytes = (o: Fields): boolean => has(o, "offset") || has(o, "length");
const number = (o: Fields, k: string, otherwise: number): number => (o[k] as number | undefined) ?? otherwise;

function onlyKeys(o: Fields, allowed: string[], api: string): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new ReadError(`${api} doesn't take "${k}" (it takes ${allowed.join(", ")})`);
}
function checkNumber(o: Fields, k: string, min: number, max = MAX_LONG): void {
  const v = o[k];
  if (v === undefined || (Number.isInteger(v) && (v as number) >= min && (v as number) <= max && v !== MAX_LONG)) return;
  throw new ReadError(`"${k}" must be a whole number from ${min}${max === MAX_LONG ? " up" : " to " + max}`);
}
function charset(name: string): Charset {
  const c = find(name);
  if (c === null) throw new ReadError(`unknown charset "${name}"; use a name such as UTF-8, ISO-8859-1, windows-1252 or UTF-16LE, or base64 or hex for binary files`);
  return c;
}

/** " (lines 10 to 59)", " (bytes from 0, up to 1048576)" or "", for the api.call summary. */
export function describe(o: Fields): string {
  if (byLines(o)) {
    const from = number(o, "fromLine", 1);
    return has(o, "lines") ? ` (lines ${from} to ${BigInt(from) + BigInt(number(o, "lines", 0)) - 1n})` : ` (from line ${from})`;
  }
  if (byBytes(o)) return ` (bytes from ${number(o, "offset", 0)}, up to ${number(o, "length", MAX)})`;
  return has(o, "encoding") ? ` (${o["encoding"] as string})` : "";
}

/** One step of work, which takes its share of the thread's time with the rest. */
// eslint-disable-next-line require-yield -- nothing to pause in
function* once<T>(step: () => T): Generator<void, T> { return step(); }
/** UTF-8 text of some lines, or of a byte range cut to whole characters. */
export const text = (f: OpenFile, rel: string, o: Fields, signal?: AbortSignal): Promise<string> =>
  inSlices(byBytes(o) ? once(() => decode(f, rel, number(o, "offset", 0), number(o, "length", MAX), UTF8, true).text)
    : lines(f, rel, number(o, "fromLine", 1), number(o, "lines", Infinity)), signal);

/** The UTF-16 units that the original decodes at a time, so that it finds bad bytes past the lines asked for only when they are near. */
const BLOCK = 8192;
/** The text of a file, block by block. */
class Blocks {
  #at = 0;
  #held: Buffer = Buffer.alloc(0);
  #start = 0;
  #ended = false;
  constructor(private readonly f: OpenFile, private readonly rel: string) {}
  /** The next block, or null at the end. */
  next(): string | null {
    // A block is at most three bytes for each unit. One byte more tells what comes after it.
    if (!this.#ended && this.#held.length - this.#start < BLOCK * 3 + 4) {
      const more = this.f.read(this.#at, 16 * BLOCK);
      this.#ended = more.length < 16 * BLOCK;
      this.#at += more.length;
      this.#held = Buffer.concat([this.#held.subarray(this.#start), more]);
      this.#start = 0;
    }
    const from = this.#start, { at, units, bad } = scanUtf8(this.#held, from, BLOCK);
    // A character cut by the end of the file is wrong only once there is nothing before it.
    if (bad || (units === 0 && from < this.#held.length)) throw new ReadError(this.rel + " is not UTF-8 text; api.readBytes reads it as base64 or hex, or in another charset");
    this.#start = at;
    return units === 0 ? null : this.#held.toString("utf8", from, at);
  }
}
/** Lines end with \n, \r or \r\n, as for Java's readLine; each comes back with \n. */
function* lines(f: OpenFile, rel: string, from: number, want: number): Generator<void, string> {
  const blocks = new Blocks(f, rel), out: string[] = [];
  let line = 0, taken = 0, size = 0, parts: string[] = [], lineSize = 0, started = false, afterReturn = false;
  /** Whether to go on. */
  const ended = (): boolean => {
    if (++line >= from) {
      if (size + lineSize + 1 > MAX) {
        if (taken === 0) throw new ReadError(`${rel} line ${line} is longer than ${MAX} bytes; read it with {offset, length} or api.readBytes`);
        return false;
      }
      out.push(...parts, "\n");
      size += lineSize + 1;
      taken++;
    }
    parts = [];
    lineSize = 0;
    started = false;
    return taken < want;
  };
  for (let block = blocks.next(); block !== null; block = blocks.next()) {
    yield;
    let at = afterReturn && block[0] === "\n" ? 1 : 0;
    afterReturn = false;
    for (let newline = block.indexOf("\n", at), back = block.indexOf("\r", at); at < block.length;) {
      if (newline >= 0 && newline < at) newline = block.indexOf("\n", at);
      if (back >= 0 && back < at) back = block.indexOf("\r", at);
      const end = newline < 0 ? back : back < 0 ? newline : Math.min(newline, back), part = block.slice(at, end < 0 ? block.length : end);
      if (part !== "") {
        started = true;
        if (line + 1 >= from) {
          lineSize += Buffer.byteLength(part);
          parts.push(part);
          // Nothing more can be given, and the line's end may be far away.
          if (size + lineSize + 1 > MAX) {
            ended();
            return out.join("");
          }
        }
      }
      if (end < 0) break;
      at = end + 1;
      if (block[end] === "\r") {
        if (at === block.length) afterReturn = true;
        else if (block[at] === "\n") at++;
      }
      if (!ended()) return out.join("");
    }
  }
  if (started) ended();
  return out.join("");
}

export interface BytesResult { path: string; size: number; offset: number; length: number; nextOffset: number; eof: boolean; encoding: string; content: string }
/** What api.readBytes gives. */
export const bytes = (f: OpenFile, rel: string, o: Fields, signal?: AbortSignal): Promise<BytesResult> => inSlices(once(() => bytesNow(f, rel, o)), signal);
function bytesNow(f: OpenFile, rel: string, o: Fields): BytesResult {
  const offset = number(o, "offset", 0), length = number(o, "length", MAX), encoding = (o["encoding"] as string | undefined) ?? "base64", { size } = f;
  const result = (read: number, name: string, content: string): BytesResult =>
    ({ path: rel, size, offset, length: read, nextOffset: offset + read, eof: offset + read >= size, encoding: name, content });
  if (/^(base64|hex)$/i.test(encoding)) {
    const b = range(f, offset, length, size), name = encoding.toLowerCase() as "base64" | "hex";
    return result(b.length, name, b.toString(name));
  }
  const cs = charset(encoding), d = decode(f, rel, offset, length, cs, false);
  return result(d.at, cs.name, d.text);
}

/**
 * Decodes a byte range strictly. A character cut at the end is left for the next call; with `skipLead`, UTF-8 continuation bytes at
 * the start (a cut at the front) are skipped.
 */
function decode(f: OpenFile, rel: string, offset: number, length: number, cs: Charset, skipLead: boolean): { text: string; at: number } {
  const { size } = f, b = range(f, offset, length, size);
  let start = 0;
  while (skipLead && start < 3 && start < b.length && (b[start]! & 0xc0) === 0x80) start++;
  const d = cs.decode(b, start);
  if (d.bad || (offset + b.length >= size && d.at < b.length))
    throw new ReadError(`${rel} has bytes that aren't valid ${cs.name} near byte ${offset + d.at}; read it with api.readBytes as base64 or hex, or in another charset`);
  return d;
}
const range = (f: OpenFile, offset: number, length: number, size: number): Buffer => offset >= size ? Buffer.alloc(0) : f.read(offset, Math.min(length, size - offset));

/** The whole of a file, `size` bytes, for a caller that has looked at the size. */
export const all = (f: OpenFile, size: number): Buffer => range(f, 0, size, size);
