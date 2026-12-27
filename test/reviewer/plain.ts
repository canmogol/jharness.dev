// The model's computation once more, as plainly as it can be said: one token after the other, on arrays, without threads, WebAssembly or a weights file. Each
// addition and rounding is done in the order that src/reviewer has to keep, so the results must be the same bits.
import type { Prompt } from "../../src/reviewer/prompt.ts";
import type { Made } from "./small.ts";

const f32 = Math.fround;
type Numbers = readonly number[];
/** A matrix in 8 bits: for each row its blocks of 32, each with a scale. */
type Rows = readonly (readonly { readonly scale: number; readonly steps: Numbers }[])[];

export function fromHalf(h: number): number {
  const e = h >> 10 & 31, m = h & 1023, s = h >> 15 ? -1 : 1;
  return e === 0 ? s * m * 2 ** -24 : s * (1 + m / 1024) * 2 ** (e - 15);
}
/** The even one of two numbers that are equally near. */
export const nearest = (v: number): number => { const down = Math.floor(v), rest = v - down; return rest < 0.5 || rest === 0.5 && down % 2 === 0 ? down : down + 1; };
/** The nearest number that half precision has, for one that isn't negative. */
export function asHalf(v: number): number {
  if (v < 2 ** -14) return nearest(v * 2 ** 24) / 2 ** 24;
  const unit = 2 ** (Math.floor(Math.log2(v)) - 10);
  return nearest(v / unit) * unit;
}

export function blocksOf(x: Numbers): { scale: number; steps: number[] }[] {
  return Array.from({ length: x.length / 32 }, (_, b) => {
    const part = x.slice(b * 32, b * 32 + 32), largest = Math.max(...part.map(Math.abs)), inverse = largest === 0 ? 0 : f32(127 / largest);
    return { scale: asHalf(f32(largest / 127)), steps: part.map(v => nearest(f32(v * inverse))) };
  });
}
export const times = (m: Rows, x: Numbers): number[] => {
  const blocks = blocksOf(x);
  return m.map(row => row.reduce((sum, { scale, steps }, b) => f32(sum + f32(scale * blocks[b]!.scale) * steps.reduce((s, w, i) => s + w * blocks[b]!.steps[i]!, 0)), 0));
};
export function normalized(x: Numbers, scale: Numbers, bias: Numbers | null, epsilon: number): number[] {
  const mean = f32(x.reduce((s, v) => f32(s + v), 0) / x.length), squares = x.reduce((s, v) => f32(s + f32(f32(v - mean) * f32(v - mean))), 0);
  const factor = f32(1 / f32(Math.sqrt(f32(f32(squares / x.length) + f32(epsilon)))));
  return x.map((v, i) => { const y = f32(f32(f32(v - mean) * factor) * scale[i]!); return bias ? f32(y + bias[i]!) : y; });
}
export function gelu(v: number): number {
  const x = Math.abs(v / Math.SQRT2), t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return f32(0.5 * v * (1 + Math.sign(v) * erf));
}
const plus = (a: Numbers, b: Numbers): number[] => a.map((v, i) => f32(v + b[i]!));
const dot = (a: Numbers, b: Numbers): number => a.reduce((s, v, i) => f32(s + f32(v * b[i]!)), 0);

export function turned(x: Numbers, position: number, base: number): number[] {
  const half = x.length / 2, out = [...x];
  for (let i = 0; i < half; i++) {
    const angle = f32(position * f32(1 / base ** (2 * i / x.length))), c = f32(Math.cos(angle)), s = f32(Math.sin(angle)), a = x[i]!, b = x[half + i]!;
    out[i] = f32(f32(a * c) - f32(b * s));
    out[half + i] = f32(f32(a * s) + f32(b * c));
  }
  return out;
}
/** What one head of a token reads: the values, by how well each key fits the query. */
export function read(query: Numbers, keys: readonly Numbers[], values: readonly Numbers[], seen: readonly boolean[]): number[] {
  const scores = keys.map((k, j) => seen[j] ? f32(dot(query, k) * f32(1 / f32(Math.sqrt(query.length)))) : -Infinity), most = Math.max(...scores);
  const shares = scores.map(s => f32(Math.exp(f32(s - most)))), inverse = f32(1 / shares.reduce((a, b) => f32(a + b), 0));
  return query.map((_, i) => values.reduce((s, v, j) => f32(s + f32(f32(shares[j]! * inverse) * v[i]!)), 0));
}

/** Each token's numbers after the embedding and after each block, and the score at each marker. */
export function pass({ header, parts }: Made, { ids, positions, options, markers }: Prompt): { hidden: number[][][]; scores: number[] } {
  const setting = (n: string): number => header["modern-bert." + n]![1] as number, bytes = (n: string): Uint8Array => parts.get(n)!.bytes;
  const vector = (n: string): number[] => parts.get(n)!.type === 30 ? Array.from(new Float32Array(Uint32Array.from(new Uint16Array(bytes(n).slice().buffer), h => h << 16).buffer))
    : Array.from(new Float32Array(bytes(n).slice().buffer));
  const matrix = (n: string): Rows => {
    const [columns, rows] = parts.get(n)!.shape as [number, number], b = Buffer.from(bytes(n));
    return Array.from({ length: rows }, (_, r) => Array.from({ length: columns / 32 }, (_, c) => {
      const at = (r * columns / 32 + c) * 34;
      return { scale: fromHalf(b.readUInt16LE(at)), steps: Array.from({ length: 32 }, (_, i) => b.readInt8(at + 2 + i)) };
    }));
  };
  const dim = setting("embedding_length"), heads = setting("attention.head_count"), width = dim / heads, epsilon = setting("attention.layer_norm_epsilon"),
    blocks = setting("block_count"), encoders = blocks - setting("decision.block_count"), window = setting("attention.sliding_window") / 2;
  const embedding = matrix("token_embd.weight"), embeddingScale = vector("token_embd_norm.weight");
  let hidden = ids.map(id => normalized(embedding[id]!.flatMap(({ scale, steps }) => steps.map(s => f32(scale * s))), embeddingScale, null, epsilon));
  const after = [hidden];
  for (let l = 0; l < blocks; l++) {
    const name = `blk.${l}.`, encoder = l < encoders, far = l % setting("attention.sliding_window_pattern") === 0, bias = (n: string): number[] | null => encoder ? null : vector(`${name}${n}.bias`);
    const product = (n: string, x: number[][]): number[][] => { const m = matrix(`${name}${n}.weight`), b = bias(n); return x.map(v => b ? plus(times(m, v), b) : times(m, v)); };
    const norm = (n: string, x: number[][]): number[][] => x.map(v => normalized(v, vector(`${name}${n}.weight`), bias(n), epsilon));
    if (l === encoders) hidden = hidden.map(v => plus(normalized(v, vector("output_norm.weight"), null, epsilon), vector("token_types.weight").slice(2 * dim)));
    const qkv = product("attn_qkv", l === 0 ? hidden : norm("attn_norm", hidden));
    const part = (v: Numbers, which: number, h: number): Numbers => v.slice(which * dim + h * width, which * dim + (h + 1) * width);
    const read1 = ids.map((_, t) => Array.from({ length: heads }, (_, h) => {
      const turn = (which: number, j: number): Numbers => encoder ? turned(part(qkv[j]!, which, h), positions[j]!, setting(far ? "rope.freq_base" : "rope.freq_base_swa")) : part(qkv[j]!, which, h);
      const seen = ids.map((_, j) => !encoder || (options[t] === 0 || options[j] === 0 || options[t] === options[j]) && (far || Math.abs(positions[t]! - positions[j]!) <= window));
      return read(turn(0, t), ids.map((_, j) => turn(1, j)), ids.map((_, j) => part(qkv[j]!, 2, h)), seen);
    }).flat());
    hidden = product("attn_output", read1).map((v, t) => plus(hidden[t]!, v));
    const up = product("ffn_up", norm("ffn_norm", hidden)), half = up[0]!.length / 2;
    const between = up.map(v => encoder ? v.slice(0, half).map((x, i) => f32(gelu(x) * v[half + i]!)) : v.map(x => Math.max(0, x)));
    hidden = product("ffn_down", between).map((v, t) => plus(hidden[t]!, v));
    after.push(hidden);
  }
  const scale = vector("cls.norm.weight"), bias = vector("cls.norm.bias"), dense = matrix("cls.weight"), denseBias = vector("cls.bias"), out = vector("cls.output.weight"), [outBias] = vector("cls.output.bias");
  const scores = markers.map(m => plus(times(dense, normalized(hidden[m]!, scale, bias, epsilon)), denseBias).reduce((s, v, i) => f32(s + f32(gelu(v) * out[i]!)), outBias!));
  return { hidden: after, scores };
}
