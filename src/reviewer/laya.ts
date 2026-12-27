// Laya, the local reviewer's model: how likely is it that a statement holds, given a state? The model is a ModernBERT that reads the question, its two
// options and the state at once (prompt.ts), goes through them in many threads (forward.ts), and gives a score at each option.
import { Crew } from "./crew.ts";
import { SHORTER, Station } from "./forward.ts";
import { readFully } from "./gguf.ts";
import { compile } from "./kernel.ts";
import { layOut, MAX_TOKENS, ROWS, type Plan } from "./plan.ts";
import { Prompter, type Prompt } from "./prompt.ts";
import { Tokenizer } from "./tokenizer.ts";
import { BLOCK, BLOCK_BYTES, rowBytes, Weights } from "./weights.ts";

/** The row of a yes-or-no question among the model's types: choice, score, noul. */
const NOUL = 2;
/** Each step in single precision, as the scores were first computed. */
const f32 = Math.fround;

export interface Options {
  readonly threads: number;
  /** Tests start another program as the threads. */
  readonly entry?: string | URL;
}
export class Laya {
  readonly #weights: Weights;
  readonly #prompts: Prompter;
  readonly #plan: Plan;
  readonly #station: Station;
  readonly #crew: Crew;
  /** The memory that the threads share. */
  readonly #numbers: Float32Array;
  readonly #whole: Int32Array;
  #changed: Error | null = null;

  constructor(path: string, { threads, entry }: Options) {
    const weights = this.#weights = Weights.open(path);
    try {
      const module = compile();
      this.#prompts = new Prompter(new Tokenizer(weights), weights.shape.question);
      // One room more than threads: the last is this thread's.
      const { plan, fill } = layOut(weights, threads + 1), memory = new WebAssembly.Memory({ initial: plan.pages, maximum: plan.pages, shared: true });
      this.#plan = plan;
      [this.#numbers, this.#whole] = [new Float32Array(memory.buffer), new Int32Array(memory.buffer)];
      for (const [at, numbers] of fill) this.#numbers.set(numbers, at / 4);
      this.#station = new Station(plan, threads, weights.fd, memory, module);
      this.#crew = new Crew({ plan, threads, fd: weights.fd, memory, module }, entry);
    } catch (e) { weights.close(); throw e; }
  }
  /** Why it can answer nothing any more, or null. */
  get broken(): Error | null { return this.#changed ?? this.#crew.broken; }
  /** The checksum of the weights that it computes with. */
  sha256(): Promise<string> { return this.#weights.sha256(); }
  async close(): Promise<void> {
    await this.#crew.close();
    this.#weights.close();
  }

  /**
   * The probability that the statement holds. One question at a time. The weights are read from their file during the pass, so the file is looked at after it:
   * an answer is given only when nothing was written to the file since it was opened.
   */
  async noul(statement: string, state: string): Promise<number> {
    const [answer] = await Promise.allSettled([this.#noul(statement, state)]);
    if (!this.#weights.unchanged) this.#changed = new Error("the weights file changed after it was checked");
    // Instead of the answer, or of what the change made fail.
    if (this.#changed !== null) throw this.#changed;
    if (answer.status === "rejected") throw answer.reason;
    return answer.value;
  }
  async #noul(statement: string, state: string): Promise<number> {
    const p = this.#prompts.of(statement, state);
    await this.pass(p);
    const { temperature } = this.#plan.shape, [no, yes] = p.markers.map(m => f32(this.#score(m) / f32(temperature))) as [number, number];
    if (!Number.isFinite(no) || !Number.isFinite(yes)) throw new Error("the model gave no number; its weights file may be damaged");
    const most = Math.max(no, yes), [e, f] = [Math.exp(f32(no - most)), Math.exp(f32(yes - most))];
    return f32(f / (e + f));
  }
  /** Goes through the first `blocks` blocks, or all; gives each token's numbers after them. */
  async pass({ ids, positions, options }: Prompt, blocks = this.#plan.blocks.length): Promise<Float32Array> {
    const { hidden, shape: { dim } } = this.#plan, tokens = ids.length;
    if (tokens > MAX_TOKENS) throw new Error(`the request has ${tokens} tokens, more than the ${MAX_TOKENS} the model is given`);
    this.#crew.ready();
    ids.forEach((id, t) => { this.#embed(id, t); });
    this.#whole.set(positions, this.#plan.positions / 4);
    this.#whole.set(options, this.#plan.options / 4);
    this.#turn(positions);
    await this.#crew.run({ tokens, type: NOUL, blocks });
    return this.#numbers.subarray(hidden / 4, hidden / 4 + tokens * dim);
  }

  /** The numbers that token `t` starts with: its row of the vocabulary's matrix, normalized. */
  #embed(id: number, t: number): void {
    const { embedding, embeddingScale, hidden, shape: { dim, epsilon } } = this.#plan, size = rowBytes(dim), at = hidden + t * dim * 4;
    const row = Buffer.allocUnsafe(size);
    if (!readFully(this.#weights.fd, row, embedding.at + id * size)) throw new Error(SHORTER);
    for (let b = 0; b < dim / BLOCK; b++) {
      const scale = half(row.readUInt16LE(b * BLOCK_BYTES));
      for (let i = 0; i < BLOCK; i++) this.#numbers[at / 4 + b * BLOCK + i] = scale * row.readInt8(b * BLOCK_BYTES + 2 + i);
    }
    this.#station.kernel.normalize(at, at, embeddingScale, 0, dim, epsilon);
  }
  /** How far each token's queries and keys are turned, by its position. */
  #turn(positions: readonly number[]): void {
    const { rotations: r, shape: { width, farBase, nearBase } } = this.#plan, pairs = width / 2;
    for (const [base, cosines, sines] of [[farBase, r.farCosines, r.farSines], [nearBase, r.nearCosines, r.nearSines]] as const) {
      const speeds = Array.from({ length: pairs }, (_, i) => f32(1 / base ** (2 * i / width)));
      positions.forEach((p, t) => speeds.forEach((s, i) => {
        const angle = f32(p * s), at = t * pairs + i;
        this.#numbers[cosines / 4 + at] = Math.cos(angle);
        this.#numbers[sines / 4 + at] = Math.sin(angle);
      }));
    }
  }
  #score(t: number): number {
    const { scorer: s, hidden, wide, shape: { dim, epsilon } } = this.#plan, { line, kernel } = this.#station;
    kernel.normalize(line, hidden + t * dim * 4, s.scale, s.bias, dim, epsilon);
    this.#station.round(line, 0, dim);
    for (let r = 0; r < dim; r += ROWS) this.#station.multiply(wide, s.dense, r, Math.min(dim, r + ROWS), 1);
    kernel.add(wide, s.denseBias, dim);
    kernel.gelu(wide, dim);
    let sum = this.#numbers[s.outBias / 4]!;
    for (let i = 0; i < dim; i++) sum = f32(sum + f32(this.#numbers[wide / 4 + i]! * this.#numbers[s.out / 4 + i]!));
    return sum;
  }
}
/** A number in half precision. */
function half(h: number): number {
  const exponent = h >> 10 & 31, fraction = h & 1023, sign = h >> 15 ? -1 : 1;
  if (exponent === 31) return fraction === 0 ? sign * Infinity : NaN;
  return exponent === 0 ? sign * fraction * 2 ** -24 : sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
}
