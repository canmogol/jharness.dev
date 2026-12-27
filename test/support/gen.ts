/** Seeded generator (mulberry32): every run checks the same inputs. */
export class Gen {
  #s: number;
  constructor(seed: number) { this.#s = seed; }
  below(n: number): number {
    let t = this.#s = this.#s + 0x6d2b79f5 | 0;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return Math.floor(((t ^ t >>> 14) >>> 0) / 2 ** 32 * n);
  }
  of<T>(values: readonly T[]): T { return values[this.below(values.length)]!; }
}
