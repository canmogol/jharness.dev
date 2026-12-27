// The WebAssembly module with the model's heavy loops. kernel.c is its source and says what each function does; scripts/kernel-check.sh builds it.
import { readFileSync } from "node:fs";
import file from "./kernel.wasm" with { type: "file" };

/** Its functions. Every address is one in the memory it was given, in bytes, and a multiple of 16 unless kernel.c says that it needn't be. */
export interface Kernel {
  quantize(x: number, steps: number, scales: number, count: number): void;
  multiply(out: number, stride: number, weights: number, rows: number, blocks: number, steps: number, scales: number, tokens: number, room: number): void;
  normalize(out: number, x: number, scale: number, bias: number, count: number, epsilon: number): void;
  add(out: number, x: number, count: number): void;
  gelu(x: number, count: number): void;
  gated_gelu(out: number, x: number, count: number): void;
  relu(x: number, count: number): void;
  rotate(x: number, heads: number, width: number, cosines: number, sines: number): void;
  attend(out: number, qkv: number, t: number, tokens: number, dim: number, heads: number, seen: number, weights: number): void;
}
/** What the module takes for its stack, from the address that `instance` is given down. */
export const STACK = 65_536;
/** The largest memory it can be given, in pages of 64 kB: it is built for 1 GB. */
export const MOST_PAGES = 16_384;

export function compile(): WebAssembly.Module {
  try { return new WebAssembly.Module(readFileSync(file)); }
  catch (e) { throw new Error("this system can't run the reviewer's WebAssembly module (it needs 128-bit SIMD): " + (e as Error).message, { cause: e }); }
}
/** The module for one thread, whose stack ends at `stack`. */
export function instance(module: WebAssembly.Module, memory: WebAssembly.Memory, stack: number): Kernel {
  const x = new WebAssembly.Instance(module, { env: { memory } }).exports;
  (x["__stack_pointer"] as WebAssembly.Global).value = stack;
  return x as unknown as Kernel;
}
