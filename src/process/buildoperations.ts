// Typed operations of the defined tools (D-008, D-049, D-066, specs 013 and 028). Requests are such as {"op":"test","tests":"AppTest"}; free-form arguments are
// never accepted: each field's checked value goes into the argv slot its definition names. Every run goes through the OS sandbox with the tool's writable
// folders and the proxy port, and the tool is pointed at the egress proxy without putting the password on the command line.
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import type { Timeouts } from "../config/timeouts.ts";
import * as F from "../events/files.ts";
import { isObject, JsonError, plain, parsing, write, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { readText, TooLong } from "../events/readtext.ts";
import { inSlices, pacer } from "../events/slices.ts";
import { DenyList, type Current } from "../security/denylist.ts";
import * as HiddenHome from "../security/hiddenhome.ts";
import type { LinkedFiles } from "../security/linkedfiles.ts";
import * as Spelling from "../security/spelling.ts";
import { PathError, type Workspace } from "../security/workspace.ts";
import { callTimeout, TIMEOUT_FIELD } from "./calltimeout.ts";
import { Cancel } from "./cancel.ts";
import { checked } from "./checked.ts";
import type { Mechanism } from "./childsandbox.ts";
import { Executable, resolve } from "./executables.ts";
import { isExecutable } from "./hostpaths.ts";
import { OperationException } from "./operationexception.ts";
import { grants, type Confined, type Grants, type ProxyRoute, type Reads } from "./policy.ts";
import { pipRequirements, yarnPlugins } from "./projectchecks.ts";
import { proxyRefused, type Background, type Env, type ProcessResult, type ProcessRunner } from "./runner.ts";
import { keychainMentioned } from "./seatbelt.ts";
import { describe, fieldsOf, filled, FOLDER, placeholders, PROXY_SETTINGS, valueError, type Field, type ToolDefinition } from "./tooldefinition.ts";
import { forms, type ToolDefinitions, type Writes } from "./tooldefinitions.ts";
import { workspaceHides } from "./workspacehides.ts";

const BASE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
/** The most of a package.json and of a wrapper's properties that is read. */
const MAX_PACKAGE = 10 << 20, MAX_PROPERTIES = 64 << 10;

export interface BuildOptions {
  readonly runner: ProcessRunner;
  readonly workspace: Workspace;
  readonly timeouts: Pick<Timeouts, "process" | "processMax">;
  /** Whether the project is trusted (D-011); tools run project code, so they need it. */
  readonly trusted: boolean;
  readonly tools: ToolDefinitions;
  /** Each tool's executable found on PATH outside the workspace; missing tools are absent. */
  readonly onPath: ReadonlyMap<string, Executable>;
  /** The user's home, for the writable folders. */
  readonly home: string;
  /** JAVA_HOME for tools whose definition sets javaHome. */
  readonly javaHome?: string | null;
  /** Add each definition's `offline` arguments and variables (D-033, D-055). */
  readonly offline?: boolean;
}
/** One background process: what started it and the running child. */
export interface Started {
  readonly id: string;
  readonly tool: string;
  readonly op: string;
  readonly agent: string;
  readonly summary: string;
  readonly process: Background;
}
/** A request worked out with one definition: what would run, and where. Nothing is made or started for it. */
interface Plan {
  readonly def: ToolDefinition;
  readonly exe: Executable;
  readonly dir: string;
  readonly values: ReadonlyMap<string, unknown>;
  /** Without what each run makes for itself, such as Maven's settings file. */
  readonly argv: readonly string[];
  /** The port that it serves in the background, or null. */
  readonly port: number | null;
}
/** A run that a question shows, and what it stands for; `run` and `startBackground` take it back and do that or nothing. */
export interface Agreed extends Plan {
  readonly summary: string;
  readonly detail: Fields;
}
interface Prepared {
  readonly exe: Executable;
  readonly argv: readonly string[];
  readonly env: Env;
  readonly grants: Grants;
  readonly route: ProxyRoute;
  readonly dir: string;
  readonly def: ToolDefinition;
}
/** The folders a child may write, from just before it starts until it ends. */
interface Hold { readonly who: string; readonly writable: readonly string[]; alive(): boolean }

const no = (why: string): never => { throw new OperationException(why); };
const changed = (tool: string): string => `tool ${tool} changed while its question waited, or while its run was set up; nothing was run. Run it again to ask anew`;
const isGiven = (v: unknown): boolean => v !== undefined && v !== null && v !== false;

/** Finds each tool's executable on this process's PATH, skipping folders inside the workspace. */
export const findOnPath = (tools: ToolDefinitions, workspace: string): Map<string, Executable> =>
  new Map([...tools.tools.values()].flatMap(d => { const e = resolve(d.executable, workspace); return e ? [[d.name, e]] : []; }));

/** The operation name, after checking it exists. */
export function op(d: ToolDefinition, req: Fields): string {
  const o = req["op"];
  return typeof o === "string" && d.operations.has(o) ? o : no(`${d.name} op must be one of ${[...d.operations.keys()].sort().join(", ")}`);
}
/** A value of a request that wasn't checked yet, as text; an object has none. */
const shownText = (v: unknown): string => typeof v === "object" ? "" : `${v as string}`;
/** The arguments a field's value adds. */
const expand = (f: Field, v: unknown): readonly string[] => f.type === "enum" ? f.values.get(v as string)!
  : f.args.map(x => x.replaceAll("{}", () => f.type === "flag" ? "" : shownText(v)));

/** Spec 093: where the user opens a server on `port`. */
export const url = (port: number): string => "http://localhost:" + port;

/** Proxy system properties for every JVM a build starts, and the private temp folder. */
export const javaToolOptions = (r: ProxyRoute, tmp: string): string => [
  "-Djava.io.tmpdir=" + tmp,
  // A dual-stack JVM socket to 127.0.0.1 is ::ffff:127.0.0.1, which Seatbelt's "localhost" doesn't match.
  "-Djava.net.preferIPv4Stack=true",
  ...["http", "https"].flatMap(s => [`-D${s}.proxyHost=127.0.0.1`, `-D${s}.proxyPort=${r.port}`, `-D${s}.proxyUser=${r.user}`,
    `-D${s}.proxyPassword=${r.password}`]),
  // The JDK refuses Basic proxy credentials for HTTPS tunnels unless this is cleared.
  "-Djdk.http.auth.tunneling.disabledSchemes=", "-Djdk.http.auth.proxying.disabledSchemes=",
].join(" ");

const xml = (s: string): string => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
/** Maven's global settings with the proxy (D-025): written for each caller, 0600, next to the proxy socket. */
export const mavenSettings = (r: ProxyRoute): string => "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!-- Written by JHarness for this session. -->\n"
  + "<settings xmlns=\"http://maven.apache.org/SETTINGS/1.0.0\">\n  <proxies>\n"
  + ["http", "https"].map(s => `    <proxy><id>jharness-${s}</id><active>true</active><protocol>${s}</protocol><host>127.0.0.1</host><port>${r.port}</port><username>${xml(r.user)}</username>`
    + `<password>${xml(r.password)}</password><nonProxyHosts>localhost|127.0.0.1</nonProxyHosts></proxy>\n`).join("") + "  </proxies>\n</settings>\n";
function writeMavenSettings(r: ProxyRoute): string {
  const f = r.settingsFile, made = `${f}-${crypto.randomUUID()}.tmp`;
  try {
    mkdirSync(r.callerDir, { recursive: true });
    writeFileSync(made, mavenSettings(r), { mode: 0o600, flag: "wx" });
    renameSync(made, f);
  } catch (e) { throw new Error("cannot write " + f, { cause: e }); }
  return f;
}
function makeFolder(dir: string, mode?: number): string {
  try {
    mkdirSync(dir, { recursive: true });
    if (mode !== undefined) chmodSync(dir, mode);
  } catch (e) { throw new Error("cannot create " + dir, { cause: e }); }
  return dir;
}

/** Whether a wrapper's properties hold the checksum of the distribution it fetches. */
function pinsChecksum(file: string): boolean {
  try { return /^[0-9a-fA-F]{64}$/.test(P.strip(property(Buffer.from(readText(file, { limit: MAX_PROPERTIES })).toString("latin1"), "distributionSha256Sum")
    ?? "")); }
  catch { return false; }
}
/**
 * A value in a properties file, read as java.util.Properties reads it, as the wrapper does: the last one counts. Null when there is none. It throws when the
 * file holds a \\u that isn't a character, as Java refuses the whole file then.
 */
export function property(text: string, key: string): string | null {
  let found: string | null = null, line = "";
  /** At a line's start, which joins the line before it when that ended in a backslash. */
  let start = true, joined = false, escaped = false;
  const take = (): void => {
    if (line !== "" || escaped) { const [name, value] = entry(line); if (name === key) found = value; }
    line = "";
    start = true;
    joined = escaped = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!, ends = c === "\n" || c === "\r";
    if (start && (BLANK.includes(c) || ends && !joined)) continue;
    start = joined = false;
    if (line === "" && !escaped && (c === "#" || c === "!")) {
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i++;
      start = true;
    } else if (!ends) {
      // A backslash waits for what it stands before: at a line's end it isn't part of the line.
      if (escaped) line += "\\" + c; else if (c !== "\\") line += c;
      escaped = c === "\\" && !escaped;
    } else if (escaped && i < text.length - 1) {
      [start, joined, escaped] = [true, true, false];
      if (c === "\r" && text[i + 1] === "\n") i++;
    } else if (!escaped) { if (line === "") start = true; else take(); }
  }
  take();
  return found;
}
const BLANK = " \t\f";
function entry(line: string): [string, string] {
  let at = 0;
  while (at < line.length && !"=: \t\f".includes(line[at]!)) at += line[at] === "\\" ? 2 : 1;
  const rest = line.slice(at).replace(/^[ \t\f]*[=:]?[ \t\f]*/, "");
  return [unescaped(line.slice(0, at)), unescaped(rest)];
}
const unescaped = (s: string): string => s.replace(/\\(?:u([0-9a-fA-F]{4})|([^]))/g, (_, hex: string | undefined, c: string) => {
  if (hex !== undefined) return String.fromCharCode(parseInt(hex, 16));
  if (c === "u") throw new Error("Malformed \\uxxxx encoding.");
  return ({ t: "\t", n: "\n", r: "\r", f: "\f" } as Record<string, string>)[c] ?? c;
});

/** How a refused write reads in a tool's output: Linux's read-only binds, macOS's Seatbelt, a plain mode bit, or Gradle's own wording. */
const WRITE_REFUSED = /read-only file system|operation not permitted|permission denied|failed to create directory/i;

/**
 * Spec 184 (D-220): on macOS a failed run whose output mentions the keychain, even loosely, gets a conditional hint: the OS sandbox keeps every tool from it,
 * and the user passes the token another way.
 */
export const keychainHint = (tool: string, r: ProcessResult, m: Mechanism): string | null => r.exitCode === 0 || !keychainMentioned(m, r.output) ? null
  : `If ${tool} reads a token from the macOS keychain: the OS sandbox keeps the keychain out of reach of every tool JHarness runs, and no api call can change that. Tell the user: they (not the agent)`
    + ` pass the token another way, such as a variable in "env" in ~/.jharness/tools/${tool}.json, or a credential file ${tool} reads, given with "reads" there; the user guide's "Tokens kept in the keychain" section has the steps.`;
/**
 * Spec 197 (D-227): a failed run whose output names paths its child's root on Linux didn't hold gets a hint naming the setting that adds them. No path here,
 * since the run's output chose which ones the host looked up; the user's process.unlisted event names them. Only the user adds that entry.
 */
const unlistedHint = (tool: string, r: ProcessResult): string | null => r.exitCode === 0 || r.unlisted.length === 0 ? null
  : `If this failed because a file or folder outside the workspace isn't there: on Linux the OS sandbox shows ${tool} only the system folders, its own toolchain's, the workspace and the folders the user's settings add,`
    + ` and no api call can change that. Tell the user: the session's log names what it didn't see (process.unlisted); if ${tool} needs it, they (not the agent) add it to processes.readable in their own JHarness settings,`
    + " which every process then reads read-only.";

/** What a process finds at a file the OS sandbox hides: Linux shows an empty one in its place, macOS only refuses. */
export const hiddenOnes = (m: Mechanism): string => "credential files under the home and the workspace's deny-listed files " + (m === "seatbelt" ? "are refused, as if without permission"
  : m === "bubblewrap" ? "read as empty, or aren't there" : "read as empty on Linux and are refused on macOS");

export class BuildOperations {
  readonly #o: BuildOptions;
  readonly #javaHome: string | null;
  #tools: ToolDefinitions;
  #onPath: ReadonlyMap<string, Executable>;
  #deny: Current = new DenyList([]);
  #linked: LinkedFiles | null = null;
  readonly #processes = new Map<string, Started>();
  readonly #holds = new Map<string, Hold>();
  #nextHold = 1;
  #nextProcess = 1;
  #maxProcesses = 4;
  #keepChars = 200_000;
  /** Background processes that are being started, which count as running. */
  #starting = 0;
  #closed = false;
  /** Runs when a background process ends by itself, not when it is stopped. */
  onProcessExit: ((p: Started) => void) | null = null;
  /** For tests: runs after a run is prepared and before its folders are held. */
  afterPrepare: () => void = () => {};

  constructor(o: BuildOptions) {
    this.#o = o;
    this.#tools = o.tools;
    this.#onPath = o.onPath;
    this.#javaHome = o.javaHome && !P.isBlank(o.javaHome) && F.isDirectory(o.javaHome) ? o.javaHome : null;
  }
  get #root(): string { return this.#o.workspace.root; }

  // ---- Definitions ----

  /**
   * Spec 175: puts definitions that were read again in use (`/extensions reload`), with their executables found on PATH outside the workspace; a background
   * process already running keeps its own. What `check` makes of them, given the folders every running child holds now, is used in the same step, so a tool the
   * check drops is never in use, and a run either is counted by the check or sees the checked tools. Returns what was put in use.
   */
  useTools(next: ToolDefinitions, check: (held: readonly Writes[]) => ToolDefinitions = () => next): ToolDefinitions {
    // Both or neither: a check that throws leaves what was in use.
    const onPath = findOnPath(next, this.#root), tools = check(this.runningWrites());
    [this.#onPath, this.#tools] = [onPath, tools];
    return tools;
  }
  /** Spec 150: the session's deny list; a folder a tool runs in or names may not be on it. */
  /** @param linked what deny-listed links lead to, as hidden as what the list names (spec 254) */
  useDenyList(d: Current, linked: LinkedFiles | null = null): void { [this.#deny, this.#linked] = [d, linked]; }
  /** The limits from the `processes` settings. */
  useProcessLimits(max: number, outputChars: number): void { [this.#maxProcesses, this.#keepChars] = [max, outputChars]; }

  /** The definition, after checking the tool exists. */
  definition(name: string): ToolDefinition {
    const d = this.#tools.tools.get(name), wrong = this.#tools.errors.get(name);
    if (d) return d;
    if (wrong !== undefined) no(`tool ${name} can't be used: ${wrong}`);
    return no(`no tool "${name}" (tools: ${[...this.#tools.tools.keys()].join(", ") || "none"}; api.tools() lists them)`);
  }

  // ---- Checking a request ----

  #of(tool: string | ToolDefinition): ToolDefinition { return typeof tool === "string" ? this.definition(tool) : tool; }
  /** Checks the request and the project without running anything, so a bad request fails before anyone is asked to approve it. */
  async check(tool: string, req: Fields): Promise<void> { await this.#plan(this.definition(tool), req); }
  async #plan(d: ToolDefinition, req: Fields): Promise<Plan> {
    if (!this.#o.trusted) no(d.name + " runs the project's own code; trust this project first (JHarness asks when it opens a folder; see ~/.jharness/trusted.json)");
    const o = op(d, req), values = await this.#values(d, o, req), dir = this.dir(d, req), argv = this.#argv(d, o, values, null, []), exe = this.executable(d,
      dir);
    this.#timeout(req);
    return { def: d, exe, dir, values, argv, port: this.#portOf(d, o, values) };
  }
  #portOf(d: ToolDefinition, o: string, values: ReadonlyMap<string, unknown>): number | null {
    const serves = d.serves.get(o) ?? null;
    return typeof serves !== "string" ? serves : values.has(serves) ? Number(values.get(serves)) : null;
  }
  /**
   * Checks a request as `check` does and gives what its question shows. The definition, the program, the folder and the arguments come along: a file may be
   * loaded anew or a folder swapped while the user thinks, and while the host works the request out again.
   */
  async question(tool: string, req: Fields, background = false): Promise<Agreed> {
    const p = await this.#plan(this.definition(tool), req);
    if (background) this.checkRoom();
    const detail = this.detail(p.def, req), summary = this.summary(p.def, req);
    if (!background) return { ...p, summary, detail };
    // Spec 093: an operation that serves a port says where the user can open it.
    const serving = this.#serving(p.port);
    return { ...p, summary: `${summary}, in the background${serving === null ? "" : ", " + serving}`,
      detail: { ...detail, background, ...serving !== null && { serving } } };
  }
  #timeout(req: Fields): number { return callTimeout(req, this.#o.timeouts.process, this.#o.timeouts.processMax); }

  /** The checked field values of a request, by field name (flags only when true). */
  async #values(d: ToolDefinition, o: string, req: Fields): Promise<Map<string, unknown>> {
    const dir = this.dir(d, req), workspace = this.#o.workspace, takes = fieldsOf(d, o), out = new Map<string, unknown>();
    // Yarn reads .yarnrc.yml from the folder it runs in and every folder above it.
    if (d.checks.includes("yarn-plugins")) for (const at of this.#upFrom(dir)) yarnPlugins(workspace, at);
    const all = [...takes, ...d.folder ? [FOLDER] : []];
    for (const f of Object.keys(req)) if (req[f] !== undefined && f !== "op" && f !== TIMEOUT_FIELD
      && !all.includes(f)) no(`${d.name} ${o} does not take "${f}" (takes: ${[...new Set(all)].sort().concat(TIMEOUT_FIELD).join(", ")})`);
    for (const name of takes) {
      const f = d.fields.get(name)!;
      let v = Object.hasOwn(req, name) ? req[name] : undefined;
      if (v === undefined || v === null) {
        if (f.required) no(`${d.name} ${o} needs a "${name}"${f.description && ": " + f.description}`);
        if (f.default === null) continue;
        v = f.default;
      }
      const wrong = await inSlices(valueError(f, v));
      if (wrong !== null) no(wrong);
      if (f.type === "flag" && v !== true) continue;
      if (f.type === "folder") v = this.#folder(name, v as string, dir);
      if (f.check === "npm-script") {
        const scripts = await this.#scripts(dir);
        if (!scripts.includes(v as string)) no(`${this.#shown(dir, "package.json")} has no script "${v as string}" (scripts: ${scripts.join(", ")})`);
      }
      if (f.check === "pip-requirements") await inSlices(pipRequirements(workspace, this.#shown(dir, v as string)));
      out.set(name, v);
    }
    for (const group of d.conflicts) {
      const both = group.filter(f => out.has(f));
      if (both.length > 1) no(both.map(f => `"${f}"`).join(" and ") + " can't be used together");
    }
    return out;
  }
  async #scripts(dir: string): Promise<string[]> {
    let text: string;
    try { text = readText(P.resolve(dir, "package.json"), { limit: MAX_PACKAGE }); }
    catch (e) { return no(e instanceof TooLong ? this.#shown(dir, "package.json") + " is larger than 10 MB" : dir === this.#root
      ? "no package.json in the workspace" : `no package.json in ${this.#o.workspace.relative(dir)}/`); }
    try {
      const root = plain(await inSlices(parsing(text))), scripts = isObject(root) ? root["scripts"] : null;
      return isObject(scripts) ? Object.keys(scripts).sort() : [];
    } catch (e) { if (e instanceof JsonError) return no(`${this.#shown(dir, "package.json")} is not valid JSON: ${e.message}`); throw e; }
  }

  /**
   * The argv after the executable, validated. `settings` is Maven's generated settings file; the entries the model's field values made go to `fromModel` too.
   */
  async args(tool: string, req: Fields, settings: string | null = null, fromModel: string[] = []): Promise<string[]> {
    const d = this.definition(tool), o = op(d, req);
    return this.#argv(d, o, await this.#values(d, o, req), settings, fromModel);
  }
  #argv(d: ToolDefinition, o: string, values: ReadonlyMap<string, unknown>, settings: string | null, fromModel: string[]): string[] {
    const a: string[] = [];
    for (const x of d.args) {
      if (x !== `{${PROXY_SETTINGS}}`) { a.push(x); continue; }
      if (settings === null) continue;
      // Spec 186 (D-222): the sandbox hides ~/.m2/settings.xml, which Maven refuses to read as its user settings ("Non-readable settings"), so it gets the
      // session's file in that place too. A user's own tool file that reads the real one back leaves Maven to read it.
      a.push("--global-settings", settings, ...this.#readsUserMavenSettings(d) ? [] : ["--settings", settings]);
    }
    if (this.#o.offline) a.push(...d.offlineArgs);
    for (const x of d.operations.get(o)!) {
      const [name] = placeholders(x);
      if (x === `{${name}}`) {
        const e = values.has(name!) ? expand(d.fields.get(name!)!, values.get(name!)) : [];
        a.push(...e);
        fromModel.push(...e);
        continue;
      }
      const s = filled(x, f => values.has(f) ? expand(d.fields.get(f)!, values.get(f))[0]! : "");
      if (s === "") continue;
      a.push(s);
      if (s !== x) fromModel.push(s);
    }
    return a;
  }

  // ---- Folders and executables ----

  /** The folder and those above it, up to the workspace's root. */
  *#upFrom(dir: string): Generator<string> { for (let at: string | null = dir; at !== null && P.startsWith(at, this.#root); at = P.parent(at)) yield at; }
  /** A file in folder `dir` as a path relative to the workspace, such as api/package.json. */
  #shown(dir: string, file: string): string {
    const rel = this.#o.workspace.relative(dir);
    return rel === "." ? file : `${rel}/${file}`;
  }
  /**
   * The wrapper in the workspace when the definition names one and it exists (trusted projects only, constitution Article IV), otherwise the tool from PATH.
   * Spec 150: the wrapper is looked up in the working folder first, then in each folder above it up to the workspace root; its checksum file is relative to the
   * folder it is in.
   */
  executable(d: ToolDefinition, dir = this.#root): Executable {
    const w = d.wrapper;
    if (w) for (const at of this.#upFrom(dir)) {
      if (!F.exists(P.resolve(at, w.file))) continue;
      const name = this.#shown(at, w.file), real = this.#o.workspace.resolve(name);
      if (!F.isFile(real) || !isExecutable(real)) no(`./${name} is not an executable file`);
      if (w.checksum !== null && !pinsChecksum(P.resolve(at, w.checksum)))
        no(`./${name} is present but ${this.#shown(at, w.checksum)} doesn't pin distributionSha256Sum; add the checksum of the distribution so the wrapper can't fetch another`);
      return new Executable(name, real, this.#root);
    }
    return this.#onPath.get(d.name) ?? no(`${d.name} is not installed (${d.executable} was not found on PATH outside the workspace)`);
  }
  /**
   * Spec 150, D-185: the folder an operation runs in. The workspace root unless the tool declares `folder` and the request names one: an existing folder inside
   * the workspace (symlinks followed and checked), not in .git or .jharness, not on the deny list.
   */
  dir(d: ToolDefinition, req: Fields): string {
    const v = req[FOLDER];
    if (d.folder === null || v === undefined || v === null) return this.#root;
    const wrong = valueError(d.folder, v).next().value;
    return typeof wrong === "string" ? no(wrong) : this.#folderPath(FOLDER, v as string);
  }
  /** A folder field's value as the tool sees it: relative to the folder it runs in, which the value must be inside. */
  #folder(field: string, value: string, dir: string): string {
    let given: string;
    try { given = P.resolve(dir, value); }
    catch (e) { return no(`"${field}": ${(e as Error).message}`); }
    const real = this.#folderPath(field, given);
    if (!P.startsWith(real, dir)) no(`"${field}" must be a folder inside ${this.#o.workspace.relative(dir)}/, where the tool runs: ${value}`);
    const rel = P.relativize(dir, real);
    if (rel === "") no(`"${field}" must be a sub-folder; leave it out to build everything`);
    return rel.startsWith("-") ? "./" + rel : rel;
  }
  #folderPath(field: string, value: string): string {
    let real: string;
    try { real = this.#o.workspace.resolve(value); }
    catch (e) { if (e instanceof PathError) return no(`"${field}": ${e.message}`); throw e; }
    if (!F.isDirectory(real)) no(`"${field}" must be a folder in the workspace: ${value}`);
    const rel = this.#o.workspace.relative(real);
    if (rel === ".") return real;
    for (const part of rel.split("/")) if (Spelling.same(part, ".git") || Spelling.same(part, ".jharness")) no(`"${field}" can't be in ${part}/: ${value}`);
    if (this.#deny.now.denied(rel)) no(`"${field}" is on the deny list: ${value}`);
    if (this.#linked?.hides(real)) no(`"${field}" is hidden from every process, like the files on the deny list: ${value}`);
    return real;
  }
  /** The folders the tool may write besides the workspace and the temp folder (AC-08). */
  caches(d: ToolDefinition): string[] { return d.writable.map(w => P.resolve(this.#o.home, w)); }
  /** Spec 177: the hidden paths the user's own definition gives this tool back, read-only. */
  reads(d: ToolDefinition): Reads {
    return { home: d.reads.filter(r => r.startsWith("~/")).map(r => P.resolve(this.#o.home, r.slice(2))), workspace: d.reads.filter(r => !r.startsWith("~/")),
      deniedFiles: false };
  }
  /** Spec 186: whether the user's own definition gives Maven's user settings, ~/.m2/settings.xml, back. */
  #readsUserMavenSettings(d: ToolDefinition): boolean {
    const user = P.absolute(P.resolve(this.#o.home, ".m2/settings.xml"));
    return this.reads(d).home.some(p => P.absolute(p) === user);
  }

  /** The environment for the tool: PATH, JAVA_HOME, the proxy settings and the definition's variables. */
  env(d: ToolDefinition, exe: Executable, route: ProxyRoute, tmp: string): Env {
    const env = new Map<string, string>(), java = d.javaHome ? this.#javaHome : null, proxy = `http://${route.user}:${route.password}@127.0.0.1:${route.port}`;
    const set = (value: string, ...names: string[]): void => { for (const n of names) env.set(n, value); };
    if (java !== null) set(java, "JAVA_HOME");
    set([...java === null ? [] : [P.resolve(java, "bin")], ...P.startsWith(exe.searchDir, this.#root) ? [] : [exe.searchDir], BASE_PATH].join(":"), "PATH");
    switch (d.proxy) {
      case "maven-settings": case "java-options": set(javaToolOptions(route, tmp), "JAVA_TOOL_OPTIONS"); break;
      case "npm": set(proxy, "npm_config_proxy", "npm_config_https_proxy"); break;
      case "pnpm": {
        set(proxy, "npm_config_proxy", "npm_config_https_proxy", "pnpm_config_proxy", "pnpm_config_https_proxy");
        const [cache] = this.caches(d);
        // pnpm 12 locks its store there only when nobody else may write it, and in /tmp otherwise, which the macOS sandbox refuses (spec 118).
        if (cache !== undefined) set(makeFolder(P.resolve(cache, "locks"), 0o700), "XDG_RUNTIME_DIR");
        break;
      }
      case "yarn": set(proxy, "npm_config_proxy", "npm_config_https_proxy", "YARN_HTTP_PROXY", "YARN_HTTPS_PROXY"); break;
      case "env": set(proxy, "HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"); set("localhost,127.0.0.1", "NO_PROXY", "no_proxy"); break;
      case "none": break;
    }
    // A value that starts with ~/ is a folder in the home (spec 059), such as a cache the definition makes writable.
    for (const [k, v] of [...d.env, ...this.#o.offline ? d.offlineEnv : []]) env.set(k, v.startsWith("~/") ? P.resolve(this.#o.home, v.slice(2)) : v);
    return Object.fromEntries(env);
  }

  // ---- Running ----

  /** @param agreed the question that the user said yes to, null when none was asked */
  async run(tool: string, req: Fields, agreed: Agreed | null = null): Promise<ProcessResult> {
    const p = await this.#again(tool, req, agreed);
    // No wait from here to the start.
    const r = this.#ready(p, req, agreed), held = this.#hold(null, `a running ${tool} child`, r.grants.writable);
    try {
      // Seatbelt now and then refuses a connect to the proxy port with EPERM (spec 019). The tools don't retry that themselves, so the whole approved run is
      // repeated.
      return await this.#o.runner.retryingProxyRefusals(r.exe.name, this.#timeout(req), x => proxyRefused(x.full, r.route.port), t => this.#o.runner.run(r.exe, r.argv, r.dir, t, { env: r.env, grants: r.grants }));
    } finally { this.#holds.delete(held); }
  }
  /** The request worked out again right before its run, with the definition that the question was made of. */
  #again(tool: string, req: Fields, agreed: Agreed | null): Promise<Plan> {
    return this.#plan(agreed?.def ?? this.definition(tool), req);
  }
  /** Refuses a definition that isn't in use any more, by what its file says. */
  #stillDefined(d: ToolDefinition, agreed: Agreed | null): void {
    const now = this.#tools.tools.get(d.name);
    if (now !== d && (now?.hash !== d.hash || now.writable.join("\0") !== d.writable.join("\0")))
      no(agreed ? changed(d.name) : `tool ${d.name} changed while this run was being set up (its file was reloaded); run it again`);
  }
  /** Everything for a start, made in one go, once it is sure that what starts is what was worked out, and what the user agreed to. */
  #ready(p: Plan, req: Fields, agreed: Agreed | null): Prepared {
    const { def: d, dir, exe, values } = p, { sandbox } = this.#o.runner;
    sandbox.mustRun(d.name);
    const route = sandbox.route() ?? no(d.name + " needs the egress proxy, and this session has none");
    const settings = d.proxy === "maven-settings" ? writeMavenSettings(route) : null, fromModel: string[] = [],
      argv = this.#argv(d, op(d, req), values, settings, fromModel), caches = this.caches(d);
    for (const c of caches) makeFolder(c);
    const network = d.proxy !== "none";
    const g = grants({
      // `loopback` (only in the user's own definitions, D-050) adds any loopback port; `proxy: none` gets no network. An operation with userTemp also writes
      // the user's temp folder on macOS (spec 101, D-134).
      writable: caches, network, loopback: network && d.loopback, userTemp: d.userTemp.has(op(d, req)), reads: this.reads(d), confined: confined(d, argv, fromModel, settings),
    });
    const r = { exe, argv, env: this.env(d, exe, route, sandbox.policy.tmp), grants: g, route, dir, def: d };
    this.afterPrepare();
    this.#stillDefined(d, agreed);
    // The program and the folder are asked for again: the last look was before a wait. The network, the environment and the folders it may write come from the
    // definition alone, the port from it and the request.
    const now = this.dir(d, req), found = this.executable(d, now);
    for (const x of [p, ...agreed ? [agreed] : []])
      if (x.dir !== now || x.exe.path !== found.path || x.exe.launchPath !== found.launchPath || x.argv.join("\0") !== p.argv.join("\0"))
        no(changed(d.name));
    try { return { ...r, grants: { ...g, checked: checked(this.#root, dir, exe.path) } }; }
    catch { return no(changed(d.name)); }
  }
  /**
   * Holds the folders of a run whose definition is still the tool's (`#stillDefined`, asked in the same step), so a reload's check counts every run that goes
   * ahead. Each folder counts as written and where it leads now, so a link changed later doesn't move what a reload compares
   * against while the child still writes the old place.
   */
  #hold(key: string | null, who: string, writable: readonly string[]): string {
    const k = key ?? "run-" + this.#nextHold++;
    this.#holds.set(k, { who, writable: [...new Set(writable.flatMap(w => forms(w) ?? [P.absolute(w)]))], alive: () => true });
    return k;
  }
  /**
   * The folders every child of these tools still running may write, foreground or background, whatever tool file started it, so a reload refuses a `reads`
   * entry there until it ends.
   */
  runningWrites(): Writes[] {
    for (const [k, h] of this.#holds) if (!h.alive()) this.#holds.delete(k);
    return [...this.#holds.values()].flatMap(h => h.writable.map(folder => ({ who: h.who, folder })));
  }

  // ---- Background processes (spec 092) ----

  /** Whether another background process may start now: below the limit of running ones. */
  checkRoom(): void {
    const running = [...this.#processes.values()].filter(p => p.process.alive).length + this.#starting;
    if (this.#maxProcesses === 0) no("background processes are off (processes.max is 0)");
    if (running >= this.#maxProcesses) no(`${running} background processes are running, the most allowed (processes.max); stop one with api.stopProcess(id) first`);
  }
  /**
   * Starts an operation in the background (`api.tool(name, {op, background: true})`). With `waitFor`, waits until its output contains that text, it ends, or
   * the timeout passes; it keeps running in every case but the second. Returns the process as JSON, with the output so far.
   */
  async startBackground(tool: string, req: Fields, agent: string, waitFor: string | null = null, agreed: Agreed | null = null): Promise<string> {
    const ending = (): void => { if (this.#closed) no("the session is ending"); };
    ending();
    this.checkRoom();
    const wait = this.#timeout(req), p = await this.#again(tool, req, agreed), { port } = p;
    // Others may have started, or the session ended, while this one was checked.
    ending();
    this.checkRoom();
    const r = this.#ready(p, req, agreed), id = "p" + this.#nextProcess++, summary = this.summary(r.def, req), g = { ...r.grants, serves: port ?? 0 },
      who = `the background process ${id} (${tool})`;
    // Held before the child starts, so a reload never misses one already running.
    this.#hold(id, who, g.writable);
    let started: Started | null = null, b: Background;
    this.#starting++;
    try {
      b = await this.#o.runner.startBackground(id, r.exe, r.argv, r.dir, { env: r.env, grants: g, keepChars: this.#keepChars, onExit: x => { if (started && !x.stopped) this.onProcessExit?.(started); } });
    } catch (e) {
      this.#holds.delete(id);
      throw e;
    } finally { this.#starting--; }
    this.#processes.set(id, started = { id, tool, op: op(r.def, req), agent, summary, process: b });
    this.#holds.set(id, { ...this.#holds.get(id)!, alive: () => b.alive });
    if (this.#closed) await b.stop();
    const matched = waitFor ? await printed(b, waitFor, wait) : undefined;
    return write({ ...info(started), matched, output: b.tail(this.#o.runner.outputChars) });
  }
  /** Spec 093, 096: the port a request's operation serves: fixed, or its port field's value or default; null if none. */
  async port(tool: string, req: Fields): Promise<number | null> {
    const d = this.definition(tool), o = op(d, req);
    return this.#portOf(d, o, typeof d.serves.get(o) === "string" ? await this.#values(d, o, req) : new Map());
  }
  /**
   * Spec 093: what the approval question adds for an operation that serves a port in the background, or null. On macOS, Seatbelt can't keep a server that
   * listens on all addresses from the network (D-126).
   */
  async serving(tool: string, req: Fields): Promise<string | null> { return this.#serving(await this.port(tool, req)); }
  #serving(port: number | null): string | null {
    return port === null ? null : `serving ${url(port)}${this.#o.runner.sandbox.mechanism === "seatbelt" ? ", which your network may reach too" : ""}`;
  }
  /** The background processes, oldest first: by their numbers, as of two that were started at once the second may be there first. */
  started(): Started[] { return [...this.#processes.values()].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1))); }
  /** `api.processes()`: every background process of the session, oldest first. */
  processesJson(): string { return write(this.started().map(info)); }
  #find(id: string): Started { return this.#processes.get(P.strip(id)) ?? no(`no background process ${id}${this.#processes.size === 0 ? "" : ` (known: ${this.started().map(p => p.id).join(", ")})`}`); }
  /**
   * `api.processOutput({id, from})`: without `from`, the last characters; with it, those from that offset, up to the most that a result has. `next` is where to
   * go on; `skipped` counts characters no longer kept.
   */
  processOutput(id: string, from: number | null = null): string {
    const st = this.#find(id), b = st.process, max = this.#o.runner.outputChars, start = from ?? Math.max(b.first, b.total - max);
    if (start < 0 || start > b.total) no(`"from" must be from 0 to ${b.total}, the characters printed so far`);
    const output = b.read(start, max), begin = Math.max(start, b.first);
    return write({ ...info(st), from: begin, next: begin + output.length, skipped: begin - start, output });
  }
  /** `api.stopProcess(id)`: stops it and what it started. */
  async stopProcess(id: string): Promise<string> {
    const st = this.#find(id);
    await st.process.stop();
    return write(info(st));
  }
  /** Stops every running background process. Returns their ids. */
  async stopAll(): Promise<string[]> {
    const running = this.started().filter(p => p.process.alive);
    await Promise.all(running.map(p => p.process.stop()));
    return running.map(p => p.id);
  }
  /** At the session's end: no new process starts, and the running ones stop. */
  async close(): Promise<void> {
    this.#closed = true;
    await this.stopAll();
  }

  // ---- Results ----

  /**
   * The result `api.tool` returns (spec 060): with a `hint` when the run failed and its output looks like a refused write or names a hidden file. The hint says
   * where the tool may write, so the model tells the user instead of guessing.
   */
  async toJson(tool: string | ToolDefinition, r: ProcessResult): Promise<string> {
    const hint = await this.hint(tool, r, this.#o.runner.sandbox.mechanism);
    return write({ exitCode: r.exitCode, output: r.output, truncated: r.truncated, timedOut: r.timedOut, durationMs: r.durationMs, hint: hint ?? undefined });
  }
  /**
   * The hint for a failed run, or null: a hidden file's, else a refused write's; then, on macOS, the keychain's when the output mentions it (spec 184), after
   * the other.
   */
  async hint(tool: string | ToolDefinition, r: ProcessResult, m: Mechanism): Promise<string | null> {
    if (r.exitCode === 0) return null;
    // Of the definition that ran, though its file may have gone since.
    const d = this.#of(tool);
    return [await this.#readHint(d, r) ?? this.#writeHint(d, r), unlistedHint(d.name, r), keychainHint(d.name, r, m)].filter(h => h !== null).join(" ") || null;
  }
  /**
   * Spec 177: a failed run whose output names a path the OS sandbox hid from it, home or workspace, gets a hint naming the file and the `reads` entry that
   * gives it back. Only the user adds that entry.
   */
  async #readHint(d: ToolDefinition, r: ProcessResult): Promise<string | null> {
    const tool = d.name, out = r.output, home = this.#o.home, turn = pacer();
    const named = new Set(HiddenHome.PATHS.filter(h => h !== ".jharness" && h !== HiddenHome.KEYCHAINS && !d.reads.includes("~/" + h) && (out.includes(P.resolve(home, h)) || out.includes("~/" + h))).map(h => "~/" + h));
    try {
      const { policy } = this.#o.runner.sandbox;
      for (const p of (await inSlices(workspaceHides(policy, d.reads, policy.hidden, []))).hide) {
        await turn();
        if (!P.startsWith(p, this.#root)) continue;
        const rel = P.relativize(this.#root, p);
        if (out.includes(p) || out.includes(rel)) named.add(rel);
      }
    } catch { /* Too many to list: the run itself said so. */ }
    if (named.size === 0) return null;
    const some = [...named].slice(0, 5), it = named.size === 1 ? "it" : "them";
    return `If this failed reading ${some.join(", ")}: the OS sandbox hides ${it} from ${tool} (${hiddenOnes(this.#o.runner.sandbox.mechanism)}). No api call can change that.`
      + ` Tell the user: if ${tool} needs ${it}, they (not the agent) add "reads": [${some.map(x => `"${x}"`).join(", ")}] to ~/.jharness/tools/${tool}.json, which ${tool} then reads read-only.`;
  }
  #writeHint(d: ToolDefinition, r: ProcessResult): string | null {
    if (!WRITE_REFUSED.test(r.output)) return null;
    const tool = d.name, { home } = this.#o, where = ["the workspace (except .jharness/)", "a private temp folder ($TMPDIR)",
      ...this.caches(d).map(c => P.startsWith(c, home) ? "~/" + P.relativize(home, c) : c)];
    return `If this failed on a refused write: the OS sandbox lets ${tool} write only to ${where.join(", ")}. Other folders, such as a default cache elsewhere in the home, are refused, and no api call can change that. `
      + `Tell the user: the folders and variables come from the tool's definition (jharness tools show ${tool}), and jharness tools reset ${tool} writes the one this JHarness ships.`;
  }

  // ---- Questions and lists ----

  /**
   * The detail for permission prompts and saved rules: the tool, where its definition came from and the operation, keyed with the resolved executable so
   * "always" doesn't carry over to another program.
   */
  detail(tool: string | ToolDefinition, req: Fields): Fields {
    const d = this.#of(tool), o = op(d, req), dir = this.dir(d, req), { path } = this.executable(d, dir);
    return { tool: d.name, source: d.source, executable: path, op: `${d.name} ${o} (${path})`, ...dir === this.#root ? {}
      : { folder: this.#o.workspace.relative(dir) } };
  }
  /**
   * What the approval question shows (spec 023): the operation and the fields that change it, such as `maven package · skipTests, profiles dev`; a project's
   * tool says so.
   */
  summary(tool: string | ToolDefinition, req: Fields): string {
    const d = this.#of(tool), o = op(d, req), shown = new Set<string>(), dir = this.dir(d, req);
    let s = `${d.name} ${o}`;
    // Spec 149: an argument built from two or more fields, such as {package}{version}, shows as the tool gets it: zod@^3.
    for (const x of d.operations.get(o)!) {
      const inside = placeholders(x);
      if (inside.length < 2 || !inside.some(f => isGiven(req[f]))) continue;
      s += " " + filled(x, f => isGiven(req[f]) ? expand(d.fields.get(f)!, req[f])?.[0] ?? "" : "");
      inside.forEach(f => shown.add(f));
    }
    const parts = fieldsOf(d, o).filter(f => isGiven(req[f]) && !shown.has(f)).map(f => req[f] === true ? f : `${f} ${shownText(req[f])}`);
    if (parts.length > 0) s += " · " + parts.join(", ");
    if (dir !== this.#root) s += ` · in ${this.#o.workspace.relative(dir)}/`;
    return d.source === "project" ? s + " (the project's tool)" : s;
  }
  /** `api.tools()`: every tool with its operations and fields, and whether it can run here. */
  list(): string {
    return write([
      ...Array.from(this.#tools.tools.values(), d => {
        const reason = !this.#o.trusted ? "this project isn't trusted"
          : !this.#onPath.has(d.name) && !(d.wrapper && F.exists(P.resolve(this.#root, d.wrapper.file))) ? d.executable + " was not found on PATH outside the workspace" : undefined;
        return { ...describe(d), available: reason === undefined, reason };
      }),
      ...Array.from(this.#tools.errors, ([name, reason]) => ({ name, available: false, reason })),
    ]);
  }
}

/**
 * D-227: what in this run a trusted project's tool file or the model chose, which brings no folder into a Linux child's root. A project's file: its fixed
 * arguments and its environment (not the host's PATH, JAVA_HOME or the proxy's values). Any file: the arguments the model's field values made.
 */
const confined = (d: ToolDefinition, argv: readonly string[], fromModel: readonly string[], settings: string | null): Confined =>
  d.source === "user" ? { args: fromModel, env: [] } : { args: [...fromModel, ...argv.filter(a => a !== settings)], env: [...d.env.keys(), ...d.offlineEnv.keys()] };

export const statusOf = ({ process: p }: Started): string => p.alive ? "running" : p.stopped ? "stopped" : "exited";
function info(st: Started): Fields {
  const { id, tool, op, agent, process: b } = st;
  return { id, tool, op, agent, status: statusOf(st), exitCode: b.alive ? null : b.exitCode, ...b.serves === 0 ? {} : { serves: b.serves, url: url(b.serves) }, durationMs: b.durationMs, outputChars: b.total };
}
/** Waits until its output contains the text; false when it ended before, the time passed or the call was cancelled. */
async function printed(b: Background, text: string, timeoutMs: number): Promise<boolean> {
  for (let end = performance.now() + timeoutMs, from = 0; ;) {
    const { total, alive } = b;
    if (b.read(Math.max(0, from - text.length + 1), Infinity).includes(text)) return true;
    from = total;
    if (!alive || performance.now() > end || Cancel.cancelled()) return false;
    await Bun.sleep(100);
  }
}
