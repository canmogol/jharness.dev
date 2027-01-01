// Plugin folders (spec 128, D-167): ~/.jharness/plugins/NAME/ and, in a trusted project, .jharness/plugins/NAME/, each with plugin.json and plugin.js. This
// reads and checks the files; the plugin runner runs them.
import * as ProjectFolder from "../config/projectfolder.ts";
import { type Exact, parseExact, write } from "../events/json.ts";
import * as P from "../events/paths.ts";
import type { Folder } from "../events/safefs.ts";
import { inSlices } from "../events/slices.ts";
import * as UserFiles from "../security/userfiles.ts";
import { entries, folder, look, notListed, open, shown, text, type Loaded, type Places, type Scope } from "./extensionfiles.ts";
import { sorted } from "./javatext.ts";

export const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** A plugin's files and the most bytes of each. */
export const FILES = { "plugin.json": 8 * 1024, "plugin.js": 64 * 1024 } as const;
const MAX_EVENT_PATTERNS = 50, MAX_TOOLS = 60;
export const MAX_PLUGINS = 10;
/** Why a plugin never calls a method, or null when it may (P-03): messages to agents go only through the user's pick, and no plugin changes a plugin. */
export const barred = (api: string): string | null => ["spawnAgent", "messageAgent", "stopAgent"].includes(api) ? "messages to agents go only through the user"
  : api === "savePlugin" ? "a plugin changes neither itself nor another" : null;
const EVENT = /^(\*|[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*(\.\*)?)$/, TOOL = /^([a-zA-Z][a-zA-Z0-9]{0,39}|tool:[a-z0-9][a-z0-9_-]{0,39})$/;

/** What plugin.json says. */
export interface Manifest { readonly description: string; readonly events: readonly string[]; readonly tools: ReadonlySet<string> }
/** Whether an event of this type is one the plugin named. */
export const wants = (m: Manifest, type: string): boolean => m.events.some(p => p === "*" || p === type || p.endsWith(".*") && type.startsWith(p.slice(0, -1)));

/** One plugin's checked files. */
export interface Plugin {
  readonly name: string;
  readonly scope: Scope;
  readonly manifest: Manifest;
  /** plugin.json as read, so that a reload sees a change (spec 175). */
  readonly json: string;
  readonly code: string;
}
/** The folder as the user sees it. */
export const path = ({ scope, name }: Pick<Plugin, "scope" | "name">): string => `${shown(scope, "plugins")}${name}/`;
export const sameFiles = (a: Plugin, b: Plugin): boolean => a.scope === b.scope && a.json === b.json && a.code === b.code;

/** The names of the project's plugin folders, read before anything is trusted; nothing runs. None when the folder is the user's own. */
export async function projectNames(home: string, workspace: string): Promise<string[]> {
  if (!ProjectFolder.loads(home, workspace, "plugins")) return [];
  return inSlices((function* () {
    try { using dir = open("project", workspace, "plugins"); return yield* entries("project", workspace, "plugins", dir); }
    catch { return []; }
  })());
}
/** The project's plugins for the trust question, read before the project is trusted: each as NAME and the api methods its manifest asks for; nothing runs. */
export async function projectPlugins(home: string, workspace: string): Promise<string[]> {
  if (!ProjectFolder.loads(home, workspace, "plugins")) return [];
  return inSlices((function* () {
    const out: string[] = [];
    try {
      using all = open("project", workspace, "plugins");
      for (const name of yield* entries("project", workspace, "plugins", all)) {
        yield;
        try {
          using dir = enter(all!, name);
          const { tools } = manifest(plain(dir, "plugin.json"));
          out.push(name + (tools.size === 0 ? " (no api)" : ` (api: ${[...tools].join(", ")})`));
        } catch (e) { out.push(`${name} (broken: ${(e as Error).message})`); }
      }
    } catch (e) { out.push(notListed(e)); }
    return out;
  })());
}

/** Reads both folders; the project's only when it is trusted. Names in `disabled` are skipped. */
export async function load({ home, workspace, trusted }: Places, disabled: readonly string[]): Promise<Loaded<Plugin>> {
  const found = new Map<string, Plugin>(), errors = new Map<string, string>();
  await inSlices((function* () {
    yield* read("user", home, disabled, found, errors);
    if (trusted && ProjectFolder.loads(home, workspace, "plugins")) yield* read("project", workspace, disabled, found, errors);
  })());
  return { found, errors: sorted(errors) };
}
function* read(scope: Scope, base: string, disabled: readonly string[], found: Map<string, Plugin>, errors: Map<string, string>): Generator<void, void> {
  const at = folder(base, "plugins");
  let all: Folder | null = null;
  try {
    all = open(scope, base, "plugins");
    for (const name of yield* entries(scope, base, "plugins", all)) {
      yield;
      if (disabled.includes(name)) continue;
      try {
        if (!NAME.test(name)) throw new Error("plugin names use lower-case letters, digits and '-', such as changes");
        using dir = enter(all!, name);
        // P-11: a repository can't stand in for the user's own plugin.
        if (found.has(name)) throw new Error("a plugin of yours has this name, so the project's isn't used");
        if (found.size >= MAX_PLUGINS) throw new Error(`at most ${MAX_PLUGINS} plugins load`);
        const one = (file: keyof typeof FILES): string => {
          const t = plain(dir, file);
          // Spec 179 (D-215): the shared check for the file, the plugin's folder and ~/.jharness/plugins.
          if (scope === "user") try { UserFiles.check([at, P.resolve(at, name), P.resolve(at, `${name}/${file}`)]); }
          catch (e) { throw new Error(`${file}: ${(e as Error).message}`); }
          return t;
        };
        const json = one("plugin.json");
        found.set(name, { name, scope, manifest: manifest(json), json, code: one("plugin.js") });
      } catch (e) { errors.set(path({ scope, name }), (e as Error).message); }
    }
  } catch (e) { errors.set(shown(scope, "plugins"), "can't be read: " + (e as Error).message); }
  finally { all?.close(); }
}
function enter(all: Folder, name: string): Folder {
  if (!look(all, name)?.isFolder) throw new Error("must be a folder, not a link");
  return all.folder(name);
}
export const plain = (dir: Folder, file: keyof typeof FILES): string =>
  text(dir, file, FILES[file], { missing: file + " is missing", irregular: file + " must be a regular file, not a link", large: tooLarge(file) });
export const tooLarge = (file: keyof typeof FILES): string => `${file} is larger than ${FILES[file] / 1024} KB`;

/** Parses and checks plugin.json. */
export function manifest(json: string): Manifest {
  let root: Exact;
  try { root = parseExact(json); }
  catch (e) { throw new Error("plugin.json is not JSON: " + (e as Error).message); }
  if (!(root instanceof Map)) throw new Error("plugin.json must be an object");
  for (const k of root.keys()) if (!["description", "events",
    "tools"].includes(k)) throw new Error(`plugin.json: unknown field "${k}" (known: description, events, tools)`);
  const d = root.get("description"), events = root.get("events"), tools = root.get("tools"), max = MAX_EVENT_PATTERNS;
  if (typeof d !== "string" || P.isBlank(d) || d.length > 200 ||
    d.includes("\n")) throw new Error('plugin.json needs a "description": one line of 1 to 200 characters');
  if (!Array.isArray(events) || events.length === 0 || events.length > max)
    throw new Error(`plugin.json needs "events": a list of 1 to ${max} event types, such as turn.completed or file.*`);
  for (const e of events) if (typeof e !== "string" || !EVENT.test(e)) throw new Error(`plugin.json: ${write(e)} is not an event type, a prefix such as ` +
    `file.*, or *`);
  if (tools !== undefined && (!Array.isArray(tools) || tools.length > MAX_TOOLS)) throw new Error(`plugin.json: "tools" must be a list of at most ` +
    `${MAX_TOOLS} api methods`);
  for (const t of tools ?? []) {
    if (typeof t !== "string" || !TOOL.test(t)) throw new Error(`plugin.json: ${write(t)} is not an api method name`);
    const never = barred(t);
    if (never !== null) throw new Error(`plugin.json: plugins can't use api.${t} (${never})`);
  }
  return { description: P.strip(d), events: events as string[], tools: new Set(tools as string[] | undefined) };
}
