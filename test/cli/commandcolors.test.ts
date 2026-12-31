// The colors of /agents and /usage (spec 259), and of /checks, /lsp, /network, /plugins, /processes, /reviewer and /view (spec 243): each state in its role, in every form of each command; the same
// words and line breaks without color; and nothing from outside that can take a state's color.
import { afterEach, describe, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import type { Session } from "../../src/agent/session.ts";
import type { PluginInfo, SessionPlugins, SubagentInfo } from "../../src/agent/sessionparts.ts";
import { pieces } from "../../src/cli/commandstyle.ts";
import { ReviewerStatus } from "../../src/cli/reviewerstatus.ts";
import type { Viewer } from "../../src/cli/seams.ts";
import { Styler } from "../../src/cli/styler.ts";
import { GROUPED, width, withoutColors } from "../../src/cli/width.ts";
import * as Themes from "../../src/config/themes.ts";
import type { Fields } from "../../src/events/json.ts";
import { words, type Line } from "../../src/events/pieces.ts";
import { js, type Setup } from "../agent/opened.ts";
import { cleanUp, dir, file } from "../support/help.ts";
import { AGENTS, HOSTILE, LONG } from "./agentrows.ts";
import { HOLD, Ui, type Key, type UiOptions } from "./ui.ts";

afterEach(cleanUp);
const RESET = "\x1b[0m", STYLER = Object.assign(new Styler(true, true), { theme: Themes.builtIn().get("dracula")! }), C = STYLER.codes!;
type Role = "heading" | "code" | "dim" | "step" | "warning" | "error";
const shown = (s: string): string => s.replaceAll("\x1b", "␛");
/** Each text whole in its role: its color right before it, the end of it right after. */
const painted = (sc: string, all: Partial<Record<Role, readonly string[]>>): void => {
  for (const [role, texts] of Object.entries(all)) for (const t of texts) expect(shown(sc), role).toContain(shown(C[role as Role] + t + RESET));
};
const SETTINGS = { ui: { theme: "dracula" }, permissions: { mode: "auto" } };
interface How extends Setup, Pick<UiOptions, "columns" | "viewer"> { readonly plugged?: Partial<SessionPlugins>;
  readonly agents?: readonly SubagentInfo[]; readonly more?: Fields;
  /** Before anything is typed. */
  readonly first?: (s: Session) => void }
/** What a live terminal gets for these inputs, each typed once the one before is done. */
async function run(input: readonly string[], { columns = 600, viewer, plugged, agents, first, more = {}, color = true, ...setup }: How & { readonly color?: boolean } = {}):
  Promise<string> {
  const keys: Key[] = input.flatMap((i): Key[] => [i + "\r", () => settled()]), env: Record<string, string> = { COLORTERM: "truecolor",
    ...color ? {} : { NO_COLOR: "1" } };
  const u: Ui = new Ui({ keys: [...keys, "/exit\r"], columns, env: n => env[n], ...viewer && { viewer } }), settled = u.settled();
  return u.run({ settings: JSON.stringify({ ...SETTINGS, ...more }), ...setup }, { before: ({ session }) => {
    first?.(session);
    if (agents) session.subagents!.list = () => [...agents];
    if (plugged) session.plugins = { list: () => [], errors: new Map(), pending: async () => [], reload: async () => [], pick: () => null, toggle: () => {},
      awaitIdle: async () => true, close: async () => {}, held: () => [], owns: () => false, ...plugged } as SessionPlugins;
  } });
}
/** The text without what differs from run to run: folders, times and ports. */
const steady = (sc: string): string => sc.replace(/\x1b(?:\[[0-9;?>=]*[a-zA-Z]|[78=>D])/g, "").replace(/\/[^ ]*\/(home|ws)\b/g, "/$1")
  .replace(/\d+\.\d s|\d\d:\d\d(:\d\d)?|\b\d+s\b/g, "TIME").replace(/\bbjh-\w+/g, "TMP");
/** The lines that belong to what the commands printed: without the prompt, which is drawn again and again, and the status rows under it. */
const said = (sc: string, ...starts: string[]): string[] => steady(sc).split("\n").filter(l => starts.some(s => l.startsWith(s)));

const TOOLS = {
  gitv: { description: "git checks", executable: "git", proxy: "none", operations: { version: { args: ["--version"] },
    bad: { args: ["rev-parse", "--verify", "no-such-ref-164"] } } },
  nap: { description: "sleeps", executable: "sleep", proxy: "none", operations: { long: { args: ["60"] }, short: { args: ["0"] }, broken: { args: ["x"] } } },
};
const tools = { trusted: true, before: ({ home }: { home: string }) => {
  for (const [name, t] of Object.entries(TOOLS)) file(join(home, `.jharness/tools/${name}.json`), JSON.stringify(t));
} };
const CHECKS = { checks: { afterEdit: [{ tool: "gitv", op: "version", paths: ["*.txt"] }], beforeDone: [{ tool: "gitv", op: "bad",
  label: "x · passed in 1.0 s" }],
  maxContinues: 0 } };
const EDITS = [js("api.writeFile('a.txt', 'new')"), "Done."];
const USAGE = "Usage: ";

/** The rows of /agents, with their colors. */
const agentRows = (sc: string): string[] => sc.replace(HOLD, "").replaceAll("\r", "").split("\n").map(l => l.slice(Math.max(0, l.indexOf(C.code + "sub-"))))
  .filter(l => l.startsWith(C.code + "sub-") && /\d+s {2}/.test(withoutColors(l)));
describe("/agents", () => {
  const ROLES: Record<string, Role> = { running: "step", waiting: "warning", done: "dim", "done*": "dim", stopped: "dim", interrupted: "dim", "error*": "error", no_action: "error",
    "max_steps*": "error" };
  test("each status has its color, and the rest theirs", async () => {
    const sc = await run(["/agents", "/agents sub-1", "/agents sub-99"], { agents: AGENTS }), rows = agentRows(sc);
    expect(rows).toHaveLength(AGENTS.length);
    for (const [i, a] of AGENTS.entries()) {
      const status = a.status + (a.background ? "" : "*"), open = a.status === "running" || a.status === "waiting" ? "" : a.open ? "idle" : "closed";
      expect(shown(rows[i]!)).toStartWith(shown(`${C.code}${a.name}${RESET}${" ".repeat(10 - a.name.length)}${C[ROLES[status]!]}${status}${RESET}` +
        `${" ".repeat(13 - status.length)}${open === "" ? "" : C.dim + open + RESET}${" ".repeat(8 - open.length)}${String(a.steps).padStart(5)}  ${a.mode}`));
    }
    painted(sc, { heading: ["NAME      STATUS       OPEN    STEPS  MODE          AGENT         MODEL           TIME  TASK", "Last 0 of 0 events of ", ":"],
      code: ["/agents NAME", "/follow NAME", "/stop NAME", "/close NAME", "sub-1", "jharness log --agent sub-1"],
      dim: ["* ran in the foreground. ", " shows one's events, ", " watches one live, ", " stops one, ", " closes an idle one.", " shows all)"],
      error: ["No subagent sub-99 in this session. Subagents: " + AGENTS.map(a => a.name).join(", ") + "."] });
    painted(await run(["/agents"]), { dim: ["No subagents in this session."] });
  });
  test("a group alone, and what it says when it is empty", async () => {
    const names = (sc: string): string => agentRows(sc).map(r => withoutColors(r).split(" ")[0]).join(" "), all = String(AGENTS.length);
    for (const [group, want] of [["active", "sub-1 sub-2"], ["done", "sub-3 sub-4 sub-10"], ["failed", "sub-5 sub-6 sub-7 sub-8 sub-9"]] as const) {
      const sc = await run([`/agents ${group}`], { agents: AGENTS });
      expect(names(sc)).toBe(want);
      expect(said(sc, `${want.split(" ").length} of `)).toEqual([`${want.split(" ").length} of ${all} subagents; /agents lists all.`]);
    }
    const one = await run(["/agents active", "/agents failed"], { agents: [AGENTS[2]!] });
    expect(said(one, "No ")).toEqual(["No active subagents; /agents lists all 1.", "No failed subagents; /agents lists all 1."]);
    painted(await run(["/agents active"]), { dim: ["No subagents in this session."] });
    // A custom agent of that name goes first: its events, not the group.
    const named = await run(["/agents done"], { agents: [{ ...AGENTS[2]!, customAgent: "done" }, AGENTS[3]!] });
    expect(said(named, "Last ")).toEqual(["Last 0 of 0 events of sub-3 (jharness log --agent sub-3 shows all):"]);
    expect(agentRows(named)).toEqual([]);
  });
  test("a status that isn't known counts as failed, and what comes from outside has no color", async () => {
    const sc = await run(["/agents"], { agents: [{ ...AGENTS[0]!, status: "lost" }, AGENTS.at(-1)!] }), rows = agentRows(sc);
    painted(sc, { error: ["lost"] });
    expect(sc).not.toContain("\u202e");
    expect(shown(rows[1]!), "plain to its end").toEndWith("ask           a-very-long…  a-very-long…     10s  \\e[31m\\u202e error running");
    expect(HOSTILE).toContain("\x1b");
  });
  test("a task gets the room that the row leaves, and is whole where it fits", async () => {
    const wide = "\u4f60\u597d ".repeat(30).trim(), agents = [AGENTS[4]!, { ...AGENTS[4]!, task: wide }, { ...AGENTS[4]!, steps: 1_234_567 }, AGENTS[2]!];
    for (const columns of [100, 200, 250, 600]) {
      const rows = agentRows(await run(["/agents"], { agents, columns })).map(withoutColors), [long, chinese, more, short] = rows;
      expect(rows, String(columns)).toHaveLength(4);
      const at = short!.indexOf("task 3");
      expect(long!.slice(at)).toBe(LONG.length <= columns - 1 - at ? LONG : LONG.slice(0, columns - 2 - at) + "…");
      // Two columns for each letter: at 200 it would fit by its letters alone.
      if (columns >= 250) expect(chinese).toEndWith(wide); else expect(width(chinese!, GROUPED)).toBeWithin(columns - 3, columns);
      expect(more!.length).toBe(Math.min(columns - 1, at + 2 + LONG.length));
      expect(short!.slice(at)).toBe("task 3");
    }
  }, 30_000);
  test("a wide model's name takes from the task's room, and a narrow window leaves the task 8 columns", async () => {
    const agents = [{ ...AGENTS[4]!, model: "\u6a21\u578b".repeat(6) }, AGENTS[4]!], [wide, plain] = agentRows(await run(["/agents"], { agents, columns: 200 })).map(withoutColors);
    expect([wide, plain].map(r => width(r!, GROUPED))).toEqual([199, 199]);
    const narrow = said(await run(["/agents"], { agents: [AGENTS[4]!], columns: 80 }), "sub-5", "Read").join(" ");
    expect(narrow, "wrapped at a word").toEndWith(" " + LONG.slice(0, 7) + "…");
  });
});

describe("/usage", () => {
  const replies = [{ reply: js("api.spawnAgent('one')"), inputTokens: 1000, outputTokens: 100 }, "One done.", "Done."];
  test("titles, names and notes; the numbers and the total are plain", async () => {
    const sc = await run(["/usage", "go", "/usage"], { replies });
    painted(sc, { heading: ["Usage this session:", "AGENT  REQUESTS  INPUT  OUTPUT  CACHE-READ  CACHE-WRITE  COST"], code: ["main", "sub-1"],
      dim: ["No model requests yet.", "INPUT is the whole prompt, cached tokens included.",
        '3 requests have no price: set "price" in their model profiles, in US dollars per million tokens.'] });
    for (const row of [`${C.code}main${RESET}   2         1,000`, `${C.code}sub-1${RESET}  1         0`])
      expect(shown(sc)).toContain(shown(row));
    expect(said(sc, "total")).toEqual(["total  3         1,000  100     0           0            -"]);
    for (const code of Object.values(C)) if (typeof code === "string") expect(sc).not.toContain(code + "total");
  });
  test("an agent's name is escaped, and in one color to its end", async () => {
    const sc = await run(["/usage"], { first: s => { s.bus.publish({ agent: HOSTILE, turn: 1 }, "model.completed",
      { provider: "replay", model: "m", text: "", stopReason: "end", inputTokens: 5, outputTokens: 1 }); } });
    painted(sc, { code: ["\\e[31m\\u202e error"] });
    expect(sc).not.toContain("\u202e");
  });
});

describe("/agents and /usage without color", () => {
  test("the words and lines are the same, in a wide and a narrow window", async () => {
    const replies = [js("api.spawnAgent('one')"), "One done.", "Done."];
    for (const columns of [600, 120, 70]) {
      const both = async (color: boolean): Promise<string> => await run(["/agents", "/agents sub-1", "/agents sub-99"], { agents: AGENTS, columns, color }) +
        await run(["/usage", "go", "/usage"], { replies, columns, color }), [colored, plain] = [await both(true), await both(false)];
      for (const [, code] of plain.matchAll(/\x1b\[([0-9;]*)m/g)) expect(["", "0"], "a color with NO_COLOR").toContain(code!);
      const starts = ["NAME", "sub-", "* ran", "Last ", "No ", "Usage", "AGENT", "main ", "total", "INPUT", "3 requests", "a-very", "task", "TIME", "closes", "closing", "opus"],
        lines = said(plain, ...starts);
      expect(lines.length).toBeGreaterThan(20);
      expect(said(colored, ...starts)).toEqual(lines);
    }
  }, 60_000);
});

describe("/checks", () => {
  test("each result has its color, and a check's name has none of theirs", async () => {
    const sc = await run(["/checks", "go", "/checks", "/checks off", "/checks", "/checks on", "/checks maybe"], { ...tools, more: CHECKS, replies: EDITS });
    painted(sc, { heading: ["Checks", "After a step that changed files (checks.afterEdit):", "Before the turn ends (checks.beforeDone):"],
      code: ["gitv version", "x · passed in 1.0 s"], step: ["on", "passed", "Checks are on."], error: ["failed"],
      warning: ["off for this session", USAGE + "/checks [on|off]"], dim: [" (*.txt)", "not run yet"] });
    painted(sc, { step: ["Checks are off for this session; /checks on starts them again."] });
  });
  test("one that couldn't run", async () => {
    const sc = await run(["go", "/checks"], { ...tools, replies: EDITS, more: { checks: { beforeDone: [{ tool: "nosuch", op: "x" }], maxContinues: 0 } } });
    expect(shown(sc)).toContain(shown(`  ${C.code}nosuch x${RESET} · ${C.error}error${RESET}${C.dim} in `));
  });
  test("none set", async () => {
    const sc = await run(["/checks", "/checks on"]);
    expect(shown(sc).split(shown(C.dim + "No checks are set. ")).length - 1).toBe(2);
  });
});

describe("/lsp", () => {
  const servers = (more: Fields = {}): Fields => ({ languageServers: { fake: { command: "no-such-program-243", files: ["*.fake"] },
    quiet: { command: "sh", files: ["*.quiet"], enabled: false }, idle: { command: "sleep", files: ["*.idle"] }, ...more } });
  test("a server's state, on, off and a wrong word", async () => {
    const sc = await run(["/lsp", "/lsp off", "/lsp", "/lsp on", "/lsp maybe"], { trusted: true, more: servers() });
    painted(sc, { heading: ["Language servers"], code: ["fake (no-such-program-243)", "idle (sleep)"],
      dim: [" (languageServers in settings; /lsp off turns them off for this session)", "turned off in settings", "starts when the agent edits *.idle"],
      warning: ["no-such-program-243 not found on PATH", "off for this session", USAGE + "/lsp [on|off]"],
      step: ["Language servers are on; each starts when the agent edits a file it checks.",
        "Language servers are off for this session; /lsp on turns them on again."] });
  });
  test("an untrusted project", async () => {
    painted(await run(["/lsp", "/lsp on", "/lsp off"], { trusted: false, more: servers() }),
      { warning: ["Language servers don't start in an untrusted project: they may run its code. Trust the project to use them.",
        "Language servers are on; each starts when the agent edits a file it checks."],
      step: ["Language servers are off for this session; /lsp on turns them on again."] });
  });
});

describe("/network", () => {
  const RULES = "default ask\nallow good.example.com:443\ndeny *.ads.example.com\nallow 10.0.0.0/8\n",
    withRules = (general: string, project = ""): Setup["before"] => ({ home, root }) => {
      file(join(home, ".jharness/network.rules"), general);
      if (project !== "") file(join(root, ".jharness/network.rules"), project);
    };
  test("what is allowed, denied and asked", async () => {
    const sc = await run(["/network"], { trusted: true, before: withRules(RULES, "allow p.example.com\n") });
    painted(sc, { heading: ["General rules:", "Project rules:", "Model endpoints, allowed automatically:",
      "Built-in denies (unless an allow names the address):", "Allowed for this session:"],
      step: ["allow"], error: ["deny"], warning: ["ask"], code: ["good.example.com:443", "*.ads.example.com", "10.0.0.0/8", "p.example.com", "127.0.0.0/8"],
      dim: ["none"] });
    expect(shown(sc)).toContain(shown(`  ${C.step}allow${RESET} ${C.code}p.example.com${RESET}`));
  });
  test("lines of a project that isn't trusted don't look as if they counted", async () => {
    const sc = await run(["/network", "/network allow x.org --project"], { trusted: false, before: withRules("default allow\n",
      "allow p.example.com\ndeny q.example.com\n") });
    painted(sc, { warning: [" (project not trusted: only deny lines count)"], dim: ["allow p.example.com"], error: ["deny",
      "This project isn't trusted, so its rules file can't be edited with --project; edit the general file instead."], code: ["q.example.com"] });
    expect(shown(sc)).toContain(shown(`  default ${C.step}allow${RESET}`));
  });
  /** `/network`'s default lines, the general file's first: whether each is dim or has its action's color. */
  const defaults = async (how: How): Promise<string[]> => [...(await run(["/network"], how)).replace(HOLD, "").matchAll(/^ {2}(.*)default (.*)$/gm)]
    .map(([, before = "", after = ""]) => (before === C.dim ? "dim" : (["step", "warning", "error"] as const).find(r => after.startsWith(C[r]))) + " " +
      withoutColors(after));
  test("a default line that decides nothing is dim", async () => {
    const of = (general: string, project: string, how: How = {}): Promise<string[]> => defaults({ trusted: true, ...how, before: withRules(general, project) }),
      linked = (project: string): Promise<string[]> => defaults({ trusted: true, before: ({ home, root }) => {
        file(join(home, ".jharness/network.rules"), "default ask\n");
        file(join(root, "shared.rules"), project);
        symlinkSync("../shared.rules", join(dir(root, ".jharness"), "network.rules"));
      } });
    expect(await of("default allow\n", "default deny\n"), "the trusted project's").toEqual(["dim allow", "error deny"]);
    expect(await of("default allow\n", "default deny\n", { trusted: false }), "the user's").toEqual(["step allow", "dim deny"]);
    expect(await of("default allow\n", "default ask\n", { trusted: false })).toEqual(["step allow", "dim ask"]);
    expect(await of("default ask\n", "allow p.example.com\n"), "a project without one").toEqual(["warning ask"]);
    expect(await linked("default deny\n"), "a stricter one behind a link counts").toEqual(["dim ask", "error deny"]);
    expect(await linked("default allow\n"), "a looser one doesn't").toEqual(["warning ask", "dim allow"]);
    expect(await of("default allow\n", "default deny\n", { more: { offline: true } }), "offline none does").toEqual(["dim allow", "dim deny"]);
  }, 30_000);
  test("the changes, and what they refuse", async () => {
    const sc = await run(["/network", "/network allow a.example.com", "/network deny b.example.com", "/network remove a.example.com",
      "/network remove no.example.com", "/network allow bad!", "/network allow", "/network reload", "/network frob"], { trusted: true });
    painted(sc, { dim: ["(none)"], step: ["Network rules reloaded."], warning: [USAGE + "/network allow HOST|*.SUFFIX|IP|CIDR[:PORT] [--project]",
      USAGE + "/network [list|allow X|deny X|remove X|reload] [--project]"] });
    for (const [role, start] of [["step", 'Added "allow a.example.com" to '], ["step", 'Added "deny b.example.com" to '], ["step", "Removed 1 line(s) from "],
      ["warning", "No rule names no.example.com in "], ["error", 'bad host "bad!"']] as const) expect(shown(sc)).toContain(shown(C[role] + start));
  });
});

describe("/processes", () => {
  test("running, stopped, ended and failed", async () => {
    const start = (op: string): string => `api.tool('nap', {op: '${op}', background: true, waitFor: 'nothing'});`;
    const sc = await run(["/processes", "/processes stop all", "go", "/processes", "/processes stop p1", "/processes stop p9", "/processes stop all",
      "/processes",
      "/processes stop", "/processes nope"], { ...tools, replies: [js(`${start("short")} ${start("broken")}
      for (let i = 0; i < 2; i++) api.tool('nap', {op: 'long', background: true}); 'started'`), "Started."] });
    painted(sc, { dim: ["No background processes. The agent starts one with api.tool(NAME, {op, background: true}).", "No background process is running."],
      step: ["Stopped p1.", "Stopped p3, p4."], warning: [USAGE + "/processes stop ID|all",
        USAGE + "/processes [stop ID|all]"] });
    expect(shown(sc)).toContain(shown(C.error + "/processes: no background process p9"));
    for (const [role, status] of [["step", "running "], ["dim", "exited (0)"], ["error", "exited (1)"], ["dim", "stopped "]] as const)
      expect(shown(sc)).toContain(shown(`| ${C[role]}${status}`));
  }, 30_000);
});

const PLUGIN: PluginInfo = { name: "note", scope: "user", description: "notes", status: "on", tools: ["git"], events: ["turn.completed"], runs: 3, allowed: 2,
  asked: 0, refused: 0, calls: [], waiting: "", line: "ready", rows: [{ text: "one" }], actions: [{ id: "ask", label: "Ask", kind: "send" }], error: "" };
const plugged = (...all: Partial<PluginInfo>[]): Partial<SessionPlugins> => ({ list: () => all.map(p => ({ ...PLUGIN, ...p })) });
describe("/plugins", () => {
  test("the status, the counts and the calls of each", async () => {
    const sc = await run(["/plugins"], { plugged: { ...plugged({}, { name: "quiet", status: "off", allowed: 0 }, { name: "broken", status: "failed",
      refused: 4 },
      { name: "waits", waiting: "git push", asked: 1, calls: [{ api: "git", summary: "status", status: "ok" }, { api: "git", summary: "→ ok",
        status: "denied" }] }),
      errors: new Map([["~/.jharness/plugins/bad/", "plugin.json is not JSON"]]) } });
    painted(sc, { code: ["waits", "ask"], step: ["ok", "2"], error: ["denied", "4", "  ~/.jharness/plugins/bad/: plugin.json is not JSON"], dim: ["0"],
      warning: ["  waits is waiting for you: git push (/answer plugin-waits)", "1"] });
    for (const [role, status] of [["step", "on "], ["dim", "off "], ["error", "failed "], ["warning", "on, asking"]] as const)
      expect(shown(sc)).toContain(shown(`| ${C[role]}${status}`));
    expect(shown(sc)).toContain(shown(` called git → ok → ${C.error}denied${RESET}`));
  });
  test("one of them", async () => {
    const sc = await run(["/plugins note"], { plugged: plugged({ status: "failed", error: "boom", waiting: "git push",
      calls: [{ api: "git", summary: "status", status: "ok" }] }) });
    painted(sc, { heading: ["note", "api:", "events:", "recent calls:"], error: ["failed", "  last error: boom"], step: ["ok"],
      code: ["/plugins note ask", "git", "turn.completed"], dim: [" · user · notes", " (fills your input)"],
      warning: ["  waiting for you: git push (/answer plugin-note)"] });
  });
  test("what is done and what isn't", async () => {
    const sc = await run(["/plugins off note", "/plugins on note", "/plugins note redo", "/plugins reload", "/plugins nope", "/plugins off nope",
      "/plugins off",
      "/plugins a b c"], { plugged: { ...plugged({}), toggle: name => { if (name !== "note") throw new Error("no plugin " + name); } } });
    painted(sc, { step: ["Plugin note is off.", "Plugin note is on.", "Plugin note runs redo."], dim: ["Plugins: nothing changed since they loaded; 1 runs."],
      error: ["No plugin nope. Known: note.", "no plugin nope"], warning: [USAGE + "/plugins off|on NAME",
        USAGE + "/plugins [NAME [ACTION]] | off|on NAME | reload"] });
  });
  test("none, and off for the session", async () => {
    painted(await run(["/plugins"], { plugins: true }),
      { dim: ["No plugins. Add .jharness/plugins/NAME/ or ~/.jharness/plugins/NAME/ with plugin.json and plugin.js, then /plugins reload."] });
    painted(await run(["/plugins"]), { dim: ["No plugins: plugins are off for this session (--no-plugins, or a -p run)."] });
  });
});

const REVIEWER = { reviewer: { enabled: true, model: "local" } };
describe("/reviewer", () => {
  const ready = (model: string, more: Fields = {}): Fields => ({ type: "reviewer.ready", model, url: "https://api.example.com/v1/systemone", askBelow: 0.6,
    denyBelow: 0.02,
    timeoutMs: 10_000, onError: "ask", checks: true, askBelowByKind: { build: 0.15 }, ...more });
  const of = (...events: Fields[]): string => ReviewerStatus.of(events).lines().map(l => pieces(STYLER, l)).join("\n");
  const verdict = (outcome: string): Fields => ({ type: "review.verdict", outcome, durationMs: 400 }), failed: Fields = { type: "review.failed",
    api: "editFile",
    error: "HTTP 500", durationMs: 30 };
  test("off, and one that can't run yet", async () => {
    const sc = await run(["/reviewer"]);
    expect(shown(sc)).toContain(shown(C.dim + "The action reviewer is off. Turn it on in "));
    painted(await run(["/reviewer"], { more: REVIEWER }), { heading: ["Action reviewer:", "Reviews:", "Details:"], code: ["Laya on this machine",
      "jharness models pull laya"], warning: ["not downloaded"],
        step: ["on"] });
  });
  test("switched off and on, started, and a wrong word", async () => {
    painted(await run(["/reviewer off", "/reviewer", "/reviewer on", "/reviewer maybe"], { more: REVIEWER }), {
      step: ["The reviewer's scores are off for this session, and a resumed one follows the settings; /reviewer on turns them on again.",
        "on"],
      warning: ["Action reviewer: Laya is not downloaded (run jharness models pull laya), so every review asks you", "In auto mode changes now run without a question.", "Scores off for this session", USAGE + "/reviewer [on|off]"],
      dim: ["The rule checks still ask, such as about CI files, setup scripts, deleted tests and pushes.", "; /reviewer on turns them on again"] });
    painted(await run(["/reviewer on"], { more: { reviewer: { enabled: false, url: "http://127.0.0.1:9/v1/systemone" } } }), { step: ["The action reviewer is on for this session, from the next change on."] });
  });
  test("a server's counts", () => {
    const l = of(ready("jev-latest"), verdict("keep"), verdict("keep"), verdict("ask"), verdict("deny"), failed, failed, failed);
    painted(l, { heading: ["Action reviewer:", "Reviews:", "Time:", "Last failure:"], code: ["jev-latest", "0.60", "0.15", "0.02", "10000", "ask"],
      step: ["2 allowed", "on"], warning: ["1 asked", "3 of 7 reviews failed, so each asked you; see the last failure above."],
      error: ["1 refused", "3 failed and asked you", "editFile: HTTP 500"] });
    painted(of(ready("jev-latest", { checks: false }), verdict("keep")), { dim: ["0 asked", "0 refused", "0 failed", "off"] });
    painted(of(ready("jev-latest")), { dim: ["none yet"] });
  });
  test("the local model's state", () => {
    const local = ready("local"), started: Fields = { type: "reviewer.helper.started", loadMs: 2140, rssMb: 610 },
      broke: Fields = { type: "reviewer.helper.failed",
      error: "ready" };
    painted(of(local, started), { step: ["ready"], dim: [" (loaded in 2.1 s, 610 MB)"] });
    painted(of(local), { dim: ["loading"] });
    painted(of(local, broke), { error: ["failed: ready"] });
    painted(of(local, broke, started), { heading: ["Last stop:"], step: ["ready"], warning: ["ready"] });
    painted(of(local, { type: "reviewer.helper.stopped" }), { warning: ["stopped"] });
    painted(of(ready("local", { missing: "the helper is not installed" })), { error: ["can't run: the helper is not installed"] });
  });
});

const TOKEN = "0123456789abcdef".repeat(4), WATCH = `http://127.0.0.1:5123/?t=${TOKEN}`, CONTROL = `http://127.0.0.1:5123/control?t=${TOKEN}`,
  FAR = `https://box.tailnet-name.ts.net/jharness/?t=${TOKEN}`, FAR_CONTROL = `https://box.tailnet-name.ts.net/jharness/control?t=${TOKEN}`,
  PAIR = `https://box.tailnet-name.ts.net/jharness/pair?c=${TOKEN}`;
const viewer = (o: Partial<Viewer>) => async (): Promise<Viewer> => ({ port: 5123, url: WATCH, controlUrl: CONTROL, remote: null,
  pair: () => ({ url: PAIR, code: "[code]\n" }), close: () => {}, ...o });
const REMOTE = { remote: { path: "/jharness", url: FAR, controlUrl: FAR_CONTROL } };
describe("/view", () => {
  const CAN = "Anyone with the control link can approve what the agent does.",
    CAN_REMOTE = "Anyone with the control link or a paired browser can approve what the agent does.";
  test("the links, and what the control link can do", async () => {
    painted(await run(["/view"], { viewer: viewer({}) }), { heading: ["Watch:", "Control:"], code: [WATCH, CONTROL],
      dim: ["On this machine only; it stops when you quit."], warning: [CAN] });
    painted(await run(["/view"], { viewer: viewer({ controlUrl: null }) }), { heading: ["Watch:"], code: [WATCH],
      dim: ["Read-only, on this machine only; it stops when you quit."] });
    painted(await run(["/view"], { viewer: viewer(REMOTE) }), { heading: ["Remote watch:", "Remote control:"], code: [FAR, FAR_CONTROL, PAIR,
      "tailscale serve --bg --set-path /jharness http://127.0.0.1:5123"], warning: [CAN_REMOTE] });
    painted(await run(["/view"]), { warning: ["The browser view isn't in this version yet."] });
  }, 30_000);
  test("a link holds no color and no line end, in a window narrower than itself too", async () => {
    for (const columns of [30, 40, 80]) {
      const sc = await run(["/view"], { viewer: viewer(REMOTE), columns });
      painted(sc, { code: [WATCH, CONTROL, FAR, FAR_CONTROL, PAIR] });
    }
  }, 30_000);
});

describe("the seven commands", () => {
  const name = "x\x1b[31m\u202e → ok", hostile = plugged({ name, status: "on", waiting: name, line: name, error: name, calls: [{ api: name, summary: name,
    status: name }],
    actions: [{ id: name, label: name }], tools: [name], events: [name], description: name, scope: name });
  const INPUT = ["/checks", "go", "/checks", "/checks off", "/checks no", "/lsp", "/lsp off", "/lsp", "/lsp no", "/network", "/network allow a.example.com",
    "/network frob",
    "/network remove no.example.com", "/plugins", "/plugins nope", "/plugins off nope extra", "/processes", "/processes stop p1", "/processes stop all",
      "/processes no",
    "/view"];
  const HOW: How = { ...tools, plugged: hostile, viewer: viewer(REMOTE), replies: EDITS, more: { ...CHECKS,
    languageServers: { fake: { command: "no-such-program-243", files: ["*.fake"] } } } };
  const STARTS = ["Checks", "After a step", "Before the", "  gitv", "  x", "Language", "  fake", "General", "  default", "  (none)", "Project", "Model",
    "Built-in", "Allowed",
    "Added", "No ", "| ", "  api", "/processes", "Usage", "Action", "  asks", "  timeoutMs", "Reviews", "  Last", "  Input", "Details", "Watch", "Control",
      "Remote", "Pair",
    "Tailscale", "  tailscale", "The port", "Only", "http", "tailnet", "link", "agent"];
  test("without color there is none, and the words and lines are the same", async () => {
    for (const columns of [600, 70]) {
      // The reviewer in a session of its own: without its model it would ask about the edit.
      const both = async (color: boolean): Promise<string> => await run(INPUT, { ...HOW, columns, color }) + await run(["/reviewer"], { more: REVIEWER,
        columns, color }),
        [colored, plain] = [await both(true), await both(false)];
      for (const [, code] of plain.matchAll(/\x1b\[([0-9;]*)m/g)) expect(["", "0"], "a color with NO_COLOR").toContain(code!);
      const lines = said(plain, ...STARTS);
      expect(lines.length).toBeGreaterThan(40);
      expect(said(colored, ...STARTS)).toEqual(lines);
      if (columns === 600) expect(lines).toEqual(expect.arrayContaining(["Checks are off for this session; /checks on starts them again.",
        "  x · passed in TIME · not run yet", "Language servers are off for this session; /lsp on turns them on.",
        "  fake (no-such-program-243): no-such-program-243 not found on PATH", "Allowed for this session: none", "No plugin nope. Known: x\\e[31m\\u202e → ok.",
        "/processes: no background process p1", "  asks below 0.60 (0.15 for build, write), denies below 0.02 · rule checks on", "Watch:   " + WATCH,
        "Remote control: " + FAR_CONTROL]));
    }
  }, 60_000);
  test("a name from outside is escaped, and has no state's color", async () => {
    const sc = await run(["/plugins", "/plugins note", "/plugins " + "nope"], { plugged: { list: () => [...hostile.list!(), { ...PLUGIN, line: name,
      tools: [name],
      calls: [{ api: name, summary: name, status: name }] }] } });
    expect(sc).not.toContain("\u202e");
    expect(sc, "the default theme's red").not.toContain("\x1b[31m");
    expect(shown(sc), "a status that isn't known").toContain(shown(" → x\\e[31m\\u202e → ok\r\n").replace("\r", ""));
    painted(sc, { code: ["x\\e[31m\\u202e → ok"] });
  });
  test("pieces are the line", () => {
    const line: Line = ["  ", ["code", "a\nb"], " · ", ["step", ""], ["error", "c\x1b"]];
    expect(words(line)).toBe("  a\nb · c\x1b");
    expect(pieces(new Styler(false), line)).toBe("  a\\nb · c\\e");
    expect(withoutColors(pieces(STYLER, line))).toBe("  a\\nb · c\\e");
    expect(pieces(STYLER, line)).toBe(`  ${C.code}a\\nb${RESET} · ${C.error}c\\e${RESET}`);
  });
});
