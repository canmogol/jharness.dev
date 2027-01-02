// Spec 176 (D-212): an event's level, the lowest /events choice that shows it. The host stamps it on every event's envelope
// here, in one place; the terminal and the browser view only compare it with their choice. "none" means shown at every choice:
// replies and what needs the user.
import { isObject, Num, parse, parseExact, plain, write, type Exact, type Fields } from "./json.ts";

/** The choices and levels, fewest events first. */
export const LEVELS = ["none", "steps", "details", "all"] as const;
export type Level = typeof LEVELS[number];
const isLevel = (v: unknown): v is Level => (LEVELS as readonly unknown[]).includes(v);

/** Whether a view set to `choice` shows an event of `level`; an unknown level counts as all, an unknown choice as steps. */
export const shows = (choice: string | null, level: string | null): boolean =>
  (isLevel(level) ? LEVELS.indexOf(level) : 3) <= (isLevel(choice) ? LEVELS.indexOf(choice) : 1);

/** As Jackson's asBoolean: also a whole number that isn't 0 and the text "true". From 1e21 on a number is a double (see `write`). */
const truthy = (v: unknown): boolean => v === true || Number.isInteger(v) && v !== 0 && Math.abs(v as number) < 1e21 || typeof v === "string" && v.trim() === "true";
const has = (v: unknown): boolean => v !== undefined && v !== null;

/** Why review.skipped says that a change wasn't scored after /reviewer off (spec 257). */
export const SWITCHED_OFF = "switched off";
type Rule = Level | ((b: Fields) => Level);
const either = (yes: Level, no: Level, when: (b: Fields) => boolean): Rule => b => when(b) ? yes : no;
const RULES = new Map<string, Rule>(Object.entries({
  // Spec 180: a refused api.code edit needs the user to see it. Spec 164: so do checks still failing when the turn ends.
  none: ["model.delta", "model.thinking_delta", "model.completed", "model.error", "model.retry", "cost.limit_reached", "time.limit_reached", "turn.started",
    "question.waiting", "permission.asked", "subagent.waiting", "subagent.delivered", "file.changed", "folder.deleted", "todo.updated", "plan.proposed", "plan.mode",
    "permission.mode", "instructions.changed", "prompt.attached", "git.credentials_needed", "review.failed", "review.check", "reviewer.toggled",
    "context.compact_failed", "context.let_go", "session.log_notice", "session.state_failed", "session.crashed", "secrets.short", "process.unlisted", "result",
    "code.refused", "checks.still_failing"],
  steps: ["subagent.started", "subagent.continued", "subagent.completed", "subagent.closed", "loop.code", "loop.result", "loop.nudged",
    "session.model_changed", "session.resumed", "ui.theme", "git.branch", "lsp.diagnostics", "lsp.started", "code.applied",
    "code.command", "hook.proposed", "hook.tested", "hook.saved", "hook.declined", "check.started", "check.finished", "checks.toggled"],
  details: ["api.call", "permission.decided"],
} satisfies Partial<Record<Level, string[]>>).flatMap(([level, types]) => types.map((t): [string, Rule] => [t, level as Level])));
const WAIT_ENDED = either("none", "all", b => b["outcome"] === "timeout");
for (const [type, rule] of Object.entries<Rule>({
  "subagent.wait_ended": WAIT_ENDED,
  "question.wait_ended": either("none", "all", b => b["outcome"] === "stopped"),
  "hook.ran": either("all", "none", b => b["outcome"] === "ok"),
  // A line for each change is what the user turned off.
  "review.skipped": either("all", "steps", b => b["reason"] === SWITCHED_OFF),
  "review.verdict": either("none", "all", b => b["outcome"] === "deny"),
  "context.compacted": either("none", "steps", b => b["by"] === "auto"),
  "process.completed": either("none", "details", b => has(b["process"])),
  "process.started": either("steps", "all", b => truthy(b["background"])),
  // Spec 247: agent code's own end is the error of its step.
  "memory.stopped": either("all", "none", b => b["what"] === "agent code"),
  // Spec 270: one of the project's is a file that changed, perhaps without a question.
  "function.changed": either("none", "all", b => has(b["diff"])),
  "turn.completed": either("steps", "none", b => b["stopReason"] === "done" && !has(b["notice"])),
  "instructions.loaded": either("steps", "all", b => has(b["folder"])),
  "lsp.stopped": b => ["crashed", "limit", "start_failed"].includes(b["reason"] as string) ? "none" : b["reason"] === "idle" ? "steps" : "all",
})) RULES.set(type, rule);
/** Spec 128: a plugin's steps stay in its pane; its failures, limits, a turn-off by the host and its questions show. */
const PLUGIN = new Map<string, Rule>([
  ["plugins.failed", "none"], ["plugins.limited", "none"], ["subagent.waiting", "none"], ["subagent.wait_ended", WAIT_ENDED],
  ["plugins.toggled", either("none", "all", b => !truthy(b["on"]) && b["by"] === "host")],
]);

/** The level of an event from `agent` of `type` with these body fields (the envelope's may be there too). */
export function levelOf(agent: string, type: string, body: Fields): Level {
  // Spec 145: dictation's whisper-cli runs and notices; the status area and the browser's strip show what it does.
  if (agent === "dictation") return "all";
  const rule = (agent.startsWith("plugin-") || type.startsWith("plugins.") ? PLUGIN : RULES).get(type) ?? "all";
  return typeof rule === "string" ? rule : rule(body);
}

/**
 * One JSON line of a log with its level: as it is when it has one of the four, or isn't an event; else (a log from before spec
 * 176) with the level placed after its type.
 */
export function stampLine(line: string): string {
  let e: Exact;
  try {
    const quick = parse(line);
    if (!isObject(quick) || isLevel(quick["level"]) || typeof quick["type"] !== "string") return line;
    e = parseExact(line);
  } catch { return line; }
  const m = e as Map<string, Exact>, agent = m.get("agent"), type = m.get("type") as string;
  // A number written as a double is never a yes, also a whole one.
  const body = Object.fromEntries(Array.from(m, ([k, v]) => [k, v instanceof Num && !v.integral ? 0.5 : plain(v)]));
  const level = levelOf(typeof agent === "string" ? agent : "", type, body);
  return write(new Map([...m].flatMap(([k, v]): [string, Exact][] => k === "level" ? [] : k === "type" ? [[k, v], ["level", level]] : [[k, v]])));
}
