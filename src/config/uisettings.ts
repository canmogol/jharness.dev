// The ui section.
import { fail, flag, section } from "./check.ts";
import { isText, isWhole, type Node, write } from "./jsonread.ts";

/** Spec 176: the host's levels, fewest events first. */
export const EVENT_LEVELS = ["none", "steps", "details", "all"] as const;
export const THINKING = ["hide", "show"] as const;
/** Spec 260: a changed file's whole diff, one line for it, or nothing. */
export const DIFFS = ["show", "short", "hide"] as const;
/** The status line's built-in items, in their default order (spec 042). */
export const STATUS_ITEMS = ["model", "context", "agent", "mode", "agents", "cache", "cost", "turn", "workspace"] as const;
/** Spec 121 and 198: the built-in themes, the default first, then the dark ones, then the light ones. */
export const THEMES = [
  "default", "dracula", "night-owl", "catppuccin-mocha", "synthwave-84", "vue-high-contrast", "slack-dark-mode", "solarized-dark", "darcula-darker", "poimandres",
  "catppuccin-latte", "ayu-light", "solarized-light", "powershell-ise", "github-light", "gruvbox-material-light", "firefox-light",
] as const;
/** A theme's name: lower-case letters, digits and dashes, as a file name too. */
export const THEME_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const MAX_PLUGIN_ROWS = 3;

export type StatusItem = typeof STATUS_ITEMS[number];
export interface UiSettings {
  /** What the terminal shows of the event stream. */
  readonly events: typeof EVENT_LEVELS[number];
  /** Whether it shows the model's thinking text. */
  readonly thinking: typeof THINKING[number];
  /** How much of a file's change it shows. */
  readonly diffs: typeof DIFFS[number];
  /** The status line's items in order; empty for no status line. */
  readonly statusLine: readonly StatusItem[];
  /** Whether the animated line that says what the agent waits for shows above the status line (spec 110). */
  readonly waitingLine: boolean;
  /** One of THEMES, or the name of a file in ~/.jharness/themes; a missing or broken one falls back to "default" when the session starts. */
  readonly theme: string;
  /** The most rows plugins show under the input (spec 128). */
  readonly pluginRows: number;
  /** The dictation key (spec 147): any text here, since the terminal UI checks it against its key map. */
  readonly dictationKey: string;
}
export const DEFAULTS: UiSettings = {
  events: "steps", thinking: "hide", diffs: "show", statusLine: STATUS_ITEMS, waitingLine: true, theme: "default", pluginRows: MAX_PLUGIN_ROWS,
  dictationKey: "Ctrl+G",
};
const oneOf = <T extends string>(all: readonly T[], v: Node, where: string): T => all.find(x => x === v) ?? fail(`${where}=${write(v)}: expected one of ${all.join(", ")}`);

export function parse(n: Node | undefined, source: string): UiSettings {
  const ui = { ...DEFAULTS };
  for (const [key, v] of section(n, source, "ui") ?? []) {
    const where = `${source}: ui.${key}`;
    switch (key) {
      case "events": ui.events = oneOf(EVENT_LEVELS, v, where); break;
      case "thinking": ui.thinking = oneOf(THINKING, v, where); break;
      case "diffs": ui.diffs = oneOf(DIFFS, v, where); break;
      case "statusLine": ui.statusLine = statusLine(v, where); break;
      case "waitingLine": ui.waitingLine = flag(v, `${where}=${write(v)}: expected true or false`); break;
      case "theme":
        ui.theme = isText(v) && THEME_NAME.test(v) ? v : fail(`${where}=${write(v)}: expected a theme's name (${THEMES.join(", ")}, or a file's in ~/.jharness/themes/)`);
        break;
      case "pluginRows": {
        const rows = isWhole(v) ? Number(BigInt.asIntN(64, v)) : -1;
        if (rows < 0 || rows > MAX_PLUGIN_ROWS) fail(`${where}=${write(v)}: expected a whole number from 0 to ${MAX_PLUGIN_ROWS}`);
        ui.pluginRows = rows;
        break;
      }
      case "dictationKey": ui.dictationKey = isText(v) && v.length <= 64 ? v : fail(`${where}=${write(v)}: expected a key's name, such as "Ctrl+G"`); break;
      default: fail(where + " is not a known setting (known: events, thinking, diffs, statusLine, waitingLine, theme, pluginRows, dictationKey)");
    }
  }
  return ui;
}
function statusLine(v: Node, where: string): readonly StatusItem[] {
  if (typeof v === "boolean") return v ? STATUS_ITEMS : [];
  const expected = `${where}: expected true, false or a list of items (${STATUS_ITEMS.join(", ")})`, items: StatusItem[] = [];
  if (!Array.isArray(v)) fail(expected);
  for (const x of v) {
    const item = STATUS_ITEMS.find(s => s === x) ?? fail(`${expected}; got ${write(x)}`);
    if (items.includes(item)) fail(`${where} lists ${item} twice`);
    items.push(item);
  }
  return items;
}
