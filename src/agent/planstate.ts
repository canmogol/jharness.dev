// Todo lists and plan mode (spec 036, D-075), and what else the api asks of a session (Planning). Each agent has its own todo list. Plan mode is the session's
// permission mode `plan`: /plan turns it on and off, and the main agent's api.proposePlan asks the user to leave it and carry out the plan.
import { Cancel, Interrupted } from "../events/cancel.ts";
import { main, type EventBus } from "../events/bus.ts";
import { parseInSlices, parseObject, write, type Fields } from "../events/json.ts";
import { isBlank, strip } from "../events/paths.ts";
import type { Planning } from "../host/planning.ts";
import { asText, at } from "../net/jsonfields.ts";
import type { Mode, PermissionEngine, PermissionGate, Prompter } from "../security/permissions.ts";
import { detailOf, type Asked } from "./askedchange.ts";
import type { AgentStore } from "./agentstore.ts";
import type { CommandStore } from "./commandstore.ts";
import { CHANGED, request } from "./extensionfiles.ts";
import { path as functionPath } from "./functionlibrary.ts";
import type { FunctionStore } from "./functionstore.ts";
import { WHERE, type MountStore, type Scope } from "./mountstore.ts";
import type { PluginStore } from "./pluginstore.ts";
import type { SkillLibrary } from "./skilllibrary.ts";
import type { SkillStore } from "./skillstore.ts";
import { guide } from "./systemprompt.ts";

const MAX_ITEMS = 50, MAX_TEXT = 200, MAX_PLAN = 20_000;
/** Put before each message while plan mode is on, so the model knows. */
export const NOTE = "[Plan mode is on: you can read and investigate, but every change is refused. When you have a plan, call api.proposePlan(plan) with it " +
  "as Markdown; the user "
  + "decides whether to carry it out.]";
/** Spec 069: what the model is told after a change to a mode. */
export const CHANGE_NOTES: Readonly<Record<Mode, string>> = {
  ask: "[The user switched the permission mode to ask: every change (edits, deletes, git writes, builds, HTTP writes, MCP calls) asks the user first.]",
  "accept-edits": "[The user switched the permission mode to accept-edits: file edits and file deletes run without asking; folder deletes, git writes, " +
    "builds, HTTP writes and MCP calls still ask.]",
  auto: "[The user switched the permission mode to auto: changes run without asking, unless the action reviewer has doubts.]",
  plan: NOTE,
};
const STATUS = ["pending", "in_progress", "done"] as const;
export interface Todo { readonly text: string; readonly status: typeof STATUS[number] }

/** What the session has of each kind; one that is left out isn't available. */
export interface Stores {
  mounts?: MountStore;
  commands?: CommandStore;
  agents?: AgentStore;
  functions?: FunctionStore;
  skills?: SkillLibrary;
  skillStore?: SkillStore;
  plugins?: PluginStore;
}
const there = <T>(store: T | undefined, otherwise: string): T => { if (store === undefined) throw new Error(otherwise + " in this session"); return store; };
/** The request with the scope the question named, so that the second check can't choose another. */
const as = (json: string | null, asked: Fields): string => write({ ...parseObject(json ?? ""), scope: asText(asked["scope"]) });
/** Throws once the run that asked is over: a yes that comes later, or a check that took long, changes nothing any more. */
function live(): void { if (Cancel.cancelled()) throw new Interrupted("interrupted"); }
/** Refuses a change that the files' new state would make in another scope than the question named. */
function keepsTo<T extends { readonly scope: string }>(c: T, asked: Fields): T {
  live();
  if (c.scope !== asText(asked["scope"])) throw new Error(CHANGED);
  return c;
}
/** `start` and what is in a list, a line each; the list is empty then. */
const drained = (notes: string[] | undefined, start = ""): string => notes?.splice(0).reduce((all, n) => all === "" ? n : `${all}\n${n}`, start) ?? start;

export class PlanState implements Planning {
  readonly stores: Stores = {};
  readonly #lists = new Map<string, readonly Todo[]>();
  /** The mode that plan mode goes back to. */
  #before: Mode = "ask";
  /** Spec 069: the note for the next message after a mode change, once. */
  #changed = "";
  /** Spec 082: other notes for the main agent's next message, such as a mount the user added; each is sent once. */
  readonly #extra: string[] = [];
  /** Spec 091: notes for one agent, such as a change the user made to its todo list; each is sent once. */
  readonly #agentNotes = new Map<string, string[]>();

  /**
   * @param engine the session's permission engine, or null when the session has a fixed gate (tests)
   * @param locked the custom agent sets the mode (`plan: true` or `mode`), so the mode can't change
   */
  constructor(private readonly bus: EventBus, private readonly engine: PermissionEngine | null, private readonly prompter: Prompter | null,
    readonly locked: boolean) {}

  // ---- Modes

  get planMode(): boolean { return this.engine?.mode === "plan"; }
  #free(what: string): PermissionEngine {
    if (this.engine === null) throw new Error(what + " needs the permission engine");
    if (this.locked) throw new Error(`this agent's mode is ${this.engine.mode} and can't change`);
    return this.engine;
  }
  /** /plan: turns plan mode on, or off back to the mode before it. Gives the new state. */
  toggle(): boolean {
    const e = this.#free("plan mode");
    if (this.planMode) this.#set(e, this.#before, "user");
    else {
      this.#before = e.mode;
      this.#set(e, "plan", "user");
    }
    return this.planMode;
  }
  /** /mode NAME and Shift+Tab (spec 069): switches the session's mode; false when it already was that one. */
  switchTo(m: Mode, by: string): boolean {
    const e = this.#free("the mode");
    if (e.mode === m) return false;
    if (m === "plan") this.#before = e.mode;
    this.#set(e, m, by);
    return true;
  }
  #set(e: PermissionEngine, mode: Mode, by: string): void {
    const before = e.mode, plan = mode === "plan";
    e.mode = mode;
    if (before === "plan" || plan) this.bus.publish(main(0), "plan.mode", { plan, mode, by });
    this.bus.publish(main(0), "permission.mode", { mode, before, by });
    this.#changed = plan ? "" : CHANGE_NOTES[mode];
  }
  /** api.mode() (spec 069): the mode the agent's calls are decided in, as JSON. */
  mode(agent: string): string { return write({ mode: this.engine?.modeFor(agent) ?? "ask" }); }

  // ---- Notes for the model

  addNote(text: string): void { this.#extra.push(text); }
  /** Before the next message: the plan-mode note while plan mode is on, else the note of a mode change, once; then other notes. */
  note(): string {
    const base = this.planMode ? NOTE : this.#changed;
    this.#changed = "";
    return drained(this.#extra, base);
  }
  addAgentNote(agent: string, text: string): void {
    const notes = this.#agentNotes.get(agent);
    if (notes) notes.push(text); else this.#agentNotes.set(agent, [text]);
  }
  /** The agent's notes, joined, and forgotten; empty when there are none. */
  drainAgentNotes(agent: string): string { return drained(this.#agentNotes.get(agent)); }

  // ---- Todo lists

  list(agent: string): readonly Todo[] { return this.#lists.get(agent) ?? []; }
  async todos(agent: string, json: string | null): Promise<string> {
    if (json === null || isBlank(json) || json === "undefined") return write(this.list(agent));
    const list = await parseInSlices(json).catch(() => null);
    if (!Array.isArray(list)) throw new Error('todos takes a list such as [{text: "read the code", status: "done"}]');
    if (list.length > MAX_ITEMS) throw new Error(`at most ${MAX_ITEMS} todo items`);
    const items = list.map((i): Todo => {
      const text = asText(typeof i === "string" ? i : at(i, "text")), given = asText(at(i, "status"), "pending"), status = STATUS.find(s => s === given);
      if (isBlank(text) || text.length > MAX_TEXT) throw new Error(`each todo needs a text of 1 to ${MAX_TEXT} characters`);
      if (status === undefined) throw new Error("a todo's status is pending, in_progress or done, not " + given);
      return { text: strip(text), status };
    });
    this.#store(agent, items, "agent");
    return write(items);
  }
  /**
   * Spec 091: the user changes an agent's todo list (/todos AGENT add TEXT, done N, remove N). The list changes at once, and the agent is told with its next
   * code result, or at its next turn. Says what changed, for the user.
   */
  userTodo(agent: string, action: string, arg: string | null): string {
    const now = [...this.list(agent)], given = strip(arg ?? "");
    let what: string;
    if (action === "add") {
      if (given === "") throw new Error("add needs the todo's text");
      now.push({ text: given, status: "pending" });
      what = `added "${given}"`;
    } else if (action === "done" || action === "remove") {
      const n = /^[+-]?\d{1,10}$/.test(given) ? Number(given) : NaN, item = now[n - 1];
      if (Number.isNaN(n)) throw new Error(`${action} needs the item's number, 1 to ${now.length}`);
      if (item === undefined) throw new Error(now.length === 0 ? agent + " has no todo list" : `no item ${n}; the list has 1 to ${now.length}`);
      if (action === "done") now[n - 1] = { ...item, status: "done" }; else now.splice(n - 1, 1);
      what = action === "done" ? `marked ${n} "${item.text}" done` : `removed ${n} "${item.text}"`;
    } else throw new Error("the actions are add TEXT, done N and remove N");
    this.#store(agent, now, "user");
    this.addAgentNote(agent, `[The user changed your todo list: ${what}. Keep this change when you update the list. It is ` +
      `now:${now.map((t, i) => `\n${i + 1}. [${t.status}] ${t.text}`).join("")}]`);
    return what;
  }
  /** Keeps the list and says who changed it: the agent, or the user (spec 091). */
  #store(agent: string, items: readonly Todo[], by: string): void {
    this.#lists.set(agent, items);
    this.bus.publish({ agent, turn: 0 }, "todo.updated", { items, by });
  }
  /** /clear (spec 064): the agent's todo list belonged to the cleared conversation. */
  clearTodos(agent: string): void { if (this.#lists.delete(agent)) this.bus.publish({ agent, turn: 0 }, "todo.updated", { items: [], by: "user" }); }

  // ---- The plan

  async proposePlan(agent: string, plan: string): Promise<string> {
    if (agent !== "main") throw new Error("only the main agent can propose a plan");
    if (this.locked) throw new Error("this agent always runs in plan mode; report the plan in your reply instead");
    if (!this.planMode) throw new Error("plan mode is off; carry out the work instead of proposing it");
    const text = plan.length > MAX_PLAN ? plan.slice(0, MAX_PLAN) + "\n[cut]" : plan;
    this.bus.publish(main(0), "plan.proposed", { plan: text });
    const { answer, by } = await this.prompter?.({ api: "proposePlan", kind: "session", summary: "leave plan mode and carry out this plan",
      detail: { plan: text } }) ?? { answer: "deny" };
    live();
    const approved = answer === "once" || answer === "always";
    // Spec 120: who answered the plan.
    this.bus.publish(main(0), "plan.decided", { approved, by });
    // A mode the user chose while the question waited stays.
    if (approved && this.planMode) this.#set(this.engine!, this.#before, "plan");
    return write({ approved });
  }
  /** Spec 086: the guide the system prompt no longer carries. */
  guide(): string { return guide(); }

  // ---- Changes: the files may have changed while the user read the question, so each is checked again, for the scope the user said yes to.

  async mountRequest(json: string | null): Promise<Fields> {
    const m = there(this.stores.mounts, "requestMount is not available"),
      q = await request(json, '{path: "/abs/folder", reason: "…"}', ["path", "reason"], true), reason = strip(asText(q["reason"]));
    if (reason === "" || reason.length > 500) throw new Error('"reason" says why you need the folder, in 1 to 500 characters');
    const path = m.check(asText(q["path"]));
    if ((await m.list()).some(x => x.path === path)) throw new Error(path + " is already mounted; read its files by their absolute path");
    const scope = m.defaultScope();
    return { path, scope, text: "Reason: " + reason, summary: `mount ${path} read-only (${WHERE[scope]})` };
  }
  async applyMount(json: string | null, asked: Fields): Promise<string> {
    const { path } = await this.mountRequest(json) as { path: string };
    live();
    if (path !== asText(asked["path"])) throw new Error(CHANGED);
    const { scope, said } = await this.stores.mounts!.add(path, asText(asked["scope"]) as Scope, "agent");
    return write({ path, scope, result: said });
  }

  /** The change as it is now, if it is still the one that the question showed, to the letter. Its code ran for the first check. */
  async #same<T extends Asked & { readonly scope: string }>(now: Promise<T>, asked: Fields): Promise<T> {
    const c = keepsTo(await now, asked);
    if (c.fingerprint !== asText(asked["fingerprint"])) throw new Error(CHANGED);
    return c;
  }
  #commands(): CommandStore { return there(this.stores.commands, "commands are not available"); }
  async commands(): Promise<string> { return this.#commands().list(); }
  async commandChange(json: string | null, remove: boolean, gate: PermissionGate): Promise<Fields> {
    const c = await this.#commands().check(json, remove, gate);
    return { ...detailOf(c), text: c.text, ...remove && { deleted: true }, summary: c.summary };
  }
  async applyCommandChange(json: string | null, remove: boolean, gate: PermissionGate, asked: Fields): Promise<string> {
    return this.#commands().apply(await this.#same(this.#commands().check(as(json, asked), remove, gate, false), asked));
  }

  #agents(): AgentStore { return there(this.stores.agents, "custom agents are not available"); }
  async customAgents(): Promise<string> { return this.#agents().list(); }
  async agentChange(json: string | null, remove: boolean, caller: string): Promise<Fields> {
    const c = await this.#agents().check(json, remove, caller);
    return { ...detailOf(c), text: c.text, ...remove && { deleted: true }, summary: c.summary };
  }
  async applyAgentChange(json: string | null, remove: boolean, caller: string, asked: Fields): Promise<string> {
    return this.#agents().apply(await this.#same(this.#agents().check(as(json, asked), remove, caller), asked));
  }

  #functions(): FunctionStore { return there(this.stores.functions, "functions are not available"); }
  async functions(): Promise<string> { return this.#functions().list(); }
  async functionChange(json: string | null, remove: boolean, gate: PermissionGate): Promise<Fields> {
    const c = await this.#functions().check(json, remove, gate);
    return { ...detailOf({ ...c, path: functionPath(c) }), text: c.text ?? c.before.text, ...remove && { deleted: true }, summary: c.summary, user: c.scope === "user" };
  }
  async applyFunctionChange(json: string | null, remove: boolean, gate: PermissionGate, asked: Fields): Promise<string> {
    return this.#functions().apply(await this.#same(this.#functions().check(as(json, asked), remove, gate, false), asked));
  }

  #skills(): SkillLibrary { return there(this.stores.skills, "skills are not available"); }
  #skillStore(): SkillStore { return there(this.stores.skillStore, "skills can't be changed"); }
  async skills(): Promise<string> { return this.#skills().list(); }
  async skill(agent: string, name: string, file: string | null): Promise<string> { return this.#skills().load(agent, name, file); }
  async skillChange(json: string | null): Promise<Fields> {
    const c = await this.#skillStore().check(json);
    return { ...detailOf(c), text: c.text, summary: c.summary };
  }
  async applySkillChange(json: string | null, asked: Fields): Promise<string> { return this.#skillStore().apply(await this.#same(this.#skillStore().check(as(json, asked)), asked)); }

  #plugins(): PluginStore { return there(this.stores.plugins, "plugins can't be changed"); }
  async pluginChange(json: string | null, caller: string): Promise<Fields> {
    const c = await this.#plugins().check(json, caller);
    return { ...detailOf(c), summary: c.summary };
  }
  async applyPluginChange(json: string | null, caller: string, asked: Fields): Promise<string> {
    return this.#plugins().apply(await this.#same(this.#plugins().check(as(json, asked), caller, false), asked));
  }
}
