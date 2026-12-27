// What the original's patterns and text calls mean where JavaScript's own differ. Texts here come from models, projects and web pages, so each takes linear
// time.
import { STEP } from "../events/slices.ts";

/** Java's \s, for use in a class: ASCII white space only. */
export const WS = " \\t\\n\\x0b\\f\\r";
/** What Java's `.` doesn't match, and where its ^ and $ hold by lines. JavaScript's leave out U+0085. */
export const LINE_ENDS = "\\n\\r\\u0085\\u2028\\u2029";
const WHITE = new RegExp(`[${WS}]+`, "g");
/** Each run of white space as one space, as replaceAll("\\s+", " "). */
export const oneLine = (s: string): string => s.replace(WHITE, " ");
/** A number with commas, as String.format("%,d"). */
export const grouped = (n: number): string => n.toLocaleString("en-US");
/** With its first character in upper case, where that is one character too. */
export function capital(s: string): string {
  const up = s.slice(0, 1).toUpperCase();
  return up.length === 1 ? up + s.slice(1) : s;
}
export const cut = (s: string, max: number): string => s.length <= max ? s : s.slice(0, max) + "…";
/** The first line, as String.lines gives it. */
export const firstLine = (s: string): string => s.slice(0, /[\n\r]|$/.exec(s)!.index);
export const sorted = <V>(entries: Iterable<readonly [string, V]>): Map<string, V> => new Map([...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
/** The lines of a text one at a time, as split("\\n") gives them all; that alone takes too long for megabytes of short ones. */
export function* lines(text: string): Generator<string> {
  for (let from = 0; ; ) {
    const end = text.indexOf("\n", from);
    yield end < 0 ? text.slice(from) : text.slice(from, end);
    if (end < 0) return;
    from = end + 1;
  }
}
/** Whether it is time for a pause, the i-th time round. */
export const due = (i: number): boolean => i % STEP === STEP - 1;
