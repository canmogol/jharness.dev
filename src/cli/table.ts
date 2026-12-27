// Tables for the terminal: plain ones (spec 045) and Markdown ones that fill the window (specs 081 and 088). Values are made safe first, so that widths count
// what is printed.
import { strip } from "../events/paths.ts";
import { oneLine } from "../agent/javatext.ts";
import { escape } from "./terminalsafe.ts";
import { RESET } from "./width.ts";

/** A header and rows; each column as wide as its longest value, two spaces between them. */
export function textTable(...rows: readonly (readonly string[])[]): string[] {
  const cells = rows.map(r => r.map(escape)), length = (s: string): number => [...s].length,
    wide = (cells[0] ?? []).map((_, i) => Math.max(...cells.map(r => length(r[i]!))));
  return cells.map(r => r.map((c, i) => i < r.length - 1 ? c + " ".repeat(wide[i]! - length(c) + 2) : c).join("").trimEnd());
}

/** Colors a cell's text, which is safe to print; its words must stay. */
export type Paint = (text: string, column: number, row: number) => string | null;

/** The least a table's second column, a description, is cut to, and the others. */
const MIN_DESCRIPTION = 20, MIN_OTHER = 12;
/**
 * A Markdown table one column narrower than the window: the description is cut, or widened, so that the table fits it; the others are cut only when that isn't
 * enough. The first column is in the color `first`, unless it is null; `paint` gives another cell its colors, once it is cut and padded, or null.
 */
export function table(headers: readonly string[], rows: readonly (readonly string[])[], width: number, first: string | null,
  paint: Paint = () => null): string[] {
  const cell = (s: string | undefined): string => escape(oneLine(strip(s ?? ""))).replaceAll("|", "\\|"),
    cells = [headers.map(cell), ...rows.map(r => headers.map((_, i) => cell(r[i])))];
  const w = headers.map((_, i) => Math.max(3, ...cells.map(r => r[i]!.length))), room = Math.max(40, width) - 1;
  // "| a | b | c |": each column takes its width and three more, and the line ends with one "|".
  let over = w.reduce((sum, x) => sum + x + 3, 1) - room;
  const cut = (i: number, least: number): void => { const n = Math.min(over, w[i]! - least); if (n > 0) { w[i]! -= n; over -= n; } };
  if (w.length > 1) cut(1, MIN_DESCRIPTION);
  for (let i = w.length - 1; i >= 0; i--) if (i !== 1) cut(i, MIN_OTHER);
  if (over < 0 && w.length > 1) w[1]! -= over;
  const line = (r: readonly string[], row: number): string => "|" + r.map((c, i) => {
    const t = (c.length <= w[i]! ? c : c.slice(0, Math.max(0, w[i]! - 1)) + "…").padEnd(w[i]!);
    return ` ${row < 0 ? t : i === 0 && first !== null ? first + t + RESET : paint(t, i, row) ?? t} |`;
  }).join("");
  return [line(cells[0]!, -1), "|" + w.map(x => ` ${"-".repeat(x)} |`).join(""), ...cells.slice(1).map(line)];
}
