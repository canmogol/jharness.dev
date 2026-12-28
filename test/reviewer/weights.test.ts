// The weights file: whatever was cut off or changed in it, loading ends with an error that says so, soon and without much memory.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BadWeights } from "../../src/reviewer/gguf.ts";
import { layOut } from "../../src/reviewer/plan.ts";
import { Prompter } from "../../src/reviewer/prompt.ts";
import { Tokenizer } from "../../src/reviewer/tokenizer.ts";
import { Weights } from "../../src/reviewer/weights.ts";
import { Gen } from "../support/gen.ts";
import { cleanUp, temp } from "../support/help.ts";
import { DIM, gguf, made, SMALL, type Header, type Made } from "./small.ts";

afterEach(cleanUp);
const WHOLE = readFileSync(SMALL);
/** All that is read of the file before the first request. */
function load(path: string): void {
  const w = Weights.open(path);
  try { new Prompter(new Tokenizer(w), w.shape.question); layOut(w, 2); }
  finally { w.close(); }
}
const written = (b: Uint8Array): string => { const p = join(temp(), "w.gguf"); writeFileSync(p, b); return p; };
/** Why a file isn't taken; anything but a BadWeights is a mistake of ours. */
function refusal(b: Uint8Array): string {
  try { load(written(b)); }
  catch (e) { if (e instanceof BadWeights) return e.message; throw e; }
  return "taken";
}
const changed = (f: (m: Made) => void): string => { const m = made(); f(m); return refusal(gguf(m)); };
const header = (more: Header): string => changed(m => Object.assign(m.header, more));

describe("WeightsTest", () => {
  test("theWholeFileIsTaken", () => { expect(refusal(WHOLE)).toBe("taken"); });
  test("whatIsNoWeightsFileIsNamed", () => {
    const at = temp();
    mkdirSync(join(at, "folder"));
    for (const p of [join(at, "none"), join(at, "folder")]) expect(() => Weights.open(p)).toThrow("no weights at " + p);
    // It would never be opened: nobody writes to it.
    if (Bun.spawnSync(["mkfifo", join(at, "pipe")]).success) expect(() => Weights.open(join(at, "pipe"))).toThrow("no weights at ");
    for (const s of ["", "GGUF", "<html>not found</html> and so on"]) expect(refusal(Buffer.from(s))).toBe("the weights file isn't a GGUF file");
    expect(refusal(gguf(made(), 2))).toBe("the weights file has version 2 of the GGUF format, not 3");
  });
  test("aFileThatWasCutIsDamagedWhereverThatWas", () => {
    for (let n = 24; n < WHOLE.length - 64; n += 997) expect(refusal(WHOLE.subarray(0, n)), String(n)).toMatch(/^the weights file is damaged: it ends (inside its header|before the end of [\w.]+)$/);
  });
  test("anotherModelIsNotTaken", () => {
    for (const [name, v] of [["general.architecture", "llama"], ["modern-bert.decision.type", "other"]] as const) expect(header({ [name]: [8, v] })).toBe("the weights file holds another model than Laya");
    expect(changed(m => { m.parts.delete("blk.1.attn_qkv.weight"); })).toBe("the weights file has no blk.1.attn_qkv.weight");
    expect(changed(m => { delete (m.header as Record<string, unknown>)["modern-bert.block_count"]; })).toBe("the weights file doesn't say its modern-bert.block_count");
    expect(changed(m => { const p = m.parts.get("blk.1.attn_qkv.weight")!; m.parts.set("blk.1.attn_qkv.weight", { ...p, shape: [DIM, DIM] }); }))
      .toBe("the weights file has another blk.1.attn_qkv.weight than expected: type 8, 32 x 32 and not 32 x 96");
    expect(changed(m => { const p = m.parts.get("blk.1.ffn_norm.weight")!; m.parts.set("blk.1.ffn_norm.weight", { ...p, type: 1 }); }))
      .toBe("the weights file has another blk.1.ffn_norm.weight than expected: type 1, 32 and not 32");
  });
  test("sizesThatCantBeComputedWithAreNotTaken", () => {
    const n = (name: string, v: number): string => header({ ["modern-bert." + name]: [4, v] });
    for (const [name, v] of [["block_count", 0], ["block_count", 4_000_000], ["embedding_length", 0], ["embedding_length", 1 << 30], ["attention.head_count", 0], ["decision.block_count", 5],
      ["attention.sliding_window_pattern", 0], ["decision.max_head_tokens", 0]] as const) expect(n(name, v), name).toBe(`the weights file has a modern-bert.${name} the reviewer can't use: ${v}`);
    expect(n("embedding_length", 48)).toBe("the weights file has sizes the reviewer can't use: 48 numbers, 2 heads");
    expect(n("attention.head_count", 3)).toStartWith("the weights file has sizes the reviewer can't use");
    expect(header({ "modern-bert.feed_forward_length": [9, [4, [64, 32]]] })).toBe("the weights file has a modern-bert.feed_forward_length the reviewer can't use");
    expect(header({ "modern-bert.attention.layer_norm_epsilon": [6, NaN] })).toContain("layer_norm_epsilon the reviewer can't use: NaN");
    expect(header({ "tokenizer.ggml.token_type": [9, [5, [1, 2]]] })).toBe("the weights file is damaged: its lists of tokens have different lengths");
    expect(header({ "tokenizer.ggml.tokens": [9, [8, ["[CLS]"]]], "tokenizer.ggml.token_type": [9, [5, [3]]] })).toStartWith("the weights file's vocabulary has no ");
    expect(header({ "general.alignment": [4, 64] })).toBe("the weights file is aligned to 64 bytes, not 32");
  });
  test("aCountThatIsTooLargeAsksForNoMemory", () => {
    const before = process.memoryUsage.rss();
    // The number of tensors, the number of values, and the length of the first name.
    for (const at of [8, 16, 24]) for (const n of [2n ** 63n, 2n ** 52n, 2n ** 40n, 2n ** 31n]) {
      const b = Buffer.from(WHOLE);
      b.writeBigUInt64LE(n, at);
      expect(refusal(b)).toStartWith("the weights file is damaged: ");
    }
    expect(process.memoryUsage.rss() - before).toBeLessThan(200 << 20);
  });
});
describe("WeightsFuzzTest", () => {
  test("aChangedHeaderIsRefusedOrTakenButNothingElse", () => {
    const g = new Gen(Number(process.env["JHARNESS_SEED"] ?? 1)), length = WHOLE.length - 60_000;
    let refused = 0;
    for (let i = 0; i < 1500; i++) {
      const b = Buffer.from(WHOLE);
      for (let n = 1 + g.below(3); n > 0; n--) b[g.below(length)] = g.of([0, 1, 9, 127, 128, 255, g.below(256)]);
      if (refusal(b) !== "taken") refused++;
    }
    expect(refused).toBeGreaterThan(100);
  }, 60_000);
});
