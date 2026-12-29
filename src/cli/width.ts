// How many columns text takes on a terminal, by JLine 4.7.1's table, so that lines wrap and are cut where the original's are; and lines with colors in them,
// measured, cut and split into rows. The colors are SGR sequences, the only ones that ever get here.

/** Characters without a width, and those two columns wide (Unicode 16): for each range the distance from the last one's end, and its length, in base 36. */
const NONE = "" +
  "lc.33 7o.6 7c.18 2 2.1 2.1 2 1l.5 b.a 2 1b.k h 2u.7 2.5 3.1 2.3 y 2 v.q 2k.a 1n.8 a p.3 2.8 2.2 2.4 18.2 1h.1 6.8 17.1k 1k 2 5.7 5 4.6 b.1 u 1n 5.3 9 " +
  "l.1 r 3.1 1m 5.1 5.1 3.2 4 v.1 4 c.1 1m 5.4 2.1 5 l.1 n.5 2 1n 3 2.3 9 8.1 c.1 v 1q d 1f 4 1k 2.2 6.2 2.3 8.1 c.1 u 1n 3 7 6.1 l.1 t.1 1m.1 5.3 9 l.1 " +
  "u 21 8.2 2 2j 3.6 d.7 2r 3.8 c.6 22.1 s 2 2 1k.d 2.4 2.1 6.a 2.z a 2v.3 2.5 2.1 3.1 q.1 5.2 h.3 e 3.1 7 g 5f.4f 9q.2 qb.2 u.1 v.1 v.1 1t.1 2.6 9 3.a " +
  "a 1a.4 3a.1 z 3b.2 5.1 a 7.2 64.1 3 1n 2.6 2 2 3.7 7.9 3 1d.u 1e.3 1d 2.4 2 6 15.8 d.1 x.3 3.1 2.2 1l 2.1 4 2.2 1n.7 3.1 49.2 2.c 2.6 5 7 4.1 5j.1r " +
  "ek.4 r.4 1e.4 2.9 2p.w 2db.2 3y 2p.v ff.3 30.1 n9x.3 2.9 x.1 29.1 7l 4 5 q.1 6 48.1 r.h e 13.7 q.a 1b.2 1d 3.3 3.1 14 1w.5 3.1 3.1 d 9 1c 1g 2.2 3.1 " +
  "6.1 2 17.1 9 6n 3 5 fn5 ki.f h.f 5s 6y.2 ea 6b 46.4 1af.2 2.1 6.3 15.2 5 4m.1 fy.3 1u.4 8u.1 28.3 1z.a 1e.3 3g 1j.e 16 3.1 b.2 1e.3 3.1 3 5 b 1f.2 " +
  "11.4 2.7 1r d.1 1h.8 b.3 3 2o.2 3 2.1 7 3 4e 4.7 m.1 1m.1 4 12.6 4.4 1z.5 e 2 2 f.1 2e.7 3.2 2 o 2d.5 2 5.1 2.1 6n.3 7.1 2.1 s.1 2e.7 3 2.1 2z 2 3.5 " +
  "2 2u 2 3.3 2.4 78.8 2.1 75.1 2 5 41.3 3.1 5 x.9 15.5 3.3 9 a.5 3.2 1b.c 2.1 bb.6 2.5 2 2b.l 3.6 2.1 2.1 3f.5 4 2.1 2.6 2 21.1 4 2 9o.1 c.1 1h.4 6 2 o " +
  "446.g 7.e 8uh.b 4.2 1xd.4 1o.6 t5 1s.3 2a f5l.1 2.3 3ml.19 3.m f5.2 a.f 3.6 v.3 45.2 1j0.1i 5.1d 9 f n.4 2.e 11t.6 2.g 3.6 2.1 2.4 2t 4h.6 ag 1q.3 " +
  "e5.3 73.1 kh.6 32.6 241.4 gx6q v.2n 3l.6n";
const TWO = "" +
  "3cw.2n 3i3.1 e.1 5b.3 4 3 ei.1 m.1 r.7 h.b 18 b.5 4 e 9.1 i.1 6.1 9 6 m 8.1 2 5 3 8 5.1 t 10 2 5.2 2 1q.2 p f nw.1 1g 5 mj.ce 3.ee 9.a7 1.1r 1.54v " +
  "1.h5b wh.s hw.8mb 6l9.e7 lt.9 n.1r 41.2o 3k.6 m4a.h f.4qf 9.yd 16.9 6w8.3 2.6 2.1 2.82 g u.2 3 f.3 9.az 6bp.2e a.m 5n2 5n 5b 3.9 24.s e.17 5.8 8.1 " +
  "f.5 4b.w d.8 2.1x 2.l d.16 5.4 d.g 4 4.1y 2 2.56 3.1q e.3 2.n j r.1 e 2f.2c 1d.1x 7 4.2 3.2 5.3 c.1 8.8 6c.b 5 7w.1a 2.9 2.54 35.c 4.9 6.1j 8.e 3.a " +
  "7.8 zs.1ekd 3.1ekd";
function table(packed: string): Uint32Array {
  const at: number[] = [];
  let last = 0;
  for (const r of packed.split(" ")) {
    const [gap = "", more = "0"] = r.split("."), from = last + parseInt(gap, 36);
    at.push(from, last = from + parseInt(more, 36));
  }
  return Uint32Array.from(at);
}
const none = table(NONE), two = table(TWO);
function within(cp: number, t: Uint32Array): boolean {
  let lo = 0, hi = t.length / 2 - 1;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    if (cp > t[2 * mid + 1]!) lo = mid + 1; else if (cp < t[2 * mid]!) hi = mid - 1; else return true;
  }
  return false;
}
/** The width of one code point: 0, 1 or 2, and -1 for a control character. */
export function wcwidth(cp: number): number {
  if (cp >= 0x20 && cp < 0x7f) return 1;
  if (cp === 0) return 0;
  return cp < 32 || cp >= 0x7f && cp < 0xa0 ? -1 : within(cp, none) ? 0 : within(cp, two) ? 2 : 1;
}

/**
 * What the terminal draws as one character: with `flags` two regional indicators, with `joined` an emoji with joiners and modifiers. null for one that draws
 * code point by code point. Asked of the terminal at the start (terminal.ts).
 */
export type Grouping = { readonly flags: boolean; readonly joined: boolean } | null;
/** For text whose terminal isn't asked: every cluster is one character. */
export const GROUPED: Grouping = { flags: true, joined: true };
export const isFlag = (cp: number): boolean => cp >= 0x1f1e6 && cp <= 0x1f1ff;
const isTone = (cp: number): boolean => cp >= 0x1f3fb && cp <= 0x1f3ff;
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

/** The width of a cluster drawn as one character. */
function clusterWidth(cluster: string): number {
  let w = -2;
  for (const c of cluster) {
    const cp = c.codePointAt(0)!;
    if (w === -2) w = wcwidth(cp);
    else if (cp === 0xfe0f) return 2;
    else if (cp === 0xfe0e) return 1;
    // Halfwidth voiced sound marks join their letter and still take a column.
    else if (cp === 0xff9e || cp === 0xff9f) w++;
  }
  return Math.max(0, w);
}
/** The width of an emoji of several code points on a terminal that draws each of them. */
function apart(cluster: string): number {
  let w = 0;
  for (const c of cluster) { const cp = c.codePointAt(0)!; w += isTone(cp) || isFlag(cp) ? 2 : Math.max(0, wcwidth(cp)); }
  return w;
}
const PLAIN = /^[\x20-\x7e]*$/;
/** Calls `each` with what is drawn together and its width; text without escape sequences. */
export function eachCell(text: string, g: Grouping, each: (cell: string, width: number) => void): void {
  if (g === null || PLAIN.test(text)) { for (const c of text) each(c, Math.max(0, wcwidth(c.codePointAt(0)!))); return; }
  for (const { segment: s } of segmenter.segment(text)) {
    const cp = s.codePointAt(0)!;
    if (s.length === (cp > 0xffff ? 2 : 1)) each(s, Math.max(0, wcwidth(cp)));
    else if (isFlag(cp) ? g.flags : g.joined) each(s, clusterWidth(s));
    else if (cp >= 0x2000) each(s, apart(s));
    else for (const c of s) each(c, Math.max(0, wcwidth(c.codePointAt(0)!)));
  }
}

const SGR = /\x1b\[[0-9;]*m/g;
export const RESET = "\x1b[0m";
export const withoutColors = (s: string): string => s.includes("\x1b") ? s.replace(SGR, "") : s;
/** The columns of one line, with or without colors. */
export function width(line: string, g: Grouping): number {
  const t = withoutColors(line);
  if (PLAIN.test(t)) return t.length;
  let n = 0;
  eachCell(t, g, (_, w) => { n += w; });
  return n;
}
/** Goes through a line with colors: `color` gets each sequence, `cell` what is drawn. */
function walk(line: string, g: Grouping, color: (sgr: string) => void, cell: (cell: string, width: number) => void): void {
  let at = 0;
  for (const m of line.matchAll(SGR)) {
    if (m.index > at) eachCell(line.slice(at, m.index), g, cell);
    color(m[0]);
    at = m.index + m[0].length;
  }
  if (at < line.length) eachCell(at === 0 ? line : line.slice(at), g, cell);
}
/** The colors in force after one more sequence. */
const after = (now: string, sgr: string): string => sgr === RESET || sgr === "\x1b[m" ? "" : now + sgr;

/** At most `columns` of a line, its colors closed. */
export function cutTo(line: string, columns: number, g: Grouping): string {
  if (width(line, g) <= columns) return line;
  let out = "", used = 0, colors = "", full = false;
  walk(line, g, s => { if (!full) { colors = after(colors, s); out += s; } }, (c, w) => {
    if ((full ||= used + w > columns)) return;
    out += c;
    used += w;
  });
  return colors === "" ? out : out + RESET;
}

/** One row of the screen: its text, with colors of its own, how wide it is, and whether the next row goes on with the same line. */
export interface Row { readonly text: string; readonly width: number; readonly wrapped: boolean }
/** Text as rows of at most `columns`; there is always one. */
export function rows(text: string, columns: number, g: Grouping): Row[] {
  const out: Row[] = [];
  let colors = "";
  for (const line of text.split("\n")) {
    if (colors === "" && columns >= 1 && PLAIN.test(line)) {
      for (let at = 0; at === 0 || at < line.length; at += columns) {
        const t = line.slice(at, at + columns);
        out.push({ text: t, width: t.length, wrapped: at + columns < line.length });
      }
      continue;
    }
    let t = colors, used = 0;
    const end = (wrapped: boolean): void => {
      out.push({ text: colors === "" ? t : t + RESET, width: used, wrapped });
      t = colors;
      used = 0;
    };
    walk(line, g, s => { colors = after(colors, s); t += s; }, (c, w) => {
      if (used + w > columns && used > 0) end(true);
      t += c;
      used += w;
    });
    end(false);
  }
  return out;
}
/** A line without its first `columns`, its colors kept. */
export const dropColumns = (line: string, columns: number, g: Grouping): string => rows(line, columns, g).slice(1).map(r => r.text).join("");
