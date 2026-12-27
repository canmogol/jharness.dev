// Both programs in tmux, in windows of the same size, with the same home, workspace, recorded model and keys; whenever both are at rest, what tmux shows is
// compared: every line with its colors, and where the cursor is.
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Gen } from "../../test/support/gen.ts";

export type Step = { type: string } | { keys: string } | { size: [number, number] };
export interface Case { cols: number; rows: number; env: Record<string, string>; settings: Record<string, unknown>; trusted: boolean; args: string[];
  replies: Record<string, unknown>[]; steps: Step[] }
/** What tmux showed after a step: the rows with their colors and without, and the cursor. */
export interface Rest { readonly lines: string; readonly plain: string; readonly cursor: string }

const js = (code: string): string => "```js\n" + code + "\n```";
const TEXTS = [
  "The answer is **42**, as `answer()` says.", "# Plan\n\n1. Read the code\n2. Change it\n\n- one **bold** item\n- two with `code`\n\nDone.",
  "A longer paragraph that goes on for a while, so that a narrow window has to wrap it somewhere in the middle of a word or not, depending on its size and " +
    "on where the words end.",
  "```java\nclass A {\n  int x = 1; // a comment\n  String s = \"text\";\n}\n```\nThat is all.", "```diff\n--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n```",
  "Wide: 日本語のテキスト and emoji-free text — with a dash…",
  "~~~\nno language\n~~~\n\n> a quote\n\n| a | b |\n|---|---|\n| 1 | 2 |", "One line.\n\n\nAnother after blank ones.\n",
  "Escapes: \u001b[31mred\u001b[0m and \u0007 bell, a tab\there.",
  "```python\ndef f(x):\n    \"\"\"doc\"\"\"\n    return x + 1\n```", "", "   indented\n\ttabbed",
];
const CODE = [
  "api.readFile('a.txt')", "1 + 1", "api.listFiles('**')", "throw new Error('a mistake')", "const a = [1, 2, 3];\na.map(x => x * 2)",
  "api.todos([{text: 'read', status: 'done'}, {text: 'write', status: 'in_progress'}, 'test'])",
  "JSON.parse(api.spawnAgent('look around')).reply", "api.stat('b.txt')",
];
const WRITES = ["api.writeFile('a.txt', 'changed\\nlines\\n')", "api.editFile('src/App.java', 'return 41', 'return 42')", "api.deleteFile('b.txt')",
  "api.writeFile('new.md', '# New\\n')"];
/** Commands that show the same in both, whatever the machine. */
const COMMANDS = [
  "/help", "/context", "/diff", "/undo", "/clear", "/model", "/model claude", "/model nope", "/mode", "/mode plan", "/mode ask", "/mode accept-edits",
  "/mode x", "/events", "/events all", "/events none", "/events details",
  "/events steps", "/events loud", "/thinking", "/todos", "/todos add write more", "/todos done 1", "/todos remove 9", "/todos sub-7", "/agents",
  "/agents sub-1", "/stop", "/stop all", "/close", "/close idle", "/follow", "/follow all",
  "/follow main", "/follow sub-9", "/switch", "/switch main", "/switch sub-9", "/answer", "/answer x", "/network", "/network allow example.com",
  "/network deny *.ads.example", "/network remove example.com", "/network frob",
  "/network reload", "/plugins", "/plugins nope", "/plugins off", "/extensions", "/extensions commands", "/extensions agents", "/extensions skills review",
  "/extensions commands greet", "/extensions nope", "/processes",
  "/processes stop p1", "/copy", "/copy 1", "/copy code", "/copy 99", "/theme", "/theme dracula", "/theme nope", "/theme default", "/theme github-light",
  "/usage", "/reviewer", "/checks", "/checks on", "/lsp", "/lsp off", "/lsp x",
  "/mount", "/mount relative", "/unmount", "/rewind", "/rewind 0", "/rewind 77", "/hook-from-rule", "/hook-from-rule 9", "/compact", "/c-greet Bob",
  "/c-count a b", "/c-none", "/s-nope", "/a-nope", "/a-tester", "/unknown", "/", "/exten x",
];
// None with a backslash or a `!`: the original drops the one and expands the other.
const LINES = ["fix it", "hello there", "Explain @a.txt please", "two words", "read @gone.txt", "日本 text", "what about\ta tab"];
/** What is typed and taken away again, or completed: the prompt at rest. */
const EDITS = ["\x1bOA", "\x1bOA\x1bOA", "\x1bOB", "abc\x1bOD\x1bODX", "some words here\x17", "one\x1b\rtwo\x1b\rthree", "/mo\t", "/events \t", "/events \t\t",
  "@a\t", "/", "/\t", "\x1b[Z", "\x12fix", "text\x01begin ", "/ext\t \t", "x".repeat(130),
  "\x1b[200~pasted\nlines\n\x1b[201~", "/theme dr\t", "\x0c",
  "long line of words that goes on and on until the narrow window has to wrap it, and then some more words"];

/** Where nothing listens. No case may name a real server: the original takes its secrets from the user's own home whatever --home says, and would use them. */
const NOWHERE = "http://127.0.0.1:1", NO_KEY = "JHC_NO_SUCH_KEY";
/**
 * Why a case may not run, or null. Asked of every case before anything starts, and again by each run of each side. Only what is known here passes: a model is
 * one that nothing serves, with a key that doesn't exist, and no text names an address but 127.0.0.1's.
 */
export function refusal(c: Case): string | null {
  const only = (what: string, o: unknown, known: readonly string[]): string | null => {
    const more = Object.keys((o ?? {}) as object).find(k => !known.includes(k));
    return more === undefined ? null : `${what} "${more}" isn't one that a case may set`;
  };
  const elsewhere = (v: unknown): string | null => {
    if (typeof v === "object" && v !== null) { for (const x of Object.values(v)) { const no = elsewhere(x); if (no !== null) return no; } return null; }
    if (typeof v !== "string") return null;
    for (const [url] of v.matchAll(/[a-z][\w+.-]*:\/\/[^\s'"`)]*/gi)) {
      let u: URL | null;
      try { u = new URL(url); } catch { u = null; }
      if (u === null || !/^https?:$/.test(u.protocol) || u.hostname !== "127.0.0.1" || u.username !== "") return `it names the address ${url}`;
    }
    const remote = /[\w.-]+@[\w-]+\.[\w.-]+:/.exec(v);
    return remote ? `it names the address ${remote[0]}` : null;
  };
  const { models } = c.settings;
  for (const [name, m] of Object.entries((models ?? {}) as Record<string, Record<string, unknown>>))
    if (!new RegExp(`^${NOWHERE}(/|$)`).test(String(m["baseUrl"])) || m["apiKeyEnv"] !== NO_KEY) return `the model ${name} isn't one that nothing serves`;
  return only("setting", c.settings, ["ui", "agent", "models", "permissions"]) ?? only("variable", c.env, ["COLORTERM", "NO_COLOR"])
    ?? only("argument", Object.fromEntries(c.args.map(a => [a, 1])), ["--no-plugins"]) ?? elsewhere(c);
}
const checked = (c: Case): void => { const no = refusal(c); if (no !== null) throw new Error("this case may not run: " + no); };
export function made(g: Gen): Case {
  const cols = g.of([40, 50, 60, 79, 80, 82, 100, 120, 200]), rows = g.of([12, 16, 24, 30, 45]),
    env: Record<string, string> = g.below(3) > 0 ? { COLORTERM: "truecolor" } : g.below(4) === 0 ? { NO_COLOR: "1" } : {};
  const ui: Record<string, unknown> = {}, settings: Record<string, unknown> = { ui, agent: { autoTurns: 0 }, models: {
    claude: { provider: "anthropic", baseUrl: NOWHERE, apiKeyEnv: NO_KEY, retries: 0, model: "claude-sonnet-5-5" },
    local: { provider: "openai-compatible", baseUrl: NOWHERE + "/v1", apiKeyEnv: NO_KEY, retries: 0, model: "q" } } };
  if (g.below(3) === 0) ui["theme"] = g.of(["dracula", "github-light", "nope", "solarized-dark"]);
  if (g.below(4) === 0) ui["thinking"] = "show";
  if (g.below(4) === 0) ui["events"] = g.of(["none", "details", "all"]);
  // How long a turn takes decides whether the waiting line shows, which moves what is above it.
  if (g.below(4) > 0) ui["waitingLine"] = false;
  if (g.below(5) === 0) ui["statusLine"] = g.of<unknown>([false, ["model", "turn"], ["workspace", "mode"]]);
  if (g.below(3) === 0) settings["permissions"] = { mode: g.of(["accept-edits", "auto", "plan"]) };
  const replies: Record<string, unknown>[] = [], steps: Step[] = [], trusted = g.below(4) > 0;
  if (!trusted) steps.push({ keys: g.of(["n\r", "y\r", "maybe\rn\r"]) });
  for (let i = 3 + g.below(8); i > 0; i--) switch (g.below(9)) {
    case 0: case 1: case 2: steps.push({ type: g.of(COMMANDS) }, { keys: "\r" }); break;
    case 3: case 4: {
      steps.push({ type: g.of(LINES) }, { keys: "\r" });
      const thinking = g.below(4) === 0 ? { thinking: "Let me think.\nAbout this.\n" } : {}, lead = g.of(["", "Looking.\n", "Let me see:\n\n"]);
      const code = g.below(3);
      if (code === 1) replies.push({ reply: lead + js(g.of(CODE)), ...thinking }, { reply: g.of(TEXTS) });
      else if (code === 2) { replies.push({ reply: lead + js(g.of(WRITES)), ...thinking }, { reply: g.of(TEXTS) });
        steps.push({ keys: g.of(["y\r", "n\r", "what\ry\r", "a\r"]) }); }
      else replies.push({ reply: g.of(TEXTS), ...thinking });
      break;
    }
    case 5: case 6: steps.push({ keys: g.of(EDITS) }, { keys: "\x15\x0b" }); break;
    case 7: steps.push({ keys: g.of(EDITS) }, { keys: "\x03" }); break;
    case 8: steps.push({ size: [g.of([40, 60, 80, 100, 130]), g.of([12, 20, 24, 36])] }); break;
  }
  return { cols, rows, env, settings, trusted, args: g.below(4) === 0 ? ["--no-plugins"] : [], replies, steps };
}

const tmux = async (socket: string, ...args: string[]): Promise<string> => {
  const p = Bun.spawn(["tmux", "-u", "-L", socket, "-f", "/dev/null", ...args], { stdout: "pipe", stderr: "pipe",
    env: { PATH: process.env["PATH"]!, HOME: process.env["HOME"]!, LANG: "C.UTF-8", TERM: "xterm-256color",
    // Where the engine's memory limit comes from.
    ...Object.fromEntries(["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"].flatMap(k => process.env[k] ? [[k, process.env[k]!]] : [])) } });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  if (await p.exited !== 0) throw new Error(`tmux ${args[0]}: ${err}`);
  return out;
};
const quoted = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;
/** Masks a text that is another one on each side but as long, also where a row ends inside it. */
const masked = (s: string, what: string): string => what === "" ? s
  : s.replace(new RegExp([...what].map(c => c.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("\n?"), "g"), m => m.replace(/[^\n]/g, "#"));
/** What differs between two runs of one program: the names of its session and folders, and how long things took. */
const normal = (s: string, names: readonly string[]): string => names.reduce(masked, s)
  // The original draws a rule with the terminal's own line characters, which tmux gives as letters between two controls (left out below).
  .replace(/q{10,}/g, m => "─".repeat(m.length))
  .replace(/(\d+m )?\b\d+(\.\d+)? (?:ms|s)\b/g, "N s").replace(/\b(\d+m )?\d+s\b/g,
    "Ns").replace(/(durationMs|loadMs|waitedMs|contextTokens|pid|tokens)(\\?"):\d+/g, "$1$2:N").replace(/~?\d+% of/g, "N% of")
  .replace(/about [\d,]+ of/g, "about N of").replace(/[ \t]+$/gm, "")
  // Of a name whose beginning is off the screen.
  .replace(/^(⟨[^⟩]*⟩)?[\w#/-]*\.(\n?)jsonl/, "$1#.$2jsonl");

/** The colors only where something shows: what a blank would be painted in, and in which order a terminal was told, doesn't matter. */
function painted(ansi: string): string {
  const on = new Set<string>();
  let out = "", shown = "";
  // Each group of codes: what turns it off, and those that it holds.
  const of = (c: string): string => /^(38|3[0-7]|9[0-7])/.test(c) ? "fg" : /^(48|4[0-7]|10[0-7])/.test(c) ? "bg" : c, fg = new Map<string, string>();
  for (const [part, codes] of ansi.matchAll(/\x1b\[([0-9;:]*)m|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|[^]/g)) {
    if (codes === undefined) {
      if (part.length > 1) continue;
      const now = [...on, ...fg.values()].sort().join(" ");
      if (!/\s/.test(part) && now !== shown) { out += `⟨${now}⟩`; shown = now; }
      out += part;
      continue;
    }
    for (const c of codes.match(/[34]8[;:](?:2[;:]+\d+[;:]\d+[;:]\d+|5[;:]\d+)|\d+/g) ?? ["0"]) {
      if (c === "0") { on.clear(); fg.clear(); }
      else if (c === "22") { on.delete("1"); on.delete("2"); }
      else if (/^2[3-9]$/.test(c)) on.delete(String(Number(c) - 20));
      else if (c === "39") fg.delete("fg");
      else if (c === "49") fg.delete("bg");
      else if (of(c) === c) on.add(c); else fg.set(of(c), c);
    }
  }
  return out;
}
export interface Side { readonly name: "o" | "p"; readonly program: string }
/** A case that would reach a real server, had it run (PLANT=address). */
export const abroad = (c: Case): Case => ({ ...c, settings: { ...c.settings, models: { claude: { provider: "anthropic", model: "claude-sonnet-5-5" } } },
  steps: [{ type: "/model claude" }, { keys: "\r" }] });
export class Runs {
  constructor(private readonly socket: string) {}
  async start(): Promise<void> { await tmux(this.socket, "new-session", "-d", "-s", "base", "-x", "80", "-y", "24", "sleep 100000");
    await tmux(this.socket, "set-option", "-g", "remain-on-exit", "on"); }
  /** The folders of the runs; a program that was just ended may write a last file after they were removed. */
  readonly #folders: string[] = [];
  async stop(): Promise<void> {
    await tmux(this.socket, "kill-server").catch(() => {});
    await Bun.sleep(1000);
    for (const f of this.#folders) rmSync(f, { recursive: true, force: true });
  }
  async run(c: Case, id: string, side: Side, wait: (n: number) => Promise<void> = async () => {}): Promise<Rest[]> {
    checked(c);
    const at = `/tmp/jhc-${id}-${side.name}`, home = join(at, "home"), ws = join(at, "ws"),
      put = (f: string, text: string, mode = 0o600): void => { mkdirSync(dirname(join(at, f)), { recursive: true });
      writeFileSync(join(at, f), text, { mode }); };
    this.#folders.push(at);
    rmSync(at, { recursive: true, force: true });
    try {
      mkdirSync(join(home, ".jharness/sessions"), { recursive: true, mode: 0o700 });
      put("ws/a.txt", "hello\nworld\n", 0o644);
      put("ws/b.txt", "to go\n", 0o644);
      put("ws/src/App.java", "class App {\n  int answer() { return 41; }\n}\n", 0o644);
      put("ws/AGENTS.md", "# Rules\n\n- Never edit package-lock.json by hand.\n- Always run the tests.\n", 0o644);
      put("home/.jharness/settings.json", JSON.stringify(c.settings));
      put("home/.jharness/commands/greet.md", "---\ndescription: say hello\n---\nSay hello to $ARGUMENTS.\n");
      put("home/.jharness/commands/count.js", "// counts\nfunction run(args) { return {print: 'count: ' + args.split(' ').length}; }\n");
      put("home/.jharness/skills/review/SKILL.md", "---\nname: review\ndescription: review the changes\n---\nLook for bugs.\n");
      put("home/.jharness/agents/tester/agent.json", '{"description":"tests things"}');
      if (c.trusted) put("home/.jharness/trusted.json", JSON.stringify({ projects: { [ws]: { trusted: true, tools: {} } } }));
      put("r.jsonl", [...c.replies, { reply: "No more." }, { reply: "No more." }].map(r => JSON.stringify(r) + "\n").join(""));
      const s = `${id}-${side.name}`,
        run = [side.program, ...side.name === "o" ? ["-Duser.home=" + home] : [], "--home", home, "--cwd", ws, "--replay", join(at, "r.jsonl"),
        ...c.args].map(quoted).join(" ");
      const env = Object.entries({ TERM: "xterm-256color", LANG: "C.UTF-8", ...c.env }).map(([k, v]) => `${k}=${v}`).join(" ");
      await tmux(this.socket, "new-session", "-d", "-s", s, "-x", String(c.cols), "-y", String(c.rows), `env -u COLORTERM -u NO_COLOR ${env} ${run}`);
      const rests: Rest[] = [];
      try {
        rests.push(await this.#rest(s, home, true));
        for (const [n, step] of c.steps.entries()) {
          await wait(n);
          if ("size" in step) await tmux(this.socket, "resize-window", "-t", s, "-x", String(step.size[0]), "-y", String(step.size[1]));
          // In one write, as a paste or fast fingers.
          else for (const part of ("type" in step ? step.type : step.keys).split(/(?<=\r)/)) {
            await tmux(this.socket, "send-keys", "-t", s, "-H", ...[...Buffer.from(part)].map(b => b.toString(16).padStart(2, "0")));
            if (part.endsWith("\r")) rests.push(await this.#rest(s, home));
          }
          rests.push(await this.#rest(s, home));
        }
      } finally { await tmux(this.socket, "kill-session", "-t", s).catch(() => {}); }
      return rests;
    } finally { rmSync(at, { recursive: true, force: true }); }
  }
  /** What shows once nothing changes any more and no turn runs. */
  async #rest(s: string, home: string, first = false): Promise<Rest> {
    let last = "", since = performance.now();
    for (const end = since + 12_000; ;) {
      const [ansi, cursor] = await Promise.all([tmux(this.socket, "capture-pane", "-p", "-e", "-t", s).then(t => t.replace(/[\x0e\x0f]/g, "")),
        tmux(this.socket, "display-message", "-p", "-t", s, "#{cursor_x},#{cursor_y} #{pane_dead}")]), now = ansi + cursor;
      if (now !== last) { last = now; since = performance.now(); }
      // eslint-disable-next-line no-control-regex
      const plain = ansi.replace(/\x1b\[[0-9;:]*m/g, "").replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, ""),
        asks = /\[n\] no[^\n]*: ?$/.test(plain.trimEnd().split("\n").findLast(l => l.includes("[n] no")) ?? "");
      const busy = !asks && /working \d|waiting for the model|Esc stops$/m.test(plain) || first && plain.trim() === "" || /don't trust: (y|n)$/m.test(plain);
      if (!busy && performance.now() - since > 350 || performance.now() > end) {
        const [log = ""] = [...new Bun.Glob("*/s-*.jsonl").scanSync({ cwd: join(home, ".jharness/sessions"), onlyFiles: true })],
          [folder = "", file = ""] = log.split("/");
        const names = [file.replace(/(\.bodies)?\.jsonl$/, ""), folder, basename(dirname(home))];
        return { lines: normal(painted(ansi), names), plain: normal(plain, names), cursor: cursor.trim() };
      }
      await Bun.sleep(50);
    }
  }
}
/**
 * Whether two rests are alike. Where the waiting line came and went, or the window got another size, empty rows and the rests of old rules may lie elsewhere:
 * only what is written counts then.
 */
export function alike(c: Case, n: number, a: Rest | undefined, b: Rest | undefined): boolean {
  // A screen with nothing on it is a program that failed, on both sides too.
  if (!a?.plain.trim() || !b?.plain.trim()) return false;
  if (a.lines === b.lines && a.cursor === b.cursor) return true;
  // Shift+Tab while a question is asked: the original draws its own prompt in the question's place, though the question goes on.
  const asked = (r: Rest): string => r.plain.replace(/(▸ (?:mode [a-z-]+|plan mode on)\n)(?:─+\n>|\[y\][^\n]*(?:\n[^\n]*no:)?)/g, "$1>");
  if (asked(a) !== a.plain && asked(a).trim().slice(-300) === asked(b).trim().slice(-300)) return true;
  let at = 0, resized = false;
  for (const s of c.steps) { if (at >= n) break; if ("size" in s) { resized = true; at++;
    } else at += 1 + [...("type" in s ? s.type : s.keys)].filter(k => k === "\r").length; }
  // Durations in the lines of events have more or fewer digits, which moves the ends of the rows.
  const flat = (r: Rest): string => r.lines.replace(/\n/g, "").replace(/\d+/g, "N").replace(/⟨[^⟩]*⟩|─+|\s+/g, "");
  if (a.plain.includes("· [main]") && flat(a).slice(-600) === flat(b).slice(-600)) return true;
  const waited = (c.settings["ui"] as Record<string, unknown>)["waitingLine"] !== false,
    written = (r: Rest): string[] => r.plain.split("\n").map(l => l.replace(/[─q]{2,}$|─$/, "").replace(/^[\s─q]*$/, "").replace(/\s+/g, ""));
  if (!resized && !waited) return false;
  // Text that was wrapped by the terminal there is wrapped anew, and by the original isn't. The taller one's first rows may have gone off the other's top.
  const [short, long] = [written(a), written(b)].sort((x, y) => x.join("").length - y.join("").length) as [string[], string[]], rest = short.join("");
  if (long.join("") === rest) return true;
  if (rest === "" || !long.join("").endsWith(rest)) return false;
  // What is missing went off the top: the rest stands higher there by at least as many rows. After a loss it would be where it was.
  let left = long.join("").length - rest.length, gone = 0;
  while (left > 0 && left >= long[gone]!.length) left -= long[gone++]!.length;
  // Of a row that is there in part, the names were masked in another way.
  const first = long.findIndex((l, i) => i >= gone && l !== "");
  return first - short.findIndex(l => l !== "") >= gone;
}
export const copyPrograms = (from: string, to: string): void => { for (const f of ["jharness-engine", "jsbox"]) cpSync(join(from, f), join(to, f)); };
