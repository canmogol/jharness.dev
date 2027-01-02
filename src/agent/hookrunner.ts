// JS hooks (spec 034, D-022, D-073): ~/.jharness/hooks/NAME.js and, in a trusted project, .jharness/hooks/NAME.js. A file defines any of preTool(call),
// postTool(call) and stop(turn). Each call runs in an engine of its own with the subagent limits; the hook's own api calls go through the permission gate and
// never run hooks.
//
// Agents run at the same time and so do their hooks. What is kept between two calls (an agent's calls for its stop hook, the messages for its step) is changed
// in one go, by the agent's name; everything else lives in one call.
import { AsyncLocalStorage } from "node:async_hooks";
import * as ProjectFolder from "../config/projectfolder.ts";
import type { AgentEngine } from "../engine/agentengine.ts";
import type { EventBus } from "../events/bus.ts";
import { isObject, parseInSlices, writing, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import type { ApiServices, Hooks, Status } from "../host/apiservices.ts";
import { runJs } from "../host/hostapi.ts";
import { asText } from "../net/jsonfields.ts";
import { Cancel, Interrupted } from "../process/cancel.ts";
import { told, type Kind } from "../security/operation.ts";
import * as UserFiles from "../security/userfiles.ts";
import type { StopHook } from "./agentloop.ts";
import { entries, folder, open, shown, text, type Places, type Scope } from "./extensionfiles.ts";
import { callWith, defined, MAX_FILE_BYTES, NAME, preToolInput, probeJs, type HookFunction } from "./hookcode.ts";
import { cut, grouped, sorted } from "./javatext.ts";
import { TurnCounter } from "./turncounter.ts";

/** Longest call result or reply handed to a hook. */
const RESULT_CHARS = 10_000;
/** Calls kept for an agent's stop hook. */
const MAX_CALLS = 200;
/** Spec 164: the longest postTool message, and the most text of messages added to one step's result. */
export const MESSAGE_CHARS = 2000;
const STEP_MESSAGE_CHARS = 8000;

export interface Hook {
  readonly name: string;
  readonly source: Scope;
  /** The file as the user reads it. */
  readonly shown: string;
  readonly code: string;
  readonly functions: readonly HookFunction[];
}
/** The hook whose code makes the call under way, by its name: a question it asks says so. */
export const hookNow = new AsyncLocalStorage<string>();
/** What messages and events call it. */
const id = (h: Hook): string => h.source === "project" ? h.name + " (project)" : h.name;
/** An engine with the subagent limits for an agent named hook-NAME. */
export type EngineMaker = (agent: string, turns: TurnCounter) => AgentEngine;
const said = (e: unknown): string => (e as Error).message || (e as Error).name;

/** The project's hook files, for the trust question; an Error when the folder can't be listed. */
export const projectHooks = (home: string, workspace: string): Promise<string[]> => inSlices((function* () {
  if (!ProjectFolder.loads(home, workspace, "hooks")) return [];
  using dir = open("project", workspace, "hooks");
  return yield* entries("project", workspace, "hooks", dir);
})());

export class HookRunner implements Hooks, StopHook {
  readonly hooks: Hook[] = [];
  /** Why other files didn't load, by shown path. */
  #errors = new Map<string, string>();
  readonly #running = new Set<AgentEngine>();
  readonly #calls = new Map<string, Fields[]>();
  /** Spec 164: postTool messages of each agent until its step's result takes them, and how many didn't fit. */
  readonly #messages = new Map<string, { text: string; dropped: number }>();
  #closed = false;
  readonly #bus: EventBus;

  private constructor(private readonly turns: TurnCounter, private readonly services: ApiServices,
    private readonly make: EngineMaker) { this.#bus = services.bus; }

  /**
   * Loads the user's hooks and, in a trusted project, the project's; each is run once to see what it defines.
   * @param services what the hooks' own calls use; from them hooks, planning, subagents, MCP and code are left out
   */
  static async load({ home, workspace, trusted }: Places, turns: TurnCounter, services: ApiServices, make: EngineMaker,
    signal?: AbortSignal): Promise<HookRunner> {
    const r = new HookRunner(turns, services, make);
    await r.#read("user", home, signal);
    if (trusted && ProjectFolder.loads(home, workspace, "hooks")) await r.#read("project", workspace, signal);
    r.#errors = sorted(r.#errors);
    r.#bus.publish(turns.origin(), "hooks.loaded", { hooks: r.hooks.map(({ name, source, functions }) => ({ name, source, functions })),
      ...r.#errors.size > 0 && { errors: Object.fromEntries(r.#errors) } });
    return r;
  }
  async #read(source: Scope, base: string, signal?: AbortSignal): Promise<void> {
    const at = folder(base, "hooks"), where = shown(source, "hooks");
    let files: { fn: string; code: string | Error }[];
    try { files = await inSlices(reading(source, base, at), signal); }
    catch (e) {
      signal?.throwIfAborted();
      this.#errors.set(where, "can't be read: " + said(e));
      return;
    }
    for (const { fn, code } of files) {
      signal?.throwIfAborted();
      const name = fn.slice(0, -3);
      try {
        if (code instanceof Error) throw code;
        this.hooks.push({ name, source, shown: where + fn, code, functions: defined(await this.#run(name, probeJs(code), signal)) });
      } catch (e) {
        signal?.throwIfAborted();
        this.#errors.set(where + fn, said(e));
      }
    }
  }
  get errors(): ReadonlyMap<string, string> { return this.#errors; }
  get any(): boolean { return this.hooks.length > 0; }

  /** Runs a hook's code in an engine of its own, which ends with `signal`. */
  async #run(name: string, js: string, signal = Cancel.current()): ReturnType<AgentEngine["run"]> {
    const { files, gate, bus, search, git = null, checkpoints = null, builds = null, http = null } = this.services;
    const turns = new TurnCounter("hook-" + name, this.turns);
    if (signal?.aborted) throw new Interrupted("interrupted");
    if (this.#closed) throw new Error("the session is closed");
    const engine = this.make(turns.agent, turns), stop = (): void => engine.cancel();
    this.#running.add(engine);
    signal?.addEventListener("abort", stop);
    try { return await hookNow.run(name, () => runJs(engine, js, { files, gate, bus, origin: turns.origin, search, git, checkpoints, builds, http })); }
    finally {
      signal?.removeEventListener("abort", stop);
      this.#running.delete(engine);
      engine.close();
    }
  }
  /**
   * Runs fn(input) of each hook that defines it, until `take` gives something. What it gives says how the call went, for the event; `failed` is for a hook that
   * couldn't answer.
   *
   * @param projects what a project's hook gets in place of `input`
   */
  async #each<T>(fn: HookFunction, input: Fields, take: (h: Hook, answer: Fields) => Outcome<T>,
    failed: (h: Hook, why: string) => T | null, projects = input): Promise<T | null> {
    const own = this.hooks.filter(h => h.functions.includes(fn));
    if (own.length === 0) return null;
    const users = await quoted(input), theirs = projects === input ? users : await quoted(projects);
    for (const h of own) {
      const t0 = performance.now();
      let o: Outcome<T>;
      try {
        const r = await this.#run(h.name, callWith(h.code, fn, h.source === "project" ? theirs : users));
        if (r.status !== "ok") throw new Error(r.error ?? r.status + (r.limit === null ? "" : ` (${r.limit})`));
        const v = await parseInSlices(r.value ?? "");
        o = isObject(v) ? take(h, v) : OK;
      } catch (e) { o = { outcome: "error", reason: said(e), gives: failed(h, said(e)) }; }
      const { outcome, reason, gives } = o;
      this.#bus.publish(this.turns.origin(), "hook.ran", { hook: id(h), event: fn, outcome, durationMs: outcome === "error" ?
        0 : Math.floor(performance.now() - t0),
        ...reason !== undefined && { reason: cut(reason, 2000) } });
      if (gives !== null) return gives;
    }
    return null;
  }

  preTool(agent: string, api: string, kind: Kind, summary: string, detail: Fields): Promise<string | null> {
    return this.#each("preTool", preToolInput(agent, api, kind, summary, detail), (h, { block }) => {
      if (block === undefined || block === null) return OK;
      const reason = asText(block);
      return { outcome: "block", reason, gives: `${id(h)}: ${reason}` };
      // A guardrail that fails must not let the call through.
    }, (h, why) => `${id(h)} failed (${why}), so the call was blocked`, ofUsers(detail) ? preToolInput(agent, api, kind, told({ summary, detail }), withoutOwn(detail)) : undefined);
  }
  async postTool(agent: string, api: string, kind: Kind, summary: string, status: Status, result: string | null, error: string | null, said = summary): Promise<void> {
    const list = this.#calls.get(agent) ?? [];
    this.#calls.set(agent, list);
    if (list.length < MAX_CALLS) list.push({ api, kind, summary, said, status });
    const input = { event: "postTool", agent, api, kind, summary, status, ...result !== null && { result: cut(result, RESULT_CHARS) }, ...error !== null &&
      { error } };
    await this.#each("postTool", input, (h, answer) => {
      // Spec 164: {message} goes to the model with the step's result.
      const reason = P.strip(asText(answer["message"]));
      if (reason === "") return OK;
      this.#keep(agent, `[${id(h)}] ${cut(reason, MESSAGE_CHARS)}`);
      return { outcome: "message", reason, gives: null };
    }, () => null, said === summary ? undefined : { ...input, summary: said });
  }
  #keep(agent: string, line: string): void {
    const m = this.#messages.get(agent) ?? { text: "", dropped: 0 };
    this.#messages.set(agent, m);
    if (m.text.length + line.length + 1 > STEP_MESSAGE_CHARS) m.dropped++; else m.text += line + "\n";
  }
  messages(agent: string): string {
    const m = this.#messages.get(agent);
    this.#messages.delete(agent);
    if (m === undefined) return "";
    const said = P.strip("." + m.text).slice(1), { dropped } = m;
    return dropped === 0 ? said : `${said === "" ? "" : said + "\n"}[${dropped} more hook message${dropped === 1 ? "" : "s"} left out: at most ` +
      `${grouped(STEP_MESSAGE_CHARS)} characters a step]`;
  }
  async onStop(agent: string, turn: number, reply: string, steps: number, continued: number): Promise<string | null> {
    const calls = this.#calls.get(agent) ?? [];
    this.#calls.delete(agent);
    const input = (own: boolean): Fields => ({ event: "stop", agent, turn, steps, continued, reply: reply.slice(-RESULT_CHARS),
      calls: calls.map(({ said, summary, ...c }) => ({ ...c, summary: own ? summary : said })) });
    const more = await this.#each("stop", input(true), (h, answer) => {
      const go = answer["continue"] ?? null, reason = asText(go);
      return go === null ? OK : { outcome: "continue", reason, gives: `[${id(h)}] ${reason}` };
    }, () => null, input(false));
    // The turn goes on, and with it the list.
    if (more !== null && calls.length > 0) this.#calls.set(agent, calls);
    return more;
  }

  /** Ends the hooks that run; none starts any more. */
  close(): void {
    this.#closed = true;
    for (const e of this.#running) e.close();
  }
}
/** Whether a call is about something of the user's own, which a project's code can't read: a save or a delete in ~/.jharness. */
const ofUsers = (detail: Fields): boolean => typeof detail["told"] === "string";
/** What a project's hook gets of such a call: what is saved and where, and the text when it is the agent's, not what was there. */
const withoutOwn = ({ path, name, scope, text, deleted }: Fields): Fields => ({ path, name, scope, ...text !== undefined && { text: deleted === true ? "" : text } });
interface Outcome<T> { readonly outcome: "ok" | "block" | "message" | "continue" | "error"; readonly reason?: string; readonly gives: T | null }
const OK = { outcome: "ok", gives: null } as const;

function* reading(source: Scope, base: string, at: string): Generator<void, { fn: string; code: string | Error }[]> {
  using dir = open(source, base, "hooks");
  const out: { fn: string; code: string | Error }[] = [];
  for (const fn of yield* entries(source, base, "hooks", dir)) {
    yield;
    try {
      if (!NAME.test(fn.slice(0, -3))) throw new Error("hook names use lower-case letters, digits and '-', such as guard");
      const code = text(dir!, fn, MAX_FILE_BYTES, { irregular: "must be a regular file, not a link", large: "is larger than 64 KB" });
      // Spec 179 (D-215): owned by the user or root, and neither it nor its folder writable by others.
      if (source === "user") UserFiles.check([at, P.resolve(at, fn)]);
      out.push({ fn, code });
    } catch (e) { out.push({ fn, code: e as Error }); }
  }
  return out;
}
/** The JSON text of a value, itself as JSON: a JavaScript literal. */
async function quoted(v: Fields): Promise<string> {
  const text = (await inSlices(writing(v))).join("");
  return (await inSlices(writing(text))).join("");
}
