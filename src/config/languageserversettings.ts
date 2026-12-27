// The languageServers section (spec 166, D-202): language servers JHarness starts when the agent edits a matching file, for
// their diagnostics. Shipped entries for Java, TypeScript, Go and Python are used only when their program is on PATH; the
// user's settings change or add servers. A trusted project may only turn servers the user's settings or the shipped entries
// define on or off (projectLayer); an untrusted project sets nothing.
import * as Glob from "../events/glob.ts";
import { duration, fail, sorted } from "./check.ts";
import { copyObject, from, isObject, isText, isWhole, type Node, type Obj, write } from "./jsonread.ts";
import { homeFolders } from "./mcpsettings.ts";
import * as Units from "./units.ts";

const { SECOND, MINUTE, HOUR, KB, MB, GB } = Units;

export interface LanguageServer {
  readonly name: string;
  readonly enabled: boolean;
  /** A program looked up on PATH, never a path. */
  readonly command: string;
  /** Its arguments; {cache} becomes the server's own cache folder for this project. */
  readonly args: readonly string[];
  /** Globs of the files it checks: without '/' they match the file name at any depth. */
  readonly files: readonly string[];
  /** Files whose folder is the server's root (nearest above the edited file); the workspace otherwise. */
  readonly rootMarkers: readonly string[];
  /** Other programs it runs (such as go); their PATH folders are added to its PATH. */
  readonly programs: readonly string[];
  /** Variables for it; {cache} works here too, and {home} is the user's home. A value that is one absolute path is readable to the server (spec 197). */
  readonly env: ReadonlyMap<string, string>;
  /** Folders below the home it may write, as ~/… */
  readonly writable: readonly string[];
  /** Whether it may reach the network, through the egress proxy. */
  readonly network: boolean;
  /** The LSP language id; by file extension when null. */
  readonly languageId: string | null;
  /** Sent in `initialize`, as this JSON text: a value would lose digits of large numbers. Null for none. */
  readonly initializationOptions: string | null;
  /** How long diagnostics must be quiet, the longest wait for them, the start's limit and the time until an idle server ends, in milliseconds. */
  readonly settle: number;
  readonly wait: number;
  readonly start: number;
  readonly idle: number;
  readonly memoryBytes: number;
  /** CPU time, in milliseconds. */
  readonly cpu: number;
  readonly maxDiagnostics: number;
  readonly edits: Edits;
}
/** Spec 180 (D-229): how much one api.code edit may touch and how long one request to the server may take. */
export interface Edits {
  /** Files one edit may change, create or rename. */
  readonly maxFiles: number;
  /** Text edits and document changes one edit may hold, and bytes of text it may write, all files together. */
  readonly maxEdits: number;
  readonly maxBytes: number;
  /** The longest wait for one request, the server's start included, in milliseconds. */
  readonly request: number;
}
/** The servers by name. */
export type LanguageServerSettings = ReadonlyMap<string, LanguageServer>;

const NAME = /^[a-z][a-z0-9-]{0,31}$/, PROGRAM = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/, VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/, LANGUAGE_ID = /^[a-z][a-z0-9_.-]{0,31}$/;
const KEYS = [
  "enabled", "command", "args", "files", "rootMarkers", "programs", "env", "writable", "network", "languageId", "initializationOptions", "settle", "wait", "start", "idle",
  "memory", "cpu", "maxDiagnostics", "editFiles", "editCount", "editBytes", "request",
];
const MAX_LIST = 32, MAX_INIT_OPTIONS = 16 * KB;

// The shipped servers. None downloads anything: the network is off, and so are Go's module proxy and toolchain downloads.
// Spec 225:
// - jdtls keeps its configuration, and everything Java puts in the home (user.home), in its cache folder: the home is
//   read-only in the sandbox. Maven reads the user's ~/.m2/repository behind a repository of its own there
//   (maven.repo.local.tail); M2_REPO only makes that folder readable. Offline, no .project files in the workspace, and no
//   classes in target, where Maven would take them for its own.
// - typescript-language-server's second, syntax-only server answers while the project loads, with a rename of the open files
//   alone; without it a request waits for the project.
// - Go's module cache in its default place is readable: JHARNESS_READS means nothing to Go, which still finds the cache by
//   the user's GOPATH, GOMODCACHE or `go env -w`.
const SHIPPED = from({
  java: {
    command: "jdtls", args: ["-data", "{cache}/workspace", "-configuration", "{cache}/configuration"], files: ["*.java"],
    rootMarkers: ["pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"], programs: ["java", "python3"],
    env: {
      JAVA_TOOL_OPTIONS: '-Duser.home="{cache}/home" -Dmaven.repo.local.tail="{home}/.m2/repository" -Djava.import.generatesMetadataFilesAtProjectRoot=false',
      M2_REPO: "{home}/.m2/repository",
    },
    initializationOptions: { settings: { java: { autobuild: { enabled: false }, import: { maven: { offline: { enabled: true } }, gradle: { offline: { enabled: true } } } } } },
  },
  typescript: {
    command: "typescript-language-server", args: ["--stdio"], files: ["*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.jsx", "*.mjs", "*.cjs"],
    rootMarkers: ["tsconfig.json", "jsconfig.json", "package.json"], programs: ["node"], initializationOptions: { tsserver: { useSyntaxServer: "never" } },
  },
  go: {
    command: "gopls", files: ["*.go"], rootMarkers: ["go.work", "go.mod"], programs: ["go"],
    env: {
      GOPROXY: "off", GOTOOLCHAIN: "local", GOFLAGS: "-mod=readonly", JHARNESS_READS: "{home}/go/pkg/mod", GOCACHE: "{cache}/go-build", GOPLSCACHE: "{cache}/gopls",
    },
  },
  python: {
    command: "pyright-langserver", args: ["--stdio"], files: ["*.py", "*.pyi"],
    rootMarkers: ["pyproject.toml", "pyrightconfig.json", "setup.py", "setup.cfg", "requirements.txt"], programs: ["node"],
  },
}) as Obj;

/** The servers that are turned on. */
export const enabled = (s: LanguageServerSettings): LanguageServer[] => [...s.values()].filter(x => x.enabled);

/** The names a project may refer to: the shipped servers' and those in the user's own section. */
export const knownNames = (user: Node | undefined): Set<string> => new Set([...SHIPPED.keys(), ...isObject(user) ? user.keys() : []]);

/**
 * A trusted project's section: only `enabled`, only for servers in `known`. What it may not set is left out and named in
 * `ignored`.
 */
export function projectLayer(project: Node, known: ReadonlySet<string>, ignored: string[]): Obj {
  const kept: Obj = new Map();
  if (!isObject(project)) { ignored.push("languageServers"); return kept; }
  for (const [name, entry] of project) {
    if (!known.has(name) || !isObject(entry)) { ignored.push("languageServers." + name); continue; }
    for (const [key, v] of entry) {
      if (key === "enabled" && typeof v === "boolean") kept.set(name, new Map([[key, v]]));
      else ignored.push(`languageServers.${name}.${key}`);
    }
  }
  return kept;
}

/** The shipped servers with the section merged over them, key by key. */
export function parse(n: Node | undefined, source: string): LanguageServerSettings {
  if (n !== undefined && !isObject(n)) fail(source + ': "languageServers" must be an object of server name to server');
  const all = copyObject(SHIPPED);
  for (const [name, entry] of n ?? []) {
    const where = `${source}: languageServers.${name}`;
    if (!NAME.test(name)) fail(where + ": server names use lower-case letters, digits and '-', such as go");
    if (!isObject(entry)) fail(where + " must be an object");
    const into = (all.get(name) ?? new Map()) as Obj;
    all.set(name, into);
    for (const [key, v] of copyObject(entry)) {
      // A user's entry adds to these rather than replaces them, name by name: setting JAVA_HOME or tsserver.path must not
      // drop what the shipped entry needs to work (spec 225).
      if (key === "env" || key === "initializationOptions") merge(into, key, v);
      else into.set(key, v);
    }
  }
  return new Map([...all].map(([name, s]) => [name, server(name, s as Obj, `${source}: languageServers.${name}`)]));
}
function merge(into: Obj, key: string, v: Node): void {
  const have = into.get(key);
  if (isObject(v) && isObject(have)) for (const [k, x] of v) merge(have, k, x);
  else into.set(key, v);
}

function server(name: string, n: Obj, where: string): LanguageServer {
  for (const k of n.keys()) if (!KEYS.includes(k)) fail(`${where}.${k} is not a known setting (known: ${sorted(KEYS)})`);
  const on = bool(n, "enabled", true, where), command = n.get("command");
  if (command === undefined) fail(where + ' needs "command", a program on PATH such as gopls');
  if (!isText(command)) fail(where + ".command must be a string");
  if (!PROGRAM.test(command)) fail(where + ".command must be a program name looked up on PATH, such as gopls, not a path");
  const files = strings(n, "files", where);
  if (files.length === 0) fail(where + '.files must name at least one glob, such as "*.go"');
  if (files.some(f => f.startsWith("/") || f.includes(".."))) fail(where + '.files entries are globs inside the workspace, such as "*.go" or "web/**/*.ts"');
  for (const f of files) {
    try { Glob.check(f); }
    catch (e) { if (e instanceof Glob.GlobError) fail(`${where}.files: "${Glob.shown(f)}" is not a valid glob: ${e.why}`); throw e; }
  }
  const rootMarkers = strings(n, "rootMarkers", where);
  if (rootMarkers.some(m => m.includes("/") || m === "." || m === "..")) fail(where + ".rootMarkers entries are file names, such as go.mod");
  const programs = strings(n, "programs", where);
  if (!programs.every(p => PROGRAM.test(p))) fail(where + ".programs entries are program names looked up on PATH, such as go");
  const writable = homeFolders(strings(n, "writable", where), where), env = new Map<string, string>(), variables = n.get("env");
  if (variables !== undefined && !isObject(variables)) fail(where + ".env must map variable names to strings");
  for (const [k, v] of variables ?? []) {
    if (!VARIABLE.test(k) || !isText(v) || v.includes("\0")) fail(`${where}.env.${k}: expected a string value`);
    env.set(k, v);
  }
  const languageId = n.get("languageId") ?? (n.has("languageId") ? "" : null);
  if (languageId !== null && (!isText(languageId) || !LANGUAGE_ID.test(languageId))) fail(where + ".languageId must be an LSP language id, such as go");
  const init = n.get("initializationOptions");
  if (init !== undefined && (!isObject(init) || write(init).length > MAX_INIT_OPTIONS)) fail(where + ".initializationOptions must be an object of at most 16 KB");
  const time = (key: string, otherwise: number, min: number, max: number): number => !n.has(key) ? otherwise
    : duration(n.get(key), min, max) ?? fail(`${where}.${key}: expected a duration from ${Units.text(min)} to ${Units.text(max)}, such as ${Units.text(otherwise)}`);
  const size = (key: string, otherwise: number, min: number, max: number, says: string): number => {
    const v = n.get(key), c = isText(v) ? Units.size(v) : null, b = c === null ? -1n : Units.bytes(c);
    return !n.has(key) ? otherwise : b >= min && b <= max ? Number(b) : fail(`${where}.${key}: expected a size ${says}`);
  };
  const count = (key: string, otherwise: number, max: number): number => {
    const v = n.get(key);
    return v === undefined ? otherwise : isWhole(v) && v >= 1 && v <= max ? Number(v) : fail(`${where}.${key}: expected a whole number from 1 to ${max}`);
  };
  // Limits: a setting may change a value within its range, never remove it (constitution, Article III).
  const settle = time("settle", 500, 100, 10 * SECOND), wait = time("wait", 5 * SECOND, SECOND, MINUTE), start = time("start", MINUTE, 5 * SECOND, 10 * MINUTE);
  const idle = time("idle", 15 * MINUTE, MINUTE, 24 * HOUR), cpu = time("cpu", HOUR, 10 * SECOND, 24 * HOUR);
  const memoryBytes = size("memory", 2 * GB, 64 * MB, 32 * GB, "from 64MB to 32GB, such as 2GB"), maxDiagnostics = count("maxDiagnostics", 20, 200);
  const edits: Edits = {
    maxFiles: count("editFiles", 50, 1000), maxEdits: count("editCount", 5000, 100_000), maxBytes: size("editBytes", 4 * MB, 64 * KB, 64 * MB, "from 64KB to 64MB, such as 4MB"),
    request: time("request", 30 * SECOND, SECOND, 10 * MINUTE),
  };
  return {
    name, enabled: on, command, args: strings(n, "args", where), files, rootMarkers, programs, env, writable, network: bool(n, "network", false, where), languageId,
    initializationOptions: init === undefined ? null : write(init), settle, wait, start, idle, memoryBytes, cpu, maxDiagnostics, edits,
  };
}
function bool(n: Obj, key: string, otherwise: boolean, where: string): boolean {
  const v = n.has(key) ? n.get(key) : otherwise;
  return typeof v === "boolean" ? v : fail(`${where}.${key} must be true or false`);
}
function strings(n: Obj, key: string, where: string): string[] {
  const v = n.get(key);
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_LIST) fail(`${where}.${key} must be a list of at most ${MAX_LIST} strings`);
  return v.every(x => isText(x) && x !== "" && !x.includes("\0")) ? v as string[] : fail(`${where}.${key} must be a list of non-empty strings`);
}
