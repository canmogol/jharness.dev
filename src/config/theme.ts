// Spec 121 (D-155): a color theme for the terminal and the browser view. The `default` theme has no colors: the terminal keeps
// its own sixteen and the browser view its own light and dark pair. Every other theme, built in or the user's, is a JSON file:
//
//   {"name": "my-theme", "kind": "dark", "base": "dracula", "colors": {"text": "#e0e0e0", ...}}
//
// Colors are #rrggbb only, so nothing a user writes reaches the browser view as CSS text. A role a theme leaves out comes from
// `base`: by default the first built-in theme of the same kind.
import { fail, hasControl } from "./check.ts";
import { isObject, isText, JsonError, type Node, type Obj, parse as parseJson, write } from "./jsonread.ts";
import { THEME_NAME } from "./uisettings.ts";

/**
 * The theme's background (which the terminal can't set; it is for the browser view and the contrast checks), reply text, quiet
 * lines (thin lines, fences, thinking, the status line), step lines and bullets, headings, code, diff additions and removals,
 * errors, the waiting questions' row, the browser view's borders and code background, and the syntax roles (spec 127, D-162).
 */
export const ROLES = [
  "background", "text", "dim", "step", "heading", "code", "added", "removed", "error", "warning", "line", "card", "keyword", "string", "number", "comment", "function",
] as const;
export type Role = typeof ROLES[number];
/** The role each syntax role takes in a user theme that leaves it out and names no `base`. A built-in theme gives all five, from its published syntax colors. */
export const SYNTAX: Partial<Record<Role, Role>> = { keyword: "step", string: "added", number: "warning", comment: "dim", function: "heading" };
/** A syntax role's least contrast on the background and the code background of a built-in theme, and WCAG AA for body text. */
export const SYNTAX_CONTRAST = 3, AA = 4.5;

export class Theme {
  /** @param colors each role's color as 0xRRGGBB, in ROLES order; empty for `default` */
  constructor(readonly name: string, readonly title: string, readonly dark: boolean, readonly builtIn: boolean, readonly colors: ReadonlyMap<Role, number>) {}
  /** False for `default`, which keeps the terminal's colors. */
  get palette(): boolean { return this.colors.size > 0; }
  /** A role's color, or -1 for `default`. */
  color(role: Role): number { return this.colors.get(role) ?? -1; }
  get kind(): string { return !this.palette ? "the terminal's own colors" : this.dark ? "dark" : "light"; }
  /** The contrast of reply text on the theme's background, or 21 for `default`. */
  get textContrast(): number { return this.palette ? contrast(this.color("text"), this.color("background")) : 21; }
  /** The colors as {"background": "#282a36", ...}, for the browser view. */
  colorsJson(): Record<string, string> { return Object.fromEntries([...this.colors].map(([role, c]) => [role, hex(c)])); }
}
export const DEFAULT = new Theme("default", "Default", true, true, new Map());

const KEYS = ["name", "title", "kind", "base", "source", "colors"];
const isRole = (s: string): s is Role => (ROLES as readonly string[]).includes(s);

/** Reads a theme file; a ConfigError names `source` and what is wrong. `bases` gives a theme its missing roles: the built-in themes by name. */
export function parse(text: string, source: string, builtIn: boolean, bases: ReadonlyMap<string, Theme>): Theme {
  let root: Node;
  try { root = parseJson(text); }
  catch (e) { if (e instanceof JsonError) fail(`${source}: ${e.message}`); throw e; }
  if (!isObject(root)) fail(source + ": a theme must be a JSON object");
  for (const k of root.keys()) if (!KEYS.includes(k)) fail(`${source}: unknown key "${k}" (known: ${KEYS.join(", ")})`);
  const missing = (key: string): never => fail(`${source}: "${key}" is missing`);
  const name = string(root, "name", source) ?? missing("name");
  if (!THEME_NAME.test(name)) fail(`${source}: name "${name}" must be lower-case letters, digits and dashes, at most 40`);
  const kind = string(root, "kind", source) ?? missing("kind"), dark = kind === "dark";
  if (!dark && kind !== "light") fail(source + ': kind must be "dark" or "light"');
  const title = string(root, "title", source) ?? name;
  if (title.length > 60 || hasControl(title)) fail(source + ": title must be one line of at most 60 characters");
  string(root, "source", source);
  const baseName = string(root, "base", source), base = baseName !== null ? bases.get(baseName) : [...bases.values()].find(t => t.palette && t.dark === dark);
  if (baseName !== null && !base?.palette) fail(`${source}: base "${baseName}" is not a built-in theme (${[...bases.keys()].join(", ")})`);
  const c = root.get("colors"), given = new Map<Role, number>(), colors = new Map<Role, number>();
  if (!isObject(c)) fail(`${source}: "colors" must be an object of roles (${ROLES.join(", ")})`);
  for (const [role, v] of c) {
    if (!isRole(role)) fail(`${source}: unknown role "${role}" (roles: ${ROLES.join(", ")})`);
    if (!isText(v) || !/^#[0-9a-fA-F]{6}$/.test(v)) fail(`${source}: colors.${role} must be a color as "#rrggbb", not ${cut(write(v))}`);
    given.set(role, parseInt(v.slice(1), 16));
  }
  for (const role of ROLES) {
    // Spec 127: without a base it names, a user theme's missing syntax role takes one of its own roles, not the syntax colors
    // of a built-in theme it may look nothing like. A built-in theme gives all five.
    const own = baseName === null ? SYNTAX[role] : undefined, other = own === undefined ? base?.colors.get(role) : builtIn ? undefined : colors.get(own);
    colors.set(role, given.get(role) ?? other ?? fail(`${source}: colors.${role} is missing`));
  }
  return new Theme(name, title, dark, builtIn, colors);
}
function string(root: Obj, key: string, source: string): string | null {
  const v = root.get(key);
  return v === undefined ? null : isText(v) && v.length <= 300 ? v : fail(`${source}: "${key}" must be a string`);
}
const cut = (s: string): string => s.length > 40 ? s.slice(0, 40) + "…" : s;

/** WCAG 2 contrast ratio of two colors, 1 to 21. */
export function contrast(a: number, b: number): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
const luminance = (rgb: number): number => 0.2126 * channel(rgb >> 16 & 0xff) + 0.7152 * channel(rgb >> 8 & 0xff) + 0.0722 * channel(rgb & 0xff);
function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
export const hex = (rgb: number): string => "#" + rgb.toString(16).padStart(6, "0");
