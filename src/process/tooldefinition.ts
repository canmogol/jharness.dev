// One tool definition file, NAME.json (spec 028, D-066): the executable, how it reaches the proxy, the folders it may write, and its operations
// as argv templates over typed fields. Nothing a request carries reaches the command line except checked field values, each in a fixed place.
import { check, GlobError } from "../events/glob.ts";
import { JavaPattern, PatternError, Unsupported } from "../events/javapattern.ts";
import { JsonError, Num, parseExact, type Exact, type Fields } from "../events/json.ts";
import { isBlank } from "../events/paths.ts";
import { atOnce } from "../events/slices.ts";
import { under } from "../security/filepolicy.ts";
import { KEYCHAINS } from "../security/hiddenhome.ts";
import * as Spelling from "../security/spelling.ts";

/** A program name looked up on PATH. */
export const EXECUTABLE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

/** Executables a definition may never name: shells and programs that run another command (Article IV). */
export const REFUSED: ReadonlySet<string> = new Set([
  "sh", "bash", "dash", "zsh", "ksh", "mksh", "csh", "tcsh", "fish", "ash", "env", "sudo", "su", "doas", "xargs", "nohup", "nice", "timeout",
  "busybox", "script", "setsid", "chroot", "exec", "eval", "command", "stdbuf", "unbuffer", "watch", "strace", "ltrace", "gdb",
  // make runs each recipe line through /bin/sh -c (spec 118, D-152).
  "make", "gmake",
]);

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/**
 * Variables a definition may not set: the loader, the shell, the paths and the proxy wiring belong to JHarness. BUN_* is
 * the port's: the proxy bridge that starts the tool is a Bun program, and BUN_BE_BUN alone makes it the `bun` command, which
 * runs a script of package.json through a shell.
 */
const ENV_DENIED = new RegExp("^(?:LD_.*|DYLD_.*|PATH|HOME|TMPDIR|TMP|TEMP|LANG|LC_.*|IFS|ENV|BASH_ENV|BASH_FUNC_.*|SHELL|PS4|PROMPT_COMMAND|"
  + "JAVA_TOOL_OPTIONS|JDK_JAVA_OPTIONS|_JAVA_OPTIONS|JAVA_HOME|(HTTP|HTTPS|FTP|ALL|NO)_PROXY|(P?NPM)_CONFIG_(HTTPS?_)?PROXY|(P?NPM)_CONFIG_NOPROXY|"
  + "YARN_HTTPS?_PROXY|PIP_PROXY|CARGO_HTTP_PROXY|GIT_.*|SSH_.*|GNUPGHOME|NODE_OPTIONS|BUN_.*|"
  + "PYTHONSTARTUP|PYTHONPATH|PERL5OPT|PERL5LIB|RUBYOPT|RUBYLIB|XDG_.*)$", "i");
/** A variable a definition may set, and ProcessRunner may pass on. */
export const envNameAllowed = (name: string): boolean => ENV_NAME.test(name) && !ENV_DENIED.test(name);

/**
 * How the tool reaches the egress proxy; a definition only picks one.
 *
 * - maven-settings: a generated Maven settings file ({proxySettings}) and JAVA_TOOL_OPTIONS
 * - java-options: JAVA_TOOL_OPTIONS with the proxy system properties
 * - npm: npm_config_proxy and npm_config_https_proxy
 * - yarn: the npm variables for Yarn classic, YARN_HTTP_PROXY and YARN_HTTPS_PROXY for Yarn Berry (spec 118)
 * - pnpm: the npm variables for pnpm 10, and pnpm_config_proxy and pnpm_config_https_proxy for pnpm 11 and later, which read no npm_config_
 *   variable; and XDG_RUNTIME_DIR, an owner-only `locks` folder in the tool's first writable folder, where pnpm 12 locks its store instead of
 *   /tmp (spec 118)
 * - env: HTTP_PROXY, HTTPS_PROXY and their lower-case forms, with NO_PROXY for loopback
 * - none: no network at all: the OS sandbox gives the tool none
 */
const PROXIES = ["maven-settings", "java-options", "npm", "yarn", "pnpm", "env", "none"] as const;
export type Proxy = typeof PROXIES[number];
const TYPES = ["flag", "string", "enum", "integer", "folder"] as const;
export type FieldType = typeof TYPES[number];

export interface Field {
  readonly name: string;
  readonly type: FieldType;
  readonly pattern: Pattern | null;
  /** For an enum, each allowed value and the arguments it adds. */
  readonly values: ReadonlyMap<string, readonly string[]>;
  readonly min: bigint | null;
  readonly max: bigint | null;
  readonly required: boolean;
  readonly default: string | boolean | number | bigint | null;
  readonly check: FieldCheck | null;
  /** argv pieces, {} replaced by the value; for an enum, see `values`. */
  readonly args: readonly string[];
  readonly description: string;
}
/** Host checks of a field's value (spec 118 adds pip-requirements). */
export type FieldCheck = "npm-script" | "pip-requirements";
/** Whose tool it is: a project's may do less. */
export type Source = "user" | "project";

export interface ToolDefinition {
  readonly name: string;
  readonly source: Source;
  /** The file's SHA-256, recorded when the user confirms a project's tools. */
  readonly hash: string;
  readonly disabled: boolean;
  readonly description: string;
  readonly executable: string;
  readonly wrapper: { readonly file: string; readonly checksum: string | null } | null;
  readonly proxy: Proxy;
  readonly javaHome: boolean;
  readonly env: ReadonlyMap<string, string>;
  /** Writable folders relative to the home. */
  readonly writable: readonly string[];
  /** Spec 177: the hidden paths this tool reads back, as written: ~/PATH or a workspace deny glob. */
  readonly reads: readonly string[];
  readonly loopback: boolean;
  readonly args: readonly string[];
  readonly offlineArgs: readonly string[];
  readonly offlineEnv: ReadonlyMap<string, string>;
  readonly operations: ReadonlyMap<string, readonly string[]>;
  /** Spec 093, 096: the port an operation serves when it runs in the background: fixed, or the name of the integer field that holds it. */
  readonly serves: ReadonlyMap<string, number | string>;
  /** Spec 101: the operations that may write the user's temp folder on macOS. */
  readonly userTemp: ReadonlySet<string>;
  readonly fields: ReadonlyMap<string, Field>;
  readonly conflicts: readonly (readonly string[])[];
  /** Host checks of the project before every run (spec 118). */
  readonly checks: readonly string[];
  /** Spec 150: the working-folder field every operation takes, or null when the tool always runs in the workspace root. */
  readonly folder: Field | null;
}

const TOOL_NAME = /^[a-z][a-z0-9-]{0,31}$/;
/** One segment of a wrapper's path in the project (spec 118: .venv/bin/pytest). */
const WRAPPER_SEGMENT = /^[A-Za-z0-9._][A-Za-z0-9._+-]{0,63}$/;
const OP_NAME = /^[a-z][A-Za-z0-9:_-]{0,63}$/, FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/, PLAIN_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;
/** The names in {braces} in an argument. */
export const placeholders = (arg: string): string[] => Array.from(arg.matchAll(PLACEHOLDER), m => m[1]!);
/** An argument with each {NAME} replaced. */
export const filled = (arg: string, value: (name: string) => string): string => arg.replace(PLACEHOLDER, (_, name: string) => value(name));

/** Folders under the home a definition may never make writable. */
const SENSITIVE = [".jharness", ".ssh", ".gnupg", ".aws", ".config", ".local", ".kube", ".docker", "Library", ".bashrc", ".zshrc", ".profile", ".bash_profile"];
export const PROXY_SETTINGS = "proxySettings";
/** Spec 150, D-185: the request field that names the folder of the workspace an operation runs in. */
export const FOLDER = "folder";
const FIELD_CHECKS: readonly string[] = ["npm-script", "pip-requirements"], TOOL_CHECKS = ["yarn-plugins"];
const MAX_PATTERN = 500, MAX_ARG = 1000, MIN_PORT = 1024, MAX_PORT = 65535;
const KEYS = ["description", "executable", "wrapper", "proxy", "javaHome", "env", "writable", "loopback", "args", "offline", "folder", "operations", "fields",
  "conflicts", "checks", "disabled", "reads"];
const FIELD_KEYS = ["type", "pattern", "values", "min", "max", "required", "default", "check", "args", "description"];
const RESERVED_FIELDS = ["op", "timeoutMs", PROXY_SETTINGS];

/** A problem with a definition file; the message names the file and the key. */
export class DefinitionError extends Error {}
const no = (why: string): never => { throw new DefinitionError(why); };
type Obj = ReadonlyMap<string, Exact>;
const isObj = (n: Exact | undefined): n is Map<string, Exact> => n instanceof Map;
const isText = (n: Exact | undefined): n is string => typeof n === "string";
const isWhole = (n: Exact | undefined): n is Num => n instanceof Num && n.integral;
/** A whole number by its low 64 bits, as Java reads one. */
const long = (n: Num): bigint => BigInt.asIntN(64, BigInt(n.text));
const sorted = (names: readonly string[]): string => names.toSorted().join(", ");

/** A wrapper is a file in the project root or up to three folders below it, with no . or .. segment. */
function wrapperFile(f: string): boolean {
  const parts = f.split("/");
  return parts.length <= 4 && parts.every(x => WRAPPER_SEGMENT.test(x) && x !== "." && x !== "..");
}
function userOnly(source: Source, key: string, where: string): void {
  if (source === "project") no(`${where}: a project's tool can't set "${key}"; only your own ~/.jharness/tools/ files can (D-066)`);
}
function onlyKeys(n: Obj, known: readonly string[], says: (key: string) => string): void { for (const k of n.keys()) if (!known.includes(k)) no(says(k)); }
function text(n: Obj, key: string, where: string): string {
  const v = n.get(key);
  return isText(v) && !isBlank(v) ? v : no(`${where}: "${key}" is required and must be a non-empty string`);
}
function optText(n: Obj, key: string, where: string, otherwise: string): string {
  const v = n.get(key);
  return v === undefined ? otherwise : isText(v) ? v : no(`${where}: "${key}" must be a string`);
}
function flag(n: Obj, key: string, says: string): boolean {
  const v = n.get(key);
  return v === undefined ? false : typeof v === "boolean" ? v : no(says);
}
function strings(n: Exact | undefined, where: string): string[] {
  if (n === undefined) return [];
  if (!Array.isArray(n)) return no(where + " must be a list of strings");
  return n.map(x => isText(x) && x !== "" && !x.includes("\0") ? x : no(where + " must be a list of non-empty strings"));
}
function env(n: Exact | undefined, where: string): Map<string, string> {
  const out = new Map<string, string>();
  if (n === undefined) return out;
  if (!isObj(n)) return no(where + " must map variable names to strings");
  for (const [k, v] of n) {
    if (!envNameAllowed(k)) no(`${where}: ${k} can't be set by a tool definition (JHarness sets the paths, the loader and the proxy)`);
    if (!isText(v) || v.includes("\0") || v.length > 4096) return no(`${where}.${k} must be a string of at most 4096 characters`);
    if (v.startsWith("~/") && (v.length === 2 || v.includes("..") || v.includes("//"))) no(`${where}.${k}: ${v} must be a folder below your home`);
    out.set(k, v);
  }
  return out;
}
function writable(n: Exact, where: string): string {
  if (!isText(n) || !n.startsWith("~/")) return no(where + ": writable entries are folders in your home, written as ~/…, such as ~/.m2/repository");
  const rel = n.slice(2);
  if (rel === "" || rel.includes("..") || rel.startsWith("/") || rel.includes("//")
    || rel.includes("\\")) no(`${where}: writable entry ${n} must be a folder below your home`);
  if (SENSITIVE.some(s => Spelling.same(s,
    rel.split("/", 1)[0]!))) no(`${where}: ${n} can't be made writable (keys, settings and JHarness's own files live there)`);
  return rel.endsWith("/") ? rel.slice(0, -1) : rel;
}
/**
 * One `reads` entry: ~/PATH (never ~/.jharness): a hidden path of the home, one inside a hidden folder, or since spec 197 any other path the tool
 * reads (D-227: on Linux a child's root holds only the system's and its toolchain's folders, so a file the tool reads by itself, such as its own
 * config, is given here); or a deny glob of workspace files, such as .env.
 */
function read(v: Exact, where: string): string {
  const at = where + ": reads";
  if (!isText(v) || isBlank(v) || v.length > 300) return no(at + " entries are paths such as ~/.m2/settings.xml, or deny globs such as .env");
  if (v.startsWith("/") || v.includes("\\") || v.includes("\0") || v === "~"
    || !v.isWellFormed()) no(`${at}: ${v} must be ~/PATH under your home or a glob of workspace files, such as .env`);
  const home = v.startsWith("~/"), rel = home ? v.slice(2) : v;
  if (rel.split("/").some(p => p === ".." || home && (p === "." || p === ""))) no(`${at}: ${v} can't hold .., . or empty parts`);
  if (!home) {
    if (v.startsWith("~") || rel === ".git" || rel.startsWith(".git/")) no(`${at}: ${v} must be ~/PATH or a workspace glob; .git is never hidden`);
    try { check(v); }
    catch (e) { if (e instanceof GlobError) no(`${at}: ${v} is not a valid glob: ${e.why}`); throw e; }
    return v;
  }
  if (Spelling.inProjectFolder(rel)) no(at + ": ~/.jharness holds JHarness's own settings and secrets; no tool reads it");
  if (under(rel, KEYCHAINS)) no(`${at}: ~/${KEYCHAINS} holds your keychains; no tool reads it`);
  return v;
}

/** What a field's text must be. */
export type Pattern = Pick<JavaPattern, "source" | "matching">;
/** One that is known to be valid, read when it is first asked: a start reads the patterns of all shipped tools, and a session uses few. */
class Later implements Pattern {
  #read: JavaPattern | null = null;
  constructor(readonly source: string) {}
  matching(...a: Parameters<JavaPattern["matching"]>): Generator<void, boolean> { return (this.#read ??= new JavaPattern(this.source)).matching(...a); }
}
function pattern(p: string, where: string, shipped: boolean): Pattern {
  if (shipped) return new Later(p);
  if (p.length > MAX_PATTERN) no(`${where}.pattern is longer than ${MAX_PATTERN} characters`);
  try { return new JavaPattern(p); }
  catch (e) {
    if (e instanceof PatternError) return no(`${where}.pattern is not a valid regular expression: ${e.message}`);
    if (e instanceof Unsupported) return no(`${where}.pattern uses ${e.message}, which JHarness doesn't take, as a check of it can't be kept short; write it another way`);
    throw e;
  }
}
function* field(name: string, n: Exact, where: string, shipped: boolean): Generator<void, Field> {
  if (!FIELD_NAME.test(name) || RESERVED_FIELDS.includes(name)) no(where
    + ": field names use letters, digits and '_', and can't be op, timeoutMs or proxySettings");
  if (!isObj(n)) return no(where + " must be an object with \"type\"");
  onlyKeys(n, FIELD_KEYS, k => `${where}.${k} is not a known key (known: ${sorted(FIELD_KEYS)})`);
  const named = text(n, "type", where).toUpperCase(), type = TYPES.find(t => t.toUpperCase() === named)
    ?? no(where + ".type must be flag, string, enum, integer or folder");
  if (n.has("pattern") !== (type === "string")) no(where
    + (type === "string" ? ": a string field needs a \"pattern\"" : ": only string fields take \"pattern\""));
  const matches = type === "string" ? pattern(text(n, "pattern", where), where, shipped) : null;
  if (n.has("values") !== (type === "enum")) no(where + (type === "enum" ? ": an enum field needs \"values\"" : ": only enum fields take \"values\""));
  const values = new Map<string, string[]>();
  if (type === "enum") {
    const v = n.get("values");
    if (!isObj(v) || v.size === 0) return no(where + ".values must map each allowed value to its arguments, such as {\"fast\": [\"-O1\"]}");
    for (const [value, given] of v) {
      if (!FIELD_NAME.test(value) && !PLAIN_VALUE.test(value)) no(`${where}.values: "${value}" is not a plain value`);
      const a = strings(given, `${where}.values.${value}`);
      if (a.some(x => placeholders(x).length > 0 || x.includes("{}"))) no(`${where}.values.${value}: enum arguments are fixed, without {}`);
      values.set(value, a);
    }
  }
  const [min, max] = [n.get("min"), n.get("max")];
  if ((min !== undefined || max !== undefined) !== (type === "integer") || type === "integer" && (min === undefined || max === undefined))
    no(where + (type === "integer" ? ": an integer field needs \"min\" and \"max\"" : ": only integer fields take \"min\" and \"max\""));
  if (type === "integer" && (!isWhole(min) || !isWhole(max) || long(min) > long(max))) no(where
    + ": \"min\" and \"max\" must be whole numbers with min <= max");
  if (type === "enum" && n.has("args")) no(where + ": an enum field's arguments go in \"values\"");
  const args = n.has("args") ? strings(n.get("args"), where + ".args") : type === "flag" || type === "enum" ? [] : ["{}"];
  if (type === "flag" && args.length === 0) no(where + ": a flag field needs \"args\"");
  for (const a of args) {
    if (type === "flag" && a.includes("{}")) no(where + ": a flag has no value, so its args can't hold {}");
    if (type !== "flag" && !args.some(x => x.includes("{}"))) no(where + ".args must use the value as {}");
    if (placeholders(a).length > 0) no(`${where}.args can't name other fields: ${a}`);
  }
  const required = flag(n, "required", where + ".required must be true or false");
  const check = n.has("check") ? text(n, "check", where) : null;
  if (check !== null && (!FIELD_CHECKS.includes(check) || type !== "string")) no(where
    + ".check: the checks are \"npm-script\" and \"pip-requirements\", on a string field");
  const f: Field = {
    name, type, pattern: matches, values, min: isWhole(min) ? long(min) : null, max: isWhole(max) ? long(max) : null, required, default: null,
      check: check as FieldCheck | null, args,
    description: optText(n, "description", where, ""),
  };
  if (!n.has("default")) return f;
  if (required) no(where + ": a required field has no default");
  const d = n.get("default")!, value = isWhole(d) ? long(d) : typeof d === "string" || typeof d === "boolean" ? d : null, wrong = yield* valueError(f, value);
  if (wrong !== null) no(`${where}.default: ${wrong}`);
  return { ...f, default: value };
}
const isInteger = (v: unknown): v is number | bigint => typeof v === "bigint" || typeof v === "number" && Number.isInteger(v);
/** Why `v` is not a valid value for `f`, or null; folders are checked against the workspace later. */
export function* valueError(f: Field, v: unknown): Generator<void, string | null> {
  if (f.type === "flag") return typeof v === "boolean" ? null : `"${f.name}" must be true or false`;
  if (f.type === "integer") return isInteger(v) && v >= f.min! && v <= f.max! ? null : `"${f.name}" must be a whole number from ${f.min} to ${f.max}`;
  if (typeof v !== "string" || v === "") return `"${f.name}" must be a non-empty string`;
  if (v.startsWith("-")) return `"${f.name}" can't start with '-': ${v}`;
  if (v.length > MAX_ARG) return `"${f.name}" is longer than ${MAX_ARG} characters`;
  if (f.type === "enum" && !f.values.has(v)) return `"${f.name}" must be one of ${[...f.values.keys()].join(", ")}`;
  if (f.pattern && !(yield* f.pattern.matching(v))) return `"${f.name}" has characters JHarness doesn't pass to tools: ${v}`;
  return null;
}

/** Parses and checks one definition; throws a DefinitionError. `file` is shown in messages. */
export const parse = (name: string, text: string, source: Source, file: string, hash: string): ToolDefinition =>
  atOnce(parsing(name, text, source, file, hash));
export function* parsing(name: string, json: string, source: Source, where: string, hash: string, shipped = false): Generator<void, ToolDefinition> {
  if (!TOOL_NAME.test(name)) no(where + ": tool names use lower-case letters, digits and '-' (at most 32), such as go or maven");
  let root: Exact;
  try { root = parseExact(json); }
  catch (e) { if (e instanceof JsonError) return no(`${where}: not valid JSON: ${e.message}`); throw e; }
  if (!isObj(root)) return no(where + ": must be a JSON object");
  onlyKeys(root, KEYS, k => `${where}: unknown key "${k}" (known: ${sorted(KEYS)})`);
  const none: ToolDefinition = {
    name, source, hash, disabled: false, description: optText(root, "description", where, ""), executable: "", wrapper: null, proxy: "none", javaHome: false,
      env: new Map(), writable: [], reads: [], loopback: false, args: [],
    offlineArgs: [], offlineEnv: new Map(), operations: new Map(), serves: new Map(), userTemp: new Set(), fields: new Map(), conflicts: [], checks: [],
      folder: null,
  };
  if (flag(root, "disabled", where + ": \"disabled\" must be true or false")) {
    onlyKeys(root, ["disabled", "description"], () => where + ": a disabled tool takes only \"disabled\" and \"description\"");
    return { ...none, disabled: true };
  }
  const executable = text(root, "executable", where);
  if (!EXECUTABLE.test(executable)) no(where + ": \"executable\" must be a program name looked up on PATH, such as go (no path)");
  if (REFUSED.has(executable)) no(`${where}: "executable" can't be ${executable}: shells and command runners are never run (constitution Article IV)`);

  let wrapper: ToolDefinition["wrapper"] = null;
  const w = root.get("wrapper");
  if (w !== undefined) {
    userOnly(source, "wrapper", where);
    if (!isObj(w)) return no(where + ": \"wrapper\" must be an object with \"file\"");
    onlyKeys(w, ["file", "checksum"], k => `${where}: wrapper.${k} is not a known key (known: checksum, file)`);
    const f = text(w, "file", where + ": wrapper");
    if (!wrapperFile(f)) no(where + ": wrapper.file must be a file in the project, such as mvnw or .venv/bin/pytest");
    const c = w.has("checksum") ? text(w, "checksum", where + ": wrapper") : null;
    if (c !== null && (c.startsWith("/") || c.includes("..") || c.includes("\\"))) no(where + ": wrapper.checksum must be a path inside the project");
    wrapper = { file: f, checksum: c };
  }
  const asked = text(root, "proxy", where), proxy = PROXIES.find(p => p === asked)
    ?? no(where + ": \"proxy\" must be one of maven-settings, java-options, npm, yarn, env or none");
  const javaHome = flag(root, "javaHome", where + ": \"javaHome\" must be true or false"), variables = env(root.get("env"), where + ": env");
  let folders: string[] = [], reads: string[] = [];
  const wr = root.get("writable"), rd = root.get("reads"), lb = root.get("loopback");
  if (wr !== undefined) {
    userOnly(source, "writable", where);
    folders = Array.isArray(wr) ? wr.map(x => writable(x, where)) : no(where + ": \"writable\" must be a list of folders such as ~/.m2/repository");
  }
  if (rd !== undefined) {
    // Spec 177, D-213: hidden paths this tool reads back, read-only; only the user's own files may give them.
    userOnly(source, "reads", where);
    reads = Array.isArray(rd) ? rd.map(x => read(x, where)) : no(where + ": \"reads\" must be a list, such as [\"~/.m2/settings.xml\", \".env\"]");
  }
  if (lb !== undefined) {
    userOnly(source, "loopback", where);
    if (lb !== "macos") no(where + ": \"loopback\" can only be \"macos\" (D-050)");
    if (proxy === "none") no(where + ": \"loopback\" needs network, so \"proxy\" can't be none");
  }
  const args = strings(root.get("args"), where + ": args");
  for (const a of args) for (const p of placeholders(a)) {
    if (p !== PROXY_SETTINGS || a !== `{${PROXY_SETTINGS}}`) no(`${where}: args can only hold fixed arguments and {proxySettings}, not ${a}`);
    if (proxy !== "maven-settings") no(where + ": {proxySettings} needs \"proxy\": \"maven-settings\"");
  }
  let offlineArgs: string[] = [], offlineEnv = new Map<string, string>();
  const off = root.get("offline");
  if (off !== undefined) {
    if (!isObj(off)) return no(where + ": \"offline\" must be an object with \"args\" or \"env\"");
    onlyKeys(off, ["args", "env"], k => `${where}: offline.${k} is not a known key (known: args, env)`);
    offlineArgs = strings(off.get("args"), where + ": offline.args");
    for (const a of offlineArgs) if (placeholders(a).length > 0) no(`${where}: offline.args can only hold fixed arguments, not ${a}`);
    offlineEnv = env(off.get("env"), where + ": offline.env");
  }
  let folder: Field | null = null;
  const wf = root.get(FOLDER);
  if (wf !== undefined) {
    // Spec 150, D-185: every operation may run in a folder of the workspace instead of its root.
    if (!isObj(wf)) return no(where + ": \"folder\" must be an object, such as {\"description\": \"The folder of the Go module\"}");
    onlyKeys(wf, ["description"], k => `${where}: folder.${k} is not a known key (known: description)`);
    folder = {
      name: FOLDER, type: "folder", pattern: null, values: new Map(), min: null, max: null, required: false, default: null, check: null, args: ["{}"],
      description: optText(wf, "description", where + ": folder", "The folder of the workspace to run in; default the workspace root"),
    };
  }
  const fields = new Map<string, Field>(), fs = root.get("fields");
  if (fs !== undefined) {
    if (!isObj(fs)) return no(where + ": \"fields\" must be an object");
    for (const [k, v] of fs) {
      if (folder && k === FOLDER) no(where + ": fields.folder: with a top-level \"folder\", the name folder is the folder to run in; name this field something else");
      fields.set(k, yield* field(k, v, `${where}: fields.${k}`, shipped));
      yield; // each may have a pattern to read
    }
  }
  const ops = operations(root.get("operations"), fields, source, where);
  for (const f of fields.keys()) if (!ops.used.has(f)) no(`${where}: field "${f}" is used by no operation`);
  let conflicts: string[][] = [];
  const cs = root.get("conflicts");
  if (cs !== undefined) {
    if (!Array.isArray(cs)) return no(where + ": \"conflicts\" must be a list of field lists, such as [[\"tests\", \"skipTests\"]]");
    conflicts = cs.map(c => {
      const group = strings(c, where + ": conflicts");
      if (group.length < 2) no(where + ": each conflicts entry names at least two fields");
      for (const f of group) if (!fields.has(f)) no(`${where}: conflicts names "${f}", which is not a field`);
      return group;
    });
  }
  const checks = strings(root.get("checks"), where + ": checks");
  for (const c of checks) if (!TOOL_CHECKS.includes(c)) no(`${where}: checks: the only check is "yarn-plugins", not "${c}"`);
  return {
    ...none, executable, wrapper, proxy, javaHome, env: variables, writable: folders, reads, loopback: lb !== undefined, args, offlineArgs, offlineEnv,
      operations: ops.all, serves: ops.serves, userTemp: ops.userTemp,
    fields, conflicts, checks, folder,
  };
}

interface Operations { readonly all: Map<string, string[]>; readonly serves: Map<string, number | string>; readonly userTemp: Set<string>;
  readonly used: Set<string> }
function operations(ops: Exact | undefined, fields: ReadonlyMap<string, Field>, source: Source, where: string): Operations {
  if (!isObj(ops) || ops.size === 0) return no(where + ": \"operations\" must name at least one operation");
  const out: Operations = { all: new Map(), serves: new Map(), userTemp: new Set(), used: new Set() };
  for (const [op, v] of ops) {
    const at = `${where}: operations.${op}`;
    if (!OP_NAME.test(op)) no(at + ": operation names use letters, digits, ':', '_' and '-', starting with a lower-case letter");
    if (!isObj(v)) return no(at + " must be an object with \"args\"");
    onlyKeys(v, ["args", "serves", "userTemp"], k => `${at}.${k} is not a known key (known: args, serves, userTemp)`);
    if (v.has("userTemp")) {
      // Spec 101, D-134: on macOS the run may also write the user's temp folder, as native-image needs.
      userOnly(source, "userTemp", at);
      if (flag(v, "userTemp", at + ".userTemp must be true or false")) out.userTemp.add(op);
    }
    const sv = v.get("serves");
    if (sv !== undefined) {
      // Spec 093, D-126: the port a server started by this operation listens on, reachable from the user's computer. Spec 096, D-129: or the integer
      // field that holds it, whose min and max are the ports the agent may choose.
      userOnly(source, "serves", at);
      const port = isWhole(sv) ? BigInt(sv.text) : null;
      if (!isText(sv) && (port === null || port < MIN_PORT || port > MAX_PORT))
        return no(`${at}.serves must be a port from ${MIN_PORT} to ${MAX_PORT}, such as 8080, or the name of an integer field that holds the port`);
      out.serves.set(op, isText(sv) ? sv : Number(port));
    }
    const template = strings(v.get("args"), at + ".args"), inOp = new Set<string>();
    if (template.length === 0) no(at + ".args must hold at least one argument");
    for (const a of template) {
      if (a.length > MAX_ARG) no(`${at}: an argument is longer than ${MAX_ARG} characters`);
      for (const f of placeholders(a)) {
        const fd = fields.get(f) ?? no(`${at}: {${f}} names no field (fields: ${[...fields.keys()].join(", ")})`);
        if (inOp.has(f)) no(`${at}: {${f}} appears twice`);
        inOp.add(f);
        if (a !== `{${f}}` && (fd.type === "enum" ? [...fd.values.values()].some(x => x.length !== 1)
          : fd.args.length !== 1)) no(`${at}: {${f}} is inside "${a}", so the field's args must be exactly one argument`);
      }
    }
    for (const f of inOp) out.used.add(f);
    if (isText(sv)) {
      const fd = fields.get(sv);
      if (fd?.type !== "integer") return no(`${at}.serves names "${sv}", which is not an integer field`);
      if (fd.min! < MIN_PORT || fd.max! > MAX_PORT) no(`${at}.serves: field "${sv}" must keep min and max from ${MIN_PORT} to ${MAX_PORT}`);
      if (fd.default === null && !fd.required) no(`${at}.serves: field "${sv}" needs a "default" port or "required": true`);
      if (!inOp.has(sv)) no(`${at}.serves: the args must use {${sv}}, so the server listens on the port chosen`);
    }
    out.all.set(op, template);
  }
  return out;
}

/** The fields an operation takes, in the order its template names them. */
export const fieldsOf = (d: ToolDefinition, op: string): string[] => d.operations.get(op)!.flatMap(placeholders);

/** For api.tools() and `jharness tools`: the definition as the agent sees it. */
export function describe(d: ToolDefinition): Fields {
  const names = [...d.operations.keys()], list = <T>(xs: readonly T[]): readonly T[] | undefined => xs.length === 0 ? undefined : xs;
  return {
    name: d.name, description: d.description, source: d.source,
    // Maps, so that names like "1" keep their place.
    operations: new Map(names.map(op => [op, fieldsOf(d, op)])),
    fields: new Map(Array.from(d.fields.values(), f => [f.name, {
      type: f.type, pattern: f.pattern?.source, values: f.type === "enum" ? [...f.values.keys()] : undefined, min: f.min ?? undefined, max: f.max ?? undefined,
        required: f.required || undefined,
      default: f.default ?? undefined, description: f.description || undefined,
    }])),
    folder: d.folder ? { type: d.folder.type, description: d.folder.description } : undefined,
    reads: list(d.reads), conflicts: list(d.conflicts),
    serves: d.serves.size === 0 ? undefined : new Map(names.filter(op => d.serves.has(op)).map(op => {
      const s = d.serves.get(op)!, f = typeof s === "string" ? d.fields.get(s)! : null;
      return [op, f ? { field: f.name, from: f.min, to: f.max, default: f.default ?? undefined } : s];
    })),
    userTemp: list(names.filter(op => d.userTemp.has(op))),
  };
}
