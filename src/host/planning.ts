// What api.todos, proposePlan, mode, commands, functions, agents, skills and requestMount need of the session. The agent module
// implements it; `NOT_HERE` answers for what a session doesn't have.
//
// A change is made in two steps. The first checks the request, before the user is asked, and throws for a bad one; it returns the
// question's `summary` and its detail. The second makes the change after the user's yes. `asked` is the detail the question showed.
// The files may have changed while it waited, so the request is checked again, but the change keeps to the `scope` and `path` the
// user said yes to: it is never made for more projects, or to another file.
//
// A run can end while any of these waits, by Esc or by a limit. Nobody then waits for the answer, but the promise goes on. So whoever implements them asks
// `Cancel.cancelled()` (src/events/cancel.ts) after each wait and right before a change: after a question of its own, as proposePlan's, and in every `apply`.
import type { Fields } from "../events/json.ts";
import type { PermissionGate } from "../security/permissions.ts";

type Later<T> = T | Promise<T>;

export interface Planning {
  /** Sets the agent's todo list when `json` is a list, and returns the list as JSON. */
  todos(agent: string, json: string | null): Later<string>;
  /** In plan mode: shows the plan and asks the user whether to leave plan mode and carry it out. */
  proposePlan(agent: string, plan: string): Later<string>;
  /** Spec 086: the commands and options the user types, for api.help("jharness"); null when there is none. */
  guide(): string | null;
  mode(agent: string): string;
  /** The slash commands, as a JSON array. */
  commands(): Later<string>;
  /**
   * A command to save, or to delete (`remove`). A JS command is loaded once to check it, its calls going through the caller's `gate`.
   * The detail: `path`, `name`, `scope` and `text`.
   */
  commandChange(json: string | null, remove: boolean, gate: PermissionGate): Later<Fields>;
  applyCommandChange(json: string | null, remove: boolean, gate: PermissionGate, asked: Fields): Later<string>;
  /** Spec 082, for api.requestMount. The detail: `path`, `scope` and `text`, the reason. */
  mountRequest(json: string | null): Later<Fields>;
  applyMount(json: string | null, asked: Fields): Later<string>;
  /** Spec 080: the custom agents, and folders that didn't load, as JSON. */
  customAgents(): Later<string>;
  /** From the agent `caller`. The detail: `path`, `name`, `scope` and `text`. */
  agentChange(json: string | null, remove: boolean, caller: string): Later<Fields>;
  applyAgentChange(json: string | null, remove: boolean, caller: string, asked: Fields): Later<string>;
  /** Spec 079: the saved functions, and files that didn't load, as a JSON array. */
  functions(): Later<string>;
  /**
   * The code is loaded once to check it, its calls going through the caller's `gate`. Besides `summary`: `user` (true: always asks),
   * and the detail `path`, `name`, `scope`, `text`, and for a project function `diff`.
   */
  functionChange(json: string | null, remove: boolean, gate: PermissionGate): Later<Fields>;
  applyFunctionChange(json: string | null, remove: boolean, gate: PermissionGate, asked: Fields): Later<string>;
  /** Spec 122: every skill, and folders that didn't load, as JSON. */
  skills(): Later<string>;
  /**
   * A skill's instructions and files for `agent`, or one of its files when `file` isn't null; loading the instructions defines its
   * helpers before the agent's later blocks.
   */
  skill(agent: string, name: string, file: string | null): Later<string>;
  /** The detail: `path`, `name`, `scope` and `text`. */
  skillChange(json: string | null): Later<Fields>;
  applySkillChange(json: string | null, asked: Fields): Later<string>;
}

const not = (what: string) => (): never => { throw new Error(what + " in this session"); };
const missing = (method: string) => not(method + " is not available"), fixed = (what: string) => not(what + " can't be changed");
/** Everything but `todos` and `proposePlan`, for a session without it: spread it into an implementation. */
export const NOT_HERE: Omit<Planning, "todos" | "proposePlan"> = {
  guide: () => null,
  mode: missing("mode"),
  commands: missing("commands"), commandChange: fixed("commands"), applyCommandChange: fixed("commands"),
  mountRequest: missing("requestMount"), applyMount: missing("requestMount"),
  customAgents: missing("customAgents"), agentChange: fixed("agents"), applyAgentChange: fixed("agents"),
  functions: missing("functions"), functionChange: fixed("functions"), applyFunctionChange: fixed("functions"),
  skills: missing("skills"), skill: missing("skill"), skillChange: fixed("skills"), applySkillChange: fixed("skills"),
};
