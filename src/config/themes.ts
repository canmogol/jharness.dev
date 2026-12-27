// Spec 121 (D-155): the built-in themes, which the program embeds, and the user's, from ~/.jharness/themes/NAME.json. A project
// can't add themes. A broken user theme is reported, never fatal.
import { readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import * as F from "../events/files.ts";
import { ConfigError, fail } from "./check.ts";
import { readText, reason, TooLong } from "../events/readtext.ts";
import * as T from "./theme.ts";
import { THEME_NAME, THEMES } from "./uisettings.ts";
import ayuLight from "../../assets/themes/ayu-light.json" with { type: "text" };
import catppuccinLatte from "../../assets/themes/catppuccin-latte.json" with { type: "text" };
import catppuccinMocha from "../../assets/themes/catppuccin-mocha.json" with { type: "text" };
import darculaDarker from "../../assets/themes/darcula-darker.json" with { type: "text" };
import dracula from "../../assets/themes/dracula.json" with { type: "text" };
import firefoxLight from "../../assets/themes/firefox-light.json" with { type: "text" };
import githubLight from "../../assets/themes/github-light.json" with { type: "text" };
import gruvboxMaterialLight from "../../assets/themes/gruvbox-material-light.json" with { type: "text" };
import nightOwl from "../../assets/themes/night-owl.json" with { type: "text" };
import poimandres from "../../assets/themes/poimandres.json" with { type: "text" };
import powershellIse from "../../assets/themes/powershell-ise.json" with { type: "text" };
import slackDarkMode from "../../assets/themes/slack-dark-mode.json" with { type: "text" };
import solarizedDark from "../../assets/themes/solarized-dark.json" with { type: "text" };
import solarizedLight from "../../assets/themes/solarized-light.json" with { type: "text" };
import synthwave84 from "../../assets/themes/synthwave-84.json" with { type: "text" };
import vueHighContrast from "../../assets/themes/vue-high-contrast.json" with { type: "text" };

/** At most this many user theme files are read, each at most this many bytes. */
export const MAX_FILES = 100, MAX_BYTES = 64 * 1024;

// The compiler takes a .json import for its parsed value; with type "text" it is the file's text.
const FILES = {
  "ayu-light": ayuLight, "catppuccin-latte": catppuccinLatte, "catppuccin-mocha": catppuccinMocha, "darcula-darker": darculaDarker, "dracula": dracula,
  "firefox-light": firefoxLight, "github-light": githubLight, "gruvbox-material-light": gruvboxMaterialLight, "night-owl": nightOwl, "poimandres": poimandres,
  "powershell-ise": powershellIse, "slack-dark-mode": slackDarkMode, "solarized-dark": solarizedDark, "solarized-light": solarizedLight, "synthwave-84": synthwave84,
  "vue-high-contrast": vueHighContrast,
} as unknown as Record<Exclude<typeof THEMES[number], "default">, string>;

let themes: ReadonlyMap<string, T.Theme> | null = null;
/** The built-in themes, `default` first, in THEMES order. */
export const builtIn = (): ReadonlyMap<string, T.Theme> =>
  themes ??= new Map(THEMES.map(n => [n, n === "default" ? T.DEFAULT : T.parse(FILES[n], n + ".json", true, new Map())]));

export const dir = (home: string): string => join(home, ".jharness", "themes");

/** Every theme, built-in ones first, then the user's by name; and each user file that can't be read, with why. */
export function list(home: string): { themes: T.Theme[]; problems: Map<string, string> } {
  const out = [...builtIn().values()], problems = new Map<string, string>(), d = dir(home);
  let files: string[];
  try { files = readdirSync(d).filter(n => n.endsWith(".json")).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))); }
  catch (e) {
    if (!F.isNotFound(e)) problems.set(d, "cannot read the folder: " + (F.isDirectory(d) ? reason(e, d) : d));
    return { themes: out, problems };
  }
  for (const [i, n] of files.entries()) {
    const f = join(d, n);
    if (i >= MAX_FILES) { problems.set(f, `skipped: more than ${MAX_FILES} theme files`); continue; }
    try { out.push(readUser(f)); }
    catch (e) { problems.set(f, problem(e)); }
  }
  return { themes: out, problems };
}

/** The theme for ui.theme: a built-in one, or the user's file; `default`, and why, when it is missing or broken. */
export function resolve(home: string, name: string): { theme: T.Theme; problem: string | null } {
  const t = builtIn().get(name);
  if (t) return { theme: t, problem: null };
  if (!THEME_NAME.test(name)) return { theme: T.DEFAULT, problem: "no theme " + name };
  try { return { theme: readUser(join(dir(home), name + ".json")), problem: null }; }
  catch (e) { return { theme: T.DEFAULT, problem: problem(e) }; }
}
function problem(e: unknown): string {
  if (e instanceof ConfigError) return e.message;
  throw e;
}

function readUser(f: string): T.Theme {
  const stem = basename(f).replace(/\.json$/, "");
  let text: string;
  try { text = readText(f, { limit: MAX_BYTES }); }
  catch (e) {
    if (e instanceof TooLong) fail(`${f}: larger than ${MAX_BYTES} bytes`);
    // Where a folder on the way is a plain file, there is no theme either.
    if (F.isNotFound(e) || (e as NodeJS.ErrnoException).code === "ENOTDIR") fail(`no theme ${stem} (built in: ${THEMES.join(", ")}; yours go in ${dirname(f)})`);
    fail(`cannot read ${f}: ${reason(e, f)}`);
  }
  const t = T.parse(text, f, false, builtIn());
  if (t.name !== stem) fail(`${f}: name "${t.name}" must match the file name (${stem})`);
  if (builtIn().has(t.name)) fail(`${f}: ${t.name} is a built-in theme's name`);
  return t;
}
