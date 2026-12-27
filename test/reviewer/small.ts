// A model of Laya's kind with made-up weights, small enough to be checked in: test/reviewer/small.gguf is what `bun test/reviewer/small.ts write` gives. Its
// scores mean nothing, but each part of the computation has its share in them: near and far blocks, a gate, biases, both kinds of number.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANSWER, SHA256 } from "../../src/reviewer/mode.ts";
import { Gen } from "../support/gen.ts";

export const SMALL = join(import.meta.dir, "small.gguf");
export const sum = (b: Uint8Array): string => new Bun.CryptoHasher("sha256").update(b).digest("hex");
/** What it answers to the first question of reviewer/serve.ts, and the options that say what these weights are, as they aren't Laya's. */
export const RIGHT = "0.5171340703964233", KNOWN = (b: Uint8Array = readFileSync(SMALL)): string[] => [ANSWER, RIGHT, SHA256, sum(b)];
export const DIM = 32, HEADS = 2, BETWEEN = [64, 32, 64, 96, 64], ENCODERS = 3;
const F32 = 0, Q8 = 8, BF16 = 30, U32 = 4, FLOAT = 6, BOOL = 7, STRING = 8, ARRAY = 9;

export const SPECIAL = ["[UNK]", "[CLS]", "[SEP]", "[PAD]", "[MASK]"];
/** The vocabulary: a character for each byte of UTF-8, as GPT-2 names them, some joined ones, and an added token. */
const MERGES = ["t h", "th e", "Ġ the", "i n", "e r", "i o", "io n", "Ġ a", "u s", "us er", "\" :", "Ġ q"], ADDED = "|||EMAIL|||";
function vocabulary(): { tokens: string[]; kinds: number[] } {
  let next = 0x100;
  const bytes = Array.from({ length: 256 }, (_, b) => String.fromCharCode(b > 0x20 && b < 0x7f || b > 0xa0 && b !== 0xad ? b : next++)).filter((_, b) => b < 0xc0 || b > 0xc1 && b < 0xf5);
  const tokens = [...SPECIAL, ...bytes, ...MERGES.map(m => m.replace(" ", "")), ADDED];
  return { tokens, kinds: tokens.map((_, i) => i < SPECIAL.length ? 3 : i === tokens.length - 1 ? 4 : 1) };
}

export interface Header { [name: string]: readonly [type: number, value: unknown] }
export interface Part { readonly shape: readonly number[]; readonly type: number; readonly bytes: Uint8Array }
export interface Made { readonly header: Header; readonly parts: Map<string, Part> }

/** The model as it is before it is written, so that a test can change something in it. */
export function made(): Made {
  const g = new Gen(244), part = (): number => g.below(1 << 24) / (1 << 24), { tokens, kinds } = vocabulary(), parts = new Map<string, Part>();
  // About a normal distribution.
  const number = (): number => { let s = 0; for (let i = 0; i < 6; i++) s += part(); return s - 3; };
  const list = (n: number, spread: number, middle = 0): Float32Array => Float32Array.from({ length: n }, () => middle + spread * number());
  const vector = (name: string, n: number, spread: number, middle = 0, shape = [n]): void => { parts.set(name, { shape, type: F32, bytes: new Uint8Array(list(n, spread, middle).buffer) }); };
  const matrix = (name: string, columns: number, rows: number, spread: number): void => {
    const b = Buffer.alloc(rows * columns / 32 * 34);
    for (let i = 0; i < b.length; i += 34) {
      b.writeUInt16LE(half(spread * (0.5 + part()) / 60), i);
      for (let j = 0; j < 32; j++) b.writeInt8(Math.max(-127, Math.min(127, Math.round(60 * number()))), i + 2 + j);
    }
    parts.set(name, { shape: [columns, rows], type: Q8, bytes: b });
  };
  const small = DIM ** -0.5;
  matrix("token_embd.weight", DIM, tokens.length, 1);
  vector("token_embd_norm.weight", DIM, 0.2, 1);
  vector("token_types.weight", 3 * DIM, 0.3, 0, [DIM, 3]);
  vector("output_norm.weight", DIM, 0.2, 1);
  BETWEEN.forEach((b, i) => {
    const name = `blk.${i}.`, encoder = i < ENCODERS, up = encoder ? 2 * b : b;
    const norm = (n: string): void => { vector(`${name}${n}.weight`, DIM, 0.2, 1); if (!encoder) vector(`${name}${n}.bias`, DIM, 0.1); };
    const product = (n: string, columns: number, rows: number, spread: number): void => { matrix(`${name}${n}.weight`, columns, rows, spread); if (!encoder) vector(`${name}${n}.bias`, rows, 0.1); };
    if (i > 0) norm("attn_norm");
    product("attn_qkv", DIM, 3 * DIM, 1.5 * small);
    product("attn_output", DIM, DIM, small);
    norm("ffn_norm");
    product("ffn_up", DIM, up, small);
    product("ffn_down", b, DIM, small);
  });
  vector("cls.norm.weight", DIM, 0.2, 1);
  vector("cls.norm.bias", DIM, 0.1);
  matrix("cls.weight", DIM, DIM, small);
  vector("cls.bias", DIM, 0.1);
  parts.set("cls.output.weight", { shape: [DIM], type: BF16, bytes: new Uint8Array(Uint16Array.from(new Uint32Array(list(DIM, 0.4).buffer), n => n >> 16).buffer) });
  vector("cls.output.bias", 1, 0.1);
  const header: Header = {
    "general.architecture": [STRING, "modern-bert"], "general.name": [STRING, "made up for tests"],
    "modern-bert.block_count": [U32, BETWEEN.length], "modern-bert.context_length": [U32, 8192], "modern-bert.embedding_length": [U32, DIM],
    "modern-bert.feed_forward_length": [ARRAY, [U32, BETWEEN]], "modern-bert.attention.head_count": [U32, HEADS],
    "modern-bert.rope.freq_base": [FLOAT, 160_000], "modern-bert.rope.freq_base_swa": [FLOAT, 10_000], "modern-bert.attention.layer_norm_epsilon": [FLOAT, 1e-5],
    "modern-bert.attention.causal": [BOOL, false], "modern-bert.classifier.pooling_type": [U32, 1],
    "modern-bert.attention.sliding_window": [U32, 24], "modern-bert.attention.sliding_window_pattern": [U32, 2],
    "modern-bert.decision.type": [STRING, "laya"], "modern-bert.decision.block_count": [U32, BETWEEN.length - ENCODERS], "modern-bert.decision.max_head_tokens": [U32, 192],
    "modern-bert.decision.temperature.noul.2": [FLOAT, 1.5],
    "tokenizer.ggml.add_bos_token": [BOOL, true], "tokenizer.ggml.add_eos_token": [BOOL, true], "tokenizer.ggml.model": [STRING, "gpt2"], "tokenizer.ggml.pre": [STRING, "modern-bert"],
    "tokenizer.ggml.tokens": [ARRAY, [STRING, tokens]], "tokenizer.ggml.token_type": [ARRAY, [5, kinds]], "tokenizer.ggml.merges": [ARRAY, [STRING, MERGES]],
    "tokenizer.ggml.bos_token_id": [U32, 1], "tokenizer.ggml.eos_token_id": [U32, 2], "tokenizer.ggml.unknown_token_id": [U32, 0], "tokenizer.ggml.seperator_token_id": [U32, 2],
    "tokenizer.ggml.padding_token_id": [U32, 3], "tokenizer.ggml.mask_token_id": [U32, 4],
  };
  return { header, parts };
}
/** A number from 2^-14 to 1 in half precision. */
function half(v: number): number {
  const e = Math.floor(Math.log2(v));
  return (e + 15 << 10) + Math.min(1023, Math.round((v / 2 ** e - 1) * 1024));
}

export function gguf({ header, parts }: Made, version = 3): Buffer {
  const out: Buffer[] = [], u32 = (n: number): void => { const b = Buffer.alloc(4); b.writeUInt32LE(n); out.push(b); },
    u64 = (n: number): void => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); out.push(b); }, text = (s: string): void => { u64(Buffer.byteLength(s)); out.push(Buffer.from(s)); };
  const value = (type: number, v: unknown): void => {
    if (type === STRING) text(v as string);
    else if (type === FLOAT) out.push(Buffer.from(Float32Array.of(v as number).buffer));
    else if (type === BOOL) out.push(Buffer.of(v ? 1 : 0));
    else if (type === ARRAY) { const [of, all] = v as [number, unknown[]]; u32(of); u64(all.length); for (const x of all) value(of, x); }
    else u32(v as number);
  };
  out.push(Buffer.from("GGUF"));
  u32(version);
  u64(parts.size);
  u64(Object.keys(header).length);
  for (const [name, [type, v]] of Object.entries(header)) { text(name); u32(type); value(type, v); }
  let at = 0;
  const even = (n: number): number => Math.ceil(n / 32) * 32;
  for (const [name, { shape, type, bytes }] of parts) { text(name); u32(shape.length); shape.forEach(u64); u32(type); u64(at); at += even(bytes.length); }
  const pad = (n: number): void => { out.push(Buffer.alloc(even(n) - n)); };
  pad(out.reduce((n, b) => n + b.length, 0));
  for (const { bytes } of parts.values()) { out.push(Buffer.from(bytes)); pad(bytes.length); }
  return Buffer.concat(out);
}

if (import.meta.main && process.argv[2] === "write") writeFileSync(SMALL, gguf(made()));
