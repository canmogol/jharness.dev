// The gates around the session's that only narrow it: a custom agent's and a plugin's.
import type { Fields } from "../events/json.ts";
import { asText } from "../net/jsonfields.ts";
import { changesState, type Operation } from "../security/operation.ts";
import { Caller, deny, Unattended, type Decision, type PermissionGate, type Waiter } from "../security/permissions.ts";
import { barred } from "./pluginlibrary.ts";

/** `tool` allows every defined tool; `tool:NAME` allows one (spec 028). */
const lists = (tools: ReadonlySet<string>, op: Operation): boolean => tools.has(op.api) || op.api === "tool" &&
  tools.has("tool:" + asText(op.detail?.["tool"]));
const named = (tools: ReadonlySet<string>): string => [...tools].sort().join(", ");
/** `next`, except for what `refusal` refuses. */
const narrowed = (next: PermissionGate, refusal: (op: Operation) => Decision | null, decide: PermissionGate["decide"]): PermissionGate =>
  ({ precheck: op => refusal(op) ?? next.precheck?.(op) ?? null, decide: async op => refusal(op) ?? decide(op) });

/** Refuses the api methods a custom agent doesn't list in `tools` (spec 025), before the usual gate. */
export const toolsGate = (next: PermissionGate, agent: string, tools: ReadonlySet<string>): PermissionGate =>
  narrowed(next, op => lists(tools, op) ? null : deny(`agent ${agent} can't use api.${op.api} (its tools: ${named(tools)})`), op => next.decide(op));

/** Refuses every change of a subagent in plan mode, whatever the session's mode: `who` is its custom agent, or its own name. */
export const planGate = (next: PermissionGate, who: string): PermissionGate =>
  narrowed(next, op => changesState(op.kind) ? deny(`agent ${who} runs in plan mode: ${op.summary}`) : null, op => next.decide(op));
/** Whether a list of tools allows all that `t` does. */
export const covers = (tools: ReadonlySet<string>, t: string): boolean => tools.has(t) || t.startsWith("tool:") && tools.has("tool");
/** What two lists of tools both allow; null allows all. */
export const both = (a: ReadonlySet<string> | null, b: ReadonlySet<string> | null): ReadonlySet<string> | null =>
  a === null || b === null ? a ?? b : new Set([...[...a].filter(t => covers(b, t)), ...[...b].filter(t => covers(a, t))]);

/** A plugin's limits and question count, kept by its runner. */
export interface Budget {
  /** Null when the call may go on, else why not; counts the call when it may. */
  take(op: Operation): string | null;
  /** Whether too many of its questions were refused for it to ask again (P-09). */
  silenced(): boolean;
  /** Whether plugin.js is still loading: no call counts or asks then, so every one is refused. */
  loading(): boolean;
}
export const pluginAgent = (name: string): string => "plugin-" + name;
/**
 * A plugin's gate (spec 128, D-167): the agent-control methods and methods outside the manifest's `tools` are refused, every call in plan mode, calls over the
 * limits, and changes after 3 refused questions; the rest go to the session's gate as plugin-NAME, in the session's mode, with questions that take yes or no
 * only and are held like a background subagent's.
 */
export function pluginGate(next: PermissionGate, name: string, tools: ReadonlySet<string>, planMode: () => boolean, budget: Budget,
  waiter?: Waiter): PermissionGate {
  const agent = pluginAgent(name);
  /** The refusals that need no question. */
  const refusal = (op: Operation): Decision | null => {
    if (budget.loading()) return deny(`plugin ${name} makes no api calls while plugin.js loads; call api from init, onEvents or onAction`);
    const never = barred(op.api);
    if (never !== null) return deny(`plugins can't use api.${op.api}: ${never}`);
    if (!lists(tools, op)) return deny(`plugin ${name} can't use api.${op.api} (its tools: ${tools.size === 0 ? "none" : named(tools)})`);
    if (planMode()) return deny("plan mode: plugins make no api calls");
    if (changesState(op.kind) && budget.silenced())
      return deny(`plugin ${name}'s changes are refused: 3 of its questions were refused (/plugins off ${name}, then on, to let it ask again)`);
    return null;
  };
  return narrowed(next, refusal, async op => {
    const over = budget.take(op);
    if (over !== null) return deny(over);
    const detail: Fields = { ...structuredClone(op.detail ?? {}), yesNoOnly: true };
    return Unattended.run(agent, () => Caller.as(agent, () => next.decide({ ...op, detail })), waiter);
  });
}
