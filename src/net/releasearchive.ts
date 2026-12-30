// Reads a release's archive (spec 218): the gzip'd tar that scripts/package.sh makes with GNU's tar and with macOS's. No `tar` is started, and nothing is written
// here: each file's bytes go to whoever wants them, piece by piece, as an archive unpacks to more than 300 MB.
//
// What these two write is taken: plain files and folders with a ustar header, and GNU's header for a name of over 100 characters. All else is refused, also
// what other archives may hold rightly: links, devices, pax headers, macOS's `._` files.
import { Refused } from "./release.ts";

/** The most that an archive may unpack to, with its headers, and the most entries. A release has about 340 MB in 60. */
export const MAX_UNPACKED = 1_000_000_000, MAX_ENTRIES = 20_000;
/** The longest name that a header of GNU's may bring. */
const MAX_NAME = 1024;
const BLOCK = 512, ZEROS = Buffer.alloc(BLOCK);
const refuse = (why: string): never => { throw new Refused("the archive " + why); };

/** The unpacked bytes, as many at a time as are asked for. */
class Unpacked {
  readonly #from: AsyncIterator<Uint8Array>;
  readonly #max: number;
  #have: Uint8Array = ZEROS.subarray(0, 0);
  #seen = 0;
  constructor(packed: ReadableStream<Uint8Array<ArrayBuffer>>, max: number) {
    this.#from = (packed.pipeThrough(new DecompressionStream("gzip")) as ReadableStream<Uint8Array> & AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
    this.#max = max;
  }
  /** The next bytes, at most `max`; null at the end. */
  async next(max: number): Promise<Uint8Array | null> {
    while (this.#have.length === 0) {
      let got;
      try { got = await this.#from.next(); }
      // Its own words are "inflate failed" for whatever is wrong with the file.
      catch (e) { return refuse(`can't be unpacked: ${(e as Error).message}`); }
      if (got.done === true) return null;
      this.#have = got.value;
      if ((this.#seen += got.value.length) > this.#max) refuse(`unpacks to more than ${this.#max} bytes`);
    }
    const b = this.#have.subarray(0, max);
    this.#have = this.#have.subarray(b.length);
    return b;
  }
  /** Gives the next `n` bytes to `to`. */
  async pass(n: number, to: (b: Uint8Array) => void): Promise<void> {
    for (let left = n; left > 0;) {
      const b = await this.next(left) ?? refuse("ends in the middle of a file");
      left -= b.length;
      to(b);
    }
  }
  async exactly(n: number): Promise<Buffer> {
    const parts: Uint8Array[] = [];
    await this.pass(n, b => parts.push(b));
    return Buffer.concat(parts);
  }
  /** Stops reading what is packed. */
  async end(): Promise<void> { await this.#from.return?.(); }
}

const text = (h: Buffer, at: number, length: number): string => { const s = h.toString("latin1", at, at + length), end = s.indexOf("\0"); return end < 0 ? s : s.slice(0, end); };
/** A number as both write it: octal digits, then a NUL or a space where the field has room. */
function number(h: Buffer, at: number, length: number, what: string): number {
  const m = /^([0-7]+)[\0 ]*$/.exec(h.toString("latin1", at, at + length)) ?? refuse(`has a header with an odd ${what}`);
  return parseInt(m[1]!, 8);
}
interface Header { readonly name: string; readonly type: string; readonly bytes: number }
function headerOf(h: Buffer): Header {
  const sum = h.reduce((n, x, i) => n + (i >= 148 && i < 156 ? 0x20 : x), 0);
  if (number(h, 148, 8, "checksum") !== sum) refuse("has a damaged header");
  const magic = h.toString("latin1", 257, 265), posix = magic === "ustar\x0000";
  if (!posix && magic !== "ustar  \0") refuse("has a header that isn't ustar's");
  // In GNU's form other things stand where ustar's has the start of a long name.
  const before = posix ? text(h, 345, 155) : "";
  return { name: (before === "" ? "" : before + "/") + text(h, 0, 100), type: h.toString("latin1", 156, 157), bytes: number(h, 124, 12, "size") };
}

/**
 * Reads an archive to its end, or throws a Refused.
 * @param packed the archive's bytes
 * @param top the one folder that everything in it lies in
 * @param wanted gets each plain file's path below `top` and its size, and gives what takes its bytes, or null to pass over it
 */
export async function unpack(packed: ReadableStream<Uint8Array<ArrayBuffer>>, top: string, wanted: (path: string, bytes: number) => ((b: Uint8Array) => void) | null,
  limits = { unpacked: MAX_UNPACKED, entries: MAX_ENTRIES }): Promise<void> {
  const from = new Unpacked(packed, limits.unpacked);
  /** Every name so far in lower case, as a disk may not tell cases apart; and those that are folders. */
  const seen = new Set<string>(), folders = new Set<string>();
  let long: string | null = null;
  try {
    for (;;) {
      const h = await from.exactly(BLOCK);
      if (h.equals(ZEROS)) break;
      const { type, bytes, ...header } = headerOf(h);
      const skip = (): Promise<void> => from.pass((BLOCK - bytes % BLOCK) % BLOCK, () => {});
      if (type === "L" && long === null && header.name === "././@LongLink" && bytes > 0 && bytes <= MAX_NAME) {
        long = text(await from.exactly(bytes), 0, bytes);
        await skip();
        continue;
      }
      const name = long ?? header.name, folder = type === "5", path = folder ? name.replace(/\/$/, "") : name, parts = path.split("/"), key = path.toLowerCase();
      long = null;
      if (!folder && type !== "0") refuse(`holds ${JSON.stringify(name)}, which is neither a plain file nor a folder (type ${JSON.stringify(type)})`);
      if (!/^[\x21-\x7e]+$/.test(path) || parts.some(p => p === "" || p === "." || p === "..")) refuse(`holds a name that isn't taken: ${JSON.stringify(name)}`);
      // So nothing lies outside the one folder, and nothing below a file.
      if (parts.length === 1 ? !folder || path !== top : !folders.has(parts.slice(0, -1).join("/"))) refuse(`holds ${JSON.stringify(name)}, whose folder isn't in it`);
      if (seen.has(key)) refuse(`holds ${JSON.stringify(name)} twice`);
      if (seen.add(key).size > limits.entries) refuse(`holds more than ${limits.entries} entries`);
      if (folder) {
        if (bytes !== 0) refuse(`holds a folder with a size: ${JSON.stringify(name)}`);
        folders.add(path);
        continue;
      }
      await from.pass(bytes, wanted(path.slice(top.length + 1), bytes) ?? ((): void => {}));
      await skip();
    }
    if (long !== null) refuse("ends after a long name");
    // The end is two empty blocks, and tar fills up its last record with more. To the last byte, so that the checksum of gzip counts.
    let rest = 0;
    for (let b = await from.next(Infinity); b !== null; b = await from.next(Infinity)) {
      if (b.some(x => x !== 0)) refuse("goes on after its end");
      rest += b.length;
    }
    if (rest < BLOCK) refuse("has no end");
  } finally { await from.end(); }
}
