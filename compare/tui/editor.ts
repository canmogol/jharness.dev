// Random keys, window sizes, lines above the prompt and status rows, to the original's line editor and to this one; after each step the text, the cursor and
// the screen are compared.
import type { Fields } from "../../src/events/json.ts";
import type * as Reader from "../../src/cli/linereader.ts";
import type * as Histories from "../../src/cli/history.ts";
import type * as Keys from "../../src/cli/keys.ts";
import type { Gen } from "../../test/support/gen.ts";
import { Vt } from "../../test/support/vt.ts";

const paste = (s: string): string => `\x1b[200~${s}\x1b[201~`;
export type Step = { keys: string } | { above: string } | { status: string[] } | { size: [number, number] };
/** With characters that the original draws wrongly (those of two units, spaces that don't break, control characters) only the text is compared: `odd`. */
export interface Case { odd: boolean; cols: number; rows: number; prompt: string; initial?: string; status?: string[]; history: string[]; candidates: Fields[];
  steps: Step[] }
export interface Did { steps: { text: string; cursor: number; screen: string }[]; ends: string[]; history: string[] }

const ODD = ["😀", "漢字", "\u00a0", paste("\x1b[31mred"), "\x16x", "\x16\x05"], TEXT = ["hello", "a", " ", "x y", "foo/bar", "/mo", "wörld", "'q", "\"", "(",
  ")", "]", "{a}", "\\", "\\!", "!", "!!", "!$", "!-1", "1", "A", "ẞß", "-", ".", "\t", "lorem ipsum dolor sit amet "];
const KEYS = ["\x01", "\x02", "\x04", "\x05", "\x06", "\x08", "\x0b", "\x0c", "\x0e", "\x10", "\x14", "\x15", "\x17", "\x19", "\x1f", "\x7f", "\x00", "\n",
  "\x1b\r", "\x1bb", "\x1bf", "\x1bc", "\x1bd", "\x1bl", "\x1bu", "\x1by", "\x1b\x7f", "\x1b<", "\x1b>",
  "\x1b-", "\x1b2", "\x1b3", "\x1bp", "\x1bn", "\x1b\x1f", "\x1b ", "\x18\x15", "\x18\x12", "\x18\x0b", "\x18\x18", "\x18\x02", "\x1bOA", "\x1bOB", "\x1bOC",
  "\x1bOD", "\x1bOH", "\x1bOF", "\x1b[3~", "\x1b[2~", "\x1b[1;5C", "\x1b[1;5D", "\x1b[3;5~", "\x1b[97;5u", "\x1b[127;5u"];
const ENDS = ["\r", "\r", "\r", "\x03", "\x0f", "\x1ba"], TABS = ["\t", "\t\t", "\t\t\t", "\x1b=", "\t\t\x1bOB", "\t\t\x1bOC", "\t\ty", "\t\t\r", "\t\tx"],
  SEARCH = ["\x12", "\x13", "\x12\x12", "\x12o", "\x12lo\x12", "\x12l\x7f\x7f", "\x12zz"];

export function made(g: Gen): Case {
  const maybe = (one: number): boolean => g.below(one) === 0, some = <T>(most: number, f: () => T): T[] => Array.from({ length: g.below(most + 1) }, f);
  const odd = maybe(4), status = maybe(3) ? undefined : true, resizes = status !== undefined && maybe(2),
    long = resizes ? "a row" : "a long status row that is wider than a small window, for sure", cols = g.of([80, 80, 47, 100]), rows = g.of([24, 24, 24, 14]),
    shown = status === undefined ? undefined : Array.from({ length: 1 + g.below(2) }, () => g.of(["status · main", "waiting", "漢字 row", long]));
  const candidates = // Of a list longer than the window the original shows only the start.
    maybe(2) ? some(rows === 24 ? 12 : 3,
      () => ({ value: g.of(["/mode", "/model", "/mount", "a b", "src/", "main.ts", "x'y", "foo", "o", "漢字", "/m"]) + g.of(["", "1", "2", "-long-name", "3"]),
      ...maybe(2) && { description: g.of(["what it does", "a longer description of what this does, which has to be cut somewhere"]) },
    complete: maybe(2), ...maybe(3) && { place: g.below(3) } })) : [];
  let high = rows;
  const step = (): Step => {
    const n = g.below(100);
    if (n < 40) {
      const keys = g.of(odd && maybe(4) ? ODD.slice(candidates.length > 0 ? 1 : 0) : TEXT);
      // Its menu waits for more after a backslash, and never gets it.
      return { keys: keys.startsWith("\\") && candidates.length > 0 ? "z" : keys };
    }
    // Status rows that grow under a prompt at the top of the screen push it off; the interface starts at the bottom. A count goes on in the list of choices.
    if (n < 72) { const keys = g.of(KEYS);
      return { keys: keys === "\f" && status !== undefined || /^\x1b[-23]$/.test(keys) && candidates.length > 0 ? "z" : keys }; }
    if (n < 78) return { keys: g.of(ENDS) };
    if (n < 84) return { keys: g.of(TABS) };
    // The original's search counts such characters as two, and so stops beside them.
    if (n < 88) return { keys: odd ? "z" : g.of(SEARCH) };
    if (n < 91) return { keys: paste(g.of(["one", "two\rlines", "a\nb\nc\nd\ne\nf\ng\nh", "x".repeat(cols + 5)])) };
    if (n < 95) return { above: g.of(["a line above", "two\nlines", "\x1b[31mred\x1b[0m", "w".repeat(130), "▸ note\n"]) };
    if (n < 99 && status !== undefined) return { status: Array.from({ length: 1 + g.below(3) }, () => g.of(["one", "two", "three", long.repeat(2)])) };
    // A signal without another size takes the original's status rows apart.
    return resizes ? { size: [cols, high = g.of([24, 14, 30].filter(r => r !== high))] } : { keys: "z" };
  };
  return { odd, cols, rows, prompt: g.of(["> ", "RULE\n> ", "RULE\n> ", "sub-1> ", "\x1b[2mRULE\x1b[0m\n> "]),
    ...maybe(6) && { initial: g.of(["draft", "two\nlines"]) }, ...shown && { status: shown },
    history: some(5, () => g.of(["first", "hello world", "/model x", "two\nlines", "foo bar", "last one"])).filter((h, i, all) => h !== all[i - 1]), candidates,
    steps: some(40, step) };
}

export interface Port { LineReader: typeof Reader.LineReader; History: typeof Histories.History; KeyInput: typeof Keys.KeyInput }
/** Plays a case here. The editor is at rest when it waits for a key and none is left. */
export async function port(c: Case, { LineReader, History, KeyInput }: Port): Promise<Did & { bytes: string[] }> {
  let written = "";
  const bytes: string[] = [], did: { text: string; cursor: number }[] = [], ends: string[] = [];
  // Time doesn't pass: a wait for more of a sequence ends at once.
  const input = new KeyInput({ now: () => 0, millis: () => 0, after: (_ms, f) => { queueMicrotask(f); return () => {}; } });
  const t = { columns: c.cols, rows: c.rows, grouping: null, dumb: false, echoes: false, input, write: (s: string) => { written += s; }, raw: () => () => {},
    flushed: async () => true, drops: 0 };
  const history = new History(null), r = new LineReader(t, history);
  r.completer = () => c.candidates as never;
  r.widgets.set("jharness-newline", () => { r.buffer.insert("\n"); });
  r.keys.bind("jharness-newline", "\x1b\r", "\n");
  for (const h of c.history) history.add(h, 1);
  written = "\r\n".repeat(c.rows);
  if (c.status) r.display.status(c.status);
  const rest = (): void => { did.push({ text: r.buffer.text, cursor: r.buffer.cursor }); bytes.push(written); written = ""; };
  // A run of keys lets others have a turn now and then, so one turn isn't always its end.
  const settle = async (): Promise<void> => { do for (let i = 0; i < 2; i++) await new Promise<void>(f => { setImmediate(f); }); while (input.ready); };
  let at = 0;
  for (let n = 0; n < 50 && at < c.steps.length; n++) {
    let over = false;
    const read = r.readLine(() => c.prompt.replace("RULE", "─".repeat(Math.max(1, t.columns - 1))),
      n === 0 && c.initial !== undefined ? { initial: c.initial } : {}).finally(() => { over = true; });
    read.catch(() => {});
    for (;;) {
      await settle();
      if (over) break;
      rest();
      const s = c.steps[at++];
      if (s === undefined) { input.end(); continue; }
      if ("keys" in s) input.type(s.keys);
      else if ("above" in s) r.printAbove(s.above);
      else if ("status" in s) { if (c.status) r.display.status(s.status); }
      else { [t.columns, t.rows] = s.size; r.resized(); }
    }
    const e = await read;
    ends.push("line" in e ? "line " + e.line : "interrupted" in e ? "interrupted " + e.interrupted : "end");
  }
  rest();
  return { steps: did.map((d, i) => ({ ...d, screen: bytes[i]! })), ends, history: history.lines, bytes };
}
/**
 * The screens that the bytes of each step make, with the window's changes in between: only of its height, as in a narrower one the original leaves parts of the
 * old rows beside the new ones.
 */
export function screens(c: Case, bytes: readonly string[]): string[] {
  const vt = new Vt(c.cols, c.rows, true), out: string[] = [];
  // Each step's own bytes come after it: the first are the prompt's.
  let at = -1;
  for (const b of bytes) {
    const s = at >= 0 ? c.steps[at] : undefined;
    if (s && "size" in s) vt.resize(...s.size, { cut: true });
    vt.write(b);
    out.push(vt.lines.map(l => /^─+$/.test(l) ? "RULE" : l).join("\n") + `\n(cursor ${vt.cursor.join(", ")})`);
    at++;
  }
  return out;
}
/**
 * An intended difference: status rows that went and came back take their own place again here, and in the original the prompt moves up for them. Whether that
 * is all that tells this screen, after `n` steps, from the original's.
 */
export function climbs(c: Case, n: number, theirs = "", ours = ""): boolean {
  const heights = [c.status?.length ?? 0, ...c.steps.slice(0, n).flatMap(s => "status" in s ? [s.status.length] : [])];
  const back = heights.some((h, i) => i > 0 && h > heights[i - 1]! && heights.slice(0, i - 1).some(x => x > heights[i - 1]!));
  const [a, b] = [theirs, ours].map(s => s.replace(/\(cursor \d+, (\d+)\)\s*$/, "(column $1)").split("\n").filter(l => l.trim() !== "")) as [string[], string[]];
  return back && a.length > 0 && a.length <= b.length && a.every((l, i) => l === b[b.length - a.length + i]);
}
/** The text and the cursor. The original cuts characters of two units in half after !N, and places its search's cursor in them wrongly. */
export const shownAs = (c: Case, d: { text: string; cursor: number } | undefined): string => d === undefined ? "" : c.odd ? d.text.replace(/[\ud800-\udfff?]/g,
  "") : `${d.text} at ${d.cursor}`;
