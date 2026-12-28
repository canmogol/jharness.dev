// Custom agents (spec 025, D-017, D-063): a folder .jharness/agents/NAME/ in the project or ~/.jharness/agents/NAME/ with agent.json, an optional prompt.md
// added to the system prompt and an optional helpers.js defined before every block. An agent can only narrow what the session may do: fewer api methods, plan
// mode, fewer steps.
import { ConfigError, fail } from "../config/check.ts";
import { MODES, type ModeName } from "../config/permissionsettings.ts";
import * as ProjectFolder from "../config/projectfolder.ts";
import * as F from "../events/files.ts";
import { type Exact, Num, parseExact, write } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { Folder } from "../events/safefs.ts";
import { inSlices } from "../events/slices.ts";
import * as UserFiles from "../security/userfiles.ts";
import { NO_MORE, type DefinitionDeny } from "./denieddefinitions.ts";
import { entries, ENTRY, look, open, shown, text, under, type Scope } from "./extensionfiles.ts";
import { due } from "./javatext.ts";

export interface AgentDefinition {
  readonly name: string;
  readonly source: Scope;
  readonly dir: string;
  readonly description: string;
  /** Its model profile, or null for the session's. */
  readonly model: string | null;
  /** The api methods it may call, or null for all. */
  readonly tools: ReadonlySet<string> | null;
  /** Its step limit, or null for the session's. */
  readonly maxSteps: number | null;
  /** Its permission mode (spec 069), or null for the session's; it only makes the session stricter. */
  readonly mode: ModeName | null;
  readonly prompt: string | null;
  readonly helpers: string | null;
}
/** Agent folder names. */
export const NAME = ENTRY.agents;
/** Always allowed. */
export const ALWAYS: readonly string[] = ["readContext", "help", "oldResult"];
/** The api methods an agent may list in `tools`. */
export const API: readonly string[] = [
  ...ALWAYS, "readFile", "readBytes", "writeFile", "editFile", "deleteFile", "deleteFolder", "listFiles", "grep", "git", "tool", "tools", "processes",
    "processOutput",
  "stopProcess", "mcp", "code", "todos", "proposePlan", "http", "fetch", "emit", "spawnAgent", "models", "agents", "stopAgent", "mode", "commands",
    "saveCommand", "deleteCommand",
  "functions", "saveFunction", "deleteFunction", "stat", "moveFile", "customAgents", "saveAgent", "deleteAgent", "messageAgent", "requestMount", "skills",
    "skill", "saveSkill",
];
const KEYS = ["description", "maxSteps", "mode", "model", "plan", "tools"];
/** Its files; the first one makes a folder an agent. */
export const FILES = ["agent.json", "prompt.md", "helpers.js"] as const;
/** The largest prompt.md or helpers.js, and the largest agent.json. */
export const MAX_FILE_BYTES = 32 * 1024, MAX_JSON_BYTES = 256 * 1024;

/** An agent folder found on disk; `ignored` when it is in a project that isn't trusted, `denied` why, when a deny list names it. Neither is one to start. */
export interface Found { readonly name: string; readonly source: Scope; readonly dir: string; readonly ignored: boolean; readonly denied: string | null }
export const loads = (f: Found): boolean => !f.ignored && f.denied === null;

/**
 * The agents in ~/.jharness/agents and the project's .jharness/agents, by name. A project agent replaces a user agent of the same name, unless it or a file of
 * it is a link, as it doesn't load then (D-263). Project agents of an untrusted project are listed as ignored: their prompt and helpers come from the
 * repository, and their model could send the code to another server (D-011). One of the project's that `deny` names stands beside the user's own.
 */
export const find = (home: string, workspace: string, trusted: boolean, deny: DefinitionDeny = NO_MORE): Promise<Found[]> =>
  inSlices(finding(home, workspace, trusted, deny));
function* finding(home: string, workspace: string, trusted: boolean, deny: DefinitionDeny): Generator<void, Found[]> {
  const found = new Map<string, Found>(), hidden: Found[] = [];
  for (const f of yield* folders("user", home, false, deny)) found.set(f.name, f);
  if (ProjectFolder.loads(home, workspace, "agents"))
    for (const f of yield* folders("project", workspace, !trusted, deny)) {
      if (!found.has(f.name) || loads(f) && !linked(f.dir)) found.set(f.name, f);
      else if (f.denied !== null && !f.ignored) hidden.push(f);
    }
  return [...found.values(), ...hidden].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}
const linked = (dir: string): boolean => F.isLink(dir) || FILES.some(f => F.isLink(P.resolve(dir, f)));
function* folders(source: Scope, base: string, ignored: boolean, deny: DefinitionDeny): Generator<void, Found[]> {
  const root = P.resolve(base, ".jharness/agents"), out: Found[] = [];
  let all: string[];
  try {
    using dir = open(source, base, "agents", true);
    all = yield* entries(source, base, "agents", dir);
  } catch { return []; }
  for (const [i, name] of all.entries()) {
    if (due(i * 8)) yield;
    const dir = P.resolve(root, name);
    if (F.isDirectory(dir) && F.isFile(P.resolve(dir, FILES[0])))
      out.push({ name, source, dir, ignored, denied: yield* deny.namesFolder("agents", source, base, name, FILES) });
  }
  return out;
}

/** The folders of agents that can't be listed, by shown path, and why: `find` finds nothing in them and can't say so. */
export const notListed = (home: string, workspace: string, trusted: boolean): Promise<Map<string, string>> => inSlices((function* () {
  const out = new Map<string, string>();
  for (const [source, base] of [["user", home], ["project", workspace]] as const) {
    if (source === "project" && (!trusted || !ProjectFolder.loads(home, workspace, "agents"))) continue;
    try {
      using dir = open(source, base, "agents", true);
      yield* entries(source, base, "agents", dir);
    } catch (e) { out.set(shown(source, "agents"), "can't be read: " + (e as Error).message); }
  }
  return out;
})());

/**
 * The agent of this name, read and checked; an unknown, ignored or invalid one is a ConfigError, which stops the start.
 *
 * @param user whether the user asked, who is told why one that `deny` names doesn't load. The model learns only what the name itself tells: an agent hidden for
 *   one of its files is unknown to it
 */
export async function resolve(home: string, workspace: string, trusted: boolean, name: string, deny: DefinitionDeny = NO_MORE,
  user = true): Promise<AgentDefinition> {
  const all = await find(home, workspace, trusted, deny), f = all.find(f => f.name === name && f.denied === null);
  if (f?.ignored) fail(`agent "${name}" is in .jharness/agents of a project you haven't trusted; trust the project to use it`);
  if (f) return read(f);
  const why = NAME.test(name) ? await inSlices(deny.namesFolder("agents", "project", workspace, name, [FILES[0]], new Set([FILES[0]]))) : null,
    denied = why ?? (user ? all.find(f => f.name === name)?.denied ?? null : null);
  if (denied !== null) fail(`agent "${name}" ${denied}`);
  const known = all.filter(loads).map(f => f.name),
    cant = [...await notListed(home, workspace, trusted)].map(([folder, why]) => `; ${folder} ${why}`);
  return fail(`unknown agent "${name}"${known.length === 0 ? " (no agents in ~/.jharness/agents or .jharness/agents)" : ` (agents: ${known.join(", ")})`}` +
    cant.join(""));
}

/** Reads and checks one agent folder. */
export function read({ name, source, dir }: Omit<Found, "ignored" | "denied">): AgentDefinition {
  const at = `${shown(source, "agents")}${name}/`, where = at + FILES[0], json = P.resolve(dir, FILES[0]);
  /** What a file's reader throws, with the file's name in front. */
  const of = <T>(file: string, body: () => T): T => {
    try { return body(); }
    catch (e) { return fail(`${at}${file}: ${(e as Error).message}`); }
  };
  // Spec 177: another user's change to an agent would set its prompt, helpers and model.
  if (source === "user") of(FILES[0], () => UserFiles.check([P.parent(dir)!, dir, ...FILES.map(f => P.resolve(dir, f))]));
  else if (ProjectFolder.link(json) !== null) fail(where + ": is behind a link; a project's agents load only from real folders and files");
  using d = of(FILES[0], () => source === "user" ? Folder.open(dir) : under(P.resolve(dir, "../../.."), [".jharness", "agents", name]));
  const optional = (file: string): string | null => of(file, () => {
    if (look(d, file) === null) return null;
    return text(d, file, MAX_FILE_BYTES, { irregular: "must be a regular file, not a link or folder", large: `larger than ${MAX_FILE_BYTES / 1024} KB` });
  });
  const main = of(FILES[0], () => {
    const words = { missing: json, irregular: "must be a regular file", large: `larger than ${MAX_JSON_BYTES / 1024} KB` };
    // The user's own may be a link, as the rest of ~/.jharness.
    if (source === "project" || !F.isLink(json)) return text(d, FILES[0], MAX_JSON_BYTES, words);
    const real = F.toRealPath(json);
    using there = Folder.open(P.parent(real)!);
    return text(there, P.fileName(real)!, MAX_JSON_BYTES, words);
  });
  return define({ name, source, dir }, main, () => optional(FILES[1]), () => optional(FILES[2]));
}
/** An agent of these texts, checked; a ConfigError says what is wrong. The other files are asked for only when agent.json is right. */
export function define(f: Omit<Found, "ignored" | "denied">, json: string, prompt: () => string | null, helpers: () => string | null): AgentDefinition {
  const where = `${shown(f.source, "agents")}${f.name}/agent.json`;
  let root: Exact;
  try { root = parseExact(json); }
  catch (e) { return fail(`${where}: ${(e as Error).message}`); }
  if (!(root instanceof Map)) return fail(where + ": top level must be an object");
  for (const k of root.keys()) if (!KEYS.includes(k)) fail(`${where}: unknown key "${k}" (known: ${KEYS.join(", ")})`);
  const textual = (key: string): string | null => {
    const v = root.get(key) ?? null;
    return v === null || typeof v === "string" ? v : fail(`${where}: "${key}" must be a string`);
  };
  const description = textual("description");
  if (description === null || P.isBlank(description) || description.length > 200) return fail(where +
    ': "description" must be a string of 1 to 200 characters');
  const model = textual("model"), t = root.get("tools"), steps = root.get("maxSteps"), plan = root.get("plan");
  if (t !== undefined && !Array.isArray(t)) fail(where + ': "tools" must be a list of api methods');
  for (const x of t as Exact[] | undefined ?? []) if (typeof x !== "string" || !API.includes(x) && !/^tool:[a-z][a-z0-9-]{0,31}$/.test(x))
    fail(`${where}: "tools" entry ${write(x)} is not an api method (${API.toSorted().join(", ")}) or tool:NAME, such as tool:maven`);
  const maxSteps = steps === undefined ? null : steps instanceof Num && steps.integral && Number(steps.text) >= 1 && Number(steps.text) <= 500
    ? Number(steps.text)
    : fail(where + ': "maxSteps" must be a whole number from 1 to 500');
  if (plan !== undefined && typeof plan !== "boolean") fail(where + ': "plan" must be true or false');
  let mode = textual("mode") as ModeName | null;
  if (mode !== null && !MODES.includes(mode)) fail(where + ': "mode" must be ask, accept-edits, plan or auto');
  if (plan === true) {
    if (mode !== null && mode !== "plan") fail(`${where}: "plan": true and "mode": "${mode}" disagree`);
    mode = "plan";
  }
  const filled = (s: string | null): string | null => s === null || P.isBlank(s) ? null : s;
  return {
    ...f, description: P.strip(description), model, tools: t === undefined ? null : new Set([...ALWAYS, ...t as string[]]), maxSteps, mode,
      prompt: filled(prompt()), helpers: filled(helpers()),
  };
}

/** Agents as they were found: each read, or why it doesn't load. */
export const readAll = (all: readonly Found[]): Promise<(AgentDefinition | ConfigError)[]> => inSlices((function* () {
  const out: (AgentDefinition | ConfigError)[] = [];
  for (const f of all) {
    yield;
    try { out.push(read(f)); }
    catch (e) { if (!(e instanceof ConfigError)) throw e; out.push(e); }
  }
  return out;
})());
/** /agent: one line for each agent, the current one marked. */
export async function describe(home: string, workspace: string, trusted: boolean, current: string | null): Promise<string[]> {
  const all = await find(home, workspace, trusted), mark = (name: string | null): string => name === current ? "* " : "  ";
  const usable = all.filter(f => !f.ignored), read = new Map((await readAll(usable)).map((d, i) => [usable[i]!.name, d]));
  return [mark(null) + "default  the built-in agent", ...all.map(f => {
    const d = read.get(f.name);
    if (d === undefined) return `${mark(f.name)}${f.name}  (project, ignored: the project isn't trusted)`;
    return d instanceof ConfigError ? `${mark(f.name)}${f.name}  (${f.source}, invalid) ${d.message}`
      : `${mark(f.name)}${f.name}  (${f.source}) ${d.description}`;
  })];
}
