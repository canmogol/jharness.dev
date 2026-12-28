// The agent section: steps, subagents, a background subagent's questions, and when a conversation is summarized.
import { duration, fail, flag, section, whole } from "./check.ts";
import { asText, isNumber, isWhole, type Node, write } from "./jsonread.ts";
import { HOUR, MINUTE, SECOND } from "./units.ts";

export interface AgentSettings {
  /** The most RunJS steps in one turn (D-051). */
  readonly maxSteps: number;
  /** The most subagents one turn of the main agent may start. */
  readonly subagentsPerTurn: number;
  /** A subagent's step limit when its request and custom agent set none (D-064); it never runs more than maxSteps. */
  readonly subagentMaxSteps: number;
  /** The most background subagents running at once (D-065). */
  readonly subagentsRunning: number;
  /** What a background subagent's approval question does (spec 033, D-072), and how many milliseconds it waits. */
  readonly backgroundQuestions: "wait" | "deny";
  readonly backgroundQuestionWait: number;
  /** Whether, and at which share of the context window, a conversation is summarized (spec 039). */
  readonly autoCompact: boolean;
  readonly compactAt: number;
  /** From how many tokens on the agent's old results are let go in the middle of work; 0 for never, after a pause neither (spec 248, D-314). */
  readonly letGoAt: number;
  /** How many turns in a row the main agent may take on its own when background subagents finish; 0 never starts one (spec 054, D-087). */
  readonly autoTurns: number;
}
export const DEFAULTS: AgentSettings = {
  maxSteps: 100, subagentsPerTurn: 10, subagentMaxSteps: 100, subagentsRunning: 4, backgroundQuestions: "wait", backgroundQuestionWait: 10 * MINUTE,
  autoCompact: true, compactAt: 0.8, letGoAt: 40_000, autoTurns: 10,
};
export const MAX_STEPS_LIMIT = 500, SUBAGENTS_PER_TURN_LIMIT = 1000, SUBAGENTS_RUNNING_LIMIT = 16, AUTO_TURNS_LIMIT = 100;
/** The range compactAt may take, here and in a model profile (spec 204). */
export const MIN_COMPACT_AT = 0.5, MAX_COMPACT_AT = 0.95;
const MIN_LET_GO_AT = 1000, MAX_LET_GO_AT = 1_000_000;
const LIMITS = { maxSteps: MAX_STEPS_LIMIT, subagentsPerTurn: SUBAGENTS_PER_TURN_LIMIT, subagentMaxSteps: MAX_STEPS_LIMIT, subagentsRunning: SUBAGENTS_RUNNING_LIMIT };

/** A compactAt in its range, or `otherwise`'s refusal. */
export function compactAt(v: Node, otherwise: string): number {
  const n = isNumber(v) ? Number(v) : NaN;
  return n >= MIN_COMPACT_AT && n <= MAX_COMPACT_AT ? n : fail(`${otherwise}=${asText(v)}: expected a share of the context window from ${MIN_COMPACT_AT} to ${MAX_COMPACT_AT}`);
}

export function parse(n: Node | undefined, source: string): AgentSettings {
  const a = { ...DEFAULTS };
  for (const [key, v] of section(n, source, "agent") ?? []) {
    const where = `${source}: agent.${key}`;
    switch (key) {
      case "maxSteps": case "subagentsPerTurn": case "subagentMaxSteps": case "subagentsRunning": a[key] = whole(where, v, 1, LIMITS[key], 32); break;
      case "autoTurns": a.autoTurns = whole(where, v, 0, AUTO_TURNS_LIMIT, 32); break;
      case "backgroundQuestions": a.backgroundQuestions = v === "wait" || v === "deny" ? v : fail(`${where}=${write(v)}: expected "wait" or "deny"`); break;
      case "backgroundQuestionWait":
        a.backgroundQuestionWait = duration(v, 10 * SECOND, HOUR) ?? fail(`${where}=${asText(v)}: expected a duration from 10s to 1h, such as 10m`);
        break;
      case "autoCompact": a.autoCompact = flag(v, where + " must be true or false"); break;
      case "compactAt": a.compactAt = compactAt(v, where); break;
      case "letGoAt": {
        const n = isWhole(v) ? Number(v) : NaN;
        a.letGoAt = n === 0 || n >= MIN_LET_GO_AT && n <= MAX_LET_GO_AT ? n
          : fail(`${where}=${asText(v)}: expected 0, or a whole number from ${MIN_LET_GO_AT} to ${MAX_LET_GO_AT}`);
        break;
      }
      default: fail(where + " is not a known setting (known: autoCompact, autoTurns, backgroundQuestionWait, backgroundQuestions, compactAt, "
        + "letGoAt, maxSteps, subagentMaxSteps, subagentsPerTurn, subagentsRunning)");
    }
  }
  return a;
}
