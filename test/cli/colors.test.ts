// Colors and styles: Markdown and code in replies, themes, and each command's output in its role; and the lines that the terminal and the page both show.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ContextUsage } from "../../src/agent/agentloop.ts";
import { compactsAt, context, field, help, labeled, nearlyFull, profile, restore } from "../../src/cli/commandstyle.ts";
import { profileLine } from "../../src/cli/commands.ts";
import { codeLine, endedLine, lspLine, tierNotice } from "../../src/cli/eventprinter.ts";
import { HELP } from "../../src/cli/helptext.ts";
import * as Highlighter from "../../src/cli/highlighter.ts";
import { StatusState } from "../../src/cli/statusstate.ts";
import { foreground, KEPT_BLOCKS, nearest256, Styler, truecolor } from "../../src/cli/styler.ts";
import { text as safe } from "../../src/cli/terminalsafe.ts";
import { wrapHelp } from "../../src/cli/wrap.ts";
import { cacheTtl } from "../../src/config/modelprofiles.ts";
import { parse as parseSettings } from "../../src/config/settings.ts";
import { AA, contrast, hex, parse as parseTheme, ROLES, SYNTAX, SYNTAX_CONTRAST, type Role, type Theme } from "../../src/config/theme.ts";
import * as Themes from "../../src/config/themes.ts";
import { THEMES } from "../../src/config/uisettings.ts";
import type { Fields } from "../../src/events/json.ts";
import type { Restore } from "../../src/host/checkpoints.ts";
import { js } from "../agent/opened.ts";
import { cleanUp, file } from "../support/help.ts";
import { event, Fake, times, Ui, type Key } from "./ui.ts";
import { Tui } from "../../src/cli/tui.ts";

afterEach(cleanUp);
const ROOT = join(import.meta.dir, "../.."), ESC = "\x1b[", RESET = ESC + "0m";
const page = (name: string): string => readFileSync(join(ROOT, "assets/web", name), "utf8");
/** A function of the page's app.js. */
const pageFunction = (name: string, ...needs: string[]): ((...args: unknown[]) => unknown) => {
  const app = page("app.js"), code = [...needs, name].map(n => new RegExp(`\\nfunction ${n}\\([^]*?\\n}\\n`).exec(app)![0]).join("");
  return new Function(`${code}\nreturn ${name};`)() as never;
};
const DRACULA = Themes.builtIn().get("dracula")!, C = Object.assign(new Styler(true, true), { theme: DRACULA }).codes!;
const themed = (t: Theme, color = true, full = true): Styler => Object.assign(new Styler(color, full), { theme: t });

describe("StylerTest", () => {
  const wide = (columns: number, color = true): Styler => Object.assign(new Styler(color), { width: () => columns });
  test("plainLeavesTextAlone", () => {
    const s = new Styler(false);
    for (const l of ["# Title", "**bold** and `code`", "```js", "x = 1", "```", "- item"]) expect(s.line(l)).toBe(l);
    expect(s.diff("+a\n-b\n")).toBe("+a\n-b\n");
    expect(s.error("▸ step 1: error")).toBe("▸ step 1: error");
  });
  test("markdownLines", () => {
    const s = new Styler(true);
    expect(s.line("## Plan")).toBe(`${ESC}1m${ESC}34m## Plan${RESET}`);
    expect(s.line("a **bold** and `code`.")).toBe(`a ${ESC}1mbold${RESET} and ${ESC}33mcode${RESET}.`);
    expect(s.line("  - one")).toBe(`  ${ESC}36m-${RESET} one`);
    expect(s.line("1. two")).toBe(`${ESC}36m1.${RESET} two`);
    expect(s.line("no markup")).toBe("no markup");
  });
  test("codeFencesKeepState", () => {
    const s = wide(30);
    // A language that the highlighter doesn't know, so its lines keep the code color.
    expect(s.line("```txt"), "number, language, one column short").toBe(`${ESC}2m── code 1 · txt ─────────────${RESET}`);
    expect(s.line("# not a heading")).toBe(`${ESC}33m# not a heading${RESET}`);
    expect(s.line("``` inside"), "a fence with text doesn't close").toBe(`${ESC}33m\`\`\` inside${RESET}`);
    expect(s.line("```")).toBe(`${ESC}2m${"─".repeat(29)}${RESET}`);
    expect(s.line("# heading")).toBe(`${ESC}1m${ESC}34m# heading${RESET}`);
    s.line("~~~");
    s.reset();
    expect(s.line("plain"), "reset forgets an open fence").toBe("plain");
  });
  test("codeBlocksAreNumberedAndKept", () => {
    const s = new Styler(false);
    expect(s.line("```java"), "no color: the fence as written").toBe("```java");
    expect(s.line("    int a;")).toBe("    int a;");
    s.line("```");
    s.reset();
    s.line("```");
    s.line("x\x1b[2J");
    s.reset();
    expect(s.blocks, "an unclosed block ends with the reply; the text is the model's own").toEqual([{ number: 1, lang: "java", text: "    int a;\n" },
      { number: 2, lang: "", text: "x\x1b[2J\n" }]);
    expect(wide(40).line("```bash\x1b[31m"), "the language is escaped").toStartWith(ESC + "2m── code 1 · bash");
  });
  test("onlyTheNewestBlocksAreKept", () => {
    const s = new Styler(false);
    for (let i = 0; i < KEPT_BLOCKS + 5; i++) for (const l of ["```", "line " + i, "```"]) s.line(l);
    expect([s.blocks.length, s.blocks[0]!.number, s.blocks.at(-1)!.number]).toEqual([KEPT_BLOCKS, 6, KEPT_BLOCKS + 5]);
  });
  test("diffsAndStatus", () => {
    const s = new Styler(true), d = s.diff("--- a/f\n+++ b/f\n@@ -1 +1 @@\n-old\n+new\n same\n");
    for (const part of [`${ESC}31m-old${RESET}`, `${ESC}32m+new${RESET}`, `${ESC}36m@@ -1 +1 @@`, `${ESC}1m--- a/f`]) expect(d).toContain(part);
    expect(d).toEndWith(" same\n");
    expect(s.error("boom")).toBe(`${ESC}31mboom${RESET}`);
    expect(s.step("step")).toBe(`${ESC}36mstep${RESET}`);
    expect(s.thinking("hmm")).toBe(`${ESC}2m${ESC}3mhmm${RESET}`);
    expect(new Styler(false).thinking("hmm")).toBe("hmm");
  });
  test("colorFollowsTerminalAndNoColor", () => {
    const color = (dumb: boolean, noColor?: string): boolean => new Tui(new Fake(dumb), null,
      { env: n => n === "NO_COLOR" ? noColor : undefined }).styler.color;
    expect(color(false)).toBe(true);
    expect(color(false, "1")).toBe(false);
    expect(color(false, ""), "an empty NO_COLOR doesn't count").toBe(true);
    expect(color(true)).toBe(false);
  });
  test("everyLineClosesItsStyle", () => {
    const s = new Styler(true), lines = s.thinking("For each agent:\nDo not\n\nmore").split("\n");
    for (const l of lines) if (l !== "") expect(l).toMatch(/^\x1b\[.*\x1b\[0m$/);
    expect(lines.length, "the newlines stay").toBe(4);
    expect(s.thinking("")).toBe("");
  });
  test("hiddenRunCode", () => {
    const s = wide(40);
    s.hideRunCode = true;
    const shown = ["Checking.", "", "```JavaScript", "api.readFile('a');", "```", "", "", "```json", "{}", "```", "Done."].map(l => s.replyLine(l)).filter(l =>
      l !== null)
      .flatMap(l => l.split("\n")).map(l => l.replace(/\x1b\[[0-9;]*m/g, ""));
    expect(shown).toEqual(["Checking.", "", "── code 2 · json ".padEnd(39, "─"), "{}", "─".repeat(39), "Done."]);
    expect(s.blocks[0]!.text).toBe("api.readFile('a');\n");
    expect(s.blocks.length).toBe(2);
    s.hideRunCode = false;
    s.replyLine("```js");
    expect(s.replyLine("1"), "shown again once turned off").not.toBeNull();
  });
  test("emptyCodeBlocksInARowAreOneLine", () => {
    const shown = (text: string, color = false): string[] => {
      const s = wide(20, color), out = text.split("\n").map(l => s.replyLine(l)).filter(l => l !== null);
      return [...out, ...s.held()].join("\n").split("\n");
    };
    const many = "a\n\n" + "```js\n```\n\n".repeat(400) + "b";
    expect(shown(many)).toEqual(["a", "", "── 400 empty code blocks", "", "b"]);
    expect(shown(many, true)[2]).toBe("\x1b[2m── 400 empty code blocks\x1b[0m");
    expect(shown("```\n\n```\n~~~\n~~~"), "at the end, one with a blank line in it").toEqual(["── 2 empty code blocks"]);
    for (const same of ["```js\n```\nb", "```js\n```\n\n```js\n1\n```", "```js\n```", "```\n\n\n1\n```", "```js", "a\n```\n"]) expect(shown(same), same).toEqual(same.split("\n"));
    expect(shown("```\n```\n```\n```\n```js\n1\n```\nb")).toEqual(["── 2 empty code blocks", "```js", "1", "```", "b"]);
  });
  test("emptyCodeBlocksInARowPushNoneOutOfCopy", () => {
    const s = wide(40, true), out = ("```js\n1\n```\n" + "```\n```\n".repeat(300) + "```js\n2\n```\n```\n```").split("\n").map(l => s.replyLine(l)).filter(l => l !== null);
    expect(s.blocks.map(b => [b.number, b.text])).toEqual([[1, "1\n"], [2, "2\n"], [3, ""]]);
    expect(out.join("\n")).toContain("── code 2 · js ");
  });
});

/** The terminal's highlighter and the page's give the same tokens. */
describe("HighlighterTest", () => {
  interface Vector { readonly name: string; readonly lang: string; readonly text: string; readonly tokens: readonly (readonly [number, number, string])[] }
  const vectors = JSON.parse(readFileSync(join(import.meta.dir, "golden/highlight-vectors.json"), "utf8")) as Vector[];
  const { tokens: pageTokens, md } = new Function(readFileSync(join(import.meta.dir, "golden/fake-dom.js"), "utf8") + page("highlight.js") +
    page("markdown.js") +
    "\nreturn { tokens: JHarnessHighlight.tokens, md };")() as { tokens: (text: string, lang: string) => unknown; md: (s: string) => string };
  const here = (text: string, lang: string): unknown => Highlighter.tokens(text, lang).map(t => [t.start, t.end, t.type]);
  test("sharedVectors", () => {
    expect(vectors.length).toBeGreaterThanOrEqual(20);
    for (const v of vectors) {
      expect(here(v.text, v.lang), v.name).toEqual(v.tokens);
      expect(pageTokens(v.text, v.lang), "the page: " + v.name).toEqual(v.tokens);
    }
  });
  test("linesGiveWhatTheWholeTextGives", () => {
    for (const v of vectors) {
      const lang = Highlighter.lang(v.lang);
      if (lang === null) continue;
      const got: Highlighter.Token[] = [];
      let mode = Highlighter.NORMAL, at = 0;
      for (const l of v.text.split("\n")) { mode = Highlighter.line(l, lang, mode, at, got); at += l.length + 1; }
      expect(got, v.name).toEqual(Highlighter.tokens(v.text, v.lang));
    }
  });
  test("boundedAndLinear", () => {
    const hostile = ['"\\'.repeat(9000), "/*/".repeat(6000), "'''\"\"\"`".repeat(2500), "a(".repeat(9000), "1e+".repeat(6000), " ".repeat(19_000) + "x(",
      "#".repeat(19_000)];
    for (const lang of ["js", "java", "python", "sh", "json", "diff"]) for (const h of hostile) {
      const start = performance.now(), tokens = here(h, lang);
      expect(performance.now() - start, lang + " " + h.slice(0, 6)).toBeLessThan(200);
      expect(tokens).toEqual(pageTokens(h, lang));
    }
    const { MAX_CHARS } = Highlighter, line = "let x = 1;\n", big = line.repeat(MAX_CHARS / line.length + 50), last = Highlighter.tokens(big, "js").at(-1)!;
    expect(last.end, "nothing past the cap").toBeLessThanOrEqual(MAX_CHARS);
    expect(last.start, "every line up to the cap").toBeGreaterThan(MAX_CHARS - 2 * line.length);
    expect(here(big, "js")).toEqual(pageTokens(big, "js"));
    expect(here("x".repeat(MAX_CHARS + 1) + " let", "js"), "one line past the cap stays plain").toEqual([]);
  });
  test("browserSpansAreText", () => {
    expect(md('```js\nconst s = "<img src=x onerror=alert(1)>"; // hi\n```')).toBe(
      '<pre class="code" lang="js"><code><span class="tok-keyword">const</span> s = ' +
      '<span class="tok-string">"&lt;img src=x onerror=alert(1)&gt;"</span>; <span class="tok-comment">// hi</span></code></pre>');
    expect(md("```rust\nlet x = 1;\n```"), "another language stays plain").toBe('<pre class="code" lang="rust"><code>let x = 1;</code></pre>');
    expect(md("```\nlet x = 1;\n```")).toBe('<pre class="code"><code>let x = 1;</code></pre>');
  });
});

describe("ThemeStyleTest", () => {
  const paint = (rgb: number): string => `${ESC}38;2;${rgb >> 16};${rgb >> 8 & 255};${rgb & 255}m`;
  const TEXT = paint(0xf8f8f2), YELLOW = paint(0xf1fa8c);
  test("truecolorOr256", () => {
    expect(["truecolor", "24bit", "yes", undefined].map(truecolor)).toEqual([true, true, false, false]);
    expect(foreground(0x282a36, true)).toBe(ESC + "38;2;40;42;54m");
    expect(foreground(0xff0000, false)).toBe(ESC + "38;5;196m");
    expect([0, 0xffffff, 0x808080, 0x87d7ff].map(nearest256)).toEqual([16, 231, 244, 117]);
    for (let rgb = 0; rgb < 0x1000000; rgb += 0x010305) { const n = nearest256(rgb); if (n < 16 || n > 255) throw new Error(`${rgb.toString(16)} → ${n}`); }
  });
  test("stylerPaintsTheTheme", () => {
    const s = themed(DRACULA);
    expect(s.line("plain")).toBe(`${TEXT}plain${RESET}`);
    expect(s.line("a `code` b")).toBe(`${TEXT}a ${YELLOW}code${RESET}${TEXT} b${RESET}`);
    expect(s.line("# T")).toBe(`${ESC}1m${paint(0xbd93f9)}# T${RESET}`);
    expect(s.step("▸ step")).toBe(`${paint(0x8be9fd)}▸ step${RESET}`);
    expect(s.error("bad")).toBe(`${paint(0xff5555)}bad${RESET}`);
    expect(s.dim("quiet")).toBe(`${paint(0x6272a4)}quiet${RESET}`);
    expect(s.diff("+a\n-b")).toBe(`${paint(0x50fa7b)}+a${RESET}\n${paint(0xff5555)}-b${RESET}`);
    expect(s.diff("@@ -1 +1,2 @@\n-a\n+++x.y, evil(); // b/g\n+c\n"), "code that looks like a file's head is added code").toContain(`${paint(0x50fa7b)}+++x.y, evil(); // b/g${RESET}`);
    expect(s.diff(`+${"x".repeat(100)}`, 80)).toBe(`${paint(0x50fa7b)}+${"x".repeat(78)}${RESET}\n${paint(0x50fa7b)}>${"x".repeat(22)}${RESET}`);
    expect(s.line(""), "an empty line stays empty").toBe("");
    expect(s.warn("w")).toBe(`${paint(0xffb86c)}w${RESET}`);
    expect(themed(DRACULA, true, false).step("x")).toStartWith(ESC + "38;5;");
    const plain = themed(DRACULA, false);
    expect([plain.line("plain `code`"), plain.step("x"), plain.tableColor]).toEqual(["plain `code`", "x", null]);
    s.theme = Themes.builtIn().get("default")!;
    expect(s.line("plain"), "the default theme keeps the terminal's colors").toBe("plain");
    expect(s.step("x")).toBe(`${ESC}36mx${RESET}`);
  });
  test("stylesheetMatchesThePalettes", () => {
    const vars: [string, string][] = [["background", "--bg"], ["text", "--fg"], ["dim", "--dim"], ["line", "--line"], ["card", "--card"], ["added", "--add"],
      ["removed", "--del"], ["heading", "--accent"],
      ["warning", "--warn"], ["code", "--code"], ...Object.keys(SYNTAX).map((r): [string, string] => [r, "--tok-" + r])];
    const rules = [...page("app.css").matchAll(/body\[data-theme="([a-z0-9-]+)"\] \{([^}]*)\}/g)];
    for (const [, name, rule] of rules) {
      const t = Themes.builtIn().get(name!)!;
      expect(rule, name).toContain(`color-scheme: ${t.dark ? "dark" : "light"};`);
      for (const [role, v] of vars) expect(rule, `${name} ${role}`).toContain(`${v}: ${hex(t.color(role as Role))};`);
    }
    expect(rules.length).toBe(THEMES.length - 1);
    const html = page("index.html"), options = [...html.slice(html.indexOf('id="theme"')).matchAll(/<option value="([a-z0-9-]+)">[^<]+<\/option>/g)].slice(0,
      THEMES.length).map(m => m[1]);
    expect(options).toEqual([...THEMES]);
    expect(page("app.js"), "a user's colors are checked before they are set").toContain("const hex = /^#[0-9a-fA-F]{6}$/;");
  });
  test("stylesheetTextOnTheCard", () => {
    let rules = 0;
    for (const [, who, rule] of page("app.css").matchAll(/(:root|body\[data-theme="[a-z0-9-]+"\]) \{([^}]*)\}/g)) {
      const fg = /--fg: #([0-9a-f]{6});/.exec(rule!), card = /--card: #([0-9a-f]{6});/.exec(rule!);
      if (!fg || !card) continue;
      rules++;
      expect(contrast(parseInt(fg[1]!, 16), parseInt(card[1]!, 16)), who).toBeGreaterThanOrEqual(AA);
    }
    expect(rules, "every theme's rule and the default pair").toBe(THEMES.length + 1);
  });
  test("addedThemesInBothViews", () => {
    for (const n of ["synthwave-84", "vue-high-contrast", "slack-dark-mode", "solarized-dark", "darcula-darker", "poimandres", "powershell-ise", "github-light",
      "gruvbox-material-light", "firefox-light"]) {
      const t = Themes.builtIn().get(n)!, s = themed(t);
      expect(page("app.css")).toContain(`body[data-theme="${n}"] { color-scheme: ${t.dark ? "dark" : "light"}; --bg: ${hex(t.color("background"))};`);
      expect(page("index.html")).toContain(`<option value="${n}">${t.title}</option>`);
      expect(s.line("plain")).toBe(`${paint(t.color("text"))}plain${RESET}`);
      expect(s.step("▸ x")).toBe(`${paint(t.color("step"))}▸ x${RESET}`);
      expect(themed(t, true, false).step("x")).toStartWith(ESC + "38;5;");
    }
  });
  test("defaultPairSyntaxContrast", () => {
    const pairs = [...page("app.css").matchAll(/:root \{([^}]*)\}/g)];
    expect(pairs.length, "light and dark").toBe(2);
    for (const [, rule] of pairs) {
      const v = new Map([...rule!.matchAll(/(--[a-z-]+): #([0-9a-f]{6});/g)].map(m => [m[1]!, parseInt(m[2]!, 16)]));
      for (const role of Object.keys(SYNTAX)) for (const under of ["--bg", "--card"]) expect(contrast(v.get("--tok-" + role)!, v.get(under)!),
        `${role} on ${under}`).toBeGreaterThanOrEqual(SYNTAX_CONTRAST);
    }
    for (const role of Object.keys(SYNTAX)) expect(page("app.css")).toContain(`.tok-${role} { color: var(--tok-${role}); }`);
    expect(page("app.js")).toContain(
      'const tokenVars = { keyword: "--tok-keyword", string: "--tok-string", number: "--tok-number", comment: "--tok-comment", function: "--tok-function" };');
  });
  test("stylerHighlightsCodeBlocks", () => {
    const s = themed(DRACULA), [pink, green, orange, gray] = [0xff79c6, 0x50fa7b, 0xffb86c, 0x6272a4].map(paint), back = RESET + TEXT;
    s.line("```js");
    expect(s.line("const a = f(1, 'x'); /* c")).toBe(
      `${TEXT}${pink}const${back} a = ${green}f${back}(${orange}1${back}, ${YELLOW}'x'${back}); ${gray}/* c${back}${RESET}`);
    expect(s.line("*/ return"), "the comment's state carries to the next line").toBe(`${TEXT}${gray}*/${back} ${pink}return${back}${RESET}`);
    expect(s.line("")).toBe("");
    s.line("```");
    for (const lang of ["rust", ""]) {
      s.line("```" + lang);
      expect(s.line("let x = 1;"), "another language, or none, keeps the code color").toBe(`${YELLOW}let x = 1;${RESET}`);
      s.line("```");
    }
    s.line("```diff");
    expect(s.line("-a")).toBe(`${TEXT}${paint(0xff5555)}-a${back}${RESET}`);
    const plainTheme = new Styler(true, true);
    plainTheme.line("```python");
    expect(plainTheme.line("def f(): # x"), "the default theme uses the terminal's own colors").toBe(
      `${ESC}35mdef${RESET} ${ESC}34mf${RESET}(): ${ESC}2m# x${RESET}${RESET}`);
    const none = themed(DRACULA, false);
    none.line("```js");
    expect(none.line("const a = 1;")).toBe("const a = 1;");
  });
  test("highlightedHostileTextStaysSafe", () => {
    const s = themed(DRACULA);
    s.line("```js");
    for (const h of ['const s = "\x1b]52;c;ZXZpbA==\x07"; // \x1b[2J', "f(\x9b31m)", "x = '\u202e' + `\r\x1b[1A", "\x1b\x1b\x1b("]) {
      const out = s.line(h).replace(/\x1b\[(?:0|1|2|3[0-7]|38;2;\d+;\d+;\d+|38;5;\d+)m/g, "");
      expect(out).not.toMatch(/[\0-\x08\n-\x1f\x7f-\x9f\u202e]/);
      expect(out, "only color codes are added").toBe(safe(h));
    }
  });
  test("highlightingStopsAtTheCap", () => {
    const s = themed(DRACULA), line = "let x = 1;";
    s.line("```js");
    for (let i = Math.floor(Highlighter.MAX_CHARS / (line.length + 1)); i > 0; i--) expect(s.line(line)).not.toStartWith(YELLOW);
    for (let i = 0; i < 2; i++) expect(s.line(line), "past the cap: the code color").toBe(YELLOW + line + RESET);
    s.line("```");
    s.line("```js");
    expect(s.line(line), "the next block starts again").not.toStartWith(YELLOW);
  });
  test("guideExampleParses", () => {
    const guide = readFileSync(join(ROOT, "docs/user-guide.md"), "utf8"), section = guide.slice(guide.indexOf("### Themes")),
      from = section.indexOf("```json") + 7;
    const t = parseTheme(section.slice(from, section.indexOf("  ```", from)), "guide", false, Themes.builtIn());
    expect(t.name).toBe("midnight");
    expect(t.textContrast).toBeGreaterThanOrEqual(AA);
    for (const role of ROLES) expect(section).toMatch(new RegExp(`\\| \`${role}\`|\`${role}\`, \`|, \`${role}\` \\|`));
  });
});

/** Every listed command's output in the theme's colors on a live terminal, and the same words without any color with NO_COLOR (spec 195). */
describe("SlashCommandColorsTest", () => {
  const WRITE = "Writing it.\n" + js("api.writeFile('a.txt', 'new\\n')"), COMPACT = "(browser compact)", THEME = '{"ui": {"theme": "dracula"}}';
  interface How { readonly env?: Record<string, string>; readonly settings?: string; readonly window?: number; readonly replies?: readonly string[];
    readonly command?: string }
  /** Each input is typed once the UI is idle again. Wide enough that no line wraps. */
  async function run(input: readonly string[], { env = { COLORTERM: "truecolor" }, settings = THEME, window, replies = [],
    command }: How = {}): Promise<string> {
    const keys: Key[] = input.flatMap((i): Key[] => [i === COMPACT ? () => { u.tui.startCompact(u.session); return true; } : i + "\r", () => settled()]);
    const u: Ui = new Ui({ keys: [...keys, "/exit\r"], columns: 600, env: n => env[n] }), settled = u.settled();
    return u.run({ settings, replies, ...window !== undefined && { claims: { contextWindow: window } }, before: ({ home, root }) => {
      file(join(root, "a.txt"), "old\n");
      if (command) file(join(home, ".jharness/commands/hi.md"), command);
    } });
  }
  const painted = (sc: string, ...all: [code: string, text: string][]): void =>
    { for (const [code, text] of all) expect(sc.replaceAll("\x1b", "␛")).toContain((code + text).replaceAll("\x1b", "␛")); };
  const unpainted = (sc: string, text: string): void => {
    const at = sc.indexOf(text);
    expect(at).toBeGreaterThanOrEqual(0);
    expect([...sc.slice(Math.max(0, at - 30), at).matchAll(/\x1b\[([0-9;]*)m/g)].at(-1)?.[1] ?? "0").toBe("0");
  };
  test("help", async () => {
    const sc = await run(["/help"], { command: "Say hi to $ARGUMENTS" });
    painted(sc, ...["Commands:", "Keys:", "Your commands:"].map((t): [string, string] => [C.heading, t]),
      ...["/agents NAME", "/network", "Shift+Tab", "/c-hi"].map((t): [string, string] => [C.code, t]));
    unpainted(sc, "  list this session's subagents");
  });
  test("context", async () => {
    const sc = await run(["/context"]);
    painted(sc, [C.heading, "Context:"], [C.heading, "Instructions:"], [C.dim, " · compacts at about 26,214"]);
    expect(sc, "not nearly full").not.toContain(C.warning + "about ");
  });
  test("contextNearlyFull", async () => {
    const sc = await run(["/context"], { window: 2000 });
    painted(sc, [C.warning, "about "]);
    expect(sc).toContain(" of 2,000 tokens (");
  });
  test("model", async () => {
    const at = '"provider": "openai-compatible", "baseUrl": "http://127.0.0.1:1/v1"';
    const sc = await run(["/model", "/model nosuch", "/model other", "/model"],
      { settings: `{"ui": {"theme": "dracula"}, "models": {"local": {${at}, "model": "q"}, "other": {${at}, "model": "r", "logBodies": true}}}` });
    painted(sc, [C.code, "local"], [C.dim, "  bodies logged"], [C.error, 'unknown model profile "nosuch"'], [C.step, "Model: other"], [C.heading, "* other"]);
  });
  test("events", async () => {
    painted(await run(["/events", "/events details", "/events loud"]), [C.heading, "Events:"], [C.code, "steps"],
      [C.dim, " (none, steps, details, all). Session log: "], [C.code, "details"],
      [C.warning, "Usage: /events [none|steps|details|all]"]);
  });
  test("diffs", async () => {
    painted(await run(["/diffs", "/diffs short", "/diffs loud"]), [C.heading, "Diffs:"], [C.code, "show"], [C.dim, " (each changed file's diff)."], [C.code, "short"],
      [C.warning, "Usage: /diffs [show|short|hide]"]);
  });
  test("diff", async () => {
    const sc = await run(["/diff", "/mode accept-edits", "fix a.txt", "/diff"], { replies: [WRITE, "Done."] }), none = "No file changes in the last turn.";
    painted(sc, [C.dim, none]);
    painted(sc.slice(sc.indexOf(none)), [C.removed, "-old"], [C.added, "+new"], [C.step, "@@"]);
  });
  test("todos", async () => {
    painted(await run(["/todos", "/todos add Write the tests", "/todos", "/todos done 9", "/todos nobody"]), [C.dim, "No todo list yet."],
      [C.step, "Changed main's todo list: "], [C.dim, "  1."],
      [C.warning, "/todos: "]);
  });
  test("mode", async () => {
    painted(await run(["/mode", "/mode loud", "/mode ask"]), [C.heading, "Mode:"], [C.code, "ask"],
      [C.dim, " (ask, accept-edits, plan or auto; Shift+Tab cycles ask, accept-edits and plan)"],
      [C.warning, "Usage: /mode [ask|accept-edits|plan|auto]"], [C.dim, "The mode is already ask."]);
  });
  test("thinking", async () => { painted(await run(["/thinking", "/thinking"]), [C.heading, "Thinking:"], [C.code, "shown"], [C.code, "hidden"]); });
  test("clear", async () => {
    painted(await run(["/clear", "hello", "/clear"], { replies: ["Hi."] }), [C.dim, "The conversation is already empty."],
      [C.step, "Cleared 2 messages from the conversation"]);
  });
  test("compact", async () => {
    painted(await run(["/compact", "hello", "/compact"], { replies: ["Hi.", "They said hello."] }), [C.dim, "Nothing to compact yet."], [C.dim, "Compacting…"],
      [C.step, "Compacted the conversation: "]);
  });
  test("compactFromTheBrowser", async () => {
    painted(await run(["hello", COMPACT], { replies: ["Hi.", "They said hello."] }), [C.dim, "Compacting…"], [C.step, "Compacted the conversation: "]);
  });
  test("undo", async () => {
    painted(await run(["/undo", "/mode accept-edits", "fix", "/undo"], { replies: [WRITE, "Done."] }), [C.dim, "Nothing to undo."],
      [C.step, "Undid turn 1. Restored a.txt."]);
  });
  test("rewind", async () => {
    painted(await run(["/rewind", "/mode accept-edits", "fix", "/rewind 7", "/rewind 0", "hello", "/clear", "/rewind 0"], { replies: [WRITE, "Done.", "Hi."] }),
      [C.warning, "Usage: /rewind N [--force]. Turns: "], [C.dim, "Nothing to undo."], [C.step, "Undid turn 1. Restored a.txt."], [C.error, "turns up to "]);
  });
  // A foreground subagent that finished: idle, not running.
  const SUBAGENT = { replies: [js("JSON.parse(api.spawnAgent('one')).reply"), "One done.", "Both done."] };
  test("stop", async () => {
    painted(await run(["/stop", "/stop all", "go", "/stop sub-1", "/stop nobody"], SUBAGENT), [C.warning, "Usage: /stop NAME|all. Running: none"],
      [C.dim, "No subagents are running."],
      [C.warning, "sub-1 isn't running. Running: none"], [C.warning, "nobody isn't running. Running: none"]);
  });
  test("close", async () => {
    painted(await run(["/close", "/close idle", "go", "/close sub-1", "/close sub-1"], SUBAGENT), [C.warning, "Usage: /close NAME|idle. Idle: none"],
      [C.dim, "No idle subagents to close."],
      [C.step, "Closed sub-1."], [C.warning, "sub-1 was already closed"]);
  });
  test("plainWithColorOff", async () => {
    const sc = await run(["/help", "/context", "/model", "/events", "/events loud", "/todos add Write the tests", "/todos", "/mode", "/thinking", "/stop",
      "/close idle", "/mode accept-edits", "fix", "/diff",
      "/rewind", "/undo", "hello", "/compact", "/clear"], { env: { NO_COLOR: "1", COLORTERM: "truecolor" },
      replies: [WRITE, "Done.", "Hi.", "They said hello."] });
    for (const [, code] of sc.matchAll(/\x1b\[([0-9;]*)m/g)) expect(["", "0"], "a color with NO_COLOR").toContain(code!);
    for (const s of ["Commands:\n", "  /agents         list this session's subagents", "Context: about ", "Instructions: none",
      "No model profiles in settings.json.",
      "Events: steps (none, steps, details, all). Session log:", "Usage: /events [none|steps|details|all]", "Changed main's todo list: ",
      "  1.  ☐ Write the tests",
      "Mode: ask (ask, accept-edits, plan or auto; Shift+Tab cycles ask, accept-edits and plan)", "Thinking: shown", "Usage: /stop NAME|all. Running: none",
      "No idle subagents to close.", "-old", "+new",
      "Usage: /rewind N [--force]. Turns: [1]", "Undid turn 1. Restored a.txt.", "Compacted the conversation: ", "Cleared "]) expect(sc).toContain(s);
  });
  test("colorOffKeepsTheLines", () => {
    const plain = themed(DRACULA, false), text = wrapHelp(HELP, 80);
    expect(help(plain, text)).toBe(text);
    const p = parseSettings('{"models": {"p": {"provider": "openai-compatible", "baseUrl": "http://127.0.0.1:1/v1", "model": "m", "logBodies": true}}}',
      "t").models.resolve("p"), row = profileLine("p", p, true);
    expect(profile(plain, row, true)).toBe(row);
    expect(field(plain, "Mode:", "ask", " (x)")).toBe("Mode: ask (x)");
    expect(labeled(plain, "Instructions: a")).toBe("Instructions: a");
  });
  const usage = (o: Partial<ContextUsage>): ContextUsage => ({ tokens: 25_000, window: 32_768, reserve: 0, compactAt: 0.8, autoCompact: true, estimated: false,
    compactedThrough: 0, priceTier: 0, belowTier: false, letGo: null, ...o });
  test("nearlyFullIsTheWindowThreshold", () => {
    const s = themed(DRACULA), below = usage({}), at = usage({ tokens: 26_214, autoCompact: false });
    expect([below, at, usage({ window: 1_000_000, priceTier: 20_000, belowTier: true })].map(nearlyFull)).toEqual([false, true, false]);
    expect(context(s, at)).toContain(C.warning + "26,214 of 32,768 tokens (80%)");
    expect(context(s, below)).not.toContain(C.warning);
    expect(context(new Styler(false), at)).toBe("Context: 26,214 of 32,768 tokens (80%) · automatic compaction is off");
  });
  test("restoreOutcomes", () => {
    const s = themed(DRACULA), of = (o: Partial<Restore>): string => restore(s, { done: true, restored: [], conflicts: [], notRestorable: [], gitOps: [],
      turns: [1], notes: [], again: [], blocked: [], only: [], inGit: [], byGit: [], ...o });
    expect(of({ restored: ["a.txt"] })).toStartWith(C.step);
    expect(of({ restored: ["a.txt"], gitOps: ["commit"] })).toStartWith(C.warning);
    expect(of({ done: false, conflicts: ["a.txt"] })).toStartWith(C.warning);
    expect(of({ turns: [] })).toStartWith(C.dim);
  });
});

/** Step lines that the terminal and the page both show, word for word. */
describe("CodeLinesTest", () => {
  const cases: [type: string, body: Fields, line: string][] = [
    ["code.applied", { op: "rename", server: "go", title: "rename foo to bar", files: 2, edits: 3 }, "code rename (go): 2 files, 3 edits — rename foo to bar"],
    ["code.applied", { op: "apply", server: "ts", title: "Add import", files: 1, edits: 1 }, "code apply (ts): 1 file, 1 edit — Add import"],
    ["code.applied", { op: "rename", server: "ts", title: "rename a to b", files: 1, edits: 1, unchanged: 2 },
    "code rename (ts): 1 file, 1 edit — rename a to b; the old name is still in 2 other files"],
    ["code.command", { server: "ts", command: "_ts.organize", title: "x", applyEdits: 1, outcome: "ok", durationMs: 400 },
    "code command _ts.organize (ts): ok, 1 edit (0.4 s)"],
    ["code.command", { server: "ts", command: "c", title: "x", applyEdits: 0, outcome: "failed", error: "slow", durationMs: 30_000 },
    "code command c (ts): failed: slow (30.0 s)"],
    ["code.refused", { op: "rename", server: "go", via: "edit", reason: "outside the workspace" }, "code refused go's edit: outside the workspace"],
    ["code.refused", { op: "applyEdit", server: "go", via: "applyEdit", reason: "no" }, "code refused go's applyEdit: no"],
  ];
  test("theTerminalsLine", () => { for (const [type, body, line] of cases) expect(codeLine(type, body)).toBe(line); });
  test("theBrowsersLineIsTheSame", () => {
    const f = pageFunction("jharnessCodeLine");
    for (const [type, body, line] of cases) expect(f(type, body)).toBe(line);
    for (const t of ["applied", "refused", "command"]) expect(page("app.js")).toContain(`case "code.${t}":`);
  });
});
describe("LspLinesTest", () => {
  const cases: [Fields, string][] = [
    [{ server: "go", outcome: "settled", files: 1, errors: 1, warnings: 0, waitedMs: 420 }, "lsp go: 1 error, 0 warnings in 1 file (0.4 s)"],
    [{ server: "go", outcome: "partial", files: 2, errors: 0, warnings: 0, waitedMs: 5000 }, "lsp go: no errors or warnings in 2 files (5.0 s)"],
    [{ server: "java", outcome: "starting", files: 1, errors: 0, warnings: 0, waitedMs: 5000 }, "lsp java: still starting; diagnostics come with a later step"],
    [{ server: "java", outcome: "stopped", files: 1, errors: 0, warnings: 0, waitedMs: 10 }, "lsp java: stopped while checking"],
    [{ server: "python", outcome: "settled", files: 3, errors: 2, warnings: 1, waitedMs: 1000, late: true },
    "lsp python: 2 errors, 1 warning in 3 files (earlier edits) (1.0 s)"],
  ];
  test("theTerminalsLine", () => { for (const [body, line] of cases) expect(lspLine(body)).toBe(line); });
  test("theBrowsersLineIsTheSame", () => {
    const f = pageFunction("jharnessLspLine");
    for (const [body, line] of cases) expect(f(body)).toBe(line);
    for (const t of ["diagnostics", "stopped", "started"]) expect(page("app.js")).toContain(`case "lsp.${t}":`);
  });
});
describe("PriceTierLinesTest", () => {
  const LINE = "this request passed the 100,000-token price tier; it costs the tier's price";
  const completed = (priceTier: number): Fields => ({ provider: "anthropic", model: "m", stopReason: "end_turn", inputTokens: 120_000, outputTokens: 10,
    costUsd: 0.06, priceTier,
    ...priceTier > 0 && { priceTierAbove: 100_000 }, text: "hi" });
  const usage = (o: Partial<ContextUsage>): ContextUsage => ({ tokens: 50_000, window: 1_000_000, reserve: 0, compactAt: 0.8, autoCompact: true,
    estimated: false, compactedThrough: 0, priceTier: 0, belowTier: true, letGo: null, ...o });
  test("contextSaysWhereAndWhy", () => {
    expect(compactsAt(usage({ priceTier: 100_000 }))).toBe("compacts at about 95,000 (below the 100,000-token price tier)");
    expect(compactsAt(usage({ reserve: 12_500 }))).toBe("compacts at about 790,000 (80% of the window)");
    expect(compactsAt(usage({ reserve: 12_500, compactAt: 0.7, priceTier: 100_000, belowTier: false }))).toBe("compacts at about 691,250 (70% of the window)");
  });
  test("theTerminalSaysItOnceASession", () => {
    const u = new Ui({ input: "" });
    u.event("main", "model.completed", completed(0));
    expect(u.screen, "under the tier").not.toContain("price tier");
    for (let i = 0; i < 2; i++) u.event("main", "model.completed", completed(1));
    expect(times(u.screen, "▸ " + LINE)).toBe(1);
    expect(tierNotice(event("main", "model.completed", completed(0)))).toBeNull();
    expect(tierNotice(event("main", "model.request", { priceTier: 1 }))).toBeNull();
  });
  test("theBrowsersLineIsTheSame", () => {
    const notice = pageFunction("jharnessTierNotice"), once = pageFunction("jharnessTierOnce", "jharnessTierNotice"),
      at = (tier: number): Fields => ({ type: "model.completed", ...completed(tier) }), state = { noticed: false };
    expect(notice(at(0))).toBeNull();
    expect(notice(at(1))).toBe(LINE);
    // Once a session; a request under the tier doesn't use it up.
    expect([0, 1, 1, 2].map(t => once(state, at(t)))).toEqual([null, LINE, null, null]);
    expect(page("app.js"), "the view uses it").toContain("jharnessTierOnce(tierState, ev)");
  });
  test("theStatusScriptGetsTheTier", () => {
    const s = new StatusState(), context = (): unknown => s.snapshot([])["context"];
    expect(context()).toMatchObject({ priceTier: null });
    s.apply(event("main", "session.model_changed", { profile: "haiku", contextWindow: 1_000_000, compactAtTokens: 95_000, priceTier: 100_000 }));
    expect(context()).toMatchObject({ priceTier: 100_000, compactAt: 95_000 });
    // Spec 248: what is left once old results went.
    s.apply(event("sub-1", "context.let_go", { results: 3, tokensBefore: 90, tokensAfter: 50, reason: "size" }));
    expect(context(), "a subagent's isn't main's").not.toMatchObject({ tokens: 50 });
    s.apply(event("main", "context.let_go", { results: 3, tokensBefore: 90_000, tokensAfter: 50_000, reason: "size" }));
    expect(context()).toMatchObject({ tokens: 50_000, estimated: true });
    s.apply(event("main", "session.model_changed", { profile: "opus", contextWindow: 1_000_000, compactAtTokens: 790_000, priceTier: null }));
    expect(context()).toMatchObject({ priceTier: null });
  });
});
describe("PromptCacheTtlLinesTest", () => {
  test("modelRowsAndBannerNameTheTtl", () => {
    const { models } = parseSettings(
      '{"models":{"hour":{"provider":"anthropic","model":"claude-opus-5-5","promptCacheTtl":"1h"},"five":{"provider":"anthropic","model":"claude-opus-5-5"},' +
      '"off":{"provider":"anthropic","model":"c","promptCache":false,"promptCacheTtl":"1h"},' +
      '"local":{"provider":"openai-compatible","baseUrl":"http://127.0.0.1:1/v1","model":"q"}}}', "t");
    const row = (n: string, current = false): string => profileLine(n, models.resolve(n), current);
    expect(row("hour", true)).toBe("* hour  anthropic  claude-opus-5-5  prompt cache 1h");
    expect(row("five")).toBe("  five  anthropic  claude-opus-5-5  prompt cache 5m");
    expect(row("off"), "the cache is off").toBe("  off  anthropic  c");
    expect(row("local")).toBe("  local  openai-compatible  q");
    expect([cacheTtl(models.resolve("hour")), cacheTtl(models.resolve("local"))]).toEqual(["1h", null]);
  });
});

/** Spec 264: what the model wrote after its first block shows nowhere, so a line says that there was more. */
test("a line says that a reply was ended, and where, in the terminal and the browser", () => {
  const line = pageFunction("jharnessEndedLine");
  for (const [endedAt, said] of [["block", "the reply was ended at its second code block"], ["result", "the reply was ended at a result that it made up"], ["sequence", null], [undefined, null]] as const) {
    expect([endedLine({ endedAt }), line({ endedAt })]).toEqual([said, said]);
    for (const level of ["none", "steps"] as const) {
      const u = new Ui({ input: "" });
      u.tui.events = level;
      u.event("main", "model.completed", { provider: "p", model: "m", stopReason: "stop", text: "x", endedAt });
      expect(times(u.screen, "▸ the reply was ended"), `${endedAt}, ${level}`).toBe(said !== null && level === "steps" ? 1 : 0);
    }
  }
  expect(page("app.js")).toContain('if (ended) step(ev, ended, "", "steps");');
});
test("a report and an answer that were cut off say so, in the terminal and the browser", async () => {
  const LINE = "the reply was cut off at maxTokens (4000)";
  for (const [body, line] of [[{ stopReason: "done", error: LINE }, `▸ done after 2 steps: ${LINE}`], [{ stopReason: "done" }, "▸ done after 2 steps\n"], [{ stopReason: "no_action", error: "x" }, "▸ no_action after 2 steps\n"]] as const) {
    const u = new Ui({ input: "" });
    u.tui.following = "sub-1";
    u.event("sub-1", "subagent.completed", { steps: 2, durationMs: 1, ...body });
    expect(u.screen.replace(/\x1b\[[0-9;]*m/g, "").replace("[sub-1] ", "")).toContain(line);
  }
  for (const level of ["none", "steps", "details", "all"] as const) {
    const u = new Ui({ input: "go\n/exit\n" });
    await u.run({ settings: JSON.stringify({ ui: { events: level } }), replies: [{ reply: "It is", stopReason: "max_tokens" }], claims: { maxTokens: 4000 } });
    expect(times(u.screen, "▸ " + LINE), level).toBe(level === "none" ? 0 : 1);
  }
  expect(page("app.js")).toContain('if (ev.cutOff && ev.agent === "main") step(ev, ev.cutOff, "", "steps");');
  expect(page("app.js")).toContain('(ev.stopReason === "done" && ev.error ? ": " + ev.error : "")');
});
