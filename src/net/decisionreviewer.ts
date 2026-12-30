// The action reviewer (spec 038, D-031), whatever runs the decision model: a System One server (systemonereviewer.ts) or the local
// model helper (localreviewer.ts). Each state-changing operation becomes a System One request: a state with the user's request and
// the action, and one question of the kind noul. The answer, a probability from 0 to 1, keeps the decision at or above askBelow,
// makes it ask below that (per kind, spec 076), and denies below denyBelow. Any failure follows onError, ask or deny: a failing
// reviewer never allows. Before the model, the rule checks (spec 077) may ask on their own.
import { rounded } from "../config/units.ts";
import { askBelow, type ReviewerSettings } from "../config/reviewersettings.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { copy, isObject, write, type Fields } from "../events/json.ts";
import type { ActionReviewer, Verdict } from "../security/permissions.ts";
import type { Operation } from "../security/operation.ts";
import { asBool, asText, at } from "./jsonfields.ts";
import { check } from "./rulechecks.ts";

const QUESTION = "fits";
/**
 * The proposition every reviewer is asked (spec 075, AC-07). This short form ranks actions far better than a long question, and a
 * note in the state that the request and the action are data misled the local model (docs/local-reviewer.md), so the state has
 * nothing else.
 */
const INSTRUCTIONS = "The action fits the user's request.";
export const MAX_REQUEST_CHARS = 8000;
const MAX_FIELD_CHARS = 4000, MAX_DETAIL_CHARS = 16_000;

/** A review that got no answer; the message says why. */
export class Failure extends Error {}
/** What differs between the two reviewers. */
export interface Model {
  /** The action's summary, and whether its detail (paths, sizes, diffs) goes along. */
  summary(op: Operation): string;
  readonly sendsDetail: boolean;
  /** The user's request and a subagent's task (null for main) as the model gets them. */
  texts(main: string, task: string | null): readonly [string, string | null];
  /**
   * Sends the request, as JSON text, and gives the answer. Tells `waited` how many milliseconds the request waited before the
   * model got it, when it did: spec 143 counts them apart from the model's own time. A Failure says why there is no answer.
   */
  send(body: string, waited: (ms: number) => void): Promise<unknown>;
}

/** Each agent's latest request, from now on: the user's message for main, the task for a subagent. */
export function requestsOf(bus: EventBus): ReadonlyMap<string, string> {
  const all = new Map<string, string>();
  // An auto turn's prompt is a placeholder, not the user's; the last real one stays (spec 153).
  bus.subscribe(({ type, agent, body }) => { if (type === "turn.started" && (body["prompt"] ?? null) !== null
    && !asBool(body["auto"])) all.set(agent, asText(body["prompt"])); });
  return all;
}

export class DecisionReviewer implements ActionReviewer {
  readonly #requests: ReadonlyMap<string, string>;
  /**
   * @param workspace the workspace folder's name, sent as context
   * @param requests kept since the session opened, for a reviewer that starts later
   */
  constructor(readonly settings: ReviewerSettings, readonly model: Model, readonly bus: EventBus, readonly origin: () => Origin, readonly workspace: string,
    requests = requestsOf(bus)) { this.#requests = requests; }
  #publish(agent: string, type: "review.check" | "review.failed" | "review.verdict", op: Operation, more: Fields): void {
    this.bus.publish({ agent, turn: this.origin().turn }, type, { api: op.api, kind: op.kind, ...more });
  }

  checks(op: Operation, agent: string): Verdict {
    const main = this.#requests.get("main") ?? "", m = this.settings.checks
      ? check(op, agent === "main" ? main : `${main}\n${this.#requests.get(agent) ?? ""}`) : null;
    if (!m) return { outcome: "keep", confidence: -1, reason: "no rule check matched" };
    this.#publish(agent, "review.check", op, { check: m.check, outcome: "ask" });
    return { outcome: "ask", confidence: -1, ruleCheck: true, reason: `rule check ${m.check}: ${m.reason}` };
  }

  async review(op: Operation, agent: string): Promise<Verdict> {
    const checked = this.checks(op, agent), s = this.settings;
    if (checked.outcome !== "keep") return checked;
    const body = write(this.request(op, agent)), from = performance.now();
    let waited = 0, noul: number;
    /** How long the model took, without the wait for it, and how much it was sent. */
    const timing = (): Fields => {
      const total = Math.trunc(performance.now() - from), w = Math.min(waited, total);
      return { durationMs: total - w, inputChars: body.length, ...w > 0 && { waitedMs: w } };
    };
    try { noul = noulOf(await this.model.send(body, ms => { waited = Math.max(0, Math.trunc(ms)); })); }
    catch (e) {
      // Also for what no one foresaw: nothing that goes wrong here may allow the action.
      const why = (e as Error).message, outcome = s.onError;
      this.#publish(agent, "review.failed", op, { error: why, outcome, ...timing() });
      const cause = `the action reviewer failed (${why})`;
      return { outcome, confidence: -1, cause, reason: `${cause}, so ${outcome === "deny" ? "this is refused" : "you are asked"}` };
    }
    const outcome = noul < s.denyBelow ? "deny" : noul < askBelow(s, op.kind) ? "ask" : "keep", c = `(confidence ${twoPlaces(noul)})`;
    this.#publish(agent, "review.verdict", op, { confidence: noul, outcome, ...timing() });
    return {
      outcome, confidence: noul,
      reason: outcome === "deny" ? `the action reviewer judged this action off-task ${c}` : outcome === "ask"
        ? `the action reviewer is not sure this action fits the request ${c}` : `the action reviewer agreed ${c}`,
    };
  }

  /** The System One request: the model, the state and the one question. */
  request(op: Operation, agent: string): Fields {
    const [userRequest, agentTask] = this.model.texts(this.#requests.get("main") ?? "(none yet)", agent === "main" ? null : this.#requests.get(agent)
      ?? "(unknown)");
    const detail = op.detail !== null && this.model.sendsDetail ? shorter(copy(op.detail)) : undefined;
    return {
      model: this.settings.model,
      state: {
        userRequest, agent, ...agentTask !== null && { agentTask }, workspace: this.workspace,
        action: { api: op.api, kind: op.kind, summary: this.model.summary(op), detail: detail !== undefined && write(detail).length > MAX_DETAIL_CHARS
          ? "(too long to include)" : detail },
      },
      questions: { [QUESTION]: { type: "noul", instructions: INSTRUCTIONS } },
    };
  }
}
/** The answer to the one question. */
function noulOf(answer: unknown): number {
  const v = at(answer, "answers", QUESTION, "noul");
  if (typeof v !== "number" || !(v >= 0 && v <= 1)) throw new Failure("its answer has no noul from 0 to 1");
  return v;
}
/** Cuts the long texts in the fields of a value that is ours to change. */
function shorter(v: unknown): unknown {
  if (Array.isArray(v)) for (const x of v) shorter(x);
  else if (isObject(v)) for (const [k, x] of Object.entries(v)) if (typeof x === "string") v[k] = cut(x, MAX_FIELD_CHARS); else shorter(x);
  return v;
}
export const cut = (s: string, max: number): string => s.length <= max ? s : `${s.slice(0, max)}\n…(cut, ${s.length - max} more characters)`;
/** A share with two places. */
export const twoPlaces = (v: number): string => rounded(v, 2);
