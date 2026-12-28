// Where everything lies: the matrices in the weights file, and in the memory that the threads share the small vectors and what is computed. It is made once
// and is the same for every thread, so it holds only numbers.
//
// The memory is asked for in one piece for the longest request. The system gives a page only when something is written to it, so a short request costs little.
import { MOST_PAGES, STACK } from "./kernel.ts";
import { BLOCK, rowBytes, type Matrix, type Shape, type Weights } from "./weights.ts";

/** The most tokens of a request. The time grows faster than they do, and a review has some seconds. */
export const MAX_TOKENS = 2048;
/** So many rows of a matrix are read and multiplied at a time. */
export const ROWS = 32;
const PAGE = 65_536;

/** The places of the threads' own numbers, in whole numbers of 32 bits from `control` on. */
export const PHASE = 0, ARRIVED = 1, NEXT = 2, STOPPED = 3;

/** An address in the memory, in bytes; 0 where a block has no such vector. */
type Address = number;
export interface Block {
  /** An encoder's block has a gate and rotations; one of the decision's has biases, and all its tokens see each other. */
  readonly encoder: boolean;
  /** Whether a token sees all others in an encoder's block, not only the near ones. */
  readonly far: boolean;
  readonly between: number;
  readonly attentionScale: Address;
  readonly attentionBias: Address;
  readonly qkv: Matrix;
  readonly qkvBias: Address;
  readonly attended: Matrix;
  readonly attendedBias: Address;
  readonly forwardScale: Address;
  readonly forwardBias: Address;
  readonly up: Matrix;
  readonly upBias: Address;
  readonly down: Matrix;
  readonly downBias: Address;
}
/** One thread's own room. */
export interface Room {
  /** Where its stack ends. */
  readonly stack: Address;
  /** Rows as they are in the file. */
  readonly rows: Address;
  /** Four rows as `multiply` wants them. */
  readonly unpacked: Address;
  /** The numbers of one token. */
  readonly line: Address;
  /** For `attend`: a number and a byte for each token. */
  readonly weights: Address;
  readonly seen: Address;
}
export interface Plan {
  readonly shape: Shape;
  readonly pages: number;
  readonly blocks: readonly Block[];
  readonly embedding: Matrix;
  readonly embeddingScale: Address;
  /** The scale after the encoder, and the vectors of each type of question. */
  readonly outputScale: Address;
  readonly types: Address;
  /** What makes a token's numbers a score: normalize, multiply, GELU, and the sum of what is left times `out`. */
  readonly scorer: {
    readonly scale: Address; readonly bias: Address; readonly dense: Matrix; readonly denseBias: Address; readonly out: Address; readonly outBias: Address;
  };
  readonly control: Address;
  /** For each token: its position and its option, then its place among the rotations of far and near blocks. */
  readonly positions: Address;
  readonly options: Address;
  readonly rotations: Readonly<Record<"farCosines" | "farSines" | "nearCosines" | "nearSines", Address>>;
  /** For each token its numbers between the blocks. */
  readonly hidden: Address;
  /** The activations that a matrix is multiplied with, in 8-bit steps, and their scales. */
  readonly steps: Address;
  readonly scales: Address;
  /** What comes out of a wide matrix, and of one with `dim` rows. */
  readonly wide: Address;
  readonly narrow: Address;
  readonly rooms: readonly Room[];
}
/** The vectors that go into the memory before the first request. */
export type Fill = readonly (readonly [at: Address, numbers: Float32Array])[];

/** @param rooms for how many threads */
export function layOut(weights: Weights, rooms: number): { readonly plan: Plan; readonly fill: Fill } {
  const { shape } = weights, { dim, width, between, encoders } = shape, fill: [Address, Float32Array][] = [], widest = Math.max(dim, ...between);
  // The first page is the module's.
  let next = PAGE;
  const room = (bytes: number): Address => { const at = next; next = Math.ceil((at + bytes) / 64) * 64; return at; };
  const vector = (name: string, count: number): Address => {
    const numbers = weights.numbers(name, count), at = room(count * 4);
    fill.push([at, numbers]);
    return at;
  };
  const blocks = between.map((b, i): Block => {
    const encoder = i < encoders, name = `blk.${i}.`, up = encoder ? 2 * b : b;
    const bias = (of: string, count: number): Address => encoder ? 0 : vector(`${name}${of}.bias`, count);
    return {
      encoder, far: i % shape.every === 0, between: b,
      // The first block has none: the embeddings were normalized just before.
      attentionScale: i === 0 ? 0 : vector(name + "attn_norm.weight", dim), attentionBias: bias("attn_norm", dim),
      qkv: weights.matrix(name + "attn_qkv.weight", 3 * dim, dim), qkvBias: bias("attn_qkv", 3 * dim),
      attended: weights.matrix(name + "attn_output.weight", dim, dim), attendedBias: bias("attn_output", dim),
      forwardScale: vector(name + "ffn_norm.weight", dim), forwardBias: bias("ffn_norm", dim),
      up: weights.matrix(name + "ffn_up.weight", up, dim), upBias: bias("ffn_up", up),
      down: weights.matrix(name + "ffn_down.weight", dim, b), downBias: bias("ffn_down", dim),
    };
  });
  const T = MAX_TOKENS, numbers = (count: number): Address => room(T * count * 4), half = width / 2;
  const plan = {
    shape, blocks, embedding: weights.matrix("token_embd.weight", shape.vocabulary, dim), embeddingScale: vector("token_embd_norm.weight", dim),
    outputScale: vector("output_norm.weight", dim), types: vector("token_types.weight", 3 * dim),
    scorer: {
      scale: vector("cls.norm.weight", dim), bias: vector("cls.norm.bias", dim),
      dense: weights.matrix("cls.weight", dim, dim), denseBias: vector("cls.bias", dim),
      out: vector("cls.output.weight", dim), outBias: vector("cls.output.bias", 1),
    },
    control: room(64), positions: numbers(1), options: numbers(1),
    rotations: { farCosines: numbers(half), farSines: numbers(half), nearCosines: numbers(half), nearSines: numbers(half) },
    hidden: numbers(dim), steps: room(T * widest * 2), scales: numbers(widest / BLOCK),
    wide: numbers(Math.max(...blocks.flatMap(b => [b.qkv.rows, b.up.rows]))), narrow: numbers(dim),
    rooms: Array.from({ length: rooms }, (): Room => ({
      stack: room(STACK) + STACK, rows: room(ROWS * rowBytes(widest)), unpacked: room(4 * widest * 2 + 4 * widest / BLOCK * 4),
      line: room(widest * 4), weights: numbers(1), seen: room(T),
    })),
  };
  const pages = Math.ceil(next / PAGE);
  if (pages > MOST_PAGES) throw new Error(`the model needs ${Math.round(next / 1_000_000)} MB, more than the reviewer's module can have`);
  return { plan: { ...plan, pages }, fill };
}
