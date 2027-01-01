// The host's side of `api` (constitution Articles II and VI): the 46 methods that agent code calls. Each takes texts and gives one JSON object,
// {"value": "…"} or {"error": "…"}, which the shim in the engine (src/engine/worker/shim.txt) turns into the value or a JavaScript Error.
import { AgentEngine, type EngineProfile, type RunResult } from "../engine/agentengine.ts";
import type { Host, Options } from "../engine/engine.ts";
import type { Profile } from "../config/sandboxsettings.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { chunkEnd, inSlices } from "../events/slices.ts";
import { Cancel } from "../process/cancel.ts";
import * as Agents from "./api/agents.ts";
import { Call, json, type Answer } from "./api/call.ts";
import { code } from "./api/code.ts";
import * as Extensions from "./api/extensions.ts";
import * as Files from "./api/files.ts";
import { git } from "./api/git.ts";
import { mcp } from "./api/mcp.ts";
import { processes, processOutput, stopProcess, tool, tools } from "./api/tools.ts";
import { http, page } from "./api/web.ts";
import type { ApiServices } from "./apiservices.ts";

type Method = (c: Call, ...args: (string | null)[]) => Promise<Answer>;
const { readContext, readFile, readBytes, writeFile, editFile, moveFile, deleteFile, deleteFolder, stat, listFiles, grep } = Files;
const { todos, mode, proposePlan, help, oldResult, emit, spawnAgent, models, agents, stopAgent, messageAgent } = Agents;
const { commands, saveCommand, deleteCommand, customAgents, saveAgent, deleteAgent, functions, saveFunction, deleteFunction, skills, skill, saveSkill,
  savePlugin, requestMount } = Extensions;
/** Every method by its name; a map, as the engine's process may ask for any name. The number of arguments is the function's own, without the call. */
export const METHODS: ReadonlyMap<string, Method> = new Map(Object.entries({
  readContext, readFile, readBytes, writeFile, editFile, moveFile, deleteFile, deleteFolder, stat, listFiles, grep,
  git, tool, tools, processes, processOutput, stopProcess, http, fetch: page, mcp, code,
  todos, mode, proposePlan, help, oldResult, emit, spawnAgent, models, agents, stopAgent, messageAgent,
  commands, saveCommand, deleteCommand, customAgents, saveAgent, deleteAgent, functions, saveFunction, deleteFunction, skills, skill, saveSkill, savePlugin,
  requestMount,
} satisfies Record<string, Method>));

/** The methods that neither name a workspace file nor show one. Any other waits until the list of what deny-listed links lead to is up to date (spec 254). */
const WITHOUT_FILES: ReadonlySet<string> = new Set(["tool", "tools", "processes", "processOutput", "stopProcess", "http", "fetch", "mcp", "todos", "mode",
  "proposePlan", "help", "oldResult", "emit", "models", "agents", "stopAgent", "messageAgent", "requestMount"]);

/** An answer that names such a half says it as an escape: a frame's UTF-8 can't hold it. */
const sendable = async (text: string): Promise<string> => text.isWellFormed() ? text : (await inSlices(escaping(text))).join("");
function* escaping(text: string): Generator<void, string[]> {
  const parts: string[] = [];
  for (let at = 0, end; at < text.length; at = end) {
    yield;
    parts.push(text.slice(at, end = chunkEnd(text, at)).replace(/\p{Surrogate}/gu, c => "\\u" + c.charCodeAt(0).toString(16)));
  }
  return parts;
}

/** Answers the calls of one agent's code. Never throws for what the code asks. */
export const hostApi = (s: ApiServices): Host => async (name, args, clock, signal) => {
  const method = METHODS.get(name);
  if (!method) return json({ error: "there is no such api method" });
  const c = new Call(s, name, clock, signal), given = Array.from({ length: method.length - 1 }, (_, i) => args[i] ?? null);
  // Agent code's texts come as they are, with half a surrogate pair too: a path with one is refused, and a file gets a question mark for it.
  // What the call starts, down to each process, ends with the run.
  return sendable(await json(await Cancel.by(signal, () => c.answer(async () => {
    if (s.links?.stale && !WITHOUT_FILES.has(name)) await c.outside(() => s.links!.fresh(signal));
    return method(c, ...given);
  }))));
};
/** Runs one block of agent code with these services as its `api`. */
export const runJs = (e: AgentEngine, js: string, s: ApiServices): Promise<RunResult> => e.run(js, hostApi(s));

/** A sandbox profile of the settings as the engine takes it. */
export const engineProfile = (p: Profile): EngineProfile => ({
  name: p.name, values: p.values, limits: {
    memory: p.bytes("engine.MaxIsolateMemory"), heap: p.bytes("sandbox.MaxHeapMemory"), cpuMs: p.millis("sandbox.MaxCPUTime"), wallMs: p.millis("wallClock"),
    output: p.bytes("sandbox.MaxOutputStreamSize"), errors: p.bytes("sandbox.MaxErrorStreamSize"),
  },
});
/** A new engine for an agent, with the limits of its sandbox profile. */
export const agentEngine = (agent: string, p: Profile, bus: EventBus, origin: () => Origin, o: Options = {}): AgentEngine =>
  new AgentEngine(agent, engineProfile(p), bus, origin, o);
