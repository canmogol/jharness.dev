// What the terminal prints of the session's events (specs 068, 141, 176, 186). The host's level on each event decides whether it shows; here is only how. Names
// and texts of agents, tools, servers and plugins are made safe on the way (`Styler` and `escape` do that), each on one line unless it is meant to be longer.
import { seconds as checkSeconds } from "../agent/checks.ts";
import { done, type ExtensionChange } from "../agent/extensionchange.ts";
import { line as refusedLine } from "../agent/instructionfiles.ts";
import { grouped, oneLine } from "../agent/javatext.ts";
import { retryLine as retried } from "../agent/modeltrouble.ts";
import { modelLines, type ModelsReloaded } from "../agent/modelchange.ts";
import { letGoLine } from "../agent/oldresults.ts";
import { instructionsLine } from "../agent/session.ts";
import type { Event } from "../events/bus.ts";
import { shows } from "../events/eventlevel.ts";
import { write, type Fields } from "../events/json.ts";
import { isBlank, strip } from "../events/paths.ts";
import { asBool, asCount, asInt, asText, at, items } from "../net/jsonfields.ts";
import { url } from "../process/buildoperations.ts";
import { changeLine } from "./changeline.ts";
import { pieces } from "./commandstyle.ts";
import { finishedLine, type Finished } from "./finishedline.ts";
import { GitLookups } from "./gitlookups.ts";
import { Unseen, type Styler } from "./styler.ts";
import { ALL, nameIn, nameOf } from "./talking.ts";
import { escape, text as safe } from "./terminalsafe.ts";
import { count, type Tui } from "./tui.ts";
import { RESET, width } from "./width.ts";
import { wrapColored } from "./wrap.ts";

/** The errors of a step that Esc stopped: the turn's notice says that it was. */
const STOPPED_WORDS = ["Context execution was cancelled.", "interrupted"];
const texts = (v: unknown): string[] => items(v).map(x => asText(x));
const cutLine = (s: string, n: number): string => { const one = oneLine(strip(s)); return one.length > n ? one.slice(0, n) + "…" : one; };
const secs = (ms: number): string => (ms / 1000).toFixed(1) + " s";
/** Pieces of a reply or of thinking: never a line of their own. */
export const streamed = (type: string): boolean => type === "model.delta" || type === "model.thinking_delta";
/** A reload that loaded something not. */
export const trouble = ({ what }: ExtensionChange): boolean => ["broken", "untrusted", "unconfirmed", "start-only"].includes(what);

/** Spec 186: a run's name for its line: the program, and for git the command after the settings that JHarness adds. */
export function processName(executable: string, args: unknown): string {
  if (executable.slice(Math.max(executable.lastIndexOf("/"), executable.lastIndexOf("\\")) + 1) !== "git") return executable;
  const all = texts(args);
  for (let i = 0; i < all.length; i++) {
    if (all[i] === "-c" || all[i] === "-C") i++;
    else if (!all[i]!.startsWith("-")) return "git " + all[i];
  }
  return executable;
}
/** Spec 193: names only. */
export const shortSecrets = (b: Fields): string =>
  `secrets too short to hide in output (under ${asInt(b["minLength"])} characters): ${texts(b["names"]).join(", ")}; use longer ones`;
/** Spec 204 (D-233): for a request that was priced past a price tier, else null. */
export const tierNotice = ({ type, body: b }: Event): string | null => type !== "model.completed" || asInt(b["priceTier"]) <= 0 ? null
  : `▸ this request passed the ${grouped(asCount(b["priceTierAbove"]))}-token price tier; it costs the tier's price`;
/** Spec 264: that a reply was ended early, as what the model wrote from there on shows nowhere; else null. The browser says the same. */
export const endedLine = (b: Fields): string | null => b["endedAt"] === "block" ? "the reply was ended at its second code block"
  : b["endedAt"] === "result" ? "the reply was ended at a result that it made up" : null;
/** Spec 171: a retry as a line; the first one of a request names the keys. */
export const retryLine = (b: Fields): string => "▸ " + retried(b) + (asInt(b["attempt"]) === 2 ? " · Esc stops, /model NAME switches" : "");
/** Spec 180: what api.code did, as the browser says it too: `code rename (go): 2 files, 3 edits — rename foo to bar`. */
export function codeLine(type: string, b: Fields): string {
  const server = asText(b["server"]);
  switch (type) {
    case "code.applied": {
      const left = asInt(b["unchanged"]);
      return `code ${asText(b["op"])} (${server}): ${count(asInt(b["files"]), "file")}, ${count(asInt(b["edits"]), "edit")} — ${asText(b["title"])}` +
        (left === 0 ? "" : `; the old name is still in ${count(left, "other file")}`);
    }
    case "code.command": {
      const ok = b["outcome"] === "ok",
        how = ok ? "ok, " + count(asInt(b["applyEdits"]), "edit") : "failed" + (b["error"] == null ? "" : ": " + asText(b["error"]));
      return `code command ${asText(b["command"])} (${server}): ${how} (${secs(asCount(b["durationMs"]))})`;
    }
    default: return `code refused ${server === "" ? "a server" : server}'s ${b["via"] === "applyEdit" ? "applyEdit" : "edit"}: ${asText(b["reason"])}`;
  }
}
/** Spec 166: one server's diagnostics after a step: `lsp go: 1 error, 0 warnings in 1 file (0.4 s)`. */
export function lspLine(b: Fields): string {
  const head = `lsp ${asText(b["server"])}: `, errors = asInt(b["errors"]), warnings = asInt(b["warnings"]), files = count(asInt(b["files"]), "file");
  if (b["outcome"] === "starting") return head + "still starting; diagnostics come with a later step";
  if (b["outcome"] === "stopped") return head + "stopped while checking";
  return head + (errors + warnings === 0 ? "no errors or warnings in " + files : `${count(errors, "error")}, ${count(warnings, "warning")} in ${files}`) +
    (asBool(b["late"]) ? " (earlier edits)" : "") + ` (${secs(asCount(b["waitedMs"]))})`;
}
/** Spec 165: `instructions for web/: web/AGENTS.md (1,204 chars)`, or null when no file was loaded. */
export function folderInstructionsLine(b: Fields): string | null {
  const parts = items(b["sizes"]).map(x => `${asText(at(x, "path"))} (${grouped(asInt(at(x, "chars")))} chars${asBool(at(x, "cut")) ? ", cut" : ""})`);
  return parts.length === 0 ? null : `instructions for ${asText(b["folder"])}: ${parts.join(", ")}`;
}
/** Whether an event tells of a failure, for its color. */
export function failed(type: string, b: Fields): boolean {
  return /(?:\.error|_failed|\.failed|\.blocked)$/.test(type) || type === "git.credentials_needed" ||
    ["error", "denied", "blocked"].includes(asText(b["status"])) ||
    ["deny", "block", "error", "timeout"].includes(asText(b["outcome"])) || b["stopReason"] === "error" || type === "permission.decided" && "allowed" in b &&
    !asBool(b["allowed"], true);
}
/** Specs 068 and 073: an event as a line of /events all: its agent, type and fields. Thinking shows only as its length. */
export function eventLine(e: Event, codes: Styler["codes"] = null): string {
  const { thinking, thinkingCut: _, ...rest } = e.body, body = write(e.type === "model.completed" && thinking !== undefined ? rest : e.body);
  if (codes === null) return `· [${e.agent}] ${e.type} ${body}`;
  const type = escape(e.type), { dim, step, error } = codes;
  return `${dim}·${RESET} ${step}[${escape(e.agent)}]${RESET} ${failed(e.type, e.body) ? error + type + RESET : type} ${dim}${escape(body)}${RESET}`;
}

export class EventPrinter {
  /** The background subagents, and those that the user started with /a-NAME, whose replies show when they end. */
  readonly background = new Set<string>();
  readonly userStarted = new Set<string>();
  /** The name of each agent's run that isn't over. */
  readonly #started = new Map<string, string>();
  /** Spec 269: whether main's turn started by itself, and the subagents whose last end printed a line of its own. */
  #auto = false;
  readonly #told = new Set<string>();
  #tierNoticed = false;
  readonly #lookups = new GitLookups();
  /** The last line said that a reply was ended; its step's line follows without a gap. */
  #ended = false;
  /** The reply that each subagent writes now. */
  readonly #replies = new Map<string, Unseen>();
  /** What to show of an agent's reply to somebody who begins to follow it. */
  unseen(agent: string): string { return this.#replies.get(agent)?.text ?? ""; }
  constructor(private readonly tui: Tui) {}

  onEvent(e: Event): void {
    const { tui } = this, { screen } = tui, { type, agent, body: b } = e;
    // Each call ends with this, after its changes, whether it made them or not.
    if (type === "api.call") tui.prompter.forget(agent);
    if (type === "turn.started" && agent === "main") this.#auto = asBool(b["auto"]);
    if (type === "subagent.completed") this.#told.delete(agent);
    screen.statusLine?.onEvent(e);
    screen.follow(e);
    if (screen.plugins?.onEvent(e)) screen.statusLine?.request();
    if (this.#lookups.took(e)) return;
    const line = this.#lookups.ended(e), checks = line && tui.styler.dim(escape(`▸ ${agent === "main" ? "" : this.tag(agent) + " "}${line}`));
    // Spec 128: a plugin's own steps stay out of the conversation; /plugins shows them.
    if (agent.startsWith("plugin-")) { this.#aside(checks); this.#plugin(e); return; }
    if (type === "extensions.reloaded") { for (const l of this.reloadedLines(b)) tui.line(l); return; }
    if (agent === "dictation") { this.#beside(e, null); return; }
    // The subagent that is followed shows as main does: its reply streams, then its steps. The main view shows only main's own (spec 141), and what the user
    // must know of the others. /follow all shows every agent, each subagent's lines tagged (spec 176).
    const all = tui.following === ALL, sub = agent !== "main", followed = all || agent === tui.following;
    if (sub && type === "subagent.started" && asBool(b["background"])) {
      this.background.add(agent);
      if (b["by"] === "user") this.userStarted.add(agent);
    }
    if (followed && sub && type === "subagent.completed") { this.background.delete(agent); this.userStarted.delete(agent); }
    if (sub) this.#keep(e);
    if (sub && !followed) { this.#aside(checks); this.#onMain(e); return; }
    const tagged = all && sub;
    if (sub && type === "model.delta") {
      if (tagged) tui.followAll.stream(agent, asText(b["text"]));
      else { tui.closeThinking(); tui.stream(asText(b["text"])); }
      return;
    }
    if (type === "model.thinking_delta") { if (!tagged && tui.showThinking) tui.thinking(asText(b["text"])); return; }
    // Something of another speaker (a command typed meanwhile, the browser) is no part of the reply: it prints by itself, and the reply's line waits for its
    // end.
    const beside = tui.besideReply();
    if (!beside) tui.closeThinking();
    if (type === "model.delta") return;
    const flushed = tagged ? tui.followAll.flush(agent) : !beside && tui.flushPending();
    if (tagged && type === "model.completed") tui.followAll.replyEnded(agent);
    if (type === "process.started" && !asBool(b["background"])) this.#started.set(agent, processName(asText(b["executable"]), b["args"]));
    const tier = tierNotice(e);
    if (tier !== null && !this.#tierNoticed) {
      this.#tierNoticed = true;
      tui.endOpenLine();
      tui.dim(tier);
    }
    if (!shows(tui.events, e.level)) return;
    if (beside) tui.endOpenLine();
    // Step lines start on a line of their own.
    else if (tui.events !== "none") tui.lineOpen = false;
    if (checks !== null) tui.ownLine(checks);
    this.#print(e, sub ? this.tag(agent) + " " : "", flushed);
    if (tui.events === "all") tui.ownLine(this.#asLine(e));
  }
  #keep({ type, agent, body }: Event): void {
    if (type === "model.delta") {
      let r = this.#replies.get(agent);
      if (!r) this.#replies.set(agent, r = new Unseen());
      r.add(asText(body["text"]));
    } else if (["model.completed", "model.error", "model.retry", "subagent.completed"].includes(type)) this.#replies.delete(agent);
  }
  /** What a subagent's lines start with: its custom agent's name when it has one (spec 152). */
  tag(agent: string): string { return `[${nameIn(this.tui.session, agent) ?? agent}]`; }
  #asLine(e: Event): string { const { styler: s } = this.tui; return s.color ? eventLine(e, s.codes) : s.dim(eventLine(e)); }

  #print({ type, agent, body: b }: Event, who: string, flushed: boolean): void {
    const { tui } = this, { styler: s } = tui, text = (k: string): string => asText(b[k]), say = (l: string): void => tui.ownLine(l),
      gap = (): void => tui.print("");
    // One line: names and summaries may hold line ends.
    const step = (l: string): void => say(s.step(escape(l))), error = (l: string): void => say(s.error(escape(l))),
      dim = (l: string): void => say(s.dim(escape(l)));
    const wrapped = (l: string): void => say(s.error(tui.wrap(safe(l))));
    switch (type) {
      case "subagent.started": {
        const custom = text("customAgent");
        gap();
        step(`▸ ${who}started${custom === "default" || custom === "" ? "" : " as " + custom}: ${cutLine(text("task"), 100)}`);
        break;
      }
      case "subagent.continued": gap(); step(`▸ ${who}continued: ${cutLine(text("message"), 100)}`); break;
      case "subagent.completed": {
        const stop = text("stopReason"), l = `▸ ${who}${stop} after ${count(asInt(b["steps"]), "step")}${stop === "done" && "error" in b ? ": " + text("error") : ""}`;
        if (flushed) gap();
        if (stop === "done") step(l); else error(l);
        this.#told.add(agent);
        break;
      }
      case "subagent.delivered": {
        const names = texts(b["agents"]), labels = tui.screen.subagents.labels(names), ended = new Map(items(b["ended"]).map(x => [asText(at(x, "agent")), x]));
        const all = names.map((n, i): Finished => ({ label: labels[i]!, status: asText(at(ended.get(n), "status")), steps: asInt(at(ended.get(n), "steps")),
          told: this.#told.has(n) }));
        say(wrapColored(pieces(s, finishedLine(all, this.#auto)), tui.terminal.columns));
        break;
      }
      case "subagent.closed": {
        const reason = text("reason"), by = text("by");
        dim(`▸ ${who}closed by ${by === "user" ? "you" : by === "agent" ? "the agent" : "JHarness"}${reason === "" ? "" : ` (${cutLine(reason, 100)})`}`);
        break;
      }
      case "api.call": {
        const status = asText(b["status"], "ok"), l = `▸ ${who}api ${text("api")}${b["summary"] == null ? "" : ": " + cutLine(text("summary"), 200)}`;
        if (status === "ok") dim(l); else error(`${l} (${status})`);
        break;
      }
      case "permission.decided": {
        const allowed = asBool(b["allowed"]), reason = text("reason");
        const l = `▸ ${who}${allowed ? "allowed: " : "denied: " +
          ""}${cutLine(asText(b["summary"], text("api")), 200)}${reason === "" ? "" : ` (${cutLine(reason, 100)})`}`;
        if (allowed) dim(l); else error(l);
        break;
      }
      case "subagent.waiting": case "subagent.wait_ended": { const l = this.#held(type, agent, b, who); if (l !== null) say(l); break; }
      // On the main chat the question itself shows at once; this is for when the prompt talks to a subagent and no row says it.
      case "question.waiting":
        if (tui.talking !== null && !tui.screen.on) error(
        `▸ the main agent is waiting for you: ${text("summary")} (/answer main to answer; Esc stops the turn)`);
        break;
      case "question.wait_ended": if (b["outcome"] === "stopped") error("▸ that question was denied"); break;
      // Spec 083: the model is asked up to twice in a row to send its code in a js block.
      case "model.completed": { const l = endedLine(b); if (l !== null && tui.events !== "none") { gap(); dim(`▸ ${who}${l}`); this.#ended = true; } break; }
      case "loop.nudged": gap(); dim(`▸ ${who}that code didn't run (${text("reason")}); asking ${asInt(b["attempt"]) > 1 ? "again " : ""}for it in a js block`); break;
      case "loop.code": {
        if (!this.#ended) gap();
        this.#ended = false;
        // The reply streamed as text, not as code, so the line says that it ran.
        const n = asInt(b["lines"]), missing = text("fence") === "missing" ? ` (the js line before ${n === 1 ? "it" : "them"} was missing)` : "";
        step(`▸ ${who}step ${asInt(b["step"])}: running ${count(n, "line")}${missing}`);
        break;
      }
      case "loop.result": {
        const status = text("status"), l = `▸ ${who}step ${asInt(b["step"])}: ${status}${"limit" in b ? ` (${text("limit")})` : ""}`, line = asInt(b["line"]);
        if (status === "ok") step(l); else error(l);
        if ("error" in b && !(status === "cancelled" &&
          STOPPED_WORDS.includes(text("error")))) wrapped(`  ${line > 0 ? `line ${line}: ` : ""}${text("error")}`);
        break;
      }
      case "instructions.loaded": {
        // A subfolder's files went into the conversation (spec 165); at the start the event has no folder.
        if (!("folder" in b)) break;
        const l = folderInstructionsLine(b);
        if (l !== null) { gap(); dim(`▸ ${who}${l}`); }
        this.#refused(b, who === "" ? "▸ " : "▸ " + who);
        break;
      }
      // Spec 144: another profile has other instruction files.
      case "instructions.changed":
        if (flushed) gap();
        step(instructionsLine(texts(b["before"]), texts(b["listed"])));
        this.#refused(b, "");
        break;
      case "folder.deleted": step(`▸ ${who}deleted folder ${text("path")}/ (${count(asInt(b["files"]), "file")})`); break;
      // Spec 270: a project's function is decided like a write, and shows like one; the user's own has no diff here, as its question showed it.
      case "file.changed": case "function.changed": {
        const diff = text("diff");
        if (tui.diffs === "short") {
          const l = changeLine(b, who, tui.terminal.columns, tui.terminal.grouping);
          if (l !== null) say(s.step(l));
        } else if (tui.diffs === "show" && diff !== "" && !tui.prompter.showed(agent, text("path"))) { gap(); tui.raw(s.diff(diff)); }
        break;
      }
      case "lsp.diagnostics": dim(`▸ ${who}${lspLine(b)}`); break;
      case "code.applied": dim(`▸ ${who}${codeLine(type, b)}`); break;
      case "code.command": if (b["outcome"] === "ok") dim(`▸ ${who}${codeLine(type, b)}`); else wrapped(`▸ ${who}${codeLine(type, b)}`); break;
      case "code.refused": wrapped(`▸ ${who}${codeLine(type, b)}`); break;
      case "lsp.started": dim(`▸ lsp ${text("server")} started (${text("command")}) in ${secs(asCount(b["durationMs"]))}`); break;
      case "lsp.stopped": {
        const reason = text("reason"), l = `▸ lsp ${text("server")} stopped: ${text("message")}` + (asBool(b["restarting"]) ? "; restarting it"
          : asBool(b["disabled"]) ? "; it is off for this session (/lsp shows the servers)" : "");
        if (["crashed", "limit", "start_failed"].includes(reason)) wrapped(l); else if (reason === "idle") dim(l);
        break;
      }
      case "process.started":
        // One in the background (spec 092); others show as their step. Where the user opens what it serves (spec 093).
        if (!asBool(b["background"])) break;
        gap();
        step(`▸ ${who}started ${text("process")} in the background: ${text("executable")} ${texts(b["args"]).join(" ")}${"serves" in b ? " · open " +
          "" + url(asInt(b["serves"])) : ""}`);
        break;
      case "process.completed": this.#completed(agent, b, who); break;
      case "memory.stopped": wrapped(`▸ ${who}${text("what")} was ended: ${text("reason")}`); break;
      case "todo.updated": {
        const all = items(b["items"]).map(i => ({ status: asText(at(i, "status")), text: asText(at(i, "text")) }));
        gap();
        step(`▸ ${who}todos (${all.filter(i => i.status === "done").length}/${all.length} done)`);
        for (const l of this.todoLines(all)) say(l);
        break;
      }
      case "plan.proposed":
        gap();
        step("▸ Plan:");
        s.reset();
        say(text("plan").split("\n").map(l => s.line(l)).join("\n"));
        break;
      // Plan mode has a line of its own.
      case "permission.mode": if (!tui.quietMode && text("mode") !== "plan" && text("before") !== "plan") dim("▸ mode " + text("mode")); break;
      case "plan.mode": if (!tui.quietMode) dim(`▸ plan mode ${asBool(b["plan"]) ? "on" : "off"}${b["by"] === "plan" ? ": the plan was approved" : ""}`); break;
      case "hook.ran": {
        const hook = "▸ hook " + text("hook"), reason = text("reason");
        const own = (l: string): string => tui.wrap(escape(l));
        if (b["outcome"] === "block") say(s.error(own(`${hook} blocked a call: ${reason}`)));
        else if (b["outcome"] === "continue") say(s.step(own(`${hook} asks to go on: ${reason}`)));
        else if (b["outcome"] === "error") say(s.error(own(`${hook} failed in ${text("event")}: ${reason}`)));
        break;
      }
      // A beforeDone check follows the streamed reply (spec 164).
      case "check.started": if (b["when"] === "beforeDone") gap(); dim(`▸ ${who}check ${text("check")}: running`); break;
      case "check.finished": {
        const l = `▸ ${who}check ${text("check")}: `, time = checkSeconds(asCount(b["durationMs"])), summary = text("summary");
        if (b["outcome"] === "passed") step(`${l}passed (${time})`);
        else if (b["outcome"] === "failed") {
          error(`${l}failed (${asBool(b["timedOut"]) ? "timed out" : `exit ${asInt(b["exitCode"])}`}, ${time})`);
          if (summary !== "") wrapped("  " + summary);
        } else wrapped(`${l}could not run: ${summary}`);
        break;
      }
      case "checks.still_failing": {
        const tries = asInt(b["tries"]);
        wrapped(`▸ ${who}checks still fail${tries > 0 ? ` after ${tries} ${tries === 1 ? "try" : "tries"}` : ""}: ${texts(b["checks"]).join(", ")}`);
        break;
      }
      case "context.compacted":
        if (b["by"] === "auto") dim(`▸ ${who}context compacted: about ${grouped(asInt(b["tokensBefore"]))} → ${grouped(asInt(b["tokensAfter"]))} tokens`);
        break;
      case "context.let_go": dim(`▸ ${who}${letGoLine(b)}`); break;
      case "context.compact_failed": error(`▸ ${who}compaction failed: ${text("error")}`); break;
      case "prompt.attached": {
        const files = items(b["files"]).map(f => asText(at(f, "path")) + (asBool(at(f, "folder")) ? "/" : "") + (asBool(at(f, "truncated")) ? " (cut)" : ""));
        if (files.length > 0) dim(`▸ attached ${files.join(", ")} (${grouped(asInt(b["chars"]))} characters)`);
        for (const k of items(b["skipped"])) error(`▸ not attached: @${asText(at(k, "mention"))}: ${asText(at(k, "reason"))}`);
        break;
      }
      case "secrets.short": wrapped("▸ " + shortSecrets(b)); break;
      // Spec 163: a full disk or a failed write, where --resume and the log would fail unseen. Spec 134: a token that is missing or was refused.
      case "session.log_notice": wrapped("▸ " + text("notice")); break;
      case "git.credentials_needed": wrapped(`▸ ${who}${text("notice")}`); break;
      case "session.state_failed": wrapped("▸ cannot save the session for --resume: " + text("error")); break;
      case "review.verdict":
        if (b["outcome"] === "deny") error(`▸ reviewer refused ${text("api")} (confidence ${Number(b["confidence"] ?? 0).toFixed(2)})`);
        break;
      case "review.check": dim(`▸ rule check ${text("check")} asks about ${text("api")}`); break;
      case "review.skipped": dim(`▸ ${who}${text("api")}: ${text("reason")}, reviewer's model skipped`); break;
      case "review.failed": error(`▸ reviewer failed on ${text("api")}: ${text("error")}${b["outcome"] === "deny" ? "; refused" : "; asking you"}`); break;
      // Spec 171 (D-207): the waiting line shows a retry in its place.
      case "model.retry": if (!tui.screen.waiting?.follows(agent)) dim(retryLine(b)); break;
    }
  }
  #refused(b: Fields, head: string): void {
    for (const r of items(b["refused"])) this.tui.print(this.tui.styler.error(escape(head + refusedLine({ path: asText(at(r, "path")),
      reason: asText(at(r, "reason")) }))));
  }
  #completed(agent: string, b: Fields, who: string): void {
    const { tui } = this, { styler: s } = tui, code = asInt(b["exitCode"]);
    if ("process" in b) {
      const stopped = asBool(b["stopped"]),
        l = escape(`▸ ${who}${asText(b["process"])} (${asText(b["executable"])}) ${stopped ? "stopped" : `ended with exit code ${code}`}`);
      tui.print("");
      tui.print(stopped || code === 0 ? s.step(l) : s.error(l));
      return;
    }
    // Exit 1 with no output is an answer, nothing found (git's own checks, rg), and no failure (specs 126 and 186).
    const late = asBool(b["timedOut"]), none = !late && code === 1 && isBlank(asText(b["output"])), ms = asCount(b["durationMs"]),
      name = this.#started.get(agent) ?? asText(b["executable"]);
    this.#started.delete(agent);
    const l = escape(`▸ ${who}${name}${none ? `: nothing found in ${ms} ms` : ` exited ${code} in ${ms} ms${late ? " (timed out)" : ""}`}`);
    tui.print(none || !late && code === 0 ? s.dim(l) : s.error(l));
  }
  /** A held question (spec 033), when no row of waiting questions says it; and that nobody answered in time. */
  #held(type: string, agent: string, b: Fields, who: string): string | null {
    const { tui } = this, { styler: s } = tui;
    if (type === "subagent.waiting") return tui.screen.on ? null :
      s.error(escape(`▸ ${who}is waiting for you: ${asText(b["summary"])} (/answer ${agent} to answer)`));
    return b["outcome"] === "timeout" ? s.error(escape(`▸ ${who}no one answered in time; that question was denied`)) : null;
  }
  /** A todo list with its marks: done, in progress and to do (spec 036). */
  todoLines(all: readonly { readonly status: string; readonly text: string }[]): string[] {
    const { styler: s } = this.tui;
    return all.map(({ status, text }) => status === "done" ? s.dim(escape(`  ✓ ${text}`)) : status === "in_progress" ? s.step(escape(`  ▸ ${text}`)) :
      escape(`  ☐ ${text}`));
  }

  /**
   * Spec 141: an event of a subagent that isn't followed. Only its start, the end of one that the user started (its reply is theirs), its questions and a
   * missing git token show; the rest is in /follow, /agents NAME and the log.
   */
  #onMain(e: Event): void {
    const { tui } = this, { styler: s } = tui, { type, agent, body: b } = e, who = `[${agent}] `, steps = shows(tui.events, e.level);
    const where = asBool(b["background"]) ? " in the background" : "", watch = ` (/follow ${agent} to watch)`;
    switch (type) {
      case "subagent.started": {
        // One with a name goes by it; the hint still says sub-N (spec 152).
        const custom = asText(b["customAgent"], "default"), named = nameOf(custom);
        if (steps) tui.line(s.step(tui.wrap(escape(
          `▸ ${named !== null ? `[${named}] ` : who}started${where}${custom === "default" || named !== null ? "" : " as " + custom}: ` +
            `${cutLine(asText(b["task"]), 100)}${watch}`))));
        return;
      }
      case "subagent.continued": if (steps) tui.line(s.step(tui.wrap(escape(`▸ ${who}continued${where}: ${cutLine(asText(b["message"]), 100)}${watch}`)))); return;
      case "subagent.completed": {
        this.background.delete(agent);
        if (!this.userStarted.delete(agent)) return;
        const stop = asText(b["stopReason"]), named = nameIn(tui.session, agent),
          l = escape(`▸ ${named !== null ? `[${named}] ` : who}${stop} after ${count(asInt(b["steps"]), "step")} (/agents ${agent} shows its events)`);
        tui.line((stop === "done" ? s.step(tui.wrap(l)) : s.error(tui.wrap(l))) + "\n" + this.#reply(agent, asText(b["error"])));
        return;
      }
      case "subagent.waiting": case "subagent.wait_ended": { const l = this.#held(type, agent, b, who); if (l !== null) tui.line(l); return; }
      // The user's own /close says what it did; others are in the log (spec 148).
      case "subagent.closed": return;
      case "git.credentials_needed": tui.line(s.error(tui.wrap(safe(`▸ ${who}${asText(b["notice"])}`)))); return;
    }
    this.#beside(e, null);
  }
  /** Spec 072: the reply of a subagent that the user started, which was never given to the main agent; and why it ended, if it failed. */
  #reply(name: string, error: string): string {
    const { session, styler } = this.tui, reply = session?.subagents?.reply(name) ?? null, why = error === "" ? "" : styler.error(this.tui.wrap(safe(error)));
    if (reply === null || isBlank(reply)) return why || styler.dim("(no reply)");
    // The main reply may be inside a code block right now, so this one has a styler of its own.
    const s = styler.beside();
    return strip(reply).split("\n").map(l => s.line(l)).join("\n") + (why && "\n" + why);
  }
  /** Spec 128: what a plugin's events print: its questions, failures, limits, and that the host turned it off. */
  #plugin(e: Event): void {
    const { styler: s } = this.tui, { type, agent, body: b } = e, name = asText(b["plugin"], agent.slice("plugin-".length));
    let l: string | null = null;
    if (type === "subagent.waiting" || type === "subagent.wait_ended") l = this.#held(type, agent, b, `[${agent}] `);
    else if (type === "plugins.failed") l = s.error(escape(`▸ plugin ${name} failed (${asText(b["entry"])}): ${cutLine(asText(b["error"]), 200)}`));
    else if (type === "plugins.toggled" && !asBool(b["on"]) &&
      b["by"] === "host") l = s.error(escape(`▸ plugin ${name} is off: ${cutLine(asText(b["reason"]), 200)}`));
    else if (type === "plugins.limited") l = s.dim(escape(`▸ plugin ${name} reached plugins.${asText(b["limit"])}`));
    this.#beside(e, l);
  }
  /** The lookups of an agent whose steps don't show: only /events all has them. */
  #aside(checks: string | null): void { if (checks !== null && this.tui.events === "all") this.tui.line(checks); }
  /** Lines from beside the conversation; with /events all, each event is one too. */
  #beside(e: Event, l: string | null): void {
    if (l !== null) this.tui.line(l);
    if (this.tui.events === "all" && !streamed(e.type)) this.tui.line(this.#asLine(e));
  }
  /** Spec 175: what a reload did, a line for each change. */
  reloadedLines(b: Fields): string[] {
    const { styler: s } = this.tui;
    // Spec 267: absent in a session whose settings came from no file.
    const models = b["models"] as ModelsReloaded | undefined,
      told = models ? modelLines(models).map(({ text, bad }) => { const l = escape("▸ " + cutLine(text, 600)); return bad ? s.error(l) : s.step(l); }) : [];
    if (b["error"] != null) return [...told, s.error(escape("▸ reload failed: " + cutLine(asText(b["error"]), 200)))];
    const out = items(b["changes"]).map(c => {
      const text = (k: string): string => asText(at(c, k)), x = { kind: text("kind"), name: text("name"), scope: text("scope"), what: text("what"),
        detail: text("detail") } as ExtensionChange;
      const l = escape("▸ " + cutLine(done(x), 300));
      return trouble(x) ? s.error(l) : s.step(l);
    });
    const same = !models || models.profiles.length === 0 && models.default === undefined && models.error === undefined;
    if (out.length === 0 && same) out.push(s.step(`▸ ${models ? "Models, " : ""}MCP servers, tools and instruction files: nothing changed since they loaded`));
    if (asBool(b["prompt"])) out.push(s.dim("▸ the system prompt was built again; most of the next request is not in the prompt cache"));
    return [...told, ...out];
  }
}

/**
 * Spec 176 (D-212): the replies of the subagents in /follow all, a whole line at a time and tagged, so that two agents' texts never mix inside a line. Each has
 * its own Markdown state, so that its code fences don't open or close another's.
 */
export class FollowAll {
  readonly #pending = new Map<string, string>();
  readonly #stylers = new Map<string, Styler>();
  constructor(private readonly tui: Tui) {}
  stream(agent: string, delta: string): void {
    const all = (this.#pending.get(agent) ?? "") + delta, end = all.lastIndexOf("\n") + 1;
    this.#pending.set(agent, all.slice(end));
    if (end > 0) for (const l of all.slice(0, end - 1).split("\n")) this.#line(agent, l);
  }
  /** Prints what has no line end yet as a line; says whether it did. */
  flush(agent: string): boolean {
    const rest = this.#pending.get(agent) ?? "";
    this.#pending.delete(agent);
    const line = rest !== "" && this.#line(agent, rest), held = this.#stylers.get(agent)?.held() ?? [];
    if (held.length > 0) this.#print(agent, held.join("\n"));
    return line || held.length > 0;
  }
  replyEnded(agent: string): void { this.flush(agent); this.#stylers.get(agent)?.reset(); }
  stop(): void {
    for (const a of [...this.#pending.keys()]) this.flush(a);
    this.#stylers.clear();
  }
  #line(agent: string, text: string): boolean {
    const { tui } = this;
    let s = this.#stylers.get(agent);
    if (!s) this.#stylers.set(agent, s = tui.styler.beside());
    const tag = tui.printer.tag(agent);
    // The lines around a code block come after the name.
    s.width = () => tui.styler.width() - width(tag, null) - 1;
    s.hideRunCode = tui.events === "none";
    const shown = s.replyLine(text);
    if (shown === null) return false;
    this.#print(agent, shown);
    return true;
  }
  /** Each line after the agent's name. */
  #print(agent: string, shown: string): void {
    const { tui } = this, tag = tui.styler.step(tui.printer.tag(agent)) + " ";
    tui.endOpenLine();
    tui.print(shown.split("\n").map(l => tag + l).join("\n"));
  }
}
