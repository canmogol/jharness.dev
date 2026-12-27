// The choices that Tab shows: in columns under the line, sorted down each column, with their descriptions.
import { escape } from "./terminalsafe.ts";
import { cutTo, width, type Grouping } from "./width.ts";
import type { Candidate } from "./words.ts";

const GAP = 3, STARTS = "\x1b[36m", DESCRIPTION = "\x1b[90m", CHOSEN = "\x1b[7m", RESET = "\x1b[0m";

/** The choices as lines, how many of them lie in a column and on a line, and the line of the chosen one. */
export interface Lines { readonly lines: readonly string[]; readonly perColumn: number; readonly columns: number; readonly chosenLine: number }
export function menuRows(all: readonly Candidate[], chosen: Candidate | null, word: string, columns: number, g: Grouping): Lines {
  // Names of files and descriptions come from the project.
  const cells = all.map(c => ({ c, name: escape(c.value), about: c.description ? escape(c.description) : null }));
  const each = cells.map(({ name, about }) => width(name, g) + (about === null ? 0 : width(about, g) + 3)),
    wide = Math.max(1, Math.min(columns, Math.max(0, ...each)));
  let across = Math.max(1, Math.floor(columns / wide));
  while (across > 1 && across * wide + (across - 1) * GAP >= columns) across--;
  const perColumn = Math.max(1, Math.ceil(cells.length / across)), used = Math.max(1, Math.ceil(cells.length / perColumn)), lines: string[] = [];
  let chosenLine = -1;
  for (let i = 0; i < Math.min(perColumn, cells.length); i++) {
    let line = "";
    for (let j = 0; j < used; j++) {
      const cell = cells[j * perColumn + i];
      if (!cell) continue;
      const { c, name } = cell, more = cells[(j + 1) * perColumn + i] !== undefined && j < used - 1, w = width(name, g),
        starts = name.startsWith(word) ? word.length : 0;
      let about = cell.about;
      if (about !== null) { const room = wide - w - 3; about = `(${width(about, g) > room ? cutTo(about, Math.max(0, room - 1), g) + "…" : about})`; }
      const space = " ".repeat(Math.max(0, wide - w - (about === null ? 0 : width(about, g))));
      if (c === chosen) { chosenLine = i; line += CHOSEN + name + space + (about ?? "") + RESET; }
      else line += (starts > 0 ? STARTS + name.slice(0, starts) + RESET : "") + name.slice(starts) + (about !== null || more ? space : "") +
        (about === null ? "" : DESCRIPTION + about + RESET);
      if (more) line += " ".repeat(GAP);
    }
    lines.push(line);
  }
  return { lines, perColumn, columns: used, chosenLine };
}

/** Which choice is taken now, and which of the lines show when they don't fit. */
export class Menu {
  #at = 0;
  #top = 0;
  #perColumn = 1;
  constructor(private readonly all: readonly Candidate[], private readonly word: string) {}
  get chosen(): Candidate { return this.all[this.#at]!; }
  next(step: 1 | -1): void { this.#at = (this.#at + step + this.all.length) % this.all.length; }
  /** Along the column, around its end. */
  #along(step: 1 | -1): void {
    const row = this.#at % this.#perColumn, start = this.#at - row, length = Math.min(this.#perColumn, this.all.length - start);
    this.#at = start + (row + step + length) % length;
  }
  /** To the same place in another column, around the last one. */
  #across(step: 1 | -1): void {
    const n = this.#perColumn, size = this.all.length, to = this.#at + step * n;
    if (to >= size) this.#at = to % n;
    else if (to < 0) {
      const last = size - size % n + this.#at % n;
      this.#at = last >= size ? last - n : last;
    } else this.#at = to;
  }
  up(): void { this.#along(-1); }
  down(): void { this.#along(1); }
  left(): void { this.#across(-1); }
  right(): void { this.#across(1); }
  /** The lines for a window with this much room; when there are more, those around the chosen one, and which they are. */
  lines(columns: number, room: number, g: Grouping): string[] {
    const m = menuRows(this.all, this.chosen, this.word, columns, g);
    this.#perColumn = m.perColumn;
    if (m.lines.length <= room) return [...m.lines];
    const shown = Math.max(1, room - 1);
    if (m.chosenLine < this.#top) this.#top = m.chosenLine;
    else if (m.chosenLine >= this.#top + shown) this.#top = m.chosenLine - shown + 1;
    return [...m.lines.slice(this.#top, this.#top + shown), `${STARTS}rows ${this.#top + 1} to ${this.#top + shown} of ${m.lines.length}${RESET}`];
  }
}
