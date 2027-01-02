// How the question before a change of the user's setup shows it (specs 268 and 270): plugins, agents, commands, skills and functions. What is saved is used later,
// perhaps often, after one yes. So the question leaves nothing out, pushes nothing out of sight, and writes out what nobody can see.
import { createHash } from "node:crypto";
import { write, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { EVERY_LINE, folded, kinds, rowsIn, unified, type LineKind } from "../host/diffs.ts";
import { CHANGED, folder, isFile, type Kind, type Places, type Scope, type Was } from "./extensionfiles.ts";
import { grouped } from "./javatext.ts";

/**
 * The most rows of a question at 40 columns, half a window. tmux keeps 2,000 lines unless it is told otherwise: what is above them is gone before anyone has read
 * it. Of 149 skills, commands and agents that people use the longest that isn't too large has 1,188.
 */
export const MAX_ROWS = 1500;
const COLUMNS = 40;
export const rows = (...texts: readonly string[]): number => texts.reduce((n, t) => n + (t === "" ? 0 : rowsIn(t, COLUMNS)), 0);

/**
 * Written out as \u{…}: controls, all that shows as nothing or reorders what shows, such as a zero-width space or a filler that can be a name in code, and what
 * looks like a space or like nothing and is none: other spaces, the blank of Braille, characters that no font has. Not the two that emojis are made with, where
 * they stand in one: the one sign behind a letter that is one, and the joiner between two.
 */
export const visible = (s: string): string =>
  s.replace(/(?![ \n\t])[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\ufffc\u{1d159}]/gu,
    (c, at: number) => inEmoji(s, c, at) ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`);
const inEmoji = (s: string, c: string, at: number): boolean => {
  const before = s.slice(Math.max(0, at - 3), at), after = s.slice(at + 1, at + 3);
  return c === "\ufe0f" ? /\p{Extended_Pictographic}$/u.test(before) || /[0-9#*]$/.test(before) && after.startsWith("\u20e3")
    : c === "\u200d" && /[\p{Extended_Pictographic}\p{Emoji_Modifier}]\ufe0f?$/u.test(before) && /^\p{Extended_Pictographic}/u.test(after);
};

/** Line ends of JavaScript that don't look like one, so that a comment goes on as code; and NUL, which no source has. */
const MISLEADING = /\r(?!\n)|[\u2028\u2029\0]/;
/** Refuses code whose lines aren't what they look like. */
export function checkCode(file: string, code: string): void {
  const bad = MISLEADING.exec(code);
  if (bad) throw new Error(`${file} has the character ${visible(bad[0])} in line ${code.slice(0, bad.index).split("\n").length}, which the user couldn't see for what it is; `
    + "write it as an escape in a string, or leave it out");
}
/** How much a change is: "+12 and -3 lines". */
export function size(diff: string): string {
  const all = kinds(diff.split("\n")), count = (k: LineKind): string => grouped(all.filter(x => x === k).length);
  return `+${count("added")} and -${count("removed")} lines`;
}

/** What a question shows of a change, and what of it an agent or a plugin may read. */
export interface Asked {
  readonly summary: string;
  readonly diff: string;
  /** What JHarness itself says of it, or "". */
  readonly note: string;
  /** What stands for the summary where that tells what is in a file of the user's own, which the agent can't read. */
  readonly told: string | null;
  /** Why it can't be asked about, where only the one who decides knows whether it is to be asked (`ask`, `unasked`); else null. */
  readonly tooLong: string | null;
  /** Of all that the question shows and of each file, before and after. */
  readonly fingerprint: string;
}
/** The question's detail. */
export const detailOf = ({ path, name, scope, diff, note, told, tooLong, fingerprint }: Asked & { readonly path: string; readonly name: string; readonly scope: Scope }): Fields =>
  ({ path, name, scope, diff, ...note !== "" && { note }, ...told !== null && { told }, ...tooLong !== null && { tooLong }, fingerprint });
export const fingerprint = (...all: readonly unknown[]): string => createHash("sha256").update(write(all)).digest("hex");

/** One file of a change, by its path as the user sees it; `after` is null for one that goes. */
export interface FileChange { readonly path: string; readonly before: Was; readonly after: string | null }
/** How many lines go in these lines of a diff, folded ones too. */
const going = (lines: readonly string[]): number => kinds(lines).reduce((n, k, i) => n + (k !== "removed" ? 0 : Number(/^\[… ([\d,]+) /.exec(lines[i]!)?.[1]?.replaceAll(",", "") ?? 1)), 0);
/**
 * The first rows of a folded diff of what goes, and how much more goes. Those last rows can't be imitated, as each line of a file begins with its sign. A line
 * that has more rows than there is room for shows as far as they go, so that a long one doesn't hide itself.
 */
function top(diff: string): string {
  const all = diff.split("\n"), out: string[] = [];
  // One row is for the lines that don't show, and one for the rest of a line.
  let room = MAX_ROWS - 1, at = 0;
  for (; at < all.length; at++) {
    const line = visible(all[at]!), n = rows(line);
    if (n > room) break;
    out.push(line);
    room -= n;
  }
  if (kinds(all)[at] === "removed" && room > 1) {
    const line = Array.from(all[at]!);
    let fits = 0;
    for (let over = line.length; over - fits > 1;) { const half = (fits + over) >> 1; if (rows(visible(line.slice(0, half).join(""))) < room) fits = half; else over = half; }
    if (fits > 1) { out.push(visible(line.slice(0, fits).join("")), `[… ${more(line.length - fits, "character")} …]`); at++; }
  }
  const lines = going(all) - going(all.slice(0, at));
  return `${out.join("\n")}\n${lines > 0 ? `[… ${more(lines, "line")} …]\n` : ""}`;
}
const more = (n: number, what: string): string => `${grouped(n)} more ${what}${n === 1 ? " goes" : "s go"}`;
/** How many lines a file has, in words. */
function count(text: string): string {
  const n = text.split("\n").length - (text.endsWith("\n") || text === "" ? 1 : 0);
  return `${grouped(n)} line${n === 1 ? "" : "s"}`;
}
/**
 * The question about a change of these files. When the old and the new text together are too long, the new one alone shows; when that is too long by itself the
 * change is refused, so that what is there now decides nothing that the agent could read. What only goes is never refused: its first rows show.
 *
 * @param what what is done to what, such as "replace the skill notes (…)"
 * @param then what follows from it, which ends the summary
 * @param unasked whether it may be made without a question. Then its length is no reason to refuse it before there is one
 */
export async function ask(files: readonly FileChange[], what: string, then: string, scope: Scope, unasked = false): Promise<Asked> {
  const diff = async (all: readonly FileChange[], fresh: boolean): Promise<string> => {
    let out = "";
    for (const { path, before, after } of all) if ((!fresh && before.text !== null) || after !== null) out += await unified(path, fresh ? null : before.text, after, undefined, EVERY_LINE);
    return out;
  };
  const whole = await diff(files, false), notes = files.flatMap(({ path, before }) => before.why === null ? [] : [`What ${path} has now can't be shown: ${before.why}.`]);
  const gone = (): string[] => files.flatMap(({ path, before: { text }, after }) => after === null && text !== null ? [`${path} goes as a whole, ${count(text)}.`] : []);
  let shown = visible(folded(whole)), tooLong: string | null = null;
  if (rows(shown) > MAX_ROWS) {
    const kept = files.filter(f => f.after !== null);
    if (kept.length === 0) {
      shown = top(folded(whole));
      // The rows may end before a file that goes too. One alone is in the last line, with its lines.
      if (files.length > 1) notes.push(...gone());
    } else {
      const fresh = visible(folded(await diff(kept, true))), n = rows(fresh);
      if (n > MAX_ROWS) {
        tooLong = `the text is too long to show the user whole (${grouped(n)} rows at ${COLUMNS} columns; the limit is ${grouped(MAX_ROWS)}); make it shorter`;
        if (!unasked) throw new Error(tooLong);
      }
      shown = fresh;
      notes.push("The new text shows whole. The lines that go aren't shown, as both together are too long.", ...gone());
    }
  }
  const summary = `${what}${scope === "user" ? " for every project" : ""}, ${size(whole)}${then}`, note = notes.join(" ");
  return { summary, diff: shown, note, told: scope === "user" ? what : null, tooLong, fingerprint: fingerprint(summary, note, shown, files) };
}
/** Refuses a change when a file isn't as it was when the question was made; right before the write, with no wait between them. */
export function unchanged(now: (file: string) => Was, before: ReadonlyMap<string, Was>): void {
  for (const [file, was] of before) { const is = now(file); if (is.text !== was.text || is.why !== was.why) throw new Error(CHANGED); }
}
/** Said of a project's definition that from then on counts in place of one of the user's own. */
export const HIDES = ", in place of your own of that name";
/** Whether the user has one of these files of a kind, and no deny list names it: the project's would take its place. */
export async function hidesUsers({ home }: Places, kind: Kind, files: readonly (readonly [file: string, denied: (file: string) => Promise<string | null>])[]): Promise<boolean> {
  for (const [file, denied] of files) if (isFile(P.resolve(folder(home, kind), file)) && await denied(file) === null) return true;
  return false;
}
