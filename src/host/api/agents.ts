// Planning and agents: the todo list, plans, the mode (specs 036, 069), subagents (specs 026, 027, 080, 148), help (spec 086), the agent's own old results
// (spec 248) and events.
import type { Fields } from "../../events/json.ts";
import * as P from "../../events/paths.ts";
import { shipped } from "../apidocs.ts";
import type { Subagents } from "../apiservices.ts";
import type { Planning } from "../planning.ts";
import { ApiError, optText, type Answer, type Call } from "./call.ts";

const SHOWN = 80;
/** Text on one line, for a question; no more of it is looked at than is shown. */
function oneLine(s: string): string {
  let line = "";
  for (const [part] of P.strip(s).matchAll(/[ \t\n\v\f\r]+|[^ \t\n\v\f\r]+/g)) {
    line += /^[ \t\n\v\f\r]/.test(part) ? " " : part;
    if (line.length > SHOWN) return line.slice(0, SHOWN) + "…";
  }
  return line;
}

export function planningOf(c: Call): Planning {
  if (!c.s.planning) throw new ApiError(c.api + " is not available in this session");
  return c.s.planning;
}

/** Sets or reads this agent's todo list. */
export async function todos(c: Call, list: string | null): Promise<Answer> {
  const p = planningOf(c);
  return c.run("session", list === null ? "read the todo list" : "update the todo list", {}, () => p.todos(c.origin.agent, list));
}
/** The permission mode that this agent's calls are decided in. */
export async function mode(c: Call): Promise<Answer> {
  const p = planningOf(c);
  return c.run("read", "read the permission mode", {}, () => p.mode(c.origin.agent));
}
/** In plan mode, asks the user to approve the plan. */
export async function proposePlan(c: Call, plan: string | null): Promise<Answer> {
  const p = c.s.planning;
  if (!p) throw new ApiError("proposePlan is not available here (only the main agent plans)");
  if (plan === null || P.isBlank(plan)) throw new ApiError("proposePlan needs the plan as text");
  return c.run("session", "propose a plan", {}, () => c.asking(() => p.proposePlan(c.origin.agent, plan)));
}
/** A method or type in full, or the user's commands. */
export async function help(c: Call, name: string | null): Promise<Answer> {
  const guide = c.s.planning?.guide() ?? null, n = P.strip(name ?? "");
  return c.run("read", "help " + n, { name: n }, () => shipped().help(n, guide));
}
/** One of this agent's old results that a note stands for (spec 248). Who watches hears its number and size, as another agent or a hook never had its text. */
export async function oldResult(c: Call, number: string | null): Promise<Answer> {
  const { oldResults } = c.s, n = /^[0-9]{1,15}$/.test(number ?? "") ? Number(number) : 0;
  if (!oldResults) throw new ApiError("oldResult is not available here (only an agent has results of its own)");
  if (n < 1) throw new ApiError("oldResult needs the number that a note gives, such as api.oldResult(12)");
  let chars: number | null = null;
  return c.run("read", "read old result " + n, { number: n }, () => {
    const text = oldResults.get(n);
    chars = text.length;
    return text;
  }, () => ({ number: n, ...chars !== null && { chars } }), true);
}
/** Records an event of the agent's own. Spec 128 (D-167): a plugin emits only its own plugin.NAME.* events. */
export const emit = (c: Call, event: string | null): Promise<Answer> => c.run("emit", "emit event", {}, () => {
  const { bus } = c.s, { agent } = c.origin;
  if (event === null) throw new ApiError("event is null");
  return (agent.startsWith("plugin-") ? bus.publishPlugin(c.origin, agent.slice("plugin-".length), event) : bus.publishGuest(c.origin, event)).id;
});

// ---- Subagents ----

/** What a stopped subagent gets once the wait for its own call is over, so that the main agent's turn ends with what that call left, or that it goes on. */
const AFTER_ITS_CALL = 5000;

/** @param why what a subagent can't do */
function subagentsOf(c: Call, why = "start other agents"): Subagents {
  if (!c.s.subagents) throw new ApiError(`${c.api} is not available here (a subagent can't ${why})`);
  return c.s.subagents;
}
/** Runs a subagent on a task; its own api calls ask as usual. */
export async function spawnAgent(c: Call, request: string | null): Promise<Answer> {
  const all = subagentsOf(c), a = await c.args(request), task = optText(a, "task");
  if (task === null || P.isBlank(task)) throw new ApiError('spawnAgent needs a "task"');
  const agent = optText(a, "agent"), model = optText(a, "model");
  const summary = `spawn ${agent !== null ? "agent " + agent : "a subagent"}${model !== null ? " on " + model : ""}: ${oneLine(task)}`;
  const detail: Fields = { agent: agent ?? "default", ...model !== null && { model } };
  return c.run("agent", summary, detail, () => c.heard(() => all.spawn(a), AFTER_ITS_CALL));
}
/** The model profiles that spawnAgent can run a subagent with. */
export async function models(c: Call): Promise<Answer> {
  const all = subagentsOf(c);
  return c.run("read", "list model profiles", {}, () => all.models());
}
/** This session's subagents. */
export async function agents(c: Call): Promise<Answer> {
  const all = subagentsOf(c);
  return c.run("read", "list subagents", {}, () => all.agents());
}
/** Stops a running background subagent, or closes an idle one. */
export async function stopAgent(c: Call, name: string | null): Promise<Answer> {
  const all = subagentsOf(c);
  if (name === null || P.isBlank(name)) throw new ApiError("stopAgent needs a subagent name, such as sub-1");
  return c.run("agent", "stop " + name, { agent: name }, () => c.outside(() => all.stopAgent(name)));
}
/** A follow-up for an idle subagent, in its own conversation. */
export async function messageAgent(c: Call, request: string | null): Promise<Answer> {
  const all = subagentsOf(c, "message other agents"), a = await c.args(request), name = optText(a, "agent"), message = optText(a, "message");
  if (name === null || P.isBlank(name)) throw new ApiError('messageAgent needs an "agent", such as sub-2 from api.agents()');
  return c.run("agent", `message ${name}: ${oneLine(message ?? "")}`, { agent: name }, () => c.heard(() => all.message(a), AFTER_ITS_CALL));
}
