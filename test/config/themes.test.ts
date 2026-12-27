import { beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import * as F from "../../src/events/files.ts";
import * as S from "../../src/config/settings.ts";
import * as T from "../../src/config/theme.ts";
import * as Themes from "../../src/config/themes.ts";
import { THEMES } from "../../src/config/uisettings.ts";
import { chmod, dir, exists, file, link, mode, temp } from "../support/help.ts";
import { allBad, parse, refusal } from "./help.ts";

let home: string;
beforeEach(() => { home = temp(); });
const write = (name: string, v: unknown): string => file(join(Themes.dir(home), name + ".json"), typeof v === "string" ? v : JSON.stringify(v));
const built = (n: string): T.Theme => Themes.builtIn().get(n)!, colored = (): T.Theme[] => [...Themes.builtIn().values()].filter(t => t.palette), resolved = (n: string): T.Theme => Themes.resolve(home, n).theme;
const source = (n: string): string => JSON.parse(readFileSync(join(import.meta.dir, `../../assets/themes/${n}.json`), "utf8")).source;
const on = (t: T.Theme, role: T.Role, under: T.Role): number => T.contrast(t.color(role), t.color(under));

describe("ThemesTest", () => {
  test("builtInThemes", () => {
    expect([...Themes.builtIn().keys()]).toEqual([...THEMES]);
    expect(built("default").palette).toBe(false);
    expect(colored().map(t => t.dark)).toEqual([...Array(9).fill(true), ...Array(7).fill(false)]);
    for (const t of colored()) expect([t.builtIn, [...t.colors.keys()]]).toEqual([true, [...T.ROLES]]);
    // Solarized Light's text is base01, darkened to 4.5:1 on its card.
    expect([built("dracula").color("background"), built("solarized-light").color("text")]).toEqual([0x282a36, 0x576c73]);
  });
  test("contrastOfEveryBuiltInTheme", () => {
    for (const t of colored()) {
      expect(t.textContrast, t.name).toBeGreaterThanOrEqual(T.AA);
      for (const role of ["dim", "step", "heading", "code", "added", "removed", "error", "warning"] as const) expect(on(t, role, "background"), `${t.name} ${role}`).toBeGreaterThanOrEqual(2);
    }
    expect(T.contrast(0, 0xffffff)).toBeCloseTo(21, 2);
  });
  test("syntaxContrastOfEveryBuiltInTheme", () => {
    const roles = Object.keys(T.SYNTAX) as T.Role[];
    expect(roles).toEqual(["keyword", "string", "number", "comment", "function"]);
    for (const t of colored()) for (const role of roles) for (const under of ["background", "card"] as const) expect(on(t, role, under), `${t.name} ${role} on ${under}`).toBeGreaterThanOrEqual(T.SYNTAX_CONTRAST);
    expect([built("dracula").color("keyword"), built("night-owl").color("comment"), T.contrast(0x777777, 0x777777)]).toEqual([0xff79c6, 0x637777, 1]);
  });
  test("addedThemes", () => {
    const sample = {
      "synthwave-84": 0x262335, "vue-high-contrast": 0x002933, "slack-dark-mode": 0x222222, "solarized-dark": 0x002b36, "darcula-darker": 0x1e1e1e, "poimandres": 0x1b1e28, "powershell-ise": 0xffffff,
      "github-light": 0xffffff, "gruvbox-material-light": 0xfbf1c7, "firefox-light": 0xffffff,
    };
    expect(THEMES as readonly string[]).toEqual(["default", "dracula", "night-owl", "catppuccin-mocha", "synthwave-84", "vue-high-contrast", "slack-dark-mode", "solarized-dark", "darcula-darker", "poimandres",
      "catppuccin-latte", "ayu-light", "solarized-light", "powershell-ise", "github-light", "gruvbox-material-light", "firefox-light"]);
    expect([true, false].map(dark => colored().find(t => t.dark === dark)!.name)).toEqual(["dracula", "catppuccin-latte"]);
    for (const [n, background] of Object.entries(sample)) {
      expect(built(n).color("background"), n).toBe(background);
      expect(source(n)).toContain("colors from themes/");
    }
    expect([built("synthwave-84").color("heading"), built("github-light").color("keyword"), built("poimandres").color("keyword")]).toEqual([0xff7edb, 0xd73a49, 0x91b4d5]);
    for (const t of colored()) expect(source(t.name)).toContain("(MIT");
    // Themes by a third party named after a product say they aren't affiliated; the makers' own say whose they are.
    for (const [n, says] of Object.entries({ "slack-dark-mode": "not affiliated with Slack", "firefox-light": "not affiliated with Mozilla", "darcula-darker": "not affiliated with JetBrains",
      "powershell-ise": "from Microsoft's PowerShell extension", "github-light": "from GitHub's VS Code theme" })) expect(source(n)).toContain(says);
    for (const own of ["powershell-ise", "github-light"]) expect(source(own)).not.toContain("not affiliated");
  });
  test("adjustedColorsAreNamed", () => {
    for (const [n, note] of [["solarized-dark", "text (#839496) to 4.5:1 and comment (#586e75) to 3:1 lightened"], ["solarized-light", "base01 (#586e75) darkened to 4.5:1 on base2"], ["gruvbox-material-light", "comment (#928374) darkened to 3:1"],
      ["firefox-light", "warning (#ffbf00) darkened to 2:1"], ["firefox-light", "comment (#939393) darkened to 3:1"]] as const) expect(source(n)).toContain(note);
    const within = (c: number, min: number): void => { expect(c).toBeGreaterThanOrEqual(min); expect(c).toBeLessThan(min + 0.1); };
    within(on(built("firefox-light"), "warning", "background"), 2);
    within(Math.min(on(built("solarized-dark"), "comment", "background"), on(built("solarized-dark"), "comment", "card")), 3);
  });
  test("textContrastOnTheCard", () => {
    for (const t of colored()) expect(on(t, "text", "card"), t.name).toBeGreaterThanOrEqual(T.AA);
    for (const n of ["solarized-dark", "solarized-light"]) expect(on(built(n), "text", "card"), n).toBeLessThan(4.6);
  });
  test("userThemeTakesMissingRolesFromItsBase", () => {
    write("mine", { name: "mine", kind: "light", colors: { text: "#102030", Heading: "#000000" } });
    const r = Themes.resolve(home, "mine");
    expect(r.theme).toBe(T.DEFAULT);
    expect(r.problem).toContain('unknown role "Heading"');
    write("mine", { name: "mine", kind: "light", colors: { text: "#102030", heading: "#ABCDEF" } });
    const t = resolved("mine");
    expect([t.builtIn, t.color("text"), t.color("heading"), t.color("background")]).toEqual([false, 0x102030, 0xabcdef, built("catppuccin-latte").color("background")]);
    write("night", { name: "night", title: "Night", kind: "dark", base: "night-owl", colors: {} });
    const n = resolved("night");
    expect([n.colors, n.title, n.colorsJson()["background"]]).toEqual([built("night-owl").colors, "Night", "#011627"]);
  });
  test("userThemeSyntaxRolesFallBack", () => {
    const dracula = built("dracula");
    write("plain", { name: "plain", kind: "dark", colors: { step: "#010203", keyword: "#0a0b0c" } });
    const t = resolved("plain");
    expect((["keyword", "string", "number", "comment", "function"] as const).map(r => t.color(r))).toEqual([0x0a0b0c, ...(["added", "warning", "dim", "heading"] as const).map(r => dracula.color(r))]);
    write("plain", { name: "plain", kind: "dark", colors: { step: "#010203" } });
    // Its own step, not Dracula's pink.
    expect(resolved("plain").color("keyword")).toBe(0x010203);
    expect([...resolved("plain").colors.keys()]).toEqual([...T.ROLES]);
    write("based", { name: "based", kind: "dark", base: "night-owl", colors: { step: "#010203" } });
    expect(resolved("based").color("keyword")).toBe(0xc792ea);
    // A built-in theme gives every role.
    expect(refusal(() => T.parse('{"name": "x", "kind": "dark", "colors": {"background": "#000000", "text": "#ffffff"}}', "t", true, new Map()))).toContain("is missing");
  });
  test("refusesBadValues", () => {
    const bad = (v: unknown, says: string): void => expect(refusal(() => T.parse(typeof v === "string" ? v : JSON.stringify(v), "t.json", false, Themes.builtIn()))).toContain(says), ok = { name: "x", kind: "dark", colors: {} };
    for (const c of ["red", "#fff", "#12345g", "url(x)", "#123456; background: url(x)", "var(--x)", 123, null, ["#123456"], " #123456", "#123456\n"]) bad({ ...ok, colors: { text: c } }, 'colors.text must be a color as "#rrggbb"');
    for (const [v, says] of [[{ ...ok, css: "x" }, 'unknown key "css"'], [{ ...ok, kind: "dim" }, "kind must be"], [{ kind: "dark", colors: {} }, '"name" is missing'], [{ ...ok, name: "Bad Name" }, "lower-case"],
      [{ ...ok, base: "default" }, "not a built-in theme"], [{ name: "x", kind: "dark" }, '"colors" must be an object'], [[1], "JSON object"], ["{", "t.json: "]] as const) bad(v, says);
    expect(refusal(() => T.parse(JSON.stringify(ok), "t", false, new Map()))).toContain("is missing");
  });
  test("brokenThemesFallBackAndAreListed", () => {
    const missing = Themes.resolve(home, "nope"), dark = (name: string): object => ({ name, kind: "dark", colors: {} });
    expect(missing.theme).toBe(T.DEFAULT);
    expect(missing.problem).toStartWith("no theme nope");
    write("other", dark("different"));
    expect(Themes.resolve(home, "other").problem).toContain("must match the file name");
    write("dracula", dark("dracula"));
    // A built-in name is the built-in theme.
    expect(resolved("dracula").color("background")).toBe(0x282a36);
    write("good", dark("good"));
    write("broken", "{not json");
    const l = Themes.list(home);
    expect(l.themes.map(t => t.name)).toEqual([...THEMES, "good"]);
    expect([...l.problems.keys()].map(p => basename(p))).toEqual(["broken.json", "dracula.json", "other.json"]);
    expect(l.problems.get(Themes.dir(home) + "/dracula.json")).toContain("built-in theme's name");
    expect(Themes.list(home + "/none").problems.size).toBe(0);
  });
  test("lowContrastStillLoads", () => {
    write("faint", { name: "faint", kind: "light", colors: { background: "#ffffff", text: "#bbbbbb" } });
    const r = Themes.resolve(home, "faint");
    expect(r.problem).toBeNull();
    expect(r.theme.textContrast).toBeLessThan(T.AA);
  });
  test("uiThemeSetting", () => {
    expect(parse({}).ui.theme).toBe("default");
    for (const theme of ["dracula", "my-theme"]) expect(parse({ ui: { theme } }).ui.theme).toBe(theme);
    allBad("ui", ["Bad Name", 1, "../x", ""].map(theme => [{ theme }, "ui.theme="] as const));
  });
  test("setUserValueThroughALink", () => {
    const f = S.userFile(home), dotfiles = dir(home, "dotfiles"), target = file(dotfiles + "/jharness-settings.json", '{"offline": true}'), gone = dotfiles + "/missing.json";
    chmod(target, 0o600);
    dir(dirname(f));
    link(f, target);
    S.setUserValue(home, "ui", "theme", "dracula");
    expect([readlinkSync(f), S.load(home).ui.theme, S.load(home).offline, mode(target), readdirSync(dotfiles)]).toEqual([target, "dracula", true, "600", ["jharness-settings.json"]]);
    rmSync(f);
    link(f, gone);
    expect(refusal(() => S.setUserValue(home, "ui", "theme", "dracula"))).toBe(`${f} is a link to ${gone}, which doesn't exist; not written`);
    expect([F.isLink(f), exists(gone), readdirSync(dirname(f))]).toEqual([true, false, ["settings.json"]]);
  });
  test("setUserValueKeepsTheRest", () => {
    const f = S.userFile(home), set = (v: string): void => S.setUserValue(home, "ui", "theme", v);
    set("dracula");
    expect([S.load(home).ui.theme, mode(f)]).toEqual(["dracula", "600"]);
    file(f, '{"offline": true, "ui": {"events": "all"}, "agent": {"compactAt": 0.60, "maxSteps": 5}, "files": {"deny": ["a", "b"]}}');
    chmod(f, 0o640);
    set("ayu-light");
    expect(readFileSync(f, "utf8")).toBe(`{
  "offline" : true,
  "ui" : {
    "events" : "all",
    "theme" : "ayu-light"
  },
  "agent" : {
    "compactAt" : 0.6,
    "maxSteps" : 5
  },
  "files" : {
    "deny" : [ "a", "b" ]
  }
}
`);
    expect(mode(f)).toBe("640");
    for (const [text, value] of [["{broken", "x"], ['{"ui": 3}', "x"], ["{}", "Not A Theme"]] as const) {
      file(f, text);
      refusal(() => set(value), text);
      expect(readFileSync(f, "utf8")).toBe(text);
    }
    expect(readdirSync(dirname(f))).toEqual(["settings.json"]);
  });
});
