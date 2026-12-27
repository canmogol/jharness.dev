// The local reviewer's model on small made-up weights: each layer against a plain implementation, the answers against the Java helper's, and what happens when
// a thread or the file fails. The real model's scores are checked by scripts/reviewer-cases.py on the built program.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { closeSync, openSync, readFileSync, renameSync, rmSync, truncateSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { compile, instance, STACK } from "../../src/reviewer/kernel.ts";
import { Laya, type Options } from "../../src/reviewer/laya.ts";
import { MAX_TOKENS } from "../../src/reviewer/plan.ts";
import { Prompter } from "../../src/reviewer/prompt.ts";
import { Tokenizer } from "../../src/reviewer/tokenizer.ts";
import { Weights } from "../../src/reviewer/weights.ts";
import { Gen } from "../support/gen.ts";
import { cleanUp, temp } from "../support/help.ts";
import * as Plain from "./plain.ts";
import { gguf, made, SMALL, sum } from "./small.ts";

setDefaultTimeout(30_000);
const open: Laya[] = [];
afterEach(async () => { for (const l of open.splice(0)) await l.close(); cleanUp(); });
const laya = (path = SMALL, o: Partial<Options> = {}): Laya => { const l = new Laya(path, { threads: 2, ...o }); open.push(l); return l; };
const failure = async (p: Promise<unknown>): Promise<string> => p.then(() => "no failure", e => (e as Error).message);
const QUESTION = "The action fits the user's request.", STATE = '{"userRequest":"Fix the user test","mail":"|||EMAIL||| é 日本"}';
const prompter = (): Prompter => { const w = Weights.open(SMALL); try { return new Prompter(new Tokenizer(w), 192); } finally { w.close(); } };

test("the small model is what its script gives", () => { expect(gguf(made()).equals(readFileSync(SMALL))).toBe(true); });

describe("each layer", () => {
  // A state longer than the window, so that the near blocks hide something.
  const prompt = prompter().of(QUESTION, STATE), plain = Plain.pass(made(), prompt);
  for (const threads of [1, 2, 7]) test(`gives a plain implementation's numbers, with ${threads} threads`, async () => {
    const l = laya(SMALL, { threads });
    for (const [blocks, hidden] of plain.hidden.entries()) expect(Buffer.from((await l.pass(prompt, blocks)).slice().buffer).equals(Buffer.from(Float32Array.from(hidden.flat()).buffer)), `after block ${blocks}`).toBe(true);
    // And the answer that comes of the scores.
    const [no, yes] = plain.scores as [number, number];
    expect(await l.noul(QUESTION, STATE)).toBeCloseTo(1 / (1 + Math.exp((no - yes) / 1.5)), 6);
  });
  test("the plain one notices a wrong order, a missing option or another window", () => {
    const all = (p: typeof prompt, m = made()): string => JSON.stringify(Plain.pass(m, p).scores), right = JSON.stringify(plain.scores);
    expect(all({ ...prompt, options: prompt.options.map(() => 0) })).not.toBe(right);
    expect(all({ ...prompt, positions: prompt.positions.map((_, i) => i) })).not.toBe(right);
    const m = made();
    expect(all(prompt, { ...m, header: { ...m.header, "modern-bert.attention.sliding_window": [4, 20] } })).not.toBe(right);
  });
});

// jharness-model-helper of 0.0.6 on linux-amd64 gave these for test/reviewer/small.gguf: `serve --weights small.gguf --kernel-cache FOLDER`, 2026-12-27.
test("the answers are the Java helper's", async () => {
  const l = laya();
  expect(await l.noul(QUESTION, STATE)).toBe(0.50232994556427);
  expect(await l.noul("x", "")).toBe(0.5238553881645203);
});

describe("the module", () => {
  const module = compile(), memory = new WebAssembly.Memory({ initial: 8, maximum: 8, shared: true }), k = instance(module, memory, 65_536 + STACK), f = new Float32Array(memory.buffer), A = 131_072, B = A + 65_536, C = B + 65_536;
  const put = (at: number, x: readonly number[]): number => { f.set(x, at / 4); return at; }, got = (at: number, n: number): number[] => Array.from(f.subarray(at / 4, at / 4 + n));
  const g = new Gen(9), some = (n: number, spread = 4): number[] => Array.from({ length: n }, () => Math.fround((g.below(1 << 24) / (1 << 23) - 1) * spread));
  test("takes nothing but the memory", () => {
    expect(WebAssembly.Module.imports(module)).toEqual([expect.objectContaining({ module: "env", name: "memory", kind: "memory" })]);
    expect(WebAssembly.Module.exports(module).map(e => e.name).sort()).toEqual(["__stack_pointer", "add", "attend", "gated_gelu", "gelu", "multiply", "normalize", "quantize", "relu", "rotate"]);
  });
  test("rounds as the plain one, ties and numbers of any size too", () => {
    const halves = Array.from({ length: 32 }, (_, i) => i === 0 ? 127 : i - 15.5), tiny = some(32, 1e-7), large = some(32, 1e30), all = [...halves, ...new Array<number>(32).fill(0), ...tiny, ...some(64), ...some(32, 1e-3)];
    k.quantize(put(A, all), B, C, all.length);
    const plain = Plain.blocksOf(all);
    expect(Array.from(new Int16Array(memory.buffer, B, all.length))).toEqual(plain.flatMap(b => b.steps.map(s => s + 0)));
    expect(got(C, plain.length)).toEqual(plain.map(b => b.scale));
    // Neither numbers too large for a scale in half precision nor one that is no number may turn into zeros, with which the model would go on to a plausible
    // answer: the scale is infinite then, which makes every sum it comes into no number.
    for (const bad of [large, [...some(31), NaN], [NaN, ...some(31)], [...some(17), Infinity, ...some(14)]]) {
      k.quantize(put(A, bad), B, C, 32);
      expect(got(C, 1)).toEqual([Infinity]);
    }
  });
  test("normalizes, and has no number for a token whose squares are too large", () => {
    const x = some(32), scale = some(32, 1), bias = some(32, 1);
    k.normalize(C, put(A, x), put(B, scale), put(B + 256, bias), 32, 1e-5);
    expect(got(C, 32)).toEqual(Plain.normalized(x, scale, bias, 1e-5));
    // The factor would be 0, all numbers of the token with it, and every answer 0.5.
    k.normalize(C, put(A, some(32, 1e25)), B, 0, 32, 1e-5);
    expect(got(C, 32).every(Number.isNaN)).toBe(true);
  });
  test("GELU and ReLU, zero and far numbers too", () => {
    const x = [0, -0, 1e-20, -1e-20, 40, -40, 1e10, -1e10, ...some(56, 8)];
    k.gelu(put(A, x), x.length);
    expect(got(A, x.length)).toEqual(x.map(Plain.gelu).map(v => v));
    k.relu(put(A, x), x.length);
    expect(got(A, x.length).map(v => v + 0)).toEqual(x.map(v => Math.max(0, Math.fround(v)) + 0));
  });
});

describe("a request", () => {
  const long = (tokens: number): string => "~".repeat(tokens - prompter().of(QUESTION, "").ids.length);
  test("may have as many tokens as the memory is laid out for, and not one more", async () => {
    const l = laya(SMALL, { threads: 4 });
    expect(await l.noul(QUESTION, long(MAX_TOKENS))).toBeWithin(0, 1);
    expect(await failure(l.noul(QUESTION, long(MAX_TOKENS + 1)))).toBe(`the request has ${MAX_TOKENS + 1} tokens, more than the ${MAX_TOKENS} the model is given`);
    expect(await l.noul(QUESTION, STATE)).toBe(0.50232994556427);
  });
  test("one at a time, and none is mixed up with another", async () => {
    const l = laya(), first = l.noul(QUESTION, STATE);
    expect(await failure(l.noul("x", ""))).toBe("the model is at another request");
    expect(await first).toBe(0.50232994556427);
  });
  test("a question with too many tokens is refused", async () => {
    expect(await failure(laya().noul("~".repeat(200), ""))).toMatch(/^the question has \d+ tokens with its options, more than 192$/);
  });
});

describe("when something fails", () => {
  const copy = (): string => { const p = join(temp(), "weights.gguf"); writeFileSync(p, readFileSync(SMALL)); return p; };
  test("a file that changes while it is used fails every request from then on", async () => {
    const path = copy(), l = laya(path, { threads: 3 });
    expect(await l.noul(QUESTION, STATE)).toBe(0.50232994556427);
    // Moved or deleted, the open file is still the one that was checked.
    renameSync(path, path + ".old");
    writeFileSync(path, "another file");
    expect(await l.noul(QUESTION, STATE)).toBe(0.50232994556427);
    rmSync(path + ".old");
    expect(await l.noul(QUESTION, STATE)).toBe(0.50232994556427);
    for (const change of [(p: string) => { truncateSync(p, 40_000); }, (p: string) => { const fd = openSync(p, "r+"); writeSync(fd, "x", 50_000); closeSync(fd); }]) {
      const path = copy(), l = laya(path, { threads: 3 });
      expect(await l.sha256()).toBe(sum(readFileSync(SMALL)));
      await Bun.sleep(20);
      change(path);
      for (let i = 0; i < 2; i++) expect(await failure(l.noul(QUESTION, STATE))).toBe("the weights file changed after it was checked");
      expect(l.broken?.message).toBe("the weights file changed after it was checked");
    }
  });
  const worker = (code: string): string => { const p = join(temp(), "worker.ts"); writeFileSync(p, code.replaceAll("SRC", join(import.meta.dir, "../../src/reviewer"))); return p; };
  /** Threads as the real ones, but in the second pass number 1 does something else, long before the others come to where they wait for it. */
  const failing = (what: string): string => worker(`import { workerData } from "node:worker_threads";
import { Thread } from "SRC/forward.ts";
const { forward } = Thread.prototype;
let passes = 0;
Thread.prototype.forward = function (job) {
  if (++passes !== 2) return forward.call(this, job);
  if (workerData.id === 1) { ${what} } else { Bun.sleepSync(80); forward.call(this, job); }
};
await import("SRC/worker.ts");`);
  for (const [name, code] of [["ends", "process.exit(3);"], ["throws outside of its work", "setTimeout(() => { throw new Error('no'); }); Bun.sleepSync(20);"]] as const)
    test(`a thread that ${name} breaks the model instead of holding it up`, async () => {
      const l = laya(SMALL, { threads: 3, entry: failing(code) });
      expect(await l.noul(QUESTION, STATE)).toBe(0.50232994556427);
      expect(await failure(l.noul(QUESTION, STATE))).toStartWith("a thread of the model is gone: ");
      expect(l.broken).not.toBeNull();
      expect(await failure(l.noul(QUESTION, STATE))).toStartWith("a thread of the model is gone: ");
    });
  test("a thread whose part fails makes the others leave, and the next request goes well", async () => {
    const l = laya(SMALL, { threads: 3, entry: failing("throw new Error('its part failed');") });
    expect(await l.noul(QUESTION, STATE)).toBe(0.50232994556427);
    expect(await failure(l.noul(QUESTION, STATE))).toBe("its part failed");
    expect(await l.noul(QUESTION, STATE)).toBe(0.50232994556427);
    expect(l.broken).toBeNull();
  });
  test("a thread that can't start does too", async () => {
    expect(await failure(laya(SMALL, { entry: worker("throw new Error('no thread');") }).noul(QUESTION, STATE))).toStartWith("a thread of the model is gone: ");
  });
  const changed = (name: string, numbers: Float32Array | Uint16Array): string => {
    const m = made(), path = join(temp(), "changed.gguf");
    m.parts.set(name, { ...m.parts.get(name)!, bytes: new Uint8Array(numbers.buffer) });
    writeFileSync(path, gguf(m));
    return path;
  };
  /** With another scale, in half precision, for one block of a matrix. */
  const scaled = (name: string, block: number, scale: number): string => {
    const m = made(), path = join(temp(), "scaled.gguf"), b = Buffer.from(m.parts.get(name)!.bytes);
    b.writeUInt16LE(scale, block * 34);
    m.parts.set(name, { ...m.parts.get(name)!, bytes: b });
    writeFileSync(path, gguf(m));
    return path;
  };
  test("weights that give no number are an error", async () => {
    expect(await failure(laya(changed("cls.output.weight", new Uint16Array(32).fill(0x7f7f))).noul(QUESTION, STATE))).toBe("the model gave no number; its weights file may be damaged");
    // A scale of one block of 32 weights, in an encoder's matrix: the token that it reaches first has no number, and all others by the end.
    for (const scale of [0x7e00, 0x7c00, 0xfc00]) for (const name of ["blk.1.ffn_down.weight", "blk.0.attn_qkv.weight", "blk.4.attn_output.weight"])
      expect(await failure(laya(scaled(name, 5, scale)).noul(QUESTION, STATE)), `${name} ${scale}`).toBe("the model gave no number; its weights file may be damaged");
    expect(() => laya(changed("blk.2.ffn_norm.weight", new Float32Array(32).fill(NaN)))).toThrow("the weights file is damaged: blk.2.ffn_norm.weight has something that is no number");
  });
});
