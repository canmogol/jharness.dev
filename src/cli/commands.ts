// The slash commands. `run` finds one and runs it; each prints what it has to say. Everything that comes from outside (names, paths, messages) is made safe
// where it is printed: `say` keeps line ends, `one` makes a text stay one line.
import { FolderInstructions, TOTAL_CHARS } from "../agent/folderinstructions.ts";
import { extension, extensions, extensionNames } from "../agent/extensionlist.ts";
import { done, pending, type ExtensionChange } from "../agent/extensionchange.ts";
import { extensionChanges, pluginNotLoaded, RELOADED_KINDS, reloadExtensions, reloadPlugins } from "../agent/extensionreload.ts";
import { instructionRules, projectHookProblem } from "../agent/hookdraft.ts";
import { MAX_RULES } from "../agent/hookfromrule.ts";
import type { Loaded } from "../agent/instructionfiles.ts";
import { grouped, oneLine } from "../agent/javatext.ts";
import type { Scope } from "../agent/mountstore.ts";
import { letGoLine } from "../agent/oldresults.ts";
import type { PluginInfo, SubagentInfo } from "../agent/sessionparts.ts";
import type { Session } from "../agent/session.ts";
import type { Switched } from "../agent/sessionreviewer.ts";
import { cacheTtl, type ModelProfile } from "../config/modelprofiles.ts";
import { link } from "../config/projectfolder.ts";
import { isNamed } from "../config/reviewersettings.ts";
import { setUserValue } from "../config/settings.ts";
import { AA, type Theme } from "../config/theme.ts";
import * as Themes from "../config/themes.ts";
import { DIFFS, EVENT_LEVELS } from "../config/uisettings.ts";
import type { Fields } from "../events/json.ts";
import { isBlank, strip } from "../events/paths.ts";
import { counted, list, type Line, type Piece } from "../events/pieces.ts";
import { asText, at } from "../net/jsonfields.ts";
import { BUILT_IN_DENY, defaultFrom, line as ruleLine, linesCount, type Action, type NetworkRules, type RulesFile } from "../net/networkrules.ts";
import * as RulesEditor from "../net/ruleseditor.ts";
import { url } from "../process/buildoperations.ts";
import * as Style from "./commandstyle.ts";
import { AGENT_GROUPS, EXTENSIONS_IN_ORDER, groupOf, MODES, openLabel, SHELL_LIKE, subagentFor, TODO_ACTIONS, unescaped } from "./completion.ts";
import { trouble } from "./eventprinter.ts";
import { ALIASES } from "./helptext.ts";
import { eachEvent } from "./logevents.ts";
import { LogFormat } from "./logformat.ts";
import { ReviewerStatus } from "./reviewerstatus.ts";
import { KEPT_BLOCKS } from "./styler.ts";
import { table, type Paint } from "./table.ts";
import { foregroundRunning, running } from "./talking.ts";
import { escape } from "./terminalsafe.ts";
import { bodiesLine, count, cut, type Tui } from "./tui.ts";
import { Usage, usageNotes, usageTable } from "./usage.ts";
import { cutTo, width } from "./width.ts";

/** The most that /copy sends; terminals have a limit of their own. */
const COPY_MAX_BYTES = 1_000_000;
const NO_CHECKS = 'No checks are set. Add "checks" to ~/.jharness/settings.json, such as "checks": {"beforeDone": [{"tool": "maven", "op": "test"}]} (user ' +
  'guide: Checks).';
const A_REVIEWER = '"reviewer": {"enabled": true, "model": "local"}';
/** Spec 081: how each kind of extension is used, its table's headers, and what to do when there is none. */
const KINDS: Readonly<Record<string, { title: string; one: string; use: string; headers: readonly string[]; none: string }>> = {
  agents: { title: "Custom agents", one: "custom agent", use: "start one with jharness --agent NAME, or /a-NAME TASK",
    headers: ["Agent", "Description", "Model", "Where"],
    none: "none: add .jharness/agents/NAME/ or ~/.jharness/agents/NAME/ with an agent.json, or ask the agent to write one" },
  commands: { title: "Commands", one: "command", use: "type /c-NAME", headers: ["Command", "Description", "Where"],
    none: "none: add NAME.md (a prompt; $ARGUMENTS is what you type after it) or NAME.js (run(args)) to ~/.jharness/commands/, or ask the agent to write one" },
  functions: { title: "Functions", one: "function", use: "the agent's code calls fn.NAME", headers: ["Function", "Description", "File"],
    none: "none: ask the agent to save code it will reuse, or add NAME.js to ~/.jharness/functions/" },
  skills: { title: "Skills", one: "skill", use: "the agent reads one with api.skill when a task matches; /s-NAME asks it to",
  headers: ["Skill", "Description", "Where"],
    none: "none: add .jharness/skills/NAME/ or ~/.jharness/skills/NAME/ with a SKILL.md, or ask the agent to write one" },
  hooks: { title: "Hooks", one: "hook", use: "run before and after each api call, and when a turn ends", headers: ["Hook", "Runs on", "Where"],
    none: "none: put NAME.js files with preTool, postTool or stop functions in ~/.jharness/hooks/" },
  plugins: { title: "Plugins", one: "plugin", use: "react to events and show rows under the input; /plugins lists them",
  headers: ["Plugin", "Description", "Where"],
    none: "none: add .jharness/plugins/NAME/ or ~/.jharness/plugins/NAME/ with plugin.json and plugin.js" },
  mcp: { title: "MCP servers", one: "MCP server", use: "the agent calls their tools with api.mcp", headers: ["Server", "Tools", "Kind"],
    none: 'none: add them to "mcp": {"servers": {...}} in ~/.jharness/settings.json' },
  // Spec 134: keys and the secrets' names, never tokens.
  git: { title: "Git tokens", one: "git token", use: "git.credentials, read at start; the most specific key for a remote wins",
    headers: ["Key", "Secret", "Sent to"],
    none: 'none: add "git": {"credentials": {"github.com": "GITHUB_TOKEN"}} (or github.com/OWNER, github.com/OWNER/REPO) to ~/.jharness/settings.json, put ' +
      'GITHUB_TOKEN in ' +
      "~/.jharness/secrets (0600) or the environment, and restart" },
};
const SAVED_IN: Readonly<Record<Scope, string>> = { project: ".jharness/settings.json", user: "~/.jharness/settings.json", session: "this session only" };
const words = (s: string): string[] => s === "" ? [] : s.split(/[ \t\n\x0b\f\r]+/);
/** The first word, and the rest. */
const split = (s: string): [string, string] => { const [, a = "", b = ""] = /^([^ \t\n\x0b\f\r]*)[ \t\n\x0b\f\r]*([^]*)$/.exec(s)!; return [a, b]; };
const duration = (ms: number): string => { const s = Math.trunc(ms / 1000), m = Math.trunc(s / 60);
  return s < 60 ? `${s}s` : s < 3600 ? `${m}m ${s % 60}s` : `${Math.trunc(s / 3600)}h ${m % 60}m`; };
const message = (e: unknown): string => e instanceof Error ? e.message : String(e);
export const modelName = (s: Session): string => s.profile ?? s.loop.provider.provider;
/** A row of /model; a profile that caches prompts shows for how long (spec 205). */
export const profileLine = (name: string, p: ModelProfile, current: boolean): string =>
  `${current ? "* " : "  "}${name}  ${p.provider}  ${p.model}${cacheTtl(p) !== null ? "  prompt cache " + cacheTtl(p) : ""}${p.logBodies ? "  bodies " +
    "logged" : ""}`;
/** /context's line on the instruction files (spec 144). */
export const instructionsInfo = ({ files, missing, refused }: Loaded): string => `Instructions: ${files.map(f => f.name).join(", ") || "none"}` +
  (missing.length > 0 ? ` (missing: ${missing.join(", ")})` : "") + (refused.length > 0 ? ` (not read: ${refused.map(r => r.path).join(", ")})` : "");
/** And on those of the folders that an agent worked in (spec 165). */
export function folderInstructionsInfo(f: FolderInstructions | null, agent: string): string {
  if (!f?.enabled) return 'Folder instructions: off ("folderInstructions": false)';
  const all = f.loaded(agent);
  return `Folder instructions (${agent}): ` +
    (all.length === 0 ? "none yet; a subfolder's AGENTS.md and JHARNESS.md (the bare names in \"instructions\") load once when the agent first works in it"
    : `${all.map(l => l.path).join(", ")} · ${grouped(f.used(agent))} of ${grouped(TOTAL_CHARS)} chars`);
}
/** What a network rule does, in its role. */
const ACTION: Readonly<Record<Action, "step" | "warning" | "error">> = { allow: "step", ask: "warning", deny: "error" };
/** How a subagent's status looks in /agents; one that isn't here failed, as on the browser's cards. */
const STATUS: Readonly<Record<string, "step" | "warn" | "dim">> = { running: "step", waiting: "warn", done: "dim", stopped: "dim", interrupted: "dim" };
/** What became of a plugin's call. */
const outcome = (status: string): Piece => status === "ok" ? ["step", status] : ["error", "denied", "blocked"].includes(status) ? ["error", status] : status;
const lowContrast = (t: Theme): string => t.textContrast < AA ? ` · text ${t.textContrast.toFixed(1)}:1 on its background, under WCAG AA's 4.5:1` : "";

export class Commands {
  constructor(private readonly tui: Tui) {}
  /** One line of plain text. */
  #one(text: string): void { this.tui.print(escape(text)); }
  #error(text: string): void { this.tui.error(escape(text)); }
  #step(text: string): void { this.tui.step(escape(text)); }
  #warn(text: string): void { this.tui.warn(escape(text)); }
  /** One line, each piece in its role. */
  #line(...line: Line): void { this.tui.print(Style.pieces(this.tui.styler, line)); }
  /** @param tones colors a cell but the first column's, from its text after it was cut to the column */
  #table(headers: readonly string[], rows: readonly (readonly string[])[], tones?: Paint): void {
    const { terminal: { columns }, styler } = this.tui;
    this.tui.print(table(headers, rows, columns > 1 ? columns : 100, styler.tableColor, tones).join("\n"));
  }

  /** Runs a command; false to quit. */
  async run(s: Session, typed: string): Promise<boolean> {
    const { tui } = this, [given, rest] = split(typed), cmd = ALIASES.get(given) ?? given, arg = SHELL_LIKE.includes(cmd) ? unescaped(rest) : rest,
      all = s.subagents?.list() ?? [];
    // A foreground subagent works inside the main agent's turn, so watching it doesn't wait for that (spec 141).
    const now = running(s), watches = cmd === "/follow" && foregroundRunning(s, arg === "" ? now.length === 1 ? now[0]! : "" : subagentFor(all, arg,
      () => {}) ?? "");
    if (!watches && tui.waitsForTurn(cmd, arg)) return true;
    switch (cmd) {
      case "/exit": return false;
      case "/help": await this.#help(s); break;
      case "/context": this.#context(s); break;
      case "/clear": {
        const n = await s.clear();
        if (n === 0) tui.dim("The conversation is already empty.");
        else tui.step(`Cleared ${count(n, "message")} from the conversation; the model starts fresh. Your files are unchanged, the session log keeps ` +
          `everything (jharness log), and ` +
          "/undo and /rewind stop here.");
        if (tui.talking !== null) tui.dim(`That was the main agent's conversation; ${tui.talking} keeps its own.`);
        break;
      }
      case "/compact": if (!this.#waitsForSubagents(s, cmd)) await tui.stoppable(() => tui.compact(s)); break;
      case "/diff": {
        const d = await s.loop.lastTurnDiff(), note = await s.loop.lastTurnNote(d);
        if (d !== "") tui.raw(tui.styler.diff(d));
        if (note !== "") tui.dim(tui.wrap(note));
        break;
      }
      case "/undo":
        // A number is /rewind's, and "force" a slip: what is undone can't be had back, so neither is guessed at.
        if (arg !== "" && arg !== "--force") { tui.warn("Usage: /undo [--force]. /rewind N goes back to turn N."); break; }
        if (!this.#waitsForSubagents(s, cmd))
          try { tui.print(Style.restore(tui.styler, await s.loop.undo(arg !== ""))); } catch (e) { tui.error(escape(message(e))); }
        tui.screen.statusLine?.recount();
        break;
      case "/rewind": {
        if (this.#waitsForSubagents(s, cmd)) break;
        const [n = ""] = words(arg);
        if (!/^[0-9]+$/.test(n)) { tui.warn(`Usage: /rewind N [--force]. Turns: [${s.loop.turns.join(", ")}]`); break; }
        try { tui.print(Style.restore(tui.styler, await s.loop.rewind(Number(n), typed.includes("--force")))); } catch (e) { tui.error(escape(message(e))); }
        tui.screen.statusLine?.recount();
        break;
      }
      case "/mount": await this.#mount(s, arg); break;
      case "/unmount":
        if (arg === "") { tui.say("Usage: /unmount PATH"); break; }
        try { this.#one(await s.mounts.remove(arg, "user")); } catch (e) { this.#error(message(e)); }
        break;
      case "/model": await this.#model(s, arg); break;
      case "/extensions": await this.#extensions(s, arg); break;
      case "/hook-from-rule": await this.#hookFromRule(s, arg); break;
      case "/mode": await this.#mode(s, arg); break;
      case "/answer": {
        const who = subagentFor(all, arg, l => tui.warn(l));
        if (who !== null) await tui.talk.answer(s, who);
        break;
      }
      case "/agents": case "/stop": case "/close": case "/follow": case "/switch": {
        // A custom agent's name stands for the subagent that runs as it (spec 072).
        const who = subagentFor(all, arg, l => tui.warn(l));
        if (who === null) break;
        if (cmd === "/agents") await this.#agents(s, all, who);
        else if (cmd === "/stop") await this.#stop(s, who);
        else if (cmd === "/close") this.#close(s, all, who);
        else if (cmd === "/follow") await tui.talk.follow(s, who);
        else await tui.talk.switchTo(s, who);
        break;
      }
      case "/network": this.#network(s, arg); break;
      case "/plugins": await this.#plugins(s, arg); break;
      case "/todos": this.#todos(s, all, arg); break;
      case "/processes": await this.#processes(s, arg); break;
      case "/copy": this.#copy(arg); break;
      case "/thinking": tui.showThinking = !tui.showThinking; tui.print(Style.field(tui.styler, "Thinking:", tui.showThinking ? "shown" : "hidden")); break;
      case "/events": this.#events(s, arg); break;
      case "/diffs": this.#diffs(arg); break;
      case "/theme": this.#theme(s, arg); break;
      case "/view": await this.#view(s); break;
      case "/usage": await this.#usage(s); break;
      case "/reviewer": await this.#reviewer(s, arg); break;
      case "/checks": this.#checks(s, arg); break;
      case "/lsp":
        if (arg === "") for (const l of s.lsp.describe()) this.#line(...l);
        else if (arg !== "on" && arg !== "off") tui.warn("Usage: /lsp [on|off]");
        else {
          await s.lsp.turn(arg === "on", "user");
          // In a project that isn't trusted none starts, so there it is no success.
          if (arg === "on") tui[s.trusted ? "step" : "warn"]("Language servers are on; each starts when the agent edits a file it checks.");
          else tui.step("Language servers are off for this session; /lsp on turns them on again.");
        }
        break;
      default: if (!await this.#own(s, cmd, arg)) tui.say(`Unknown command ${escape(cmd)}. Type /help for the commands.`);
    }
    return true;
  }
  /** The user's own: /a-NAME TASK, /s-NAME [ARGS] and /c-NAME [ARGS]; false when there is no such one. */
  async #own(s: Session, cmd: string, arg: string): Promise<boolean> {
    const { tui } = this, name = cmd.slice(3);
    if (cmd.startsWith("/a-")) {
      // Spec 072: a background subagent, whose reply shows here when it ends.
      if (arg === "") { tui.say(`Usage: ${escape(cmd)} TASK, such as ${escape(cmd)} review the changes in src/`); return true; }
      try {
        const sub = await s.subagents?.startForUser(name, arg);
        if (sub === undefined) throw new Error("this session has no subagents");
        this.#one(`/follow ${name} watches it, /switch ${name} talks to it, /stop ${name} stops it (or use ${sub}); its reply shows here.`);
      } catch (e) { this.#error("▸ " + message(e)); }
      return true;
    }
    let prompt: string | null;
    if (cmd.startsWith("/s-") && (await s.skills.read()).found.has(name)) prompt = await s.skills.invoke(name, arg);
    else if (cmd.startsWith("/c-")) {
      const c = await s.commands();
      if (!c.commands.has(name)) {
        const broken = [...c.errors].filter(([path]) => ["md", "js"].some(kind => path.endsWith(`/${name}.${kind}`)));
        for (const [path, why] of broken) this.#error(`${cmd} doesn't load: ${path}: ${why}`);
        return broken.length > 0;
      }
      try {
        const x = await tui.stoppable(() => c.run(name, arg));
        if (x.print !== null) { tui.say(x.print); return true; }
        prompt = x.prompt;
      } catch (e) { tui.error(message(e)); return true; }
    } else return false;
    if (prompt === null || isBlank(prompt)) return true;
    tui.dim(escape(`${cmd} → ${cut(prompt, 100)}`));
    await tui.send(s, prompt);
    return true;
  }

  // ---- The conversation

  async #help(s: Session): Promise<void> {
    const { tui } = this, { styler: st } = tui;
    tui.raw(Style.help(st, tui.help()));
    const own = (title: string, all: Iterable<readonly [string, string]>): void => {
      const rows = [...all];
      if (rows.length > 0) tui.print([st.heading(title),
        ...rows.map(([name, about]) => Style.helpLine(st, escape(`  ${name.padEnd(15)} ${about}`)))].join("\n"));
    };
    own("Your commands:", [...(await s.commands()).commands.values()].map(c => ["/c-" + c.name,
      `${c.description || `(${c.kind})`}${c.source === "project" ? " (project)" : ""}`] as const));
    own("Your agents (/a-NAME TASK starts one in the background):", [...await s.customAgents()].map(([n, about]) => ["/a-" + n, about] as const));
    own("Your skills (/s-NAME [ARGS] asks the agent to use one):",
      [...(await s.skills.read()).found.values()].map(k => ["/s-" + k.name, k.description] as const));
  }
  #context(s: Session): void {
    const { tui } = this, { styler: st } = tui, c = s.loop.context();
    tui.print(Style.context(st, c));
    if (c.letGo) tui.dim(`JHarness last ${letGoLine(c.letGo)}.`);
    if (c.compactedThrough > 0) tui.dim(`Turns up to ${c.compactedThrough} are kept as a summary.`);
    for (const l of [instructionsInfo(s.instructions), folderInstructionsInfo(s.folders, "main"),
      ...tui.talking !== null ? [folderInstructionsInfo(s.folders, tui.talking)] : []])
      tui.print(Style.labeled(st, escape(l)));
  }
  /** Going back would race what the background subagents write (spec 027). */
  #waitsForSubagents(s: Session, cmd: string): boolean {
    const now = s.subagents?.running() ?? [];
    if (now.length > 0) this.tui.warn(`${cmd} waits for the background subagents to end: ${now.join(", ")} still running. Stop them with /stop all.`);
    return now.length > 0;
  }
  async #model(s: Session, name: string): Promise<void> {
    const { tui } = this, all = s.models.all;
    if (name === "") {
      if (all.size === 0) tui.dim("No model profiles in settings.json.");
      for (const [n, p] of all) tui.print(Style.profile(tui.styler, escape(profileLine(n, p, n === s.profile)), n === s.profile));
      // Spec 267: a reload found it gone.
      if (s.profile !== null && !all.has(s.profile)) tui.print(Style.profile(tui.styler, escape(`* ${s.profile}  gone from the settings; in use until /model NAME`), true));
      return;
    }
    const said = await tui.modelDuringTurn(s, name), switched = said.startsWith("Model: ") || said.startsWith("Switched to ");
    if (!switched) { if (said.startsWith("/model ")) tui.dim(said); else tui.error(said); return; }
    tui.step(said);
    if (s.bodyLogPath !== null) tui.dim(escape(bodiesLine(s.bodyLogPath)));
    tui.contextLine(s);
  }
  async #mode(s: Session, name: string): Promise<void> {
    const { tui } = this;
    if (name === "") { tui.print(Style.field(tui.styler, "Mode:", s.mode, " (ask, accept-edits, plan or auto; Shift+Tab cycles ask, accept-edits and plan)"));
      return; }
    if (!MODES.includes(name)) { tui.warn("Usage: /mode [ask|accept-edits|plan|auto]"); return; }
    // What is typed already doesn't turn it on.
    if (name === "auto" && s.mode !== "auto") {
      const said = await tui.prompter.read("Turn on auto mode? Every change then runs without asking you. [y] yes  [n] no: ");
      if (said === null || !/^(y|yes)$/i.test(strip(said))) { tui.warn(`The mode stays ${s.mode}.`); return; }
    }
    try { if (!s.switchMode(name, "user")) tui.dim(`The mode is already ${name}.`); else void tui.screen.statusLine?.refreshNow(); }
    catch (e) { tui.error(message(e)); }
  }
  #events(s: Session, level: string): void {
    const { tui } = this, notes: Readonly<Record<string, string>> = { none: " (replies and questions: no code blocks the agent runs, no steps)",
      details: " (steps, and each api call, permission decision and process)", all: " (every event)" },
      field = (note: string): void => tui.print(Style.field(tui.styler, "Events:", tui.events, note));
    if (level === "") field(` (${EVENT_LEVELS.join(", ")}). Session log: ${escape(s.logPath)}`);
    else if ((EVENT_LEVELS as readonly string[]).includes(level)) { tui.setEvents(level); field(notes[level] ?? ""); }
    else tui.warn(`Usage: /events [${EVENT_LEVELS.join("|")}]`);
  }
  #diffs(word: string): void {
    const { tui } = this, about: Readonly<Record<typeof DIFFS[number], string>> = { show: "each changed file's diff", short: "one line for each changed file",
      hide: "nothing; questions and /diff still show diffs" }, chosen = DIFFS.find(d => d === (word === "" ? tui.diffs : word));
    if (chosen === undefined) { tui.warn(`Usage: /diffs [${DIFFS.join("|")}]`); return; }
    tui.diffs = chosen;
    const others = DIFFS.filter(d => d !== chosen).map(d => `${d} (${about[d]})`).join(", ");
    tui.print(Style.field(tui.styler, "Diffs:", chosen, ` (${about[chosen]})${word === "" ? ". Also: " + others : ""}`));
  }
  #copy(arg: string): void {
    const { tui } = this, kept = tui.styler.blocks, n = Number(arg);
    let text: string, what: string;
    if (arg === "") {
      if (tui.lastReply === null) { tui.say("No reply to copy yet."); return; }
      [text, what] = [tui.lastReply, "the last reply"];
    } else if (arg === "code" || /^[0-9]{1,9}$/.test(arg)) {
      const b = arg === "code" ? kept.at(-1) : kept.find(b => b.number === n);
      if (!b) {
        tui.say(arg === "code" ? "No code block to copy yet." : kept.length === 0 || n > kept.at(-1)!.number ? `There is no code block ${n}.`
          : `Code block ${n} is gone: /copy keeps the last ${KEPT_BLOCKS} blocks.`);
        return;
      }
      [text, what] = [b.text, "code " + b.number];
    } else { tui.say("Usage: /copy [N|code]"); return; }
    const bytes = Buffer.byteLength(text);
    if (bytes > COPY_MAX_BYTES) { tui.say(`Too long to copy: ${grouped(bytes)} bytes; the most is ${grouped(COPY_MAX_BYTES)}.`); return; }
    tui.toClipboard(text);
    tui.dim(`▸ copied ${what} (${count(text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0), "line")})`);
  }
  async #usage(s: Session): Promise<void> {
    const { tui } = this;
    let u: Usage;
    try { u = await Usage.ofLog(s.logPath); } catch (e) { this.#error("Can't read the session log: " + message(e)); return; }
    if (u.total.requests === 0) { tui.dim("No model requests yet."); return; }
    // The table's lines are safe to print and begin with the names, but for the one with the titles and the total's.
    const { styler: st } = tui, names = [...u.agents.keys()].map(escape), [titles = "", ...rows] = usageTable("AGENT", u.agents, u.total);
    for (const l of ["Usage this session:", titles]) tui.print(st.heading(l));
    for (const [i, l] of rows.entries()) { const n = names[i]?.length ?? 0; tui.print((n > 0 ? st.code(l.slice(0, n)) : "") + l.slice(n)); }
    for (const l of usageNotes(u.total)) tui.dim(l);
  }
  /** It only reads the log (spec 143) or switches the scores (spec 257), so it runs during a turn too. */
  async #reviewer(s: Session, arg: string): Promise<void> {
    const { tui } = this;
    if (arg === "on" || arg === "off") { this.#switchReviewer(s, arg === "on"); return; }
    if (arg !== "") { tui.warn("Usage: /reviewer [on|off]"); return; }
    if (s.reviewerLine === null) {
      tui.dim(isNamed(s.settings.reviewer) ? "The action reviewer is off in the settings; /reviewer on starts it for this session." :
        `The action reviewer is off. Turn it on in ~/.jharness/settings.json, such as ${A_REVIEWER} (user guide: MCP servers and the reviewer).`);
      return;
    }
    let status = new ReviewerStatus();
    try { await eachEvent(s.logPath, e => { status = status.after(e); }); } catch (e) { this.#error("Can't read the session log: " + message(e)); return; }
    for (const l of status.lines()) this.#line(...l);
  }
  #switchReviewer(s: Session, on: boolean): void {
    const { tui } = this;
    let did: Switched;
    try { did = s.switchReviewer(on); } catch (e) { this.#error("The action reviewer can't start: " + message(e)); return; }
    switch (did) {
      case "unchanged": tui.dim(`The action reviewer is already ${on ? "on" : "off"}.`); break;
      case "none": tui.dim(`The settings name no action reviewer. Add one to ~/.jharness/settings.json, such as ${A_REVIEWER}, and start JHarness again; ` +
        "jharness --resume goes on with this session."); break;
      case "on": tui.step("The reviewer scores changes again, from the next one on."); break;
      // Why it can't score, and what each change gets then.
      case "missing": this.#warn(s.reviewerLine!); break;
      // What a server gets.
      case "started": tui.step("The action reviewer is on for this session, from the next change on."); this.#one(s.reviewerLine!); break;
      case "off":
        tui.step("The reviewer's scores are off for this session, and a resumed one follows the settings; /reviewer on turns them on again.");
        if (s.mode === "auto") tui.warn("In auto mode changes now run without a question.");
        tui.dim(s.settings.reviewer.checks ? "The rule checks still ask, such as about CI files, setup scripts, deleted tests and pushes."
          : 'No rule checks run either ("checks": false).');
    }
  }
  #checks(s: Session, arg: string): void {
    const { tui } = this;
    if (arg === "") { const all = s.describeChecks(); if (all === null) tui.dim(NO_CHECKS); else for (const l of all) this.#line(...l); }
    else if (arg !== "on" && arg !== "off") tui.warn("Usage: /checks [on|off]");
    else if (!s.checksOn(arg === "on")) tui.dim(NO_CHECKS);
    else tui.step(arg === "on" ? "Checks are on." : "Checks are off for this session; /checks on starts them again.");
  }

  // ---- What the session may reach

  #network(s: Session, arg: string): void {
    const { tui } = this, { proxy } = s, { general, project, trusted, automatic = [] } = proxy.rules, a = words(arg), [sub = "list"] = a,
      own = a.includes("--project"),
      targets = a.slice(1).filter(x => x !== "--project");
    switch (sub) {
      case "list": {
        const none: Piece[] = [["dim", "none"]];
        this.#rules("General rules", proxy.rules, general, "");
        this.#rules("Project rules", proxy.rules, project, trusted ? "" : link(project.path) !== null ?
          " (is a link: only deny lines and a stricter default count)" : " (project not trusted: only deny lines count)");
        const allowed = [...proxy.sessionAllows];
        this.#line(["heading", "Model endpoints, allowed automatically:"], " ",
          ...automatic.length > 0 ? list(automatic.map(r => ruleLine(r).slice("allow ".length))) : none);
        this.#line(["heading", "Built-in denies (unless an allow names the address):"], " ", ...list(BUILT_IN_DENY));
        this.#line(["heading", "Allowed for this session:"], " ", ...allowed.length > 0 ? list(allowed) : none);
        break;
      }
      case "reload": try { proxy.reload(); tui.step("Network rules reloaded."); } catch (e) { tui.error(message(e)); } break;
      case "allow": case "deny": case "remove": {
        const [target] = targets;
        if (target === undefined || targets.length > 1) { tui.warn(`Usage: /network ${sub} HOST|*.SUFFIX|IP|CIDR[:PORT] [--project]`); break; }
        if (own && !trusted && link(project.path) === null) {
          tui.error("This project isn't trusted, so its rules file can't be edited with --project; edit the general file instead.");
          break;
        }
        const file = own ? project.path : general.path;
        try {
          if (own) RulesEditor.refuseLink(file);
          if (sub === "remove") {
            const n = RulesEditor.remove(file, target);
            if (n === 0) this.#warn(`No rule names ${target} in ${file}.`); else this.#step(`Removed ${n} line(s) from ${file}.`);
          } else this.#step(`Added "${RulesEditor.add(file, sub, target)}" to ${file}.`);
          proxy.reload();
        } catch (e) { tui.error((e as { code?: unknown }).code === undefined ? message(e) : `cannot write ${file}: ${message(e)}`); }
        break;
      }
      default: tui.warn("Usage: /network [list|allow X|deny X|remove X|reload] [--project]");
    }
  }
  /** One file's lines; those that decide nothing are dim. */
  #rules(title: string, all: NetworkRules, file: RulesFile, note: string): void {
    const { path, defaultAction, rules } = file;
    this.#line(["heading", title + ":"], " " + path, ["warning", note]);
    if (defaultAction !== null) this.#line(...defaultFrom(all) === file ? ["  default ", [ACTION[defaultAction], defaultAction]] as const
      : ["  ", ["dim", "default " + defaultAction]] as const);
    if (rules.length === 0 && defaultAction === null) this.#line("  ", ["dim", "(none)"]);
    for (const r of rules) {
      const l = ruleLine(r), { length } = r.action;
      this.#line("  ", ...linesCount(all, file, r.action)
        ? [[ACTION[r.action], r.action], " ", ["code", l.slice(length + 1)]] as const : [["dim", l]] as const);
    }
  }
  async #mount(s: Session, arg: string): Promise<void> {
    const { tui } = this, { mounts } = s;
    if (arg === "") {
      const all = await mounts.list();
      if (all.length === 0) tui.say("No read-only mounts. /mount PATH adds one; the agent reads its files by their absolute path.");
      else this.#table(["Mount", "Saved in"], all.map(m => [m.path, SAVED_IN[m.scope]]));
      return;
    }
    let path = arg, scope: Scope = mounts.defaultScope();
    if (path.endsWith(" --user")) { scope = "user"; path = strip(path.slice(0, -" --user".length)); }
    else if (path.endsWith(" --session")) { scope = "session"; path = strip(path.slice(0, -" --session".length)); }
    try {
      this.#one((await mounts.add(mounts.check(path), scope, "user")).said);
      if (scope === "session" && mounts.defaultScope() === scope && !arg.endsWith(" --session"))
        this.#one(`${mounts.notSavedWhy()}, so the mount lasts this session; --user saves it for every project.`);
    } catch (e) { this.#error(message(e)); }
  }
  async #processes(s: Session, arg: string): Promise<void> {
    const { tui } = this, [sub, id] = split(arg);
    if (sub === "stop") {
      if (id === "") tui.warn("Usage: /processes stop ID|all");
      else if (id === "all") { const gone = await s.builds.stopAll();
        if (gone.length === 0) tui.dim("No background process is running."); else tui.step(`Stopped ${gone.join(", ")}.`); }
      else try { await s.builds.stopProcess(id); this.#step(`Stopped ${id}.`); } catch (e) { this.#error("/processes: " + message(e)); }
      return;
    }
    if (arg !== "") { tui.warn("Usage: /processes [stop ID|all]"); return; }
    if (s.processes.length === 0) { tui.dim("No background processes. The agent starts one with api.tool(NAME, {op, background: true})."); return; }
    const { styler: st } = tui, now = s.processes;
    this.#table(["Id", "Command", "Agent", "Status", "Time"], now.map(({ id, summary, agent, process: p }) => {
      const status = p.alive ? "running" : p.stopped ? "stopped" : `exited (${p.exitCode})`;
      return [id, summary + (p.alive && p.serves ? " · " + url(p.serves) : ""), agent, status, duration(p.durationMs)];
    }), (text, column, row) => {
      const { alive, stopped, exitCode } = now[row]!.process;
      return column !== 3 ? null : alive ? st.step(text) : stopped || exitCode === 0 ? st.dim(text) : st.error(text);
    });
  }

  // ---- Extensions

  async #hookFromRule(s: Session, arg: string): Promise<void> {
    const { tui } = this, a = words(arg), project = a.includes("--project"), say = (t: string): void => tui.say(tui.wrap(t));
    let rule = a.filter(w => w !== "--project").join(" "), file: string | null = null;
    if (rule === "" || /^[0-9]{1,4}$/.test(rule)) {
      const all = await instructionRules(s), r = all[Number(rule) - 1];
      if (rule === "") {
        if (all.length === 0) { say(`No rules found in ${escape(s.instructions.files.map(f => f.name).join(", ")) || "the instruction files"} or ` +
          `~/.jharness/JHARNESS.md. Give one: /hook-from-rule never push to main`); return; }
        say("Rules in your instruction files; /hook-from-rule N drafts a hook for rule N (--project saves it in this project):");
        for (const [i, r] of all.entries()) say(`${String(i + 1).padStart(3)}. ${escape(r.text)} (${escape(r.file)})`);
        if (all.length === MAX_RULES) tui.say(`Only the first ${all.length} are listed; /hook-from-rule TEXT takes any rule.`);
        return;
      }
      if (!r) {
        tui.say(all.length === 0 ? "No rules found in the instruction files; give one as text: /hook-from-rule never push to main" :
          `No rule ${Number(rule)}; /hook-from-rule lists ${all.length}.`);
        return;
      }
      ({ text: rule, file } = r);
    }
    const trouble = project ? projectHookProblem(s) : null;
    if (trouble !== null) { say(`Not for this project: ${trouble}.`); return; }
    await tui.draftHook(s, rule, file, project);
  }
  #theme(s: Session, name: string): void {
    const { tui } = this, { styler } = tui, current = styler.theme;
    if (name === "") {
      const { themes, problems } = Themes.list(s.home);
      this.#one(`Theme: ${current.name}. /theme NAME switches and saves it. Your themes go in ${Themes.dir(s.home)}/NAME.json.`);
      for (const t of themes) {
        const now = t.name === current.name,
          l = `${now ? "* " : "  "}${t.name.padEnd(22)} ${(t.builtIn ? "built-in" : "yours").padEnd(8)} ${t.kind}${lowContrast(t)}`;
        tui.print(now ? styler.heading(l) : escape(l));
      }
      for (const [f, why] of problems) this.#error(`Can't use ${f}: ${why}`);
      return;
    }
    const { theme: t, problem } = Themes.resolve(s.home, name);
    if (problem !== null) { this.#error(`Can't use theme ${name}: ${problem}`); return; }
    styler.theme = t;
    tui.screen.redraw();
    // The browser view follows by this event: the name, and the colors of a user's theme.
    s.publish("ui.theme", { theme: t.name, before: current.name, ...t.palette && { colors: t.colorsJson() } });
    let saved = "saved in ~/.jharness/settings.json";
    try { setUserValue(s.home, "ui", "theme", t.name); } catch (e) { saved = "for this session only: " + message(e); }
    this.#one(`Theme: ${t.name} (${t.kind}), ${saved}.${t.palette ? ` The terminal keeps its own background: use a ${t.dark ? "dark" : "light"} one.` : ""}`);
    if (lowContrast(t) !== "") tui.error(`Theme ${t.name}${lowContrast(t)}`);
    if (!styler.color) tui.say("Colors are off (NO_COLOR or a dumb terminal), so the TUI shows none; the browser view uses the theme.");
  }
  /** What is on disk but doesn't run (spec 175). */
  #notes(all: readonly ExtensionChange[]): void { for (const c of all) this.#error("  " + pending(c)); }
  #did(all: readonly ExtensionChange[]): void { for (const c of all) { const l = "▸ " + done(c); if (trouble(c)) this.#error(l);
    else this.tui.step(escape(l)); } }
  async #extensions(s: Session, arg: string): Promise<void> {
    const { tui } = this, { styler: st } = tui, [kind, name] = split(arg);
    if (kind === "reload" && name === "") { await this.#reload(s); return; }
    if (kind !== "" && !EXTENSIONS_IN_ORDER.includes(kind)) {
      tui.say("Usage: /extensions [agents|commands|functions|skills|hooks|plugins|mcp|git] [NAME] | reload"); return; }
    if (name !== "") { await this.#extension(s, kind, name); return; }
    for (const k of kind === "" ? EXTENSIONS_IN_ORDER : [kind]) {
      const { title, use, none, headers } = KINDS[k]!, { rows, errors } = await extensions(s, k),
        notes = (RELOADED_KINDS as readonly string[]).includes(k) ? await extensionChanges(s, k) : [];
      tui.print("\n" + st.heading(title) + st.dim(" · " + use));
      if (rows.length === 0 && errors.length === 0 && notes.length === 0) tui.dim("  " + none);
      if (rows.length > 0) this.#table(headers, rows);
      for (const e of errors) this.#error("  " + e);
      this.#notes(notes);
    }
    if (kind !== "") return;
    const script = tui.screen.scriptChange(s), rest = [...await extensionChanges(s, "tools"), ...await extensionChanges(s, "instructions"),
      ...script ? [script] : []];
    if (rest.length === 0) return;
    tui.print("\n" + st.heading("Changed since start") + st.dim(" · tools, instruction files and the status line script"));
    this.#notes(rest);
  }
  /** One extension whole: each file as a numbered code block, which /copy N copies. */
  async #extension(s: Session, kind: string, name: string): Promise<void> {
    const { tui } = this, { styler: st } = tui, d = await extension(s, kind, name);
    if (d === null) {
      const known = await extensionNames(s, kind);
      this.#one(`No ${KINDS[kind]!.one} ${name}.${known.length === 0 ? "" : ` Known: ${known.join(", ")}.`}`);
      return;
    }
    tui.print([st.code(escape(d.title)), escape(d.description), st.dim(escape(d.path))].join("\n"));
    st.reset();
    for (const f of d.files) {
      // A fence longer than any run of backticks in the file, so that the file can't end its block.
      const text = f.text.replace(/\n$/, ""), fence = "`".repeat(Math.max(2, ...[...text.matchAll(/`+/g)].map(m => m[0].length)) + 1);
      tui.print(["", escape(f.name) + ":", ...[fence + f.lang, ...text.split("\n"), fence].map(l => st.line(l))].join("\n"));
    }
    if (d.tools.length > 0) this.#table(["Tool", "Description"], d.tools);
  }
  /** Spec 175: plugins and the status line's script now; the rest once nobody uses it, told when it is done. */
  async #reload(s: Session): Promise<void> {
    const { tui } = this, { now, waitsFor } = await reloadExtensions(s, "terminal"), script = await tui.screen.reloadScript(s),
      others = waitsFor.filter(a => a !== "main");
    this.#did([...now, ...script ? [script] : []]);
    if (now.length === 0 && script === null) tui.say("Plugins, hooks and the status line script: nothing changed since they loaded.");
    const until = [...waitsFor.includes("main") ? ["this turn ends"] : [],
      ...others.length > 0 ? [`${others.join(", ")} ${others.length === 1 ? "ends its step" : "end their steps"}`] : []].join(" and ");
    this.#one(until === "" ? "Protected files, models, MCP servers, tools and instruction files: reloading; a line says what changed."
      : `Protected files, models, MCP servers, tools and instruction files reload when ${until}; a line says what changed.`);
  }
  async #plugins(s: Session, arg: string): Promise<void> {
    const { tui } = this, [first, second, ...more] = words(arg), all = s.plugins?.list() ?? [],
      names = (): string => s.plugins!.list().map(p => p.name).join(", ");
    try {
      if (first === undefined) { await this.#pluginList(s, all); return; }
      if (first === "reload" && second === undefined) {
        const did = await reloadPlugins(s, "terminal"), n = s.plugins!.list().length;
        this.#did(did);
        if (did.length === 0) tui.dim(`Plugins: nothing changed since they loaded; ${n} ${n === 1 ? "runs" : "run"}.`);
        else this.#step(`${n} ${n === 1 ? "plugin runs" : "plugins run"} now${n === 0 ? "" : ": " + names()}.`);
        return;
      }
      if (first === "off" || first === "on") {
        if (second === undefined || more.length > 0) { tui.warn("Usage: /plugins off|on NAME"); return; }
        if (s.plugins === null) throw new Error(`no plugin ${second}`);
        s.plugins.toggle(second, first === "on", "terminal");
        this.#step(`Plugin ${second} is ${first}.`);
      } else if (more.length > 0) tui.warn("Usage: /plugins [NAME [ACTION]] | off|on NAME | reload");
      else if (second !== undefined) {
        if (s.plugins === null) throw new Error(`no plugin ${first}`);
        const text = s.plugins.pick(first, second, "terminal");
        if (text === null) { this.#step(`Plugin ${first} runs ${second}.`); return; }
        tui.fillInput(text);
        tui.step("The action's text is in your input: edit it, send it with Enter, or clear it.");
      } else {
        const p = all.find(p => p.name === first), why = p ? null : await pluginNotLoaded(s, first);
        if (p) { this.#plugin(p); this.#notes((await extensionChanges(s, "plugins")).filter(c => c.name === first)); }
        else if (why !== null) this.#error(why);
        else this.#error(`No plugin ${first}.${all.length === 0 ? "" : ` Known: ${names()}.`}`);
      }
    } catch (e) { if (!(e instanceof Error)) throw e; this.#error(message(e)); }
  }
  async #pluginList(s: Session, all: readonly PluginInfo[]): Promise<void> {
    const { styler: st } = this.tui, notes = await extensionChanges(s, "plugins"), errors = [...s.plugins?.errors ?? []];
    if (all.length === 0) this.tui.dim(s.pluginsOff !== null ? `No plugins: ${s.pluginsOff}.` : notes.length > 0 || errors.length > 0 ? "No plugins loaded."
      : "No plugins. Add .jharness/plugins/NAME/ or ~/.jharness/plugins/NAME/ with plugin.json and plugin.js, then /plugins reload.");
    else this.#table(["Plugin", "Where", "Status", "Tools", "Runs", "Calls ok/asked/refused"],
      all.map(p => [p.name, p.scope, p.status + (p.waiting === "" ? "" : ", asking"), p.tools.join(", ") || "none",
      String(p.runs), `${p.allowed}/${p.asked}/${p.refused}`]), (text, column, row) => {
        if (column === 2) return Style.pieces(st, [all[row]!.waiting === "" ? this.#status(all[row]!, text) : ["warning", text]]);
        const [, ok, asked, refused, rest = ""] = column === 5 && /^(\d+)\/(\d+)\/(\d+)( *)$/.exec(text) || [];
        return ok === undefined ? null : Style.pieces(st,
          [counted(Number(ok), "step"), "/", counted(Number(asked), "warning"), "/", counted(Number(refused), "error"), rest]);
      });
    for (const p of all) {
      if (p.waiting !== "") this.#warn(`  ${p.name} is waiting for you: ${p.waiting} (/answer plugin-${p.name})`);
      if (p.actions.length > 0) this.#line("  ", ["code", p.name], " actions: ", ...list(p.actions.map(a => asText(at(a, "id")))));
      for (const c of p.calls.slice(-5)) this.#line("  ", ["code", p.name], " called ", ...this.#call(c));
    }
    for (const [f, why] of errors) this.#error(`  ${f}: ${why}`);
    this.#notes(notes);
  }
  #call(c: unknown): Line { return [`${asText(at(c, "api"))} ${asText(at(c, "summary"))} → `, outcome(asText(at(c, "status")))]; }
  /** @param text the status, or a cell of it */
  #status({ status }: PluginInfo, text = status): Piece { return [status === "on" ? "step" : status === "failed" ? "error" : "dim", text]; }
  #plugin(p: PluginInfo): void {
    this.#line(["heading", p.name], ["dim", " · "], this.#status(p), ["dim", ` · ${p.scope} · ${p.description}`]);
    if (p.line !== "") this.#one("  " + p.line);
    for (const r of p.rows) this.#one("    " + asText(at(r, "text")));
    if (p.error !== "") this.#error("  last error: " + p.error);
    if (p.waiting !== "") this.#warn(`  waiting for you: ${p.waiting} (/answer plugin-${p.name})`);
    for (const a of p.actions) this.#line("  ", ["code", `/plugins ${p.name} ${asText(at(a, "id"))}`], "   " + asText(at(a, "label")),
      ["dim", at(a, "kind") === "send" ? " (fills your input)" : ""]);
    this.#line("  ", ["heading", "api:"], " ", ...p.tools.length > 0 ? list(p.tools) : [["dim", "none"]] as const, "; ", ["heading", "events:"], " ",
      ...list(p.events));
    if (p.calls.length > 0) this.#line("  ", ["heading", "recent calls:"]);
    for (const c of p.calls) this.#line("    ", ...this.#call(c));
  }

  // ---- Agents

  #todos(s: Session, all: readonly SubagentInfo[], arg: string): void {
    const { tui } = this, [first, after] = split(arg), names = first !== "" && !TODO_ACTIONS.includes(first),
      usage = "Usage: /todos [AGENT] [add TEXT | done N | remove N]";
    const who = names ? subagentFor(all, first, l => tui.warn(l)) : tui.talking ?? "main", rest = names ? after : arg;
    if (who === null) return;
    if (rest !== "") {
      const [action, text] = split(rest);
      try { tui.step(escape(`Changed ${who}'s todo list: ${s.changeTodos(who, action, text === "" ? null : text)}. ${who === "main" ? "The agent" : who} is ` +
        `told.`)); }
      catch (e) { tui.warn(escape(`/todos: ${message(e)}. ${usage}`)); return; }
    } else if (who !== "main" && !all.some(a => a.name === who)) { tui.warn(escape(`/todos: no agent ${who} in this session. ${usage}`)); return; }
    const items = s.plans.list(who);
    if (items.length === 0) tui.dim(`No todo list${who === "main" ? "" : " for " + who} yet.`);
    for (const [i, l] of tui.printer.todoLines(items).entries()) tui.print(tui.styler.dim(`${String(i + 1).padStart(3)}.`) + l);
  }
  async #agents(s: Session, all: readonly SubagentInfo[], name: string): Promise<void> {
    const { tui } = this;
    if (name === "") { this.#agentRows(all); return; }
    // A subagent whose custom agent has such a name was found by it already.
    const group = AGENT_GROUPS.find(g => g === name);
    if (group !== undefined) {
      const some = all.filter(a => groupOf(a) === group);
      if (some.length > 0 || all.length === 0) this.#agentRows(some);
      if (all.length > 0) this.#line(["dim", some.length === 0 ? `No ${group} subagents; ` : `${some.length} of ${count(all.length, "subagent")}; `], ["code", "/agents"],
        ["dim", some.length === 0 ? ` lists all ${all.length}.` : " lists all."]);
      return;
    }
    if (!all.some(a => a.name === name)) {
      this.#error(`No subagent ${name} in this session.${all.length === 0 ? "" : ` Subagents: ${all.map(a => a.name).join(", ")}.`}`); return; }
    const last: Fields[] = [];
    let n = 0;
    try { await eachEvent(s.logPath, e => { if (e["agent"] === name) { n++; last.push(e); if (last.length > 20) last.shift(); } }); }
    catch (e) { this.#error(`cannot read ${s.logPath}: ${message(e)}`); return; }
    this.#line(["heading", `Last ${last.length} of ${n} events of `], ["code", name], ["dim", " ("], ["code", "jharness log --agent " + name], ["dim", " shows all)"],
      ["heading", ":"]);
    const f = new LogFormat({ color: tui.styler.color });
    for (const e of last) tui.print(f.line(e));
  }
  /** The task takes the room that its row leaves of the window. */
  #agentRows(all: readonly SubagentInfo[]): void {
    const { tui } = this, { styler: st, terminal: { columns, grouping } } = tui;
    if (all.length === 0) { tui.dim("No subagents in this session."); return; }
    const plain = (t: string): string => t, safe = (t: string): string => escape(oneLine(strip(t))),
      short = (t: string): string => { const o = safe(t); return o.length <= 12 ? o : o.slice(0, 11) + "…"; };
    /** Padded by its text, so that a color takes no room; a negative width sets it to the right. */
    const row = (cells: readonly string[], paint: readonly ((t: string) => string)[] = []): string => [8, 11, 6, -5, 12, 12, 12, -6].map((w, i) => {
      const t = cells[i]!, gap = " ".repeat(Math.max(0, Math.abs(w) - t.length)), painted = (paint[i] ?? plain)(t);
      return (w < 0 ? gap + painted : painted + gap) + "  ";
    }).join("");
    tui.print(st.heading(row(["NAME", "STATUS", "OPEN", "STEPS", "MODE", "AGENT", "MODEL", "TIME"]) + "TASK"));
    for (const a of all) {
      const cells = [a.name, a.status + (a.background ? "" : "*"), openLabel(a), String(a.steps), a.mode, short(a.customAgent), short(a.model),
        Math.trunc(a.durationMs / 1000) + "s"];
      const room = columns > 0 ? Math.max(8, columns - 1 - width(row(cells), grouping)) : 60, task = safe(a.task);
      tui.print(row(cells, [t => st.code(t), t => st[STATUS[a.status] ?? "error"](t), t => st.dim(t)]) +
        (width(task, grouping) <= room ? task : cutTo(task, room - 1, grouping) + "…"));
    }
    this.#line(["dim", "* ran in the foreground. "], ["code", "/agents NAME"], ["dim", " shows one's events, "], ["code", "/follow NAME"], ["dim", " watches one live, "],
      ["code", "/stop NAME"], ["dim", " stops one, "], ["code", "/close NAME"], ["dim", " closes an idle one."]);
  }
  async #stop(s: Session, name: string): Promise<void> {
    const { tui } = this, now = (): string => (s.subagents?.running() ?? []).join(", ") || "none";
    if (name === "") tui.warn("Usage: /stop NAME|all. Running: " + now());
    else if (name === "all") { const gone = await s.subagents?.stopAll() ?? []; if (gone.length === 0) tui.dim("No subagents are running.");
      else tui.step(`Stopped ${gone.join(", ")}.`); }
    else if (await s.subagents?.stop(name)) tui.step(`Stopped ${name}.`);
    else tui.warn(escape(`${name} isn't running. Running: ${now()}`));
  }
  #close(s: Session, all: readonly SubagentInfo[], name: string): void {
    const { tui } = this;
    if (name === "") tui.warn("Usage: /close NAME|idle. Idle: " + (all.filter(a => openLabel(a) === "idle").map(a => a.name).join(", ") || "none"));
    else if (name === "idle") { const gone = s.subagents?.closeIdleByUser("/close idle") ?? []; if (gone.length === 0) tui.dim("No idle subagents to close.");
      else tui.step(`Closed ${gone.join(", ")}.`); }
    else try {
      if (s.subagents === null) throw new Error(`no subagent ${name} in this session`);
      const said = escape(s.subagents.closeByUser(name, "/close"));
      if (said.startsWith("Closed ")) tui.step(said); else tui.warn(said);
    } catch (e) { this.#error(message(e) + "."); }
  }

  // ---- The browser

  /** Two links (spec 097): the first only watches, so it can be shared; the second can do what the user can. */
  async #view(s: Session): Promise<void> {
    const { tui } = this, { port } = s.settings.web;
    if (tui.viewer === null) {
      if (!tui.extras.viewer) { tui.warn("The browser view isn't in this version yet."); return; }
      try { tui.viewer = await tui.extras.viewer(tui, s, tui.live); }
      catch (e) {
        this.#error((e as { code?: string }).code === "EADDRINUSE" ?
          `Can't start the viewer: port ${port} (web.port) is in use, maybe by another jharness. Give each project its own web.port in ` +
          "its .jharness/settings.json." : "Can't start the viewer: " + message(e));
        return;
      }
    }
    const v = tui.viewer, labeled = (label: string, link: string, gap = " "): void => this.#line(["heading", label], gap, ["code", link]);
    labeled("Watch:", v.url, "   ");
    if (v.controlUrl === null) { tui.dim("Read-only, on this machine only; it stops when you quit."); return; }
    labeled("Control:", v.controlUrl);
    if (v.remote === null) {
      this.#line(["dim", "On this machine only; it stops when you quit."], " ", ["warning", "Anyone with the control link can approve what the agent does."]);
      return;
    }
    // Spec 100: the same through Tailscale Serve, and a code that a phone scans, once.
    labeled("Remote watch:", v.remote.url, "   ");
    labeled("Remote control:", v.remote.controlUrl);
    const { url: pair, code } = v.pair(tui.styler.color);
    this.#line(["heading", "Pair a phone or another computer"], ["dim", " (once, within 10 minutes; /view makes a new code)"], ["heading", ":"], " ",
      ["code", pair]);
    tui.raw(code);
    this.#line("Tailscale serves it once you run, on this machine:");
    this.#line("  ", ["code", `tailscale serve --bg --set-path ${v.remote.path} http://127.0.0.1:${v.port}`]);
    if (port === 0) tui.dim("The port changes each run: set web.port in .jharness/settings.json so that mapping keeps working.");
    this.#line(["dim", "Only your tailnet reaches it, and it stops when you quit."], " ",
      ["warning", "Anyone with the control link or a paired browser can approve what the agent does."]);
  }
}
