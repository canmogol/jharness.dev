// The tools of a session (spec 028, D-066): ~/.jharness/tools/*.json, then, when the project is trusted and its tools are confirmed,
// .jharness/tools/*.json in the workspace. A project file replaces the user's tool of the same name; {"disabled": true} removes it.
import { closeSync, constants, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { LanguageServerSettings } from "../config/languageserversettings.ts";
import type { McpSettings } from "../config/mcpsettings.ts";
import * as ProjectFolder from "../config/projectfolder.ts";
import * as F from "../events/files.ts";
import { isObject, parse, parseExact, parseObject, write, type Exact, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { reason } from "../events/readtext.ts";
import * as RealPath from "../events/realpath.ts";
import { atOnce, inSlices } from "../events/slices.ts";
import * as UserFiles from "../security/userfiles.ts";
import { DefinitionError, parsing, placeholders, type Source, type ToolDefinition } from "./tooldefinition.ts";
import shippedHashes from "../../assets/tools-shipped.txt" with { type: "text" };
import cargo from "../../examples/.jharness/tools/cargo.json" with { type: "text" };
import go from "../../examples/.jharness/tools/go.json" with { type: "text" };
import gofmt from "../../examples/.jharness/tools/gofmt.json" with { type: "text" };
import gradle from "../../examples/.jharness/tools/gradle.json" with { type: "text" };
import maven from "../../examples/.jharness/tools/maven.json" with { type: "text" };
import npm from "../../examples/.jharness/tools/npm.json" with { type: "text" };
import pip from "../../examples/.jharness/tools/pip.json" with { type: "text" };
import pnpm from "../../examples/.jharness/tools/pnpm.json" with { type: "text" };
import pytest from "../../examples/.jharness/tools/pytest.json" with { type: "text" };
import uv from "../../examples/.jharness/tools/uv.json" with { type: "text" };
import yarn from "../../examples/.jharness/tools/yarn.json" with { type: "text" };

// The compiler takes a .json import for its parsed value; with type "text" it is the file's text.
const SHIPPED = new Map(Object.entries({ cargo, go, gofmt, gradle, maven, npm, pip, pnpm, pytest, uv, yarn } as unknown as Record<string, string>));
/** The names of the shipped tools. */
export const DEFAULTS: readonly string[] = [...SHIPPED.keys()];
const MAX_FILE_BYTES = 64 * 1024;

/** A project tool for the trust question: name, executable, operations, and the user's tool it replaces. */
export interface ProjectTool {
  readonly name: string;
  readonly executable: string | null;
  readonly operations: readonly string[];
  readonly replaces: boolean;
  readonly disabled: boolean;
  readonly error: string | null;
  readonly hash: string;
}
export const projectToolLine = ({ name, executable, operations, replaces, disabled, error }: ProjectTool): string =>
  error !== null ? `${name}: ${error}` : disabled ? `${name}: turns off your ${name} tool`
    : `${name}: runs ${executable} (${operations.join(", ")})${replaces ? ", replaces yours" : ""}`;

export interface ToolDefinitions {
  /** By name, in order. */
  readonly tools: ReadonlyMap<string, ToolDefinition>;
  /** Files that failed to load, by tool name: those tools are unavailable, with this reason. */
  readonly errors: ReadonlyMap<string, string>;
  /** The project's tools in use this session (empty when it isn't trusted or they weren't confirmed). */
  readonly project: readonly ProjectTool[];
}
/** A folder a child may write: who gives it, as a message names it, and where it is (~/… or absolute). */
export interface Writes { readonly who: string; readonly folder: string }

export const userFolder = (home: string): string => P.resolve(home, ".jharness/tools");
export const projectFolder = (workspace: string): string => P.resolve(workspace, ".jharness/tools");
const sha256 = (b: string | Uint8Array): string => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const byName = <T>(m: Iterable<readonly [string, T]>): Map<string, T> => new Map([...m].sort(([a], [b]) => a < b ? -1 : 1));

/** The text of a shipped default, such as maven. */
export function defaultText(name: string): string {
  const text = SHIPPED.get(name);
  if (text === undefined) throw new RangeError(`no shipped tool ${name} (shipped: ${DEFAULTS.join(", ")})`);
  return text;
}
let defaultTools: ToolDefinitions | null = null;
/** The shipped defaults alone, as if just copied into the user's folder; for tests and `jharness tools`. */
export const defaults = (): ToolDefinitions =>
  defaultTools ??= { tools: new Map(DEFAULTS.map(n => [n, atOnce(parsing(n, defaultText(n), "user", `~/.jharness/tools/${n}.json`, sha256(defaultText(n))))])),
    errors: new Map(), project: [] };

// ---- The user's folder ----

function makeFolder(home: string): string {
  const dir = userFolder(home);
  mkdirSync(P.parent(dir)!, { recursive: true });
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}
/** Writes a file whole, for the user only. */
function put(file: string, text: string): string {
  const made = `${file}-${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(made, text, { mode: 0o600, flag: "wx" });
    renameSync(made, file);
  } catch (e) {
    rmSync(made, { force: true });
    throw e;
  }
  return file;
}
const fileOf = (home: string, name: string): string => P.resolve(userFolder(home), name + ".json");
/**
 * Creates ~/.jharness/tools/ with the shipped defaults when it doesn't exist (D-066), and gives the files written. After that the folder is the
 * user's: nothing here rewrites or re-adds a file.
 */
export function seed(home: string): string[] {
  const dir = userFolder(home);
  if (F.isThere(dir)) return [];
  try {
    makeFolder(home);
    return DEFAULTS.map(n => put(fileOf(home, n), defaultText(n)));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return [];
    throw new Error("cannot create " + dir, { cause: e });
  }
}
/** `jharness tools reset NAME`: writes the shipped default again. */
export function reset(home: string, name: string): string {
  const text = defaultText(name), f = fileOf(home, name);
  try {
    if (!F.isDirectory(userFolder(home))) makeFolder(home);
    return put(f, text);
  } catch (e) { throw new Error("cannot write " + f, { cause: e }); }
}

// ---- Reading ----

/** The bytes of a tool file, or why it has none that count: a link could lead to a pipe or a device, so it isn't opened. */
function bytesOf(file: string): Buffer | "not a regular file" | "too large" {
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY); }
  catch (e) { if (["ELOOP", "ENXIO", "EOPNOTSUPP"].includes((e as NodeJS.ErrnoException).code ?? "")) return "not a regular file"; throw e; }
  try {
    const s = fstatSync(fd);
    return !s.isFile() ? "not a regular file" : s.size > MAX_FILE_BYTES ? "too large" : readFileSync(fd);
  } finally { closeSync(fd); }
}
function hashOf(file: string): string {
  try {
    const b = bytesOf(file);
    return typeof b === "string" ? b : sha256(b);
  } catch { return "unreadable"; }
}
/** The tools' names, from the *.json files in a folder that isn't a link. */
function toolsIn(dir: string): string[] {
  if (!F.isRealDirectory(dir)) return [];
  try { return readdirSync(dir).filter(n => n.endsWith(".json") && n.length > 5).map(n => n.slice(0, -5)).sort(); }
  catch { return []; }
}
/** What one reading of a tool file gave: the definition or the error text, and the hash of the very bytes it came from. */
interface FileRead { readonly is: ToolDefinition | string; readonly hash: string; /** Whether it is a link, which never loads. */ readonly link: boolean }
/** Each tool file in a folder, by tool name. */
async function read(dir: string, source: Source, shown: string): Promise<Map<string, FileRead>> {
  const out = new Map<string, FileRead>();
  for (const name of toolsIn(dir)) {
    const file = P.resolve(dir, name + ".json"), display = `${shown}${name}.json`;
    let hash = "unreadable";
    const link = F.isLink(file);
    try {
      const b = bytesOf(file);
      hash = typeof b === "string" ? b : sha256(b);
      if (b === "not a regular file") throw new DefinitionError(display + ": must be a regular file, not a link");
      if (b === "too large") throw new DefinitionError(display + ": is larger than 64 KB");
      // Spec 179 (D-215): owned by the user or root, and neither it nor its folder writable by others.
      if (source === "user") try { UserFiles.check([dir, file]); } catch (e) { throw new DefinitionError(`${display}: ${(e as Error).message}`); }
      out.set(name, { is: await inSlices(parsing(name, b.toString(), source, display, hash)), hash, link });
    } catch (e) { out.set(name, { is: e instanceof DefinitionError ? e.message : `${display}: cannot read: ${reason(e, file)}`, hash, link }); }
  }
  return out;
}
const loads = (home: string, workspace: string): boolean => ProjectFolder.loads(home, workspace, "tools");
const linked = (workspace: string, tool: string): boolean => F.isLink(P.resolve(projectFolder(workspace), tool + ".json"));
/** The project's tool files; none when the folder is the user's own, as at the home folder, or behind a link. */
const readProject = async (home: string, workspace: string): Promise<Map<string, FileRead>> =>
  loads(home, workspace) ? read(projectFolder(workspace), "project", ".jharness/tools/") : new Map();
const readUser = (home: string): Promise<Map<string, FileRead>> => read(userFolder(home), "user", "~/.jharness/tools/");

/** The project's tool files, read even when the project isn't trusted yet, so the trust question can list them. */
export const describeProject = async (home: string, workspace: string): Promise<ProjectTool[]> =>
  described(workspace, await readUser(home), await readProject(home, workspace));
function described(workspace: string, users: ReadonlyMap<string, FileRead>, project: ReadonlyMap<string, FileRead>): ProjectTool[] {
  // The hash is that of what is shown: the file may be another one by now.
  return Array.from(project, ([name, { is: d, hash, link }]) => {
    const u = users.get(name)?.is, replaces = typeof u === "object" && !u.disabled && !link;
    return typeof d === "string" ? { name, executable: null, operations: [], replaces, disabled: false, error: d, hash }
      : { name, executable: d.disabled ? null : d.executable, operations: [...d.operations.keys()], replaces, disabled: d.disabled, error: null, hash };
  });
}
/** Each project tool file's SHA-256, by tool name: what the user confirms (D-066). A link never loads, so it isn't one. */
export const projectHashes = (home: string, workspace: string): Promise<Map<string, string>> => inSlices((function* () {
  const out = new Map<string, string>();
  if (loads(home, workspace)) for (const n of toolsIn(projectFolder(workspace))) {
    yield;
    if (!linked(workspace, n)) out.set(n, hashOf(P.resolve(projectFolder(workspace), n + ".json")));
  }
  return out;
})());
/** The project tools that are new or changed since `confirmed`. */
export const changed = (current: ReadonlyMap<string, string>, confirmed: ReadonlyMap<string, string>): string[] =>
  [...current].filter(([n, h]) => confirmed.get(n) !== h).map(([n]) => n);

/**
 * The session's tools.
 *
 * @param confirmed the hashes of the project's tool files that the user confirmed (D-066), when the project is trusted; null leaves the project's tools out. One that is
 *   another file by now isn't used, whatever was asked before
 * @param others the folders the session's MCP and language servers may write. A user tool whose `reads` entry lies in, or holds, a folder any child may
 *   write is refused with an error, since a child there could replace a folder on the entry's path with a link between the check and bubblewrap's bind
 */
export async function load(home: string, workspace: string, confirmed: ReadonlyMap<string, string> | null,
  others: readonly Writes[] = []): Promise<ToolDefinitions> {
  const users = await readUser(home), tools = new Map<string, ToolDefinition>(), errors = new Map<string, string>();
  for (const [n, { is: d }] of users) if (typeof d === "string") errors.set(n, d); else if (!d.disabled) tools.set(n, d);
  refuseReadsInWritable(tools, errors, home, workspace, others);
  if (confirmed === null) return { tools, errors, project: [] };
  const own = await readProject(home, workspace), project = described(workspace, users, own);
  for (const [n, { is, hash, link }] of own) {
    const d = typeof is === "string" || confirmed.get(n) === hash ? is
      : `.jharness/tools/${n}.json: isn't the file that was confirmed, so it isn't used; start JHarness again to be asked`;
    if (link && (tools.has(n) || errors.has(n))) continue; // it doesn't load (D-263), so the user's own stays
    errors.delete(n);
    tools.delete(n);
    if (typeof d === "string") errors.set(n, d); else if (!d.disabled) tools.set(n, d);
  }
  return { tools: byName(tools), errors: byName(errors), project };
}

// ---- What no other child may write ----

/** The folders the MCP and language servers in these settings may write, for `load` in the session and in `jharness tools`. */
export const serverWrites = (mcp: McpSettings | null, lsp: LanguageServerSettings | null): Writes[] => [
  ...[...mcp?.values() ?? []].flatMap(m => m.command === null ? [] : m.writable.map(folder => ({ who: "the MCP server " + m.name, folder }))),
  ...[...lsp?.values() ?? []].flatMap(l => l.writable.map(folder => ({ who: "the language server " + l.name, folder }))),
];
/**
 * These tools with every one whose `reads` entry lies in, or holds, a folder in `others` (or another rule of `load`) moved to the errors; this object itself
 * when none is.
 */
export function recheck(t: ToolDefinitions, home: string, workspace: string, others: readonly Writes[]): ToolDefinitions {
  const tools = new Map(t.tools), errors = new Map(t.errors);
  refuseReadsInWritable(tools, errors, home, workspace, others);
  return tools.size === t.tools.size ? t : { tools, errors: byName(errors), project: t.project };
}
function refuseReadsInWritable(tools: Map<string, ToolDefinition>, errors: Map<string, string>, home: string, workspace: string,
  others: readonly Writes[]): void {
  const writes = [
    ...others, { who: "the workspace", folder: workspace }, { who: "the language servers' caches", folder: "~/.cache/jharness/lsp" },
      { who: "the model helper", folder: "~/.cache/jharness/models/kernels" },
    ...[...tools.values()].flatMap(d => d.writable.map(w => ({ who: "the tool " + d.name, folder: "~/" + w }))),
  ];
  for (const [n, d] of [...tools]) {
    const conflict = readsConflict(d, home, writes);
    if (conflict === null) continue;
    tools.delete(n);
    errors.set(n, conflict);
  }
}
const inHome = (home: string, p: string): string => p.startsWith("~/") ? P.resolve(home, p.slice(2)) : p;
/** The error for the first `reads` entry of `d` in or around a folder in `writes`. */
export function readsConflict(d: ToolDefinition, home: string, writes: readonly Writes[]): string | null {
  for (const r of d.reads) {
    if (!r.startsWith("~/")) continue;
    const says = `~/.jharness/tools/${d.name}.json: reads ${r} `, entry = inHome(home, r);
    if (throughLink(entry, home)) return says
      + "doesn't exist yet and passes through a link in your home, so where it will lead can't be checked; name where the link leads";
    const read = forms(entry), via: string[] = [];
    if (read === null) return says + "passes through a link that loops or can't be read, so where it leads can't be checked; name where it should lead";
    place(P.absolute(entry), via);
    for (const { who, folder } of writes) {
      const fs = forms(inHome(home, folder));
      // A writable folder whose place can't be found could be anywhere: refuse, not pass.
      if (fs === null) return `${says}can't be checked against ${folder}, which ${who} may write: a link on its path loops or can't be read. Fix that link, or remove the entry`;
      for (const f of fs) {
        // A link the path passes through on its way, inside a writable folder, could be swapped later, wherever it leads now.
        const link = via.find(x => P.startsWith(x, f)), inside = read.some(x => P.startsWith(x, f));
        if (link !== undefined)
          return `${says}passes through the link ${link} in ${folder}, which ${who} may write; a process there could point it elsewhere while this tool reads it back. Name the file where it is`;
        if (inside || read.some(x => P.startsWith(f, x)))
          return `${says}${inside ? "lies in" : "holds"} ${folder}, which ${who} may write; a process there could put a link in its place while this tool reads it back.`
            + " Remove the entry, or keep the file outside every writable folder";
      }
    }
  }
  return null;
}
/**
 * Whether `p` doesn't exist and the nearest folder above it that does is reached through a link below `home`: what it will lead to can't be checked, so
 * a writable folder could be behind it later. A link that leads nowhere, or in a circle, counts too.
 */
function throughLink(p: string, home: string): boolean {
  const h = P.absolute(home), a = P.absolute(p);
  if (!P.startsWith(a, h)) return false;
  let at = h, passed = false;
  for (const name of P.names(P.relativize(h, a))) {
    at = P.resolve(at, name);
    if (!F.isThere(at)) return passed;
    if (!F.isLink(at)) continue;
    passed = true;
    if (!F.exists(at)) return true;
  }
  return false;
}
/** A path as written and where its links lead; null when that can't be found (a link loops or can't be read), which counts as a conflict. */
export function forms(p: string): string[] | null {
  const a = P.absolute(p), real = place(a, []);
  return real === null ? null : real === a ? [a] : [a, real];
}
/**
 * Where `a` leads, following every link on it as the kernel would, even when its target doesn't exist, so that a folder that isn't there yet is compared by
 * where it will be; null on a loop or a read error. Each link passed through, by its real place, goes to `via`.
 */
function place(a: string, via: string[]): string | null {
  const rest = P.names(a);
  let at = "/";
  for (let hops = 0, n = rest.shift(); n !== undefined; n = rest.shift()) {
    if (n === ".") continue;
    if (n === "..") { at = P.parent(at) ?? at; continue; }
    const next = P.resolve(at, n);
    if (!F.isLink(next)) { at = next; continue; }
    if (++hops > 40) return null;
    const folder = realName(at);
    via.push(folder === null ? next : P.resolve(folder, n));
    let to: string;
    try { to = P.of(readlinkSync(next)); }
    catch { return null; }
    rest.unshift(...P.names(to));
    if (P.isAbsolute(to)) at = "/";
  }
  return realName(at);
}
/** Its existing part by its real name (a disk that ignores case spells it one way), then the rest; null on error. */
function realName(p: string): string | null {
  if (RealPath.reserved(p)) return null;
  let existing: string | null = p;
  while (existing !== null && !F.isThere(existing)) existing = P.parent(existing);
  if (existing === null) return p;
  try { return P.normalize(P.resolve(RealPath.of(existing), P.relativize(existing, p))); }
  catch { return null; }
}

// ---- Updates of the shipped ones ----

/**
 * The shipped tools this version has that the user lacks, those whose file differs (spec 060), those whose file was an unedited earlier shipped one and was
 * replaced (spec 149), and per tool the shipped operations its file lacked.
 */
export interface Updates {
  readonly missing: readonly string[];
  readonly differ: readonly string[];
  readonly updated: readonly string[];
  readonly newOps: ReadonlyMap<string, readonly string[]>;
}
/** The lines to show the user: what changed and the command that takes the shipped file. */
export function updateLines({ missing, differ, updated, newOps }: Updates): string[] {
  const ops = (n: string): string => newOps.get(n)?.join(", ") ?? "", one = missing.length === 1;
  return [
    ...updated.map(n => `Updated ~/.jharness/tools/${n}.json to the one this JHarness ships${ops(n) && ` (new: ${ops(n)})`}; you hadn't changed it`),
    ...missing.length === 0 ? [] : [`This JHarness ships ${one ? "a tool" : "tools"} you don't have in ~/.jharness/tools/: ${missing.join(", ")}. Add ${one ? "it" : "one"} with: jharness tools reset ${one ? missing[0] : "NAME"}`],
    ...differ.map(n => {
      const count = newOps.get(n)?.length ?? 0, your = `Your ~/.jharness/tools/${n}.json has your changes, so it was kept; it `;
      // Such a file is often the user's own `reads` line; reset would drop it.
      return count === 0 ? `${your}has every shipped operation, so there is nothing to update (jharness tools reset ${n} writes the shipped file instead, without your changes)`
        : `${your}lacks the shipped operation${count === 1 ? "" : "s"} ${ops(n)}: jharness tools update ${n} adds ${count === 1 ? "it" : "them"} (jharness tools reset ${n} writes the shipped file instead)`;
    }),
  ];
}

/** Spec 149: whether a file with this hash is one a JHarness shipped for the tool, never edited. */
export const unedited = (name: string, hash: string): boolean =>
  hash === sha256(defaultText(name)) || shippedHashes.split("\n").some(l => !l.startsWith("#") && l.trim() === `${name} ${hash}`);

const isOn = (v: unknown): boolean => v === true || v === "true" || typeof v === "number" && v !== 0;
/** The shipped tool's operations that the JSON text lacks, in shipped order; empty when the text isn't a definition. */
function lackingOps(name: string, text: string): string[] {
  let user: unknown;
  try { user = parse(text); }
  catch { return []; }
  if (!isObject(user) || isOn(user["disabled"])) return [];
  const has = user["operations"];
  return Object.keys(parseObject(defaultText(name))["operations"] as Fields).filter(op => !isObject(has) || !Object.hasOwn(has, op));
}
const plainFile = (f: string): boolean => F.isFile(f) && !F.isLink(f);
/** The operations a user's file lacks; none when it can't be read. */
function lackingIn(name: string, file: string): string[] {
  try { return lackingOps(name, readFileSync(file, "utf8")); }
  catch { return []; }
}

/**
 * Spec 060, 149: at the start, each shipped tool whose file in ~/.jharness/tools/ is an earlier shipped file, never edited, is replaced with this
 * version's (D-184); the shipped tools that are missing or differ are reported once per shipped version. What was reported is kept in
 * ~/.jharness/tools-notified.json, as the shipped file's SHA-256 per tool; a folder that doesn't exist yet reports nothing (the first start writes it). A
 * file the user edited is never rewritten here.
 *
 * @param shipped tells whether a tool's file with this hash is one that was shipped; tests know more of them
 */
export function updates(home: string, shipped = unedited): Updates {
  const missing: string[] = [], differ: string[] = [], updated: string[] = [], newOps = new Map<string, string[]>();
  if (!F.isRealDirectory(userFolder(home))) return { missing, differ, updated, newOps };
  const state = P.resolve(home, ".jharness/tools-notified.json");
  let seen: Fields = {}, noted = false;
  try { if (F.isFile(state)) seen = parseObject(readFileSync(state, "utf8")); }
  catch { /* reported again */ }
  for (const n of DEFAULTS) {
    const now = sha256(defaultText(n)), f = fileOf(home, n), has = plainFile(f), hash = has ? hashOf(f) : null;
    const lacks = has && hash !== now ? lackingIn(n, f) : [];
    if (hash !== null && hash !== now && shipped(n, hash)) try {
      put(f, defaultText(n));
      updated.push(n);
      if (lacks.length > 0) newOps.set(n, lacks);
      continue;
    } catch { /* left as it is; reported below like an edited file */ }
    if (hash === now || seen[n] === now) continue;
    (has ? differ : missing).push(n);
    if (lacks.length > 0) newOps.set(n, lacks);
    seen[n] = now;
    noted = true;
  }
  if (noted) try { put(state, write(seen)); } catch { /* reported again next time */ }
  return { missing, differ, updated, newOps };
}

/** What `jharness tools update NAME` did: the file, the operations it added, or why it changed nothing. */
export interface Update { readonly file: string; readonly added: readonly string[]; readonly replaced: boolean; readonly error: string | null }
/**
 * Spec 149: a missing or unedited file gets the shipped one; an edited file keeps every key and gains the shipped operations it lacks, with the fields they
 * use that it doesn't have (a field it has stays the user's, unless its type differs, which refuses). The result must load before it is written.
 */
export function update(home: string, name: string): Update {
  const text = defaultText(name), file = fileOf(home, name), has = plainFile(file), hash = has ? hashOf(file) : null,
    writes = `jharness tools reset ${name} writes the shipped`;
  const did = (added: readonly string[], replaced: boolean, error: string | null = null): Update => ({ file, added, replaced, error });
  if (hash === sha256(text)) return did([], false);
  if (hash === null || unedited(name, hash)) {
    const lacks = has ? lackingIn(name, file) : [];
    reset(home, name);
    return did(lacks, true);
  }
  let theirs: string, user: Exact;
  try { theirs = readFileSync(file, "utf8"); }
  catch (e) { return did([], false, "cannot read it: " + reason(e, file)); }
  try { user = parseExact(theirs); }
  catch { user = null; }
  if (!(user instanceof Map)) return did([], false, "it is not a JSON object; fix it or run jharness tools reset " + name);
  if (isOn(parseObject(theirs)["disabled"])) return did([], false, `it turns the tool off ("disabled": true); ${writes} one`);
  const ops = user.get("operations"), fields = user.get("fields") ?? new Map<string, Exact>(), ship = parseExact(text) as Map<string, Exact>,
    added: string[] = [];
  if (!(ops instanceof Map) || !(fields instanceof Map) || user.has("fields") && user.get("fields") === null) return did([], false,
    "its operations or fields are not objects; fix it or run jharness tools reset " + name);
  user.set("fields", fields);
  const shippedFields = ship.get("fields") as Map<string, Map<string, Exact>>;
  for (const [op, v] of ship.get("operations") as Map<string, Map<string, Exact>>) {
    if (ops.has(op)) continue;
    for (const f of (v.get("args") as string[]).flatMap(placeholders)) {
      const mine = fields.get(f), shipped = shippedFields.get(f)!;
      if (mine === undefined) fields.set(f, shipped);
      else if (!(mine instanceof Map) || mine.get("type") !== shipped.get("type"))
        return did([], false, `your field "${f}" has another type than the shipped one, which ${op} uses; ${writes} file`);
    }
    ops.set(op, v);
    added.push(op);
  }
  if (added.length === 0) return did([], false);
  const out = pretty(user) + "\n";
  try { atOnce(parsing(name, out, "user", `~/.jharness/tools/${name}.json`, sha256(out))); }
  catch (e) { if (e instanceof DefinitionError) return did([], false, `with the shipped operations it would not load: ${e.message}; ${writes} file`); throw e; }
  try { put(file, out); }
  catch (e) { throw new Error("cannot write " + file, { cause: e }); }
  return did(added, false);
}
/** JSON as Jackson lays it out for people: a line for each field, and lists on one. */
function pretty(v: Exact, indent = ""): string {
  if (Array.isArray(v)) return v.length === 0 ? "[ ]" : `[ ${v.map(x => pretty(x, indent)).join(", ")} ]`;
  if (!(v instanceof Map)) return write(v);
  const more = indent + "  ";
  return v.size === 0 ? "{ }" : `{\n${Array.from(v, ([k, x]) => `${more}${write(k)} : ${pretty(x, more)}`).join(",\n")}\n${indent}}`;
}

/** Whether the user's file for a shipped tool differs from the shipped default. */
export const differsFromDefault = (home: string, name: string): boolean => SHIPPED.has(name) && F.isFile(fileOf(home, name))
  && hashOf(fileOf(home, name)) !== sha256(defaultText(name));
