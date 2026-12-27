// The colors of what the built-in slash commands print (spec 195): titles and labels as headings; names, values and a /help row's command or key as code; notes
// dim; something done as a step; something not done, a usage line and a nearly full context as a warning; a failure as an error.
import { grouped } from "../agent/javatext.ts";
import { threshold, thresholdReason, windowThreshold, type ContextUsage } from "../agent/agentloop.ts";
import type { Line } from "../events/pieces.ts";
import { message, type Restore } from "../host/checkpoints.ts";
import type { Styler } from "./styler.ts";
import { escape } from "./terminalsafe.ts";
import { helpRow } from "./wrap.ts";

/** One line, each piece in its role and made safe by itself, so that it stays one line whatever is in it. */
export const pieces = (s: Styler, line: Line): string => line.map(p => {
  if (typeof p === "string") return escape(p);
  const [role, text] = p;
  return s[role === "warning" ? "warn" : role](escape(text));
}).join("");
/** One line of /help: a title, a row, or the rest of one, which is further in and stays as it is. */
export function helpLine(s: Styler, line: string): string {
  if (line === "") return line;
  if (!line.startsWith(" ")) return s.heading(line);
  if (line.startsWith("   ")) return s.plain(line);
  // A row's description comes after two spaces; without them, such as in `/network reload re-read …`, after the first word.
  const end = helpRow(line)?.name ?? /^ {2}\S+(?= )/.exec(line)?.[0].length;
  if (end !== undefined) return "  " + s.code(line.slice(2, end)) + s.plain(line.slice(end));
  return line.length > 2 ? "  " + s.code(line.slice(2)) : line;
}
export const help = (s: Styler, text: string): string => text.split("\n").map(l => helpLine(s, l)).join("\n");
/** `Label: value (note)`. */
export const field = (s: Styler, label: string, value: string, note = ""): string => s.heading(label) + " " + s.code(value) + s.dim(note);
/** A line such as `Instructions: AGENTS.md`. */
export function labeled(s: Styler, line: string): string {
  const at = line.indexOf(": ") + 1;
  return at === 0 ? s.plain(line) : s.heading(line.slice(0, at)) + s.plain(line.slice(at));
}
/** Where automatic compaction starts, and why there (spec 204). */
export const compactsAt = (c: ContextUsage): string => `compacts at about ${grouped(threshold(c))} ` + (thresholdReason(c) === "priceTier" ?
  `(below the ${grouped(c.priceTier)}-token price tier)` : `(${Math.round(c.compactAt * 100)}% of the window)`);
/** From where automatic compaction would start for the window, whether it is on or not; that of a price tier isn't the window filling up. */
export const nearlyFull = (c: ContextUsage): boolean => c.tokens >= windowThreshold(c);
export function context(s: Styler, c: ContextUsage): string {
  const count = `${c.estimated ? "about " : ""}${grouped(c.tokens)} of ${grouped(c.window)} tokens (${Math.round(100 * c.tokens / c.window)}%)`;
  return s.heading("Context:") + " " + (nearlyFull(c) ? s.warn(count) : s.plain(count)) +
    s.dim(c.autoCompact ? " · " + compactsAt(c) : " · automatic compaction is off");
}
/** A row of /model: the current profile's name as a heading. */
export function profile(s: Styler, line: string, current: boolean): string {
  const mark = line.slice(0, 2), gap = line.indexOf("  ", 2), name = line.slice(2, gap < 0 ? undefined : gap), rest = gap < 0 ? "" : line.slice(gap),
    at = rest.slice(2).search(/ {2}(?:prompt cache |bodies logged)/), end = at < 0 ? rest.length : at + 2;
  return (current ? s.heading(mark + name) : mark + s.code(name)) + s.plain(rest.slice(0, end)) + s.dim(rest.slice(end));
}
/** What /undo or /rewind says: as a step when all of it was done, a warning when only a part or nothing was. */
export function restore(s: Styler, r: Restore): string {
  if (r.turns.length === 0) return s.dim(message(r));
  return r.done && [r.again, r.blocked, r.notRestorable, r.gitOps].every(l => l.length === 0) ? s.step(message(r)) : s.warn(message(r));
}
export const compacted = (s: Styler, said: string): string => said.startsWith("Compacted") ? s.step(said) : said.startsWith("Nothing") ? s.dim(said) :
  s.error(said);
