// The terminal's dictation key, ui.dictationKey (spec 147, D-182). Only Ctrl with a letter, which every terminal sends as one byte: macOS gives the function
// keys to its media keys, and terminals take some for themselves. A key is refused when the terminal or a multiplexer uses it, when longer keys of the prompt
// start with it, or when it is one of JHarness's own; the last two are read from the key map, so a key that is bound later is refused too. Any other takes the
// place of what the prompt does with it, such as Ctrl+R's search.
import { cut } from "../agent/javatext.ts";
import { strip } from "../events/paths.ts";
import { ctrl, type KeyMap } from "./keys.ts";
import type { DictationKey } from "./seams.ts";

export const DEFAULT = "Ctrl+G", WIDGET = "jharness-dictate";
const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"], FORM = /^(?:ctrl[ \t\n\x0b\f\r]*[+-][ \t\n\x0b\f\r]*|c-|\^)([a-z])$/i;
/** What the terminal, its line discipline or a multiplexer does with a key. */
const TERMINAL: Readonly<Record<string, string>> = { A: "screen's prefix key", B: "tmux's prefix key", C: "the interrupt key",
  D: "end of input (it quits on an empty prompt)",
  H: "Backspace in many terminals", I: "Tab", J: "a new line", M: "Enter", Q: "flow control (XON)", S: "flow control (XOFF)", Z: "the suspend key" };

/** The letters that can't be chosen, and why. */
export const taken = (keys: KeyMap): Map<string, string> => new Map(LETTERS.flatMap(c => {
  const k = ctrl(c), w = keys.bound(k) ?? "", why = TERMINAL[c] ?? (keys.goesOn(k) ? `the start of longer keys in the prompt (such as Ctrl+${c} Ctrl+U)`
    : w.startsWith("jharness-") && w !== WIDGET ? `JHarness's ${w.slice("jharness-".length)} key` : null);
  return why === null ? [] : [[c, why] as const];
}));
export const allowed = (no: ReadonlyMap<string, string>): string[] => LETTERS.filter(c => !no.has(c)).map(c => "Ctrl+" + c);
/** The key for a setting such as Ctrl+T, ctrl-t, C-t or ^T; Ctrl+G and a warning for what can't be one. */
export function choose(setting: string, no: ReadonlyMap<string, string>): DictationKey {
  const v = strip(setting), c = FORM.exec(v)?.[1]!.toUpperCase(), reason = c === undefined ? null : no.get(c);
  if (c !== undefined && reason === undefined) return { name: "Ctrl+" + c, sequence: ctrl(c), warning: null };
  const why = c === undefined ? "it isn't a Ctrl+letter key; function keys and others aren't offered, since terminals don't send them alike"
    : `Ctrl+${c} is ${reason}`;
  return { name: DEFAULT, sequence: ctrl("G"),
    warning: `ui.dictationKey "${cut(v, 40)}" can't be used: ${why}. Allowed: ${allowed(no).join(", ")}. Using ${DEFAULT}.` };
}
export const dictationKey = (setting: string, keys: KeyMap): DictationKey => choose(setting, taken(keys));
