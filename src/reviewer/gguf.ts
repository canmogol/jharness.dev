// The header of a GGUF file: its settings, and where each tensor lies. The file was checked when it was downloaded, but may have been cut or changed since:
// nothing here trusts a length or a count before it has seen that the bytes are there.
import { readSync } from "node:fs";

/** The file isn't one the reviewer can use; the message says why. */
export class BadWeights extends Error {}

/** How the numbers of a tensor are written. */
export const F32 = 0, Q8_0 = 8, BF16 = 30;
export interface Tensor {
  /** The length of a row first, then the number of rows. */
  readonly shape: readonly number[];
  readonly type: number;
  /** Where it starts in the file. */
  readonly at: number;
}
export interface Gguf { readonly settings: ReadonlyMap<string, unknown>; readonly tensors: ReadonlyMap<string, Tensor> }

const MAGIC = 0x46554747, VERSION = 3, ALIGNMENT = 32;
/** Laya's header has 1.8 MB, nearly all of it the vocabulary. */
const FIRST = 4 << 20, MOST = 64 << 20;
const STRING = 8, ARRAY = 9;
/** The bytes that a value of each type has at least. */
const SIZES = [1, 1, 2, 2, 4, 4, 4, 1, 8, 0, 8, 8, 8];

/** Reads `length` bytes of the file at `at` to their place in `into`; false when the file ends before. */
export function readFully(fd: number, into: Uint8Array, at: number, place = 0, length = into.length): boolean {
  for (let have = 0; have < length;) {
    const n = readSync(fd, into, place + have, length - have, at + have);
    if (n === 0) return false;
    have += n;
  }
  return true;
}

class Reader {
  #have: Buffer;
  at = 0;
  constructor(readonly fd: number, readonly size: number) { this.#have = this.#first(Math.min(FIRST, size)); }
  #first(length: number): Buffer {
    const b = Buffer.allocUnsafe(length);
    if (!readFully(this.fd, b, 0)) throw new BadWeights("the weights file got shorter while it was read");
    return b;
  }
  /** Where the next `n` bytes start, which are there then. */
  take(n: number): number {
    const from = this.at, to = from + n;
    if (to > this.#have.length) {
      if (to > this.size) throw new BadWeights("the weights file is damaged: it ends inside its header");
      if (to > MOST) throw new BadWeights("the weights file is damaged: its header is too long");
      this.#have = this.#first(Math.min(this.size, MOST, Math.max(to, 2 * this.#have.length)));
    }
    this.at = to;
    return from;
  }
  u32(): number { return this.#have.readUInt32LE(this.take(4)); }
  /** A length or a place: none is near 2^53, from where a number would no longer be exact. */
  u64(): number {
    const n = Number(this.#have.readBigUInt64LE(this.take(8)));
    if (n > Number.MAX_SAFE_INTEGER) throw new BadWeights("the weights file is damaged: a length in its header is too large");
    return n;
  }
  text(): string { const n = this.u64(), from = this.take(n); return this.#have.toString("utf8", from, from + n); }
  value(type: number): unknown {
    switch (type) {
      case 0: return this.#have.readUInt8(this.take(1));
      case 1: return this.#have.readInt8(this.take(1));
      case 2: return this.#have.readUInt16LE(this.take(2));
      case 3: return this.#have.readInt16LE(this.take(2));
      case 4: return this.u32();
      case 5: return this.#have.readInt32LE(this.take(4));
      case 6: return this.#have.readFloatLE(this.take(4));
      case 7: return this.#have.readUInt8(this.take(1)) !== 0;
      case STRING: return this.text();
      case ARRAY: return this.#list();
      case 10: return this.u64();
      case 11: return Number(this.#have.readBigInt64LE(this.take(8)));
      case 12: return this.#have.readDoubleLE(this.take(8));
      default: throw new BadWeights(`the weights file is damaged: its header has a value of the unknown type ${type}`);
    }
  }
  #list(): unknown[] {
    const type = this.u32(), n = this.u64(), least = SIZES[type];
    if (!least) throw new BadWeights(`the weights file is damaged: its header has a list of the unknown type ${type}`);
    // The bytes for all of them are there before the list is made.
    this.take(n * least);
    this.at -= n * least;
    return Array.from({ length: n }, () => this.value(type));
  }
}

export function readHeader(fd: number, size: number): Gguf {
  const r = new Reader(fd, size);
  if (size < 24 || r.u32() !== MAGIC) throw new BadWeights("the weights file isn't a GGUF file");
  const version = r.u32();
  if (version !== VERSION) throw new BadWeights(`the weights file has version ${version} of the GGUF format, not ${VERSION}`);
  const count = r.u64(), values = r.u64(), settings = new Map<string, unknown>(), found: [string, Tensor][] = [];
  for (let i = 0; i < values; i++) { const name = r.text(); settings.set(name, r.value(r.u32())); }
  for (let i = 0; i < count; i++) {
    const name = r.text(), dimensions = r.u32();
    if (dimensions > 4) throw new BadWeights(`the weights file is damaged: ${name} has ${dimensions} dimensions`);
    found.push([name, { shape: Array.from({ length: dimensions }, () => r.u64()), type: r.u32(), at: r.u64() }]);
  }
  const alignment = settings.get("general.alignment") ?? ALIGNMENT;
  if (alignment !== ALIGNMENT) throw new BadWeights(`the weights file is aligned to ${alignment as string} bytes, not ${ALIGNMENT}`);
  const start = Math.ceil(r.at / ALIGNMENT) * ALIGNMENT;
  return { settings, tensors: new Map(found.map(([name, t]) => [name, { ...t, at: start + t.at }])) };
}
