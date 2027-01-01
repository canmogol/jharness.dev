// One event of a session log as a line for people (spec 021): `jharness log SESSION`, `jharness view` and /agents NAME.
import { asBool, asInt, asText } from "../net/jsonfields.ts";
import { cut } from "../agent/javatext.ts";
import { ENVELOPE } from "../events/bus.ts";
import { Num, write, type Fields } from "../events/json.ts";
import { escape } from "./terminalsafe.ts";
import { RESET } from "./width.ts";

/** Longest value shown of a field, in characters; a whole body gets twice that. */
export const CUT = 120;
/** The main fields of each type, in order; other types show their whole body. */
const FIELDS: Readonly<Record<string, string>> = {
  "session.started": "workspace branch provider model trusted offline", "git.branch": "branch detached before", "session.crashed": "exception report",
  "session.resumed": "from fork turns messages", "session.state_failed": "error", "session.log_notice": "notice",
  "session.model_changed": "profile provider model contextWindow", "subagent.started": "customAgent model modelId maxSteps background task",
  "subagent.delivered": "agents", "mcp.connected": "server transport tools error", "mcp.called": "server tool isError error",
  "lsp.started": "server command root durationMs", "lsp.stopped": "server root reason message disabled",
  "lsp.diagnostics": "server step files errors warnings outcome waitedMs", "code.applied": "op server files edits unchanged title",
  "code.refused": "op server via reason", "code.command": "server command outcome applyEdits durationMs error", "command.shadowed": "name file from",
  "statusline.ready": "from items", "statusline.failed": "reason error", "command.ran": "name kind outcome error",
  "command.changed": "name scope kind change", "agent.changed": "name scope change", "subagent.continued": "background message",
  "subagent.closed": "by reason", "files.mount_changed": "change path scope by", "function.changed": "name scope change", "skill.loaded": "name scope file",
  "skill.changed": "name scope change", "plugins.saved": "name scope change", "permission.mode": "mode before by", "hook.ran": "hook event outcome reason",
  "hook.proposed": "rule hookable name scope path cases reason", "hook.tested": "name passed failed error", "hook.saved": "name scope path",
  "hook.declined": "by reason rule", "subagent.waiting": "summary", "subagent.wait_ended": "outcome", "question.waiting": "summary",
  "folder.deleted": "path files bytes", "tools.updates": "missing differ", "instructions.loaded": "profile folder files missing refused",
  "instructions.changed": "profile before listed files missing refused", "extensions.reloaded": "by error models changes prompt", "conversation.cleared": "messages clearedThrough",
  "checkpoints.pruned": "sessions bytes days", "question.wait_ended": "api outcome", "web.control": "action outcome", "ui.theme": "theme before",
  "subagent.completed": "stopReason steps durationMs error", "context.compacted": "by reason tokensBefore tokensAfter messagesAfter",
  "context.compact_failed": "by error stopReason outputTokens thinkingChars attempts", "context.let_go": "reason results tokensBefore tokensAfter", "model.context_window": "profile window from server reported set",
  "prompt.attached": "files skipped chars", "review.verdict": "api confidence outcome durationMs waitedMs inputChars",
  "review.failed": "api error outcome durationMs waitedMs inputChars", "review.check": "api check outcome", "review.skipped": "api reason",
  "git.credentials_needed": "op target key secret refused", "turn.started": "prompt", "turn.completed": "steps stopReason contextTokens error cutOff",
  "model.request": "profile model attempt messages cacheTtl", "model.response": "status attempt durationMs requestId",
  "model.completed": "stopReason endedAt inputTokens outputTokens thinkingTokens usageEstimated inputEstimated cacheReadTokens cacheWriteTokens cacheWrite1hTokens cacheTtl costUsd priceTier answeredBy text",
  "model.error": "message", "model.retry": "reason attempt attempts waitMs", "cost.limit_reached": "reason costUsd limitUsd from", "time.limit_reached": "limitMs elapsedMs", "loop.code": "step lines fence",
  "loop.nudged": "reason attempt", "loop.result": "step status limit error", "api.call": "api status summary", "permission.asked": "api kind summary",
  "permission.decided": "api allowed reason summary by", "permission.rule_added": "kind path op", "process.started": "process lookup executable args serves",
  "process.completed": "process lookup executable exitCode durationMs timedOut stopped", "process.refused": "executable reason",
  "process.retried": "executable attempt reason", "process.unlisted": "executable paths setting", "file.changed": "path",
  "checkpoint.restored": "files turns", "network.allowed": "host port reason", "network.blocked": "host port reason", "network.asked": "host port reason",
  "network.refused": "status request reason hosts caller", "network.failed": "host port reason", "http.request": "method url",
  "http.response": "method url status durationMs", "sandbox.run_started": "profile", "sandbox.run_completed": "status durationMs",
  "sandbox.limit_exceeded": "limit message", "sandbox.os": "mechanism available proc reason", "memory.limit": "limitBytes heapBytes", "memory.stopped": "what reason",};
const DIM = "\x1b[2m", CYAN = "\x1b[36m", RED = "\x1b[31m";

/** An event as it was parsed: plain, or with its numbers and names as they stand in the log. */
export type Logged = Fields | ReadonlyMap<string, unknown>;
const all = (e: Logged): Iterable<[string, unknown]> => e instanceof Map ? e : Object.entries(e);
const get = (e: Logged, name: string): unknown => e instanceof Map ? e.get(name) : Object.hasOwn(e, name) ? (e as Fields)[name] : undefined;
const MOST = 2 ** 31 - 1;
/** For a yes or no: a number written as a double says neither, also a whole one. */
const plain = (v: unknown): unknown => v instanceof Num ? v.integral ? Number(v.text) : 0.5 : v;
/** A field as text, `otherwise` when it is missing or null; without it, that is "" and "null". */
export function textOf(e: Logged, name: string, otherwise?: string): string {
  const v = get(e, name);
  return v === null && otherwise === undefined ? "null" : v instanceof Num ? v.text.replaceAll('"', "") : asText(v, otherwise);
}
/** A whole number as the original's int holds it: a longer one keeps its last 32 bits, and one with a fraction or an exponent stops at the ends. */
export function intOf(e: Logged, name: string): number {
  const v = get(e, name);
  if (v instanceof Num) return v.integral ? Number(BigInt.asIntN(32, BigInt(v.text)))
    : Math.trunc(Math.min(Math.max(Number(v.text.replaceAll('"', "")), -MOST - 1), MOST));
  // The viewer writes a number past all others as this text.
  const end = typeof v === "string" ? /^\s*([+-]?)Infinity\s*$/.exec(v) : null;
  return end ? end[1] === "-" ? -MOST - 1 : MOST : asInt(v);
}

const TIME = /^(\d{4}-\d\d-\d\d)[tT](\d\d:\d\d:\d\d)(?:\.\d{0,9})?([zZ]|[+-]\d\d(?::?\d\d)?)$/;
/** The time an event says, in milliseconds, or null when that is none: a log may come from anywhere. */
export function timeOf(e: Logged): number | null {
  const [, day = "", time = "", zone = ""] = TIME.exec(textOf(e, "ts")) ?? [],
    ms = Date.parse(`${day}T${time}${/^[+-]\d\d$/.test(zone) ? zone + ":00" : zone.toUpperCase()}`);
  // Date.parse takes 30 February for 2 March.
  return Number.isNaN(ms) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day ? null : ms;
}
const two = (n: number): string => String(n).padStart(2, "0");
/** The day and the time in the zone of this machine, or in UTC. */
export function local(ms: number, utc = false): { readonly day: string; readonly time: string } {
  const d = new Date(utc ? ms : ms - new Date(ms).getTimezoneOffset() * 60_000);
  return { day: `${String(d.getUTCFullYear()).padStart(4, "0")}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`,
    time: `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}` };
}
/** When a session started, for a list of them. */
export const startedText = (ms: number, utc = false): string => { const { day, time } = local(ms, utc); return `${day} ${time.slice(0, 5)}`; };

const FAILED_TYPE = /\.error$|[._]failed$|\.blocked$/, BAD_STATUS = ["error", "denied", "blocked"], BAD_OUTCOME = ["deny", "block", "error", "timeout"];
/** Spec 073: whether an event tells of a failure, which is shown in red. */
export const failed = (type: string, e: Logged): boolean => FAILED_TYPE.test(type) || BAD_STATUS.includes(textOf(e, "status", "")) ||
  BAD_OUTCOME.includes(textOf(e, "outcome", "")) ||
  textOf(e, "stopReason", "") === "error" || type === "permission.decided" && get(e, "allowed") !== undefined && !asBool(plain(get(e, "allowed")), true) ||
    type === "git.credentials_needed";
/** Whether the list of sessions counts it as an error. */
export const isError = (e: Logged): boolean => {
  const type = textOf(e, "type");
  return type === "model.error" || type === "session.crashed" || type === "turn.completed" && textOf(e, "stopReason") === "error";
};

export class LogFormat {
  readonly #full: boolean;
  readonly #color: boolean;
  readonly #utc: boolean;
  #day = "";
  /** @param color dim time and turn, a cyan agent, a failure's type in red (spec 072); @param utc for tests, instead of the machine's zone */
  constructor({ full = false, color = false, utc = false }: { full?: boolean; color?: boolean; utc?: boolean } = {}) {
    this.#full = full;
    this.#color = color;
    this.#utc = utc;
  }
  #paint(code: string, text: string): string { return this.#color ? code + text + RESET : text; }

  /** A line with the date when that changes, then `HH:mm:ss  t1  type  fields`. Every part is escaped. */
  line(e: Logged): string {
    const ms = timeOf(e), at = ms === null ? null : local(ms, this.#utc), type = textOf(e, "type", "?"), agent = textOf(e, "agent", "main"),
      body = this.#body(type, e);
    let day = "";
    if (at !== null && at.day !== this.#day) day = this.#paint(DIM, `── ${this.#day = at.day} ──`) + "\n";
    const turn = this.#paint(DIM, `${at?.time ?? "--:--:--"}  t${intOf(e, "turn")}`), who = agent === "main" ? "" : " "
      + this.#paint(CYAN, `[${escape(agent)}]`);
    return `${day}${turn}${who}  ${failed(type, e) ? this.#paint(RED, escape(type)) : escape(type)}${body && "  " + body}`;
  }
  #body(type: string, e: Logged): string {
    const names = this.#full || !Object.hasOwn(FIELDS, type) ? null : FIELDS[type]!.split(" ");
    if (names === null) {
      const body = new Map([...all(e)].filter(([k]) => !(ENVELOPE as readonly string[]).includes(k)));
      return body.size === 0 ? "" : escape(this.#full ? write(body) : cut(write(body), CUT * 2));
    }
    return names.flatMap(n => {
      const v = get(e, n);
      return v === undefined || v === null ? [] : [`${n}=${escape(cut(typeof v === "string" ? v : write(v), CUT))}`];
    }).join(" ");
  }
}
/** A line of a log that a browser is sent, for the terminal of `jharness view`. */
export const rawLine = (f: LogFormat, e: Logged | null, raw: string): string => e === null ? "not JSON: " + escape(cut(raw, CUT)) : f.line(e);
