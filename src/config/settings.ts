// The user's settings, from ~/.jharness/settings.json, and a project's and the command line's over them (D-043). An unknown
// key or a bad value is a ConfigError, which stops the start.
import { chmodSync, mkdirSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import * as Agent from "./agentsettings.ts";
import { fail, flag } from "./check.ts";
import * as Checks from "./checksettings.ts";
import * as Files from "./filesettings.ts";
import * as Git from "./gitsettings.ts";
import * as Http from "./httpsettings.ts";
import { copy, copyObject, from, isObject, isText, JsonError, type Node, type Obj, parse as parseJson, write, writeIndented } from "./jsonread.ts";
import * as Servers from "./languageserversettings.ts";
import * as Mcp from "./mcpsettings.ts";
import * as Models from "./modelprofiles.ts";
import * as Permissions from "./permissionsettings.ts";
import * as Plugins from "./pluginsettings.ts";
import * as Processes from "./processsettings.ts";
import * as ProjectFolder from "./projectfolder.ts";
import { aloneNow } from "../events/privatefile.ts";
import { NotText, readText, reason } from "../events/readtext.ts";
import * as Reviewer from "./reviewersettings.ts";
import * as Sandbox from "./sandboxsettings.ts";
import * as Timeouts from "./timeouts.ts";
import * as Ui from "./uisettings.ts";
import * as Web from "./websettings.ts";

export interface Settings {
  readonly models: Models.ModelProfiles;
  readonly sandbox: Sandbox.SandboxSettings;
  readonly timeouts: Timeouts.Timeouts;
  readonly agent: Agent.AgentSettings;
  readonly permissions: Permissions.PermissionSettings;
  readonly files: Files.FileSettings;
  readonly ui: Ui.UiSettings;
  readonly http: Http.HttpSettings;
  readonly git: Git.GitSettings;
  readonly offline: boolean;
  readonly mcp: Mcp.McpSettings;
  readonly reviewer: Reviewer.ReviewerSettings;
  readonly processes: Processes.ProcessSettings;
  readonly web: Web.WebSettings;
  readonly plugins: Plugins.PluginSettings;
  readonly folderInstructions: boolean;
  readonly languageServers: Servers.LanguageServerSettings;
  readonly checks: Checks.CheckSettings;
}
/** The top-level keys; docs/user-guide.md names each one (spec 065). */
export const TOP = [
  "model", "models", "sandbox", "timeouts", "agent", "permissions", "files", "ui", "http", "git", "offline", "mcp", "reviewer", "processes", "web", "plugins", "instructions",
  "folderInstructions", "languageServers", "checks",
];

export const userFile = (home: string): string => join(home, ".jharness", "settings.json");
export const projectFile = (workspace: string): string => join(workspace, ".jharness", "settings.json");

export const defaults = (): Settings => parseLayer(new Map(), "defaults", true);
/** The user's settings alone; a missing file means defaults. */
export const load = (home: string): Settings => parseLayer(read(userFile(home)), userFile(home), true);
export const parse = (text: string, source: string): Settings => parseLayer(object(text, source), source, true);
/** Spec 175: the user's mcp section read again, for /extensions reload; only the user's settings set it (D-076). */
export const userMcp = (home: string): Mcp.McpSettings => Mcp.parse(read(userFile(home)).get("mcp"), userFile(home));

function object(text: string, source: string): Obj {
  let root: Node;
  try { root = parseJson(text); }
  catch (e) { if (e instanceof JsonError) fail(`${source}: ${e.message}`); throw e; }
  return isObject(root) ? root : fail(source + ": top level must be an object");
}
/** @param complete false to check one layer alone (its default model may come from another layer) */
function parseLayer(root: Obj, source: string, complete: boolean): Settings {
  for (const k of root.keys()) if (!TOP.includes(k)) fail(`${source}: unknown key "${k}" (known: ${TOP.join(", ")})`);
  const bool = (key: string, otherwise: boolean): boolean => root.has(key) ? flag(root.get(key)!, `${source}: "${key}" must be true or false`) : otherwise;
  const offline = bool("offline", false), folderInstructions = bool("folderInstructions", true), n = (key: string): Node | undefined => root.get(key);
  return {
    models: Models.parse(n("model"), n("models"), n("instructions"), source, complete), sandbox: Sandbox.parse(n("sandbox"), source), timeouts: Timeouts.parse(n("timeouts"), source),
    agent: Agent.parse(n("agent"), source), permissions: Permissions.parse(n("permissions"), source), files: Files.parse(n("files"), source), ui: Ui.parse(n("ui"), source),
    http: Http.parse(n("http"), source), git: Git.parse(n("git"), source), offline, mcp: Mcp.parse(n("mcp"), source), reviewer: Reviewer.parse(n("reviewer"), source),
    processes: Processes.parse(n("processes"), source), web: Web.parse(n("web"), source), plugins: Plugins.parse(n("plugins"), source), folderInstructions,
    languageServers: Servers.parse(n("languageServers"), source), checks: Checks.parse(n("checks"), source),
  };
}
function read(f: string): Obj {
  let text: string;
  try { text = readText(f); }
  catch (e) { return F.isNotFound(e) ? new Map<string, Node>() : fail(`cannot read ${f}: ${reason(e, f)}`); }
  return object(text, f);
}

// --- Layers (D-043)

export interface Layered {
  readonly settings: Settings;
  /** The project's keys that were ignored, and why. */
  readonly ignored: readonly string[];
  readonly reason: string;
  /** The user's and the project's settings as one, before the command line's. */
  readonly files: Obj;
  /** What the user's own file says of models. */
  readonly users: Models.ModelProfiles;
}
/** What a project never sets, trusted or not. */
const USER_ONLY: readonly (readonly [string, string?])[] = [
  // They start programs, send secrets or send the session's context somewhere (D-055, D-076, D-031); and the plugins' limits
  // (spec 128).
  ["git"], ["mcp"], ["reviewer"], ["plugins"],
  // Spec 197: which host folders every process may read; a project could name the home's.
  ["processes", "readable"],
  // Spec 100: the names the viewer answers to; a project could name a host it controls.
  ["web", "hosts"],
  // Spec 260: a project could keep from the user what the agent changes in it.
  ["ui", "diffs"],
];

/**
 * User, then project, then session settings (the command line's), merged key by key with later layers winning; files.deny
 * lists are joined. For an untrusted project only files.deny and permissions.mode: plan are taken from its file (D-011, D-043),
 * and offline: true, which only tightens (D-055); the same for a trusted project's file behind a link, of which any mode
 * stricter than the user's counts too (D-263).
 */
export function layered(home: string, workspace: string, trusted: boolean, session: Readonly<Record<string, unknown>> | null = null): Layered {
  const uf = userFile(home), pf = projectFile(workspace), user = read(uf), ignored: string[] = [];
  // With the home folder as the workspace this is the user's file, not a project's: read once, as theirs.
  const text = ProjectFolder.isUsers(home, workspace, "settings.json") ? null : ProjectFolder.read(pf);
  let project: Obj = text === null ? new Map<string, Node>() : object(text, pf);
  const { permissions: { mode }, files: { deny: mine }, models: users } = parseLayer(user, uf, false);
  for (const [name, key] of USER_ONLY) {
    const s = project.get(name), at = key === undefined ? project : isObject(s) ? s : null;
    if (at?.delete(key ?? name)) ignored.push(key === undefined ? name : `${name}.${key}`);
  }
  // Spec 206 (D-235): only the user turns on the model body log; it can hold the user's files, so a repository mustn't.
  withoutLogBodies(project, ignored);
  // Behind a link the file may be one the agent or a build can write, so it can't loosen anything; the user trusts the project,
  // so a stricter mode it asks for isn't lost. The user's own file was left out above.
  const link = ProjectFolder.link(pf), servers = project.get("languageServers");
  if (!trusted || link !== null) project = untrusted(project, trusted ? mode : "plan", ignored);
  // Spec 166 (D-202): a trusted project may only turn on or off servers the user's settings or the shipped ones define.
  else if (servers !== undefined) project.set("languageServers", Servers.projectLayer(servers, Servers.knownNames(user.get("languageServers")), ignored));
  const theirs = parseLayer(checkable(project, pf), pf, false).files.deny;
  Files.checkProjectDeny(theirs, pf);
  const files = copyObject(user), over = from(session ?? {}) as Obj;
  merge(files, project, "");
  const merged = copyObject(files);
  merge(merged, over, "");
  const settings = parseLayer(merged, `${uf} + ${pf}${over.size === 0 ? "" : " + command line"}`, true);
  return {
    settings: { ...settings, files: { ...settings.files, projectDeny: theirs.filter(g => !mine.includes(g)) } }, ignored,
    reason: !trusted ? "the project is not trusted" : link !== null ? P.relativize(workspace, link) + " is a link" : "a project can't set these",
    files, users,
  };
}

/** The names of keys that the user's own file gives, also when it has a mistake elsewhere: for whoever has to know the keys before all else. */
export function keyNames(home: string): string[] {
  let text = "";
  try { text = readText(userFile(home)); } catch { /* whoever needs the file says what is wrong */ }
  return ["ANTHROPIC_API_KEY", ...[...text.matchAll(/"apiKeyEnv"\s*:\s*"([A-Za-z_][A-Za-z0-9_]{0,200})"/g)].map(m => m[1]!)];
}
/** Takes every profile's logBodies out of a project's layer; a profile left empty by that is dropped. */
function withoutLogBodies(project: Obj, ignored: string[]): void {
  const models = project.get("models");
  if (!isObject(models)) return;
  for (const [name, p] of [...models]) {
    if (!isObject(p) || !p.delete("logBodies")) continue;
    if (p.size === 0) models.delete(name);
    ignored.push(`models.${name}.logBodies`);
  }
}
/**
 * A project's layer as it can be checked alone. Spec 144: for a profile from the user's settings it may set only the
 * `instructions`; such an entry has its list checked and is left out. Spec 166: its language servers' entries only turn
 * servers on or off. The merged settings check both as a whole.
 */
function checkable(layer: Obj, source: string): Obj {
  const out = new Map(layer), models = layer.get("models");
  out.delete("languageServers");
  if (isObject(models)) out.set("models", new Map([...models].filter(([name, p]) => {
    const list = isObject(p) && p.size === 1 ? p.get("instructions") : undefined;
    if (list !== undefined) Models.instructionList(list, `${source}: models.${name}.instructions`);
    return list === undefined;
  })));
  return out;
}
/** Keeps files.deny, offline: true, folderInstructions: false (spec 165) and a permissions.mode no looser than `loosest`: what only tightens. */
function untrusted(project: Obj, loosest: Permissions.ModeName, ignored: string[]): Obj {
  const kept: Obj = new Map();
  for (const [name, section] of project) {
    if (name === "offline" && section === true || name === "folderInstructions" && section === false) kept.set(name, section);
    else if (!isObject(section)) ignored.push(name);
    else for (const [key, v] of section) {
      const path = `${name}.${key}`;
      if (path === "files.deny" || path === "permissions.mode" && isText(v) && Permissions.noLooser(v, loosest)) kept.set(name, new Map([[key, v]]));
      else ignored.push(path);
    }
  }
  return kept;
}
/** Merges `over` into `into`: objects key by key, lists replaced, except files.deny, which is joined. */
function merge(into: Obj, over: Obj, path: string): void {
  for (const [key, v] of over) {
    const p = path === "" ? key : `${path}.${key}`, have = into.get(key);
    if (isObject(have) && isObject(v)) merge(have, v, p);
    else if (p === "files.deny" && Array.isArray(have) && Array.isArray(v)) {
      for (const x of v) if (!write(have).includes(write(x))) have.push(x);
    } else into.set(key, copy(v));
  }
}

/**
 * Spec 121: sets one key of a section in the user's settings.json, such as ui.theme, and keeps every other key. The file is
 * written again as indented JSON, through a temporary file and a move, with the old file's permissions; a file that doesn't
 * parse, or a value the settings refuse, leaves it as it was.
 */
export function setUserValue(home: string, section: string, key: string, value: unknown): void {
  let f = userFile(home);
  // A settings.json that is a link (dotfiles kept in a repository) stays one: the file it points to is written, with the
  // temporary file beside it so the move stays atomic. A link to nothing is refused rather than replaced.
  if (F.isLink(f)) {
    const to = readlinkSync(f);
    try { f = F.toRealPath(f); }
    catch { fail(`${f} is a link to ${to}, which doesn't exist; not written`); }
  }
  const dir = dirname(f);
  try { mkdirSync(dir, { recursive: true }); } catch (e) { fail(`cannot write ${f}: ${reason(e, f)}`); }
  aloneNow(dir, () => put(f, section, key, value));
}
function put(f: string, section: string, key: string, value: unknown): void {
  const root = read(f), s = root.get(section) ?? (root.has(section) ? null : new Map());
  if (!isObject(s)) fail(`${f}: "${section}" must be an object`);
  root.set(section, s.set(key, from(value)));
  parseLayer(root, f, false);
  const text = writeIndented(root) + "\n", tmp = join(dirname(f), `settings${crypto.randomUUID()}.tmp`);
  try {
    if (!text.isWellFormed()) throw new NotText();
    writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
    if (F.exists(f)) chmodSync(tmp, statSync(f).mode & 0o777);
    renameSync(tmp, f);
  } catch (e) { fail(`cannot write ${f}: ${reason(e, f)}`); }
  finally { rmSync(tmp, { force: true }); }
}
