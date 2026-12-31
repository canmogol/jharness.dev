// A run without a terminal (specs 035, 047, 054 and 214): jharness -p PROMPT, whose output is the reply, one result object, or every event as a line of JSON.
import type { Expansion } from "../agent/commandrunner.ts";
import * as InstructionFiles from "../agent/instructionfiles.ts";
import * as Mentions from "../agent/mentions.ts";
import { retryLine } from "../agent/modeltrouble.ts";
import { endedLine } from "./eventprinter.ts";
import type { Session } from "../agent/session.ts";
import { letGoLine } from "../agent/oldresults.ts";
import { forPrint, KEPT, NOT_ASKED, type TurnResult } from "../agent/turnstop.ts";
import type { Event } from "../events/bus.ts";
import { Interrupted } from "../events/cancel.ts";
import { exact } from "../events/bus.ts";
import { isObject, write, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import type { OnDelta } from "../llm/modelprovider.ts";
import { TUNNEL_FAILED } from "../net/httpclient.ts";
import { asBool, asText, at, items } from "../net/jsonfields.ts";
import { updateLines } from "../process/tooldefinitions.ts";
import { Lines, type Output } from "./output.ts";
import * as Safe from "./terminalsafe.ts";
import type { TimeLimit } from "./timelimit.ts";
import { dollars, millionths, Tally } from "./usage.ts";

export const OUTPUTS = ["text", "json", "stream-json"] as const;
export type Format = typeof OUTPUTS[number];
/** max_cost: --max-cost ended the run (spec 214); max_time: --max-time did (spec 223). */
type Outcome = Omit<TurnResult, "stopReason"> & { readonly stopReason: TurnResult["stopReason"] | "max_cost" | "max_time" };

/**
 * Why a request that failed surely cost nothing: the server answered with an error, or no connection to it was ever made. Of our own proxy's 502 the words tell
 * which it was. Any other reason, such as a server that says nothing or hangs up, leaves it open whether the model worked on it.
 */
const COST_NOTHING = new RegExp("^(?:HTTP \\d+|offline|connection: (?:ConnectException|SSLHandshakeException|HttpConnectTimeoutException)" +
  "|unreachable: (?:Connection refused|No route to host|Network is unreachable|Connect timed out|cannot resolve .*))$");

/** The result object of --output json and stream-json (spec 047, D-082), gathered from the session's events. */
export class HeadlessResult {
  readonly #started = performance.now();
  readonly #usage = new Tally();
  /** Spec 223: each agent's request under way, and whether its answer has begun to come. */
  readonly #open = new Map<string, boolean>();
  #brokenOff = 0;
  readonly #files = new Set<string>();
  /** Whether git may have changed files that `#files` doesn't hold. */
  #gitFiles = false;
  readonly #denied: Fields[] = [];
  readonly #subagents = new Set<string>();
  constructor(private readonly session: string | null) {}
  readonly onEvent = ({ type, agent, body: b }: Event): void => {
    switch (type) {
      case "model.request": this.#open.set(agent, false); break;
      case "model.response": if (b["status"] === 200 && this.#open.has(agent)) this.#open.set(agent, true); break;
      case "model.completed":
        this.#open.delete(agent);
        this.#usage.add(b);
        break;
      case "model.retry": case "model.error": this.#failed(agent, asText(b["message"]), asText(b["reason"])); break;
      case "file.changed": this.#files.add(asText(b["path"])); break;
      case "api.call": case "sandbox.run_completed": {
        const g = b["git"];
        if (!isObject(g)) break;
        for (const f of items(g["restored"])) this.#files.add(asText(f));
        this.#gitFiles ||= asBool(g["files"]);
        break;
      }
      case "folder.deleted": this.#files.add(asText(b["path"]) + "/"); break;
      case "permission.decided":
        if (!asBool(b["allowed"], true)) this.#denied.push({ agent, api: asText(b["api"]), summary: asText(b["summary"]), reason: asText(b["reason"]) });
        break;
      case "subagent.started": this.#subagents.add(agent); break;
    }
  };
  /** Without a reason it wasn't sent, as for want of a key. */
  #failed(agent: string, message: string, reason: string): void {
    const begun = this.#open.get(agent);
    if (begun === undefined) return;
    this.#open.delete(agent);
    if (begun || message === "interrupted" || reason !== "" && !COST_NOTHING.test(reason) && !message.includes(TUNNEL_FAILED)) this.#brokenOff++;
  }
  /** The usage, and how many more requests gave no whole answer. One still under way is broken off by the end that follows. */
  #used(): Fields {
    const unfinished = this.#brokenOff + this.#open.size;
    return { ...this.#usage.json(), ...unfinished > 0 && { unfinishedRequests: unfinished } };
  }
  result({ stopReason, steps, error, notice, after = "" }: Outcome, reply: string, exitCode: number): Fields {
    return { type: "result", session: this.session, stopReason, reply, steps, ...error !== null && { error }, exitCode,
      durationMs: Math.floor(performance.now() - this.#started), usage: this.#used(), filesChanged: [...this.#files],
        ...this.#gitFiles && { gitMayHaveChangedFiles: true }, ...stopReason !== "error" && notice !== undefined
          && { notice: after === "" ? notice : `${notice} ${after}` }, denied: this.#denied,
        subagents: [...this.#subagents] };
  }
}
/** With --output json or stream-json, a failure before the session opens gives a result object too. */
export const startFailed = (error: string, session: string | null = null): Fields => ({ type: "result", session, stopReason: "error", error, exitCode: 2 });
/** The result of a run whose time was up before its session was open: no request was sent. */
export const notOpened = (error: string, exitCode: number): Fields =>
  new HeadlessResult(null).result({ reply: "", stopReason: "max_time", steps: 0, error }, "", exitCode);
/** 0 when the turn finished; 1 when it failed or stopped early, such as at agent.maxSteps (spec 047). */
export const exitCode = (r: Pick<Outcome, "stopReason">): number => r.stopReason === "done" ? 0 : 1;
export const jsonLine = (v: unknown): string => Safe.escapeJson(write(v)) + "\n";

export interface Run {
  readonly prompt: string;
  readonly format: Format;
  readonly debug: boolean;
  readonly maxCost: number | null;
  readonly time: TimeLimit | null;
  readonly out: Output;
  readonly err: Output;
  /** The events since the session began, which come first in stream-json. */
  readonly before: readonly Event[];
  /** The code of a signal that ended the run, or 0. */
  readonly ended: () => number;
}
/** Runs the prompt in an open session; gives the exit code. */
export async function headless(s: Session, { prompt, format, debug, maxCost, time, out, err, before, ended }: Run): Promise<number> {
  const text = format === "text", say = (line: string): void => err.write(`jharness: ${Safe.text(line)}\n`), result = new HeadlessResult(s.id);
  for (const l of updateLines(s.toolUpdates)) say(l);
  for (const n of s.takeStartNotices()) say(Safe.escape(n));
  for (const r of s.instructions.refused) say(InstructionFiles.line(r));
  if (s.contextNotice !== null && !s.contextNotice.startsWith("Context window:")) say(s.contextNotice);
  const lines = new Lines(out), log = new Lines(err);
  if (format === "stream-json") for (const e of before) lines.add(exact(e));
  // Spec 247: its replies would be paid for and none could be acted on. The notice above has said why.
  if (s.cantWork !== null) {
    if (!text) lines.add(startFailed(s.cantWork, s.id));
    await lines.done();
    return ended() || 2;
  }
  // The replies of one run come after each other, each on lines of its own.
  let open = false, over = false, settled = false;
  const show = (t: string): void => { if (t !== "") { out.write(t); open = !t.endsWith("\n"); } };
  s.bus.subscribe(e => {
    result.onEvent(e);
    if (text && e.type === "loop.result") show("\n");
    if (e.agent === "main" && (e.type === "model.completed" || e.type === "model.retry")) over = true;
    if (e.type === "prompt.attached") notAttached(items(e.body["skipped"]), say);
    // Spec 171 (D-207): each retry in words.
    if (text && !debug && e.type === "model.retry" && e.agent === "main") say(Safe.escape(retryLine(e.body)));
    // Spec 264: else nothing says that the model wrote more than what is printed.
    const ended = text && !debug && e.type === "model.completed" && e.agent === "main" ? endedLine(e.body) : null;
    if (ended !== null) say(ended);
    // Of each turn, as a background subagent's report starts another one after an answer that was printed too.
    if (text && e.type === "turn.completed" && e.agent === "main" && "cutOff" in e.body) say(asText(e.body["cutOff"]));
    if (text && !debug && e.type === "context.let_go" && e.agent === "main") say(letGoLine(e.body));
    // The session's close still says things, which its log has; here the result is the last line.
    if (format === "stream-json" && !settled) lines.add(exact(e));
    if (debug && !e.type.endsWith("delta")) log.add(exact(e));
  });
  /** Spec 223: the time was up before anything else ended the run; `waited`, that background subagents were still at work, or their replies not read yet. */
  let timeUp = false, waited = false;
  time?.onUp(() => {
    if (settled || ended() !== 0) return;
    timeUp = true;
    waited = s.subagents !== null && (s.subagents.running().length > 0 || s.subagents.deliveryPending);
    s.bus.publish({ agent: "main", turn: 0 }, "time.limit_reached", time.fields);
  });
  const cost = maxCost === null ? null : watchCost(s, maxCost, () => timeUp), onDelta: OnDelta = d => {
    if (!text || d === "") return;
    if (over && open) show("\n");
    over = false;
    show(Safe.text(d));
  };
  let printed: string | null = null, r: Outcome;
  try {
    const x = await expanded(s, prompt);
    if (x.print === null) r = await deliver(s, await s.turn(x.prompt ?? "", onDelta), onDelta, say,
      () => cost?.stopped() != null, () => timeUp);
    else {
      printed = x.print;
      if (text) out.write(Safe.text(printed) + "\n");
      r = { reply: "", stopReason: "done", steps: 0, error: null };
    }
  } catch (e) {
    // A signal also ends the loading of the commands, or the one that runs, before there is a turn.
    if ((ended() !== 0 || timeUp) && (e instanceof Interrupted || e instanceof CommandFailed))
      r = { reply: "", stopReason: "interrupted", steps: 0, error: null, notice: NOT_ASKED, after: KEPT };
    else if (e instanceof CommandFailed) r = { reply: "", stopReason: "error", steps: 0, error: e.message };
    else throw e;
  }
  // So that the result has what the subagents still did, and spent.
  if (timeUp) await s.stopWork();
  const stopped = cost?.stopped() ?? null, cut = r.stopReason === "interrupted";
  if (stopped !== null)
    r = { reply: r.reply, stopReason: "max_cost", steps: r.steps, error: stopped, ...cut && { notice: r.notice ?? "", after: r.after ?? "" } };
  else if (timeUp && (cut || r.stopReason === "done" && waited)) r = { ...r, stopReason: "max_time", error: time!.error };
  const code = ended() || exitCode(r);
  settled = true;
  if (r.stopReason === "done" && r.cutOff !== undefined) r = { ...r, error: r.cutOff };
  if (text) out.write("\n"); else lines.add(result.result(r, printed ?? r.reply, code));
  await Promise.all([lines.done(), log.done()]);
  if (r.stopReason === "error") say(r.notice === undefined ? r.error ?? "null" : forPrint(r.notice));
  else if (text && r.stopReason !== "done") {
    say(`stopped: ${r.stopReason}${r.error === null ? "" : ` (${r.error})`}`);
    if (r.after) say(Safe.escape(r.after));
  }
  return code;
}

/**
 * A script with a wrong path would else get an answer about a file that nobody read. What the file policy refused is only counted: this goes to logs, which more
 * people read than the user's terminal.
 */
function notAttached(skipped: readonly unknown[], say: (line: string) => void): void {
  let refused = 0;
  for (const k of skipped) {
    const reason = asText(at(k, "reason"));
    if (Mentions.ordinary(reason)) say(Safe.escape(`not attached: @${asText(at(k, "mention"))}: ${reason}`)); else refused++;
  }
  if (refused > 0) say(`not attached: ${refused === 1 ? "a path" : refused + " paths"} that the agent may not read`);
}
class CommandFailed extends Error {}
/** A prompt that is /c-NAME ARGS (spec 069) or /s-NAME ARGS (spec 122) becomes what the command or skill makes of it. */
async function expanded(s: Session, prompt: string): Promise<Expansion> {
  const [, kind, name = "", args = ""] = /^\/([cs])-([^ \t\n\x0b\f\r]*)(?:[ \t\n\x0b\f\r]+([^]*))?$/.exec(prompt.startsWith("/") ? P.strip(prompt) : "") ?? [];
  let t = prompt;
  if (kind === "s" && (await s.skills.read()).found.has(name)) t = await s.skills.invoke(name, args);
  if (kind === "c") {
    const c = await s.commands();
    if (c.commands.has(name)) {
      try { return await c.run(name, args); }
      catch (e) { throw new CommandFailed((e as Error).message); }
    }
  }
  return { prompt: t, print: null };
}
/**
 * After the prompt's turn (spec 054): while background subagents run, each reply that comes back starts another turn, up to agent.autoTurns. The result is the
 * last turn's, with every turn's steps.
 */
async function deliver(s: Session, first: TurnResult, onDelta: OnDelta, say: (line: string) => void, spent: () => boolean,
  late: () => boolean): Promise<TurnResult> {
  const { subagents, settings: { agent: { autoTurns } } } = s;
  let r = first, { steps } = first;
  if (subagents === null) return r;
  for (let n = 0; n < autoTurns && r.stopReason === "done" && !spent() && await subagents.awaitFinished(); n++) {
    if (late()) break;
    const next = await s.deliveryTurn(onDelta);
    if (next === null) break;
    r = { ...next, steps: steps += next.steps };
  }
  const left = subagents.running();
  if (left.length > 0) say(`stopping ${left.join(", ")}, still running when the run ended${r.stopReason === "done" ? ` (agent.autoTurns: ${autoTurns})` : ""}`);
  return r;
}
/**
 * Spec 214 (D-252): adds up every agent's costUsd. Once it reaches the limit, or a request comes back without a price, no agent sends another request; those
 * already sent still finish and count. Says why the run was stopped, or null; once the run is `over` for another reason, nothing is stopped any more.
 */
function watchCost(s: Session, limit: number, over: () => boolean): { stopped(): string | null } {
  let spent = 0, about = "", stopped: string | null = null;
  s.gateRequests(() => stopped !== null);
  s.bus.subscribe(({ type, agent, body }) => {
    if (type !== "model.completed") return;
    const priced = "costUsd" in body;
    if (typeof body["costUsd"] === "number") spent += body["costUsd"];
    if (body["inputEstimated"] === true) about = "about ";
    if (stopped !== null || over() || priced && spent < limit) return;
    stopped = priced ? `spent ${about}${dollars(spent)} of --max-cost ${dollars(limit)}` : `a request from ${agent} had no price, so --max-cost can't count it`;
    s.bus.publish({ agent: "main", turn: 0 }, "cost.limit_reached", { limitUsd: limit, costUsd: millionths(spent), reason: priced ? "limit" : "unpriced",
      from: agent });
  });
  return { stopped: () => stopped };
}
