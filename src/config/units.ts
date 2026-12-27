// Sizes (256KB, 512MB) and durations (500ms, 30s, 15m, 1h).
export const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, KB = 1024, MB = 1024 * KB, GB = 1024 * MB;

const SIZE = /^([0-9]{1,12})(B|KB|MB|GB)$/, DURATION = /^([0-9]{1,12})(ms|s|m|h)$/;
const SHIFT: Record<string, bigint> = { B: 0n, KB: 10n, MB: 20n, GB: 30n };
const MILLIS: Record<string, number> = { ms: 1, s: SECOND, m: MINUTE, h: HOUR };
/** A text without what `drop` says at its ends. Not by a pattern: one takes the square of the length of a run in the middle. */
export function cut(s: string, drop: (c: string) => boolean): string {
  let from = 0, to = s.length;
  while (from < to && drop(s[from]!)) from++;
  while (to > from && drop(s[to - 1]!)) to--;
  return s.slice(from, to);
}
/** As Java's String.trim: every control character goes, a no-break space stays. */
export const trim = (s: string): string => cut(s, c => c <= " ");
function canonical(v: string, form: RegExp): string | null {
  const m = form.exec(v), n = Number(m?.[1]);
  return m && n > 0 ? `${n}${m[2]}` : null;
}

/** Canonical size text, or null if it is not a size above zero that fits in 63 bits as bytes (spec 103). */
export function size(v: string): string | null {
  const c = canonical(trim(v).toUpperCase(), SIZE);
  try { if (c !== null) bytes(c); } catch { return null; }
  return c;
}
/** Canonical duration text, or null if it is not a duration above zero. */
export const duration = (v: string): string | null => canonical(trim(v), DURATION);

export function bytes(size: string): bigint {
  const m = SIZE.exec(size);
  if (!m) throw new RangeError(size);
  const n = BigInt(m[1]!) << SHIFT[m[2]!]!;
  if (n >> 63n) throw new RangeError(size + " is too large");
  return n;
}
/** The milliseconds of a duration; exact up to 2^53, 285,000 years. Mind that a timer takes at most 2^31. */
export function millis(d: string): number {
  const m = DURATION.exec(d);
  if (!m) throw new RangeError(d);
  return Number(m[1]) * MILLIS[m[2]!]!;
}
/** A duration as settings write it: 15m, 500ms. */
export function text(ms: number): string {
  const [unit, n] = ms % HOUR === 0 ? ["h", HOUR] : ms % MINUTE === 0 ? ["m", MINUTE] : ms % SECOND === 0 ? ["s", SECOND] : ["ms", 1];
  return `${ms / Number(n)}${unit}`;
}

/** A number to so many places, half up on the shortest digits that give it, as Java's %.Nf: toFixed takes the exact value, which for 0.145 is just below. */
export function rounded(n: number, places: number): string {
  const [digits = "", exponent = "0"] = Math.abs(n).toExponential().split("e"), [whole = "", part = ""] = digits.split("."),
    more = part.length - Number(exponent) - places;
  const all = BigInt(whole + part), by = 10n ** BigInt(Math.abs(more)), units = more <= 0 ? all * by : (all + by / 2n) / by,
    text = String(units).padStart(places + 1, "0");
  return `${n < 0 ? "-" : ""}${text.slice(0, -places)}.${text.slice(-places)}`;
}
