// A QR code for a short text, such as a pairing address (spec 100): byte mode, error correction level M, versions 1 to 10 (up to
// 213 bytes), with the mask of lowest penalty, as ISO/IEC 18004 describes.

/** Per version 1..10 at level M: error correction codewords per block, then blocks and data codewords of each group. */
const BLOCKS = [
  [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44],
] as const;
/** Alignment pattern centres per version 1..10. */
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0,
  (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0,
];
const bit = (x: number, i: number): boolean => (x >>> i & 1) !== 0;

export class QrCode {
  /** Modules per side, without the quiet zone. */
  readonly size: number;
  readonly #dark: Uint8Array;
  readonly #fixed: Uint8Array;

  /** Throws a RangeError for text longer than a version 10 code holds. */
  static of(text: string): QrCode {
    const data = Buffer.from(text);
    for (const [i, b] of BLOCKS.entries()) {
      const capacity = b[1] * b[2] + b[3] * b[4], countBits = i < 9 ? 8 : 16;
      if (4 + countBits + 8 * data.length <= 8 * capacity) return new QrCode(i + 1, codewords(data, b, capacity, countBits));
    }
    throw new RangeError(`too long for a QR code here: ${data.length} bytes`);
  }
  private constructor(readonly version: number, words: Uint8Array) {
    const size = this.size = 17 + 4 * version;
    this.#dark = new Uint8Array(size * size);
    this.#fixed = new Uint8Array(size * size);
    this.#finder(3, 3);
    this.#finder(size - 4, 3);
    this.#finder(3, size - 4);
    for (let i = 8; i < size - 8; i++) { this.#set(6, i, i % 2 === 0); this.#set(i, 6, i % 2 === 0); }
    const a = ALIGN[version - 1]!, last = a.length - 1;
    for (const [i, x] of a.entries())
      for (const [j, y] of a.entries())
        if (!(i === 0 && j === 0 || i === 0 && j === last || i === last && j === 0))
          for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) this.#set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    this.#format(0);
    this.#versionInfo();
    this.#place(words);
    let best = 0, lowest = Infinity;
    for (let m = 0; m < 8; m++) {
      this.#mask(m);
      this.#format(m);
      const p = this.#penalty();
      if (p < lowest) { lowest = p; best = m; }
      this.#mask(m);
    }
    this.#mask(best);
    this.#format(best);
  }

  dark(x: number, y: number): boolean { return x >= 0 && y >= 0 && x < this.size && y < this.size && this.#dark[y * this.size + x] === 1; }

  #set(x: number, y: number, d: boolean): void {
    this.#dark[y * this.size + x] = d ? 1 : 0;
    this.#fixed[y * this.size + x] = 1;
  }
  #finder(cx: number, cy: number): void {
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && y >= 0 && x < this.size && y < this.size) this.#set(x, y, d !== 2 && d !== 4);
      }
  }
  /** Level M is 00; the 15 bits are BCH(15,5) with generator 0x537, masked with 0x5412. */
  #format(mask: number): void {
    let rem = mask;
    for (let i = 0; i < 10; i++) rem = rem << 1 ^ (rem >>> 9) * 0x537;
    const bits = (mask << 10 | rem) ^ 0x5412, size = this.size;
    for (let i = 0; i <= 5; i++) this.#set(8, i, bit(bits, i));
    this.#set(8, 7, bit(bits, 6));
    this.#set(8, 8, bit(bits, 7));
    this.#set(7, 8, bit(bits, 8));
    for (let i = 9; i < 15; i++) this.#set(14 - i, 8, bit(bits, i));
    for (let i = 0; i < 8; i++) this.#set(size - 1 - i, 8, bit(bits, i));
    for (let i = 8; i < 15; i++) this.#set(8, size - 15 + i, bit(bits, i));
    this.#set(8, size - 8, true);
  }
  /** Versions 7 and up: 18 bits, BCH(18,6) with generator 0x1F25, in two 6x3 blocks. */
  #versionInfo(): void {
    if (this.version < 7) return;
    let rem = this.version;
    for (let i = 0; i < 12; i++) rem = rem << 1 ^ (rem >>> 11) * 0x1f25;
    const bits = this.version << 12 | rem;
    for (let i = 0; i < 18; i++) {
      const a = this.size - 11 + i % 3, b = Math.floor(i / 3);
      this.#set(a, b, bit(bits, i));
      this.#set(b, a, bit(bits, i));
    }
  }
  /** The codewords' bits in the zigzag order, from the bottom right, two columns at a time, skipping the timing column. */
  #place(words: Uint8Array): void {
    let i = 0;
    for (let right = this.size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      const upward = (right + 1 & 2) === 0;
      for (let v = 0; v < this.size; v++)
        for (let j = 0; j < 2; j++) {
          const at = (upward ? this.size - 1 - v : v) * this.size + right - j;
          if (this.#fixed[at] === 1 || i >= words.length * 8) continue;
          this.#dark[at] = words[i >>> 3]! >>> (7 - (i & 7)) & 1;
          i++;
        }
    }
  }
  #mask(m: number): void {
    const flips = MASKS[m]!;
    for (let y = 0, at = 0; y < this.size; y++)
      for (let x = 0; x < this.size; x++, at++) if (this.#fixed[at] === 0 && flips(x, y)) this.#dark[at]! ^= 1;
  }
  /** The four penalty rules of ISO/IEC 18004 section 7.8.3. */
  #penalty(): number {
    const n = this.size;
    let p = 0, darkCount = 0;
    for (const cell of [(a: number, b: number) => this.dark(b, a), (a: number, b: number) => this.dark(a, b)]) {
      // Outside the code counts as light.
      const light = (a: number, from: number): boolean => !cell(a, from) && !cell(a, from + 1) && !cell(a, from + 2) && !cell(a, from + 3);
      for (let a = 0; a < n; a++) {
        for (let b = 1, run = 1; b <= n; b++) {
          if (b < n && cell(a, b) === cell(a, b - 1)) { run++; continue; }
          if (run >= 5) p += run - 2;
          run = 1;
        }
        for (let b = 0; b + 7 <= n; b++)
          if (cell(a, b) && !cell(a, b + 1) && cell(a, b + 2) && cell(a, b + 3) && cell(a, b + 4) && !cell(a, b + 5) && cell(a, b + 6)
            && (light(a, b - 4) || light(a, b + 7))) p += 40;
      }
    }
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const d = this.dark(x, y);
        if (d) darkCount++;
        if (x + 1 < n && y + 1 < n && d === this.dark(x + 1, y) && d === this.dark(x, y + 1) && d === this.dark(x + 1, y + 1)) p += 3;
      }
    const total = n * n;
    return p + Math.max(0, Math.floor((Math.abs(darkCount * 20 - total * 10) + total - 1) / total) - 1) * 10;
  }

  /**
   * The code for a terminal, two rows per line with half blocks and a quiet zone of `quiet` modules. With `ansi`, each line sets
   * black on white itself, so it scans on a dark theme too; without it, it relies on a light-on-dark terminal and draws the light
   * modules, so that the dark ones are the gaps.
   */
  terminal(quiet: number, ansi: boolean): string {
    const to = this.size + quiet;
    let out = "";
    for (let y = -quiet; y < to; y += 2) {
      if (ansi) out += "\x1b[30;47m";
      for (let x = -quiet; x < to; x++) {
        const top = this.dark(x, y) === ansi, bottom = (y + 1 < to && this.dark(x, y + 1)) === ansi;
        out += top ? bottom ? "█" : "▀" : bottom ? "▄" : " ";
      }
      out += ansi ? "\x1b[0m\n" : "\n";
    }
    return out;
  }
}

/** The data with its error correction, in the order it is drawn. */
function codewords(data: Uint8Array, [ec, count1, length1, count2, length2]: typeof BLOCKS[number], capacity: number, countBits: number): Uint8Array {
  const all = new Uint8Array(capacity);
  let length = 0;
  const add = (value: number, n: number): void => {
    for (let i = n - 1; i >= 0; i--, length++) if (bit(value, i)) all[length >>> 3]! |= 0x80 >>> (length & 7);
  };
  add(0b0100, 4);
  add(data.length, countBits);
  for (const d of data) add(d, 8);
  add(0, Math.min(4, capacity * 8 - length));
  add(0, (8 - length % 8) % 8);
  for (let pad = 0xec; length < capacity * 8; pad ^= 0xec ^ 0x11) add(pad, 8);
  const blocks: Uint8Array[] = [];
  for (let i = 0, at = 0; i < count1 + count2; i++) blocks.push(all.subarray(at, at += i < count1 ? length1 : length2));
  const checks = blocks.map(b => remainder(b, ec)), out: number[] = [];
  for (const [list, n] of [[blocks, Math.max(length1, length2)], [checks, ec]] as const)
    for (let i = 0; i < n; i++) for (const b of list) if (i < b.length) out.push(b[i]!);
  return Uint8Array.from(out);
}

/** Reed-Solomon over GF(256) with the polynomial 0x11D, as QR codes use. */
export function remainder(data: Uint8Array, degree: number): Uint8Array {
  const gen = generator(degree), rem = new Uint8Array(degree);
  for (const d of data) {
    const factor = d ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[degree - 1] = 0;
    for (let i = 0; i < degree; i++) rem[i]! ^= multiply(gen[i]!, factor);
  }
  return rem;
}
/** The generator's coefficients, highest power first, without the leading 1. */
function generator(degree: number): Uint8Array {
  const g = new Uint8Array(degree);
  g[degree - 1] = 1;
  for (let i = 0, root = 1; i < degree; i++, root = multiply(root, 2))
    for (let j = 0; j < degree; j++) g[j] = multiply(g[j]!, root) ^ (g[j + 1] ?? 0);
  return g;
}
function multiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) z = z << 1 ^ (z >>> 7) * 0x11d ^ (y >>> i & 1) * x;
  return z;
}
