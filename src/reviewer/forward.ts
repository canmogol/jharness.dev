// One thread's part of the model's forward pass. All threads run `forward` for the same request at the same time, on one shared memory (plan.ts): each phase
// is cut into pieces that they take from a counter, so that a slow processor holds nobody up, and nobody goes on before the phase is done.
//
// A block of the model is: normalize, multiply by the queries', keys' and values' matrix, attend, multiply, add; normalize, multiply up, GELU or ReLU,
// multiply down, add. What a matrix is multiplied with is rounded to 8 bits first.
import { readFully } from "./gguf.ts";
import { instance, type Kernel } from "./kernel.ts";
import { ARRIVED, NEXT, PHASE, ROWS, STOPPED, type Block, type Plan } from "./plan.ts";
import { BLOCK, rowBytes, type Matrix } from "./weights.ts";

/** What the threads are to do: a request that lies in the memory. */
export interface Job {
  readonly tokens: number;
  /** The row of the question's type. */
  readonly type: number;
  /** How many of the model's blocks to go through; tests look at what comes out of each. */
  readonly blocks: number;
}
export const SHORTER = "the weights file is shorter than when it was loaded";
/** Thrown in a thread when another one failed. */
export class Stopped extends Error {}

/** So often a thread looks whether a phase is over before it sleeps: a phase takes less than a millisecond. */
const LOOKS = 2000;

/** A thread's module and its room; also the main thread's, which does what needs no others. */
export class Station {
  readonly kernel: Kernel;
  readonly line: number;
  protected readonly bytes: Uint8Array;
  constructor(protected readonly plan: Plan, protected readonly id: number, protected readonly fd: number, memory: WebAssembly.Memory,
    module: WebAssembly.Module) {
    this.bytes = new Uint8Array(memory.buffer);
    this.kernel = instance(module, memory, plan.rooms[id]!.stack);
    this.line = plan.rooms[id]!.line;
  }
  /** Rounds the numbers of token `t` for the next product. */
  round(x: number, t: number, count: number): void {
    this.kernel.quantize(x, this.plan.steps + t * count * 2, this.plan.scales + t * count / BLOCK * 4, count);
  }
  /** Rows `from` to `to`, at most ROWS, of a matrix in the file times the rounded numbers of each token. */
  multiply(out: number, { at, rows, columns }: Matrix, from: number, to: number, tokens: number): void {
    const { rows: read, unpacked } = this.plan.rooms[this.id]!, size = rowBytes(columns);
    // Straight into the shared memory: a view for each piece would be ten thousand objects a request.
    if (!readFully(this.fd, this.bytes, at + from * size, read, (to - from) * size)) throw new Error(SHORTER);
    this.kernel.multiply(out + from * 4, rows, read, to - from, columns / BLOCK, this.plan.steps, this.plan.scales, tokens, unpacked);
  }
}

export class Thread extends Station {
  readonly #control: Int32Array;
  readonly #positions: Int32Array;
  readonly #options: Int32Array;
  /** @param threads how many take part */
  constructor(plan: Plan, id: number, fd: number, memory: WebAssembly.Memory, module: WebAssembly.Module, private readonly threads: number) {
    super(plan, id, fd, memory, module);
    const from = (at: number): Int32Array => new Int32Array(memory.buffer, at);
    [this.#control, this.#positions, this.#options] = [from(plan.control), from(plan.positions), from(plan.options)];
  }

  /** Makes every thread leave its pass. */
  stop(): void { stop(this.#control); }
  /** Waits until all have come here; the last one lets them go on. */
  #meet(): void {
    const c = this.#control, phase = Atomics.load(c, PHASE);
    if (Atomics.add(c, ARRIVED, 1) + 1 === this.threads) {
      Atomics.store(c, ARRIVED, 0);
      Atomics.store(c, NEXT, 0);
      Atomics.add(c, PHASE, 1);
      Atomics.notify(c, PHASE);
    } else {
      for (let i = 0; i < LOOKS && Atomics.load(c, PHASE) === phase; i++);
      // The mark is looked at too, as it may have been set before this thread came: then the phase's number changes no more.
      while (Atomics.load(c, PHASE) === phase && Atomics.load(c, STOPPED) === 0) Atomics.wait(c, PHASE, phase);
    }
    if (Atomics.load(c, STOPPED) !== 0) throw new Stopped();
  }
  /** Does `count` things together with the others, `step` at a time. */
  #together(count: number, step: number, some: (from: number, to: number) => void): void {
    for (let from; (from = Atomics.add(this.#control, NEXT, step)) < count;) some(from, Math.min(count, from + step));
    this.#meet();
  }
  #each(tokens: number, step: number, one: (t: number) => void): void {
    this.#together(tokens, step, (from, to) => { for (let t = from; t < to; t++) one(t); });
  }
  #product(out: number, m: Matrix, tokens: number): void { this.#together(m.rows, ROWS, (from, to) => { this.multiply(out, m, from, to, tokens); }); }

  forward({ tokens, type, blocks }: Job): void {
    const { shape: { dim, encoders }, outputScale, types, hidden } = this.plan, { kernel } = this;
    for (const [i, b] of this.plan.blocks.slice(0, blocks).entries()) {
      // Between the encoder and the decision's blocks each token learns what kind of question it is.
      if (i === encoders) this.#each(tokens, 4, t => {
        const x = hidden + t * dim * 4;
        kernel.normalize(x, x, outputScale, 0, dim, this.plan.shape.epsilon);
        kernel.add(x, types + type * dim * 4, dim);
      });
      this.#attention(b, tokens);
      this.#feedForward(b, tokens);
    }
  }
  #attention(b: Block, tokens: number): void {
    const { shape: { dim, heads, width, epsilon }, rotations: r, hidden, wide, narrow } = this.plan, { kernel, line } = this, bytes = dim * 4;
    const { weights, seen } = this.plan.rooms[this.id]!;
    this.#each(tokens, 4, t => {
      const x = hidden + t * bytes;
      if (b.attentionScale !== 0) kernel.normalize(line, x, b.attentionScale, b.attentionBias, dim, epsilon);
      this.round(b.attentionScale !== 0 ? line : x, t, dim);
    });
    this.#product(wide, b.qkv, tokens);
    this.#each(tokens, 4, t => {
      const x = wide + t * 3 * bytes, turn = t * width / 2 * 4;
      if (b.encoder) kernel.rotate(x, heads, width, (b.far ? r.farCosines : r.nearCosines) + turn, (b.far ? r.farSines : r.nearSines) + turn);
      else kernel.add(x, b.qkvBias, 3 * dim);
    });
    this.#each(tokens, 2, t => {
      this.#look(b, t, tokens);
      kernel.attend(line, wide, t, tokens, dim, heads, seen, weights);
      this.round(line, t, dim);
    });
    this.#product(narrow, b.attended, tokens);
    this.#each(tokens, 4, t => { this.#add(t, b.attendedBias); });
  }
  #feedForward(b: Block, tokens: number): void {
    const { shape: { dim, epsilon }, hidden, wide, narrow } = this.plan, { kernel, line } = this, up = b.up.rows;
    this.#each(tokens, 4, t => {
      kernel.normalize(line, hidden + t * dim * 4, b.forwardScale, b.forwardBias, dim, epsilon);
      this.round(line, t, dim);
    });
    this.#product(wide, b.up, tokens);
    this.#each(tokens, 2, t => {
      const x = wide + t * up * 4;
      if (b.encoder) kernel.gated_gelu(line, x, b.between);
      else { kernel.add(x, b.upBias, up); kernel.relu(x, up); }
      this.round(b.encoder ? line : x, t, b.between);
    });
    this.#product(narrow, b.down, tokens);
    this.#each(tokens, 4, t => { this.#add(t, b.downBias); });
  }
  /** Adds what came out of a half of a block to the token. */
  #add(t: number, bias: number): void {
    const { shape: { dim }, hidden, narrow } = this.plan, at = t * dim * 4;
    if (bias !== 0) this.kernel.add(narrow + at, bias, dim);
    this.kernel.add(hidden + at, narrow + at, dim);
  }
  /** Which tokens this one may read: in the encoder not another option's, and in most blocks only the near ones. */
  #look(b: Block, t: number, tokens: number): void {
    const { window } = this.plan.shape, { seen } = this.plan.rooms[this.id]!, positions = this.#positions, options = this.#options;
    const position = positions[t]!, option = options[t]!;
    if (!b.encoder) { this.bytes.fill(1, seen, seen + tokens); return; }
    for (let j = 0; j < tokens; j++) {
      const other = options[j]!, apart = option !== 0 && other !== 0 && option !== other;
      this.bytes[seen + j] = apart || !b.far && Math.abs(position - positions[j]!) > window ? 0 : 1;
    }
  }
}
/** Marks the pass as failed and wakes who waits for others. The phase's number changes after that, as a thread may be just about to sleep on it. */
export function stop(control: Int32Array): void {
  Atomics.store(control, STOPPED, 1);
  Atomics.add(control, PHASE, 1);
  Atomics.notify(control, PHASE);
}
/** Ready for the next pass; only while no thread is in one. */
export function reset(control: Int32Array): void { for (const i of [ARRIVED, NEXT, STOPPED]) Atomics.store(control, i, 0); }
