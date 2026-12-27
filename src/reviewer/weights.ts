// The model in its file: ModernBERT with the decision blocks and the scorer of Laya. Everything that the computation relies on is checked here, once: which
// model it is, each size, and that each tensor lies whole within the file. What is read later is only the matrices' rows.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync } from "node:fs";
import * as F from "../events/files.ts";
import { code } from "../events/safefs.ts";
import { BadWeights, BF16, F32, Q8_0, readFully, readHeader, type Gguf, type Tensor } from "./gguf.ts";

/** Q8_0 keeps 32 numbers in 34 bytes: a scale in half precision, and a signed byte for each. */
export const BLOCK = 32, BLOCK_BYTES = 34;
export const rowBytes = (columns: number): number => columns / BLOCK * BLOCK_BYTES;

/** The model's sizes and settings, by its header. */
export interface Shape {
  readonly dim: number;
  readonly heads: number;
  /** Numbers a head: dim / heads. */
  readonly width: number;
  /** The blocks that come first and have a gate and no bias; the rest are the decision's. */
  readonly encoders: number;
  /** For each block the numbers between its two feed-forward matrices. */
  readonly between: readonly number[];
  readonly epsilon: number;
  /** Positions that a token sees to each side, but for every `every`-th block, which sees all. */
  readonly window: number;
  readonly every: number;
  /** The bases of the rotations, for blocks that see all and for the others. */
  readonly farBase: number;
  readonly nearBase: number;
  /** What the scores of a yes-or-no question are divided by. */
  readonly temperature: number;
  /** The most tokens of a question with its options. */
  readonly question: number;
  readonly vocabulary: number;
}
/** A matrix that stays in the file. */
export interface Matrix { readonly at: number; readonly rows: number; readonly columns: number }

/** The limits keep a damaged header from asking for all of the memory. */
const MOST_BLOCKS = 128, MOST_NUMBERS = 16_384;
/** So much is hashed at a time: a few milliseconds' work, after which the thread sees to what came meanwhile. */
const SLICE = 1 << 20;
/** What a write to the open file changes, whoever makes it. Moving or deleting the file changes neither, nor what is read through it. */
const stamp = (fd: number): string => { const s = fstatSync(fd, { bigint: true }); return `${s.size} ${s.mtimeNs}`; };

export class Weights {
  readonly #gguf: Gguf;
  readonly #size: number;
  readonly shape: Shape;
  /** The file as it was before anything of it was read. */
  readonly #stamp: string;
  private constructor(readonly fd: number) {
    this.#stamp = stamp(fd);
    this.#size = fstatSync(fd).size;
    this.#gguf = readHeader(fd, this.#size);
    this.shape = this.#shape();
  }
  static open(path: string): Weights {
    let fd: number;
    // Without waiting, should a pipe lie there: what it is gets asked of the open file, which nobody can put another in place of.
    try { fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK); }
    catch (e) { throw new BadWeights(code(e) === "ENOENT" ? "no weights at " + path : `cannot open the weights at ${path}: ${F.reason(e)}`); }
    if (!fstatSync(fd).isFile()) {
      closeSync(fd);
      throw new BadWeights("no weights at " + path);
    }
    try { return new Weights(fd); }
    catch (e) { closeSync(fd); throw e; }
  }
  close(): void { closeSync(this.fd); }
  /** Whether nothing was written to the file since it was opened. */
  get unchanged(): boolean { return stamp(this.fd) === this.#stamp; }
  /** The SHA-256 of the whole open file, which is the one that all else is read from. Other work goes on between its pieces. */
  async sha256(): Promise<string> {
    const hash = createHash("sha256"), slice = Buffer.allocUnsafe(SLICE);
    for (let at = 0; at < this.#size; at += SLICE) {
      const part = slice.subarray(0, Math.min(SLICE, this.#size - at));
      if (!readFully(this.fd, part, at)) throw new BadWeights("the weights file got shorter while it was read");
      hash.update(part);
      await new Promise(setImmediate);
    }
    return hash.digest("hex");
  }

  #number(name: string, least: number, most: number, whole = true): number {
    const v = this.#gguf.settings.get(name);
    if (v === undefined) throw new BadWeights("the weights file doesn't say its " + name);
    if (typeof v !== "number" || !(v >= least && v <= most) || whole && !Number.isInteger(v))
      throw new BadWeights(`the weights file has a ${name} the reviewer can't use: ${String(v)}`);
    return v;
  }
  /** A list of texts or numbers from the header. */
  list<T extends string | number>(name: string, kind: "string" | "number"): readonly T[] {
    const v = this.#gguf.settings.get(name);
    if (!Array.isArray(v) || !v.every(x => typeof x === kind)) throw new BadWeights("the weights file has no " + name);
    return v as T[];
  }
  #shape(): Shape {
    const { settings } = this.#gguf, model = settings.get("general.architecture"), type = settings.get("modern-bert.decision.type");
    if (model !== "modern-bert" || type !== "laya") throw new BadWeights("the weights file holds another model than Laya");
    const n = (name: string, least: number, most: number): number => this.#number("modern-bert." + name, least, most),
      part = (name: string, least: number, most: number): number => this.#number("modern-bert." + name, least, most, false);
    const dim = n("embedding_length", BLOCK, MOST_NUMBERS), heads = n("attention.head_count", 1, dim), blocks = n("block_count", 2, MOST_BLOCKS),
      between = this.list<number>("modern-bert.feed_forward_length", "number"), width = dim / heads;
    // The module takes 32 numbers of an activation and 16 of a head at a time.
    if (dim % BLOCK !== 0 || width % 16 !== 0) throw new BadWeights(`the weights file has sizes the reviewer can't use: ${dim} numbers, ${heads} heads`);
    if (between.length !== blocks || !between.every(b => Number.isInteger(b) && b > 0 && b <= MOST_NUMBERS && b % BLOCK === 0))
      throw new BadWeights("the weights file has a modern-bert.feed_forward_length the reviewer can't use");
    return {
      dim, heads, width, between, encoders: blocks - n("decision.block_count", 1, blocks - 1), epsilon: part("attention.layer_norm_epsilon", 0, 1),
      window: Math.trunc(n("attention.sliding_window", 1, 1 << 20) / 2), every: n("attention.sliding_window_pattern", 1, blocks),
      farBase: part("rope.freq_base", 1, 1e9), nearBase: part("rope.freq_base_swa", 1, 1e9),
      // As the model's own source does with one out of these bounds.
      temperature: Math.min(5, Math.max(0.5, part("decision.temperature.noul.2", 0, 1e9))),
      question: n("decision.max_head_tokens", 1, 1 << 20), vocabulary: this.list("tokenizer.ggml.tokens", "string").length,
    };
  }

  #tensor(name: string, numbers: string, fits: (t: Tensor) => boolean, bytes: (t: Tensor) => number): Tensor {
    const t = this.#gguf.tensors.get(name);
    if (!t) throw new BadWeights("the weights file has no " + name);
    if (!fits(t)) throw new BadWeights(`the weights file has another ${name} than expected: type ${t.type}, ${t.shape.join(" x ")} and not ${numbers}`);
    if (t.at + bytes(t) > this.#size) throw new BadWeights(`the weights file is damaged: it ends before the end of ${name}`);
    return t;
  }
  matrix(name: string, rows: number, columns: number): Matrix {
    const t = this.#tensor(name, `${columns} x ${rows}`, t => t.type === Q8_0 && t.shape.length === 2 && t.shape[0] === columns && t.shape[1] === rows,
      () => rows * rowBytes(columns));
    return { at: t.at, rows, columns };
  }
  /** The numbers of a small tensor. */
  numbers(name: string, count: number): Float32Array {
    const size = (t: Tensor): number => t.type === F32 ? 4 : 2;
    const t = this.#tensor(name, String(count), t => (t.type === F32 || t.type === BF16) && t.shape.reduce((a, b) => a * b, 1) === count, t => count * size(t));
    const bytes = new Uint8Array(count * size(t));
    if (!readFully(this.fd, bytes, t.at)) throw new BadWeights("the weights file got shorter while it was read");
    // BF16 is the upper half of a single.
    const numbers = new Float32Array(t.type === F32 ? bytes.buffer : Uint32Array.from(new Uint16Array(bytes.buffer), h => h << 16).buffer);
    if (!numbers.every(Number.isFinite)) throw new BadWeights(`the weights file is damaged: ${name} has something that is no number`);
    return numbers;
  }
}
