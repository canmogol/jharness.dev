// The permission gate (D-010, D-041). Reads and events are allowed. For a state-changing operation: plan denies; auto allows;
// accept-edits allows file writes; a saved project rule allows; otherwise the prompter is asked. The file policy is checked
// before the gate, so no mode can reach a denied or read-only path. An optional reviewer (spec 038, D-031) is asked after the
// plan check and before the mode: it can deny, or make an allowed operation ask, but never allows. Spec 132 (D-166): with a
// reviewer on, an operation a saved project rule covers runs only the reviewer's rule checks (D-110), not its model; the rule
// is the user's own answer for this project. Spec 257: with the scores switched off the rule checks are all that is left of the
// reviewer, for every change; the mode, the saved rules and the user decide the rest as if there were none.
//
// Unlike in Java, one thread serves every agent, so a decision is a promise, and what Java keeps per thread (the caller, the
// unattended mark) follows each chain of calls through AsyncLocalStorage.
import { AsyncLocalStorage } from "node:async_hooks";
import { Cancel } from "../events/cancel.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { SWITCHED_OFF } from "../events/eventlevel.ts";
import type { HostType } from "../events/eventtypes.ts";
import { changesState, yesNoOnly, type Operation } from "./operation.ts";
import { ruleFor, ruleJson, type ProjectRules } from "./projectrules.ts";

/** The outcome of a permission check; `reason` is shown to the model when denied. */
export interface Decision {
  readonly allowed: boolean;
  readonly reason: string;
  /** Who answered when a person did: terminal or browser (spec 120, D-154). */
  readonly by: string | null;
}
export const allow = (reason: string, by: string | null = null): Decision => ({ allowed: true, reason, by });
export const deny = (reason: string, by: string | null = null): Decision => ({ allowed: false, reason, by });

/** Every api call passes this gate before it runs (constitution Article II). */
export interface PermissionGate {
  decide(op: Operation): Promise<Decision>;
  /**
   * A refusal that needs no question (a narrowed agent's tools, a plugin's manifest, plan mode for a plugin), or null. Asked
   * before any work an api method does ahead of `decide`; it asks no one and counts nothing.
   */
  precheck?(op: Operation): Decision | null;
}
/** A gate that decides with `outer` and prechecks with `inner`, for wrappers that only add to a decision. */
export const around = (inner: PermissionGate, outer: PermissionGate): PermissionGate =>
  ({ decide: op => outer.decide(op), precheck: op => inner.precheck?.(op) ?? null });
/** Allows everything; for tests only. */
export const allowAll: PermissionGate = { decide: async () => allow("test gate") };
/** The gate before permissions exist: reads, read-only git and events are allowed; the rest needs approval (D-010, AC-06). */
export const defaultGate: PermissionGate = {
  decide: async op => changesState(op.kind) ? deny(`${op.api} needs approval, and approvals are not available yet: ${op.summary}`) : allow("read-only"),
};

/** unattended: no one can answer now, such as for a background subagent (spec 027). nobody: the run has no one to ask (-p). */
export type Answer = "once" | "always" | "deny" | "unattended" | "nobody";
/** An answer, and who gave it (spec 120) when a person did. */
export interface Reply { readonly answer: Answer; readonly by?: string }
/** Asks the user about one operation, for as long as the user takes; the run's wall clock is paused meanwhile (D-003). */
export type Prompter = (op: Operation) => Promise<Reply>;
export const NOBODY_REASON =
  "no one could answer, as this run has no prompt (allow it with a saved rule or --mode, or run jharness in a terminal)";
/** The same for a change that always asks (spec 069), which no rule and no mode answers. */
export const NOBODY_ALWAYS = "no one could answer, as this run has no prompt, and this always asks the user (run jharness in a terminal)";
export const BACKGROUND_ALWAYS = "no one answered while this ran in the background, and this always asks the user (the user can /switch to the subagent to answer, or run the subagent in the foreground)";
/** What a refusal tells the agent of an operation: its summary, or what stands for it where that has more than the agent may read (`told`). */
const told = (op: Operation): string => { const t = op.detail?.["told"]; return typeof t === "string" ? t : op.summary; };
/** No one to ask (headless): every question is denied. */
export const noPrompter: Prompter = async () => ({ answer: "nobody" });

/** D-041; spec 069 renamed bypass to auto. From strict to loose. */
export const MODES = ["plan", "ask", "accept-edits", "auto"] as const;
export type Mode = typeof MODES[number];
export function modeOf(setting: string): Mode {
  const m = MODES.find(m => m === setting.toLowerCase().replaceAll("_", "-"));
  if (m === undefined) throw new RangeError(`no permission mode "${setting}"; use one of ${MODES.join(", ")}`);
  return m;
}
/** The stricter of two modes (spec 069): a subagent's mode never loosens the session's. */
export const stricter = (a: Mode, b: Mode | undefined): Mode => b !== undefined && MODES.indexOf(b) < MODES.indexOf(a) ? b : a;

const callers = new AsyncLocalStorage<string>();
/** Which agent a permission decision is for (spec 038): the gate is shared, so a subagent's gate marks its decisions here. */
export const Caller = {
  as: <T>(agent: string, body: () => T): T => callers.run(agent, body),
  current: (): string => callers.getStore() ?? "main",
};

/** Holds a background subagent's question until the user switches to it (spec 033, D-072), then asks; or gives up. */
export type Waiter = (agent: string, op: Operation, real: Prompter) => Promise<Reply>;
const unattended = new AsyncLocalStorage<{ readonly agent: string; readonly waiter: Waiter | undefined }>();
/** Marks what a background subagent decides (spec 027, D-065): no one watches it, so its questions aren't asked. */
export const Unattended = {
  REASON: "no one answered while this ran in the background (the user can /switch to the subagent to answer; or allow it with a saved rule or a permission mode, or run the subagent in the foreground)",
  /** Runs `body` as the unattended agent `agent`, with a waiter that may hold a question instead of refusing it at once. */
  run: <T>(agent: string, body: () => T, waiter?: Waiter): T => unattended.run({ agent, waiter }, body),
  active: (): boolean => unattended.getStore() !== undefined,
  /** `p`, except that an unattended agent's questions are answered "unattended" without asking. */
  guard: (p: Prompter): Prompter => async op => {
    const m = unattended.getStore();
    return m === undefined ? p(op) : m.waiter === undefined ? { answer: "unattended" } : m.waiter(m.agent, op, p);
  },
};

export interface Verdict {
  readonly outcome: "keep" | "ask" | "deny";
  /** How sure the reviewer is that the action fits, from 0 to 1, or -1 when it failed. */
  readonly confidence: number;
  /** One line for the user and the model. */
  readonly reason: string;
  /** The reason without what it says of being asked, for a question that no one could answer. */
  readonly cause?: string;
  /** A rule check asks, which a saved rule doesn't answer. */
  readonly ruleCheck?: true;
}
/** Why a question of the reviewer's got no answer. A permission mode never answers one, and a saved rule only the model's. */
function unanswered({ kind }: Operation, { reason, cause = reason, ruleCheck }: Verdict, background: boolean): string {
  const rule = kind === "config" || ruleCheck ? "" : "; or allow it with a saved rule";
  return "the action reviewer asked, and " + (background
    ? `no one answered while this ran in the background (the user can /switch to the subagent to answer${rule}, or run the subagent in the foreground)`
    : `no one could answer, as this run has no prompt (run jharness in a terminal to answer it${rule})`) + ": " + cause;
}
/**
 * The optional action reviewer (spec 038, D-031, constitution Article VII), asked about each state-changing operation that the
 * deterministic checks and the mode did not deny. It may only tighten, and a failing reviewer never allows.
 */
export interface ActionReviewer {
  review(op: Operation, agent: string): Promise<Verdict>;
  /**
   * Only the plain rule checks that `review` runs before its model (spec 077, D-110): ask when one matches, else keep. Never
   * calls the model. A reviewer with rule checks must have this and run the same checks at the start of `review`.
   */
  checks?(op: Operation, agent: string): Verdict;
}

export class PermissionEngine implements PermissionGate {
  /** /plan and an approved plan (spec 036) switch the mode during a session. */
  mode: Mode;
  /** The action reviewer (spec 038), or null when off. */
  reviewer: ActionReviewer | null = null;
  /** Whether the reviewer's model scores changes; false after /reviewer off, which leaves only its rule checks. */
  scores = true;
  readonly #rules: ProjectRules;
  readonly #prompter: Prompter;
  readonly #bus: EventBus;
  readonly #origin: () => Origin;
  /** Spec 069: agents that run stricter than the session, by name. */
  readonly #limits = new Map<string, Mode>();

  constructor(mode: Mode, rules: ProjectRules, prompter: Prompter, bus: EventBus, origin: () => Origin) {
    this.mode = mode;
    this.#rules = rules;
    this.#prompter = prompter;
    this.#bus = bus;
    this.#origin = origin;
  }
  /** Spec 069: `agent` runs in the stricter of `m` and the session's mode, decided at each call; null removes it. */
  limit(agent: string, m: Mode | null): void {
    if (m === null) this.#limits.delete(agent);
    else this.#limits.set(agent, m);
  }
  /** Spec 069: the mode `agent`'s calls are decided in now. */
  modeFor(agent: string): Mode { return stricter(this.mode, this.#limits.get(agent)); }

  async decide(op: Operation): Promise<Decision> {
    if (!changesState(op.kind)) return allow("read-only");
    const caller = Caller.current(), mode = this.modeFor(caller);
    if (mode === "plan") return deny("plan mode is read-only: " + told(op));
    const r = this.reviewer;
    if (r) {
      // Spec 132 (D-166): a saved rule answers instead of the model, never instead of the rule checks. A config change has no
      // saved rules (spec 069); the check keeps that true even for a hand-edited rules file.
      const saved = op.kind !== "config" && this.#rules.allows(op), skipped = saved ? "saved project rule" : this.scores ? null : SWITCHED_OFF;
      const v = skipped !== null ? r.checks?.(op, caller) ?? null : await r.review(op, caller);
      if (v?.outcome === "deny") return deny(`${v.reason}: ${told(op)}`);
      if (v?.outcome === "ask") return this.#ask({ ...op, detail: { ...op.detail, review: { reason: v.reason, confidence: v.confidence } } }, v);
      if (skipped !== null) this.#publish("review.skipped", { api: op.api, kind: op.kind, reason: skipped });
      if (saved) return allow("saved project rule");
    }
    // Spec 069: the user reads every change to their setup; no mode or saved rule answers for them.
    if (op.kind === "config") return this.#ask(op);
    if (mode === "auto") return allow("auto mode");
    if (mode === "accept-edits" && op.kind === "write") return allow("accept-edits mode");
    return this.#rules.allows(op) ? allow("saved project rule") : this.#ask(op);
  }

  /** The event carries the agent the decision is for (a subagent, a plugin), not main (security review of spec 128). */
  #publish(type: HostType, body: Record<string, unknown>): void {
    const o = this.#origin(), c = Caller.current();
    this.#bus.publish(c === "main" ? o : { agent: c, turn: o.turn }, type, body);
  }
  /** @param review the reviewer's verdict, when it is the one that asks */
  async #ask(op: Operation, review: Verdict | null = null): Promise<Decision> {
    this.#publish("permission.asked", { api: op.api, kind: op.kind, summary: op.summary });
    const { answer, by = null } = await this.#prompter(op);
    // Nobody waits for the answer any more, so an "always" saves no rule: the question it was given to went with its run.
    if (Cancel.cancelled()) return deny("interrupted: " + told(op));
    switch (answer) {
      case "always": {
        // Spec 128 (D-167): a question that takes yes or no saves no rule, whoever answered "always".
        if (yesNoOnly(op)) return allow("approved by the user", by);
        const rule = ruleFor(op);
        if (rule) {
          // The yes covers this call whatever becomes of the file.
          try { await this.#rules.add(rule); }
          catch (e) {
            const { message, cause } = e as Error, why = cause instanceof Error ? `${message}: ${cause.message}` : message;
            // As the main agent's, so that it shows wherever the user is.
            this.#bus.publish(this.#origin(), "session.log_notice", { notice: `Your "always" for ${rule.kind} ${rule.key} wasn't saved, so it counts for this ` +
              `session only: ${why}` });
            return allow(`approved by the user for this session (could not save the rule: ${why})`, by);
          }
          this.#publish("permission.rule_added", ruleJson(rule));
        }
        return allow("approved by the user for this project", by);
      }
      case "once": return allow("approved by the user", by);
      case "deny": return deny("denied by the user: " + told(op), by);
      case "nobody": return deny(`${review === null ? op.kind === "config" ? NOBODY_ALWAYS : NOBODY_REASON : unanswered(op, review, false)}: ${told(op)}`, by);
      case "unattended": return deny(`${review === null ? op.kind === "config" ? BACKGROUND_ALWAYS : Unattended.REASON : unanswered(op, review, true)}: ${told(op)}`, by);
    }
  }
}
