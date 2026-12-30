// The api's methods for files (specs 056, 061, 079). The file policy checks each path; the file is then opened, written or removed through its folders, one by
// one from the workspace's root and none followed if it is a link, so what is used is at the very path that was checked (plainfiles.ts).
import { accessSync, constants } from "node:fs";
import { readdir } from "node:fs/promises";
import * as F from "../../events/files.ts";
import { utf8, type Fields } from "../../events/json.ts";
import * as P from "../../events/paths.ts";
import { code, FileError, lookAt, type Attributes, type OpenFile } from "../../events/safefs.ts";
import { CHUNK, chunkEnd, inSlices, pacer } from "../../events/slices.ts";
import { decoded } from "../../lsp/workspaceedits.ts";
import { isTest } from "../../net/rulechecks.ts";
import { DEFAULT_MAX, MAX } from "../../process/search.ts";
import type { Target } from "../../security/filepolicy.ts";
import * as Spelling from "../../security/spelling.ts";
import { Interrupted } from "../../events/cancel.ts";
import { MAX_BYTES, wrote, type Wrote } from "../checkpoints.ts";
import { locked } from "../filelocks.ts";
import * as Diffs from "../diffs.ts";
import * as Plain from "../plainfiles.ts";
import * as Reads from "../reads.ts";
import { ApiError, json, message, optText, quietly, type Answer, type Call } from "./call.ts";

export const MAX_WRITE_BYTES = 10 << 20;
/** The most files that one deleteFolder may remove (spec 056), so that undo stays complete and the question readable. */
export const MAX_DELETE_FILES = 1000;
/** And folders, which are gone through before the question and after it. */
export const MAX_DELETE_FOLDERS = 10_000;

/** What has the name, a link not followed, or null. */
function there(p: string): Attributes | null {
  try { return lookAt(p); }
  catch { return null; }
}
/** The workspace or the mount that holds the path; undefined when it was unmounted meanwhile. */
const rootOf = (c: Call, path: string): string | undefined =>
  [c.root, ...c.s.files.mounts].filter(r => P.startsWith(path, r)).sort((a, b) => b.length - a.length)[0];
/**
 * Spec 253: why nothing was done, when that is a folder on the way that can't be read: its files then look as if they were gone or swapped. Asked only once a call
 * has failed, so it decides nothing. The path was allowed, so no folder on it is hidden; the file itself may be, and isn't named then.
 * @param right what the call needed of the folders: opening a file here takes listing them too, and knowing whether it is there doesn't
 */
function shut(c: Call, path: string, rel: string, what: string, { hidden = false, right = constants.R_OK | constants.X_OK } = {}): ApiError | null {
  const root = rootOf(c, path);
  if (root === undefined || path === root) return null;
  let at = root;
  for (const name of ["", ...P.names(P.relativize(root, path)).slice(0, -1)]) {
    if (name !== "") at = P.resolve(at, name);
    try { accessSync(F.onDisk(at), right); }
    catch (e) {
      if (code(e) !== "EACCES") return null;
      if (hidden) return new ApiError(`a file on the deny list wasn't ${what}, as its folder can't be read`);
      return new ApiError(`${rel} wasn't ${what}, as the folder ${root === c.root && at !== root ? P.relativize(root, at) : at} can't be read`);
    }
  }
  return null;
}
/** The plain file there; refused when it is gone or anything else. */
function plainFile(c: Call, p: string, rel: string, what: string): Attributes {
  const a = there(p);
  if (!a?.isFile) throw missing(c, p, rel, what);
  return a;
}
/** Nothing has the name, or a folder on the way keeps that from being known. */
const missing = (c: Call, path: string, rel: string, what: string): ApiError =>
  shut(c, path, rel, what, { right: constants.X_OK }) ?? new ApiError("no such file: " + rel);
/** @param not what wasn't done to `rel` when a folder can't be read */
const refused = (c: Call, path: string, rel: string, e: unknown, what: string, not = what): unknown =>
  (e instanceof ApiError || e instanceof Plain.NotPlain && e.wrote ? null : shut(c, path, rel, not)) ?? (!(e instanceof Plain.NotPlain) ? e : new ApiError(e.wrote ? `${rel} was changed by someone else while it was written (${e.message})`
    : `${rel} changed after it was checked (${e.message}); nothing was ${what}`));

/** The file that a checked path names, open. A folder swapped since the check for a link, to JHarness's folder or out of the workspace, is refused. */
function open(c: Call, { path, mounted }: Pick<Target, "path" | "mounted">, rel: string): OpenFile {
  const root = mounted ? rootOf(c, path) : c.root;
  if (root === undefined) throw new ApiError(rel + " is in no mount now");
  try { return Plain.openForReading(root, path); }
  catch (e) { throw refused(c, path, rel, e, "read"); }
}
/** A workspace file's bytes; null when it is larger than `max`. */
function bytesOf(c: Call, path: string, max: number): Buffer | null {
  using f = open(c, { path, mounted: false }, c.s.files.workspace.relative(path));
  const { size } = f;
  return size > max ? null : Reads.all(f, size);
}
/** The file's text now, for a diff; null when it is missing, too large or not UTF-8. */
async function currentText(c: Call, path: string): Promise<string | null> {
  let b: Buffer | null;
  try { b = F.isFile(path) ? bytesOf(c, path, Reads.MAX) : null; }
  catch { return null; }
  return b === null ? null : inSlices(decoded(b), c.signal);
}

/** The file isn't what the change was made from any more. */
export class Changed extends ApiError {}
/** Throws when the file doesn't hold these bytes any more, null for one that must not be there. Asked right before it is written, with nothing in between. */
export function holds(c: Call, path: string, rel: string, bytes: Uint8Array | null): void {
  if (bytes === null) {
    if (F.isThere(path)) throw new Changed(rel + " already exists");
    return;
  }
  using f = Plain.openForReading(c.root, path);
  if (f.size !== bytes.length || !Reads.all(f, bytes.length).equals(bytes)) throw new Changed(rel + " changed meanwhile; nothing was written");
}
interface Step {
  readonly path: string;
  readonly rel: string;
  /** What the change was made from: the user, or another program, may have written while this call waited. */
  readonly from?: Uint8Array;
  /** Never named: the policy hides it. */
  readonly hidden?: boolean;
}
/**
 * One change of a file, which the caller has locked (filelocks.ts): saves it for /undo, makes sure once more that it may be changed, changes it without a wait
 * in between, and records what it wrote (D-044). `now` makes the change and gives the bytes it wrote, null for a removal.
 */
async function step(c: Call, { path, rel, from, hidden = false }: Step, what: string, now: () => Uint8Array | null): Promise<void> {
  const { checkpoints } = c.s;
  let saved: boolean | undefined;
  try { saved = await checkpoints?.beforeChange(c.turn, path, rel, hidden); }
  catch (e) { throw shut(c, path, rel, what, { hidden }) ?? e; }
  let replaced = false, left: Wrote;
  try {
    c.live();
    try {
      if (from !== undefined) holds(c, path, rel, from);
      left = wrote(path, now());
    } catch (e) {
      replaced = e instanceof Plain.NotPlain && e.wrote;
      throw hidden && e instanceof Plain.NotPlain ? shut(c, path, rel, what, { hidden })
        ?? new ApiError("a file on the deny list changed after it was checked; it was not deleted") : refused(c, path, rel, e, what);
    }
  } catch (e) {
    // Nothing was changed, so /undo has nothing to take back: with a copy left there, one that is forced would put it over what the user writes later. Where
    // the system failed, the copy stays, as in the original: it tells a later edit that someone else changed the file. And where the write did happen before
    // someone's swap was seen, the copy is the only one there is of the old text.
    if (saved && !replaced && (e instanceof ApiError || e instanceof Interrupted)) await quietly(checkpoints!.forget(c.turn, path));
    throw e;
  }
  await checkpoints?.afterChange(c.turn, path, left);
}
/** Writes the file and says so. */
async function change(c: Call, to: Step, diff: string, bytes: Uint8Array): Promise<void> {
  await step(c, to, "written", () => { Plain.save(c.root, to.path, bytes); return bytes; });
  c.publish("file.changed", { path: to.rel, diff });
}
/**
 * Moves the file, which the caller has locked under both names: writes it under its new name, never over a file that someone else put there since it was
 * checked, then removes the old one, also when the run is over by then. A move whose old file can't be removed is taken back, so that the text stays in one
 * place that undo knows of; the event for the new name comes only once the new file is there to stay (spec 231).
 */
async function move(c: Call, from: Step, to: Step, diff: string, { data, permissions }: Plain.Kept): Promise<void> {
  const { s: { checkpoints }, turn, root } = c, moves = [[from.path, to.path]] as const;
  // Whether the turn had changed the old file before this move, so its record isn't this move's to drop.
  const known = await checkpoints?.changed(turn, from.path) ?? false;
  let first: boolean;
  try { first = await checkpoints?.beforeChange(turn, to.path, to.rel) ?? false; }
  catch (e) { throw shut(c, to.path, to.rel, "written") ?? e; }
  let made: Wrote;
  try {
    c.live();
    try {
      Plain.write(root, to.path, data, true, { permissions });
      made = wrote(to.path, data);
    } catch (e) { throw refused(c, to.path, to.rel, e, "moved", "written"); }
  } catch (e) {
    if (first) await quietly(checkpoints!.forget(turn, to.path));
    throw e;
  }
  const arrived = (more: Fields = {}): void => c.publish("file.changed", { path: to.rel, diff, ...more });
  let saved = false, removed = false;
  try {
    await checkpoints?.afterChange(turn, to.path, made);
    saved = await checkpoints?.beforeChange(turn, from.path, from.rel) ?? false;
    try {
      // Not with a text that someone wrote there since.
      holds(c, from.path, from.rel, data);
      Plain.remove(root, from.path, true);
    } catch (e) { throw refused(c, from.path, from.rel, e, "deleted"); }
    removed = true;
    await checkpoints?.moved(turn, moves);
    await checkpoints?.afterChange(turn, from.path, wrote(from.path, null));
  } catch (e) {
    // Only the record of it failed.
    if (removed) { arrived(); throw e; }
    const old = bytesNow(c, from.path)?.equals(data) ?? false;
    if (old && takenBack(c, to.path, data)) {
      await quietly(first ? checkpoints?.forget(turn, to.path) : checkpoints?.afterChange(turn, to.path, wrote(to.path, null)));
      if (!known) await quietly(checkpoints?.forgetUnchanged(turn, from.path));
      throw new ApiError(`IOException: ${from.rel} wasn't moved: the old file couldn't be removed (${message(e)})`);
    }
    arrived();
    const there = F.isThere(from.path);
    if (old) await quietly(checkpoints?.copied(turn, moves));
    else {
      // Someone else changed or removed the old file. A forced undo would put its copy over what is there now; and one that was gone before its copy was made has
      // nothing to come back to.
      if (saved && (there || !checkpoints!.copyOf(turn, from.path))) await quietly(checkpoints!.forget(turn, from.path));
      await quietly(checkpoints?.stranded(turn, from, to.path, data));
    }
    if (e instanceof Changed) throw new ApiError(`${from.rel} changed while it was moved: it stays with its new text, and ${to.rel} has the text from before`);
    if (!there) throw e;
    throw new ApiError(`IOException: the move stopped half way (${message(e)}): both ${from.rel} and ${to.rel} are there now`);
  }
  arrived({ movedFrom: from.rel });
}
/** The plain file's bytes; null when there is none, or it can't be read. */
function bytesNow(c: Call, path: string): Buffer | null {
  try { return Plain.read(c.root, path); }
  catch { return null; }
}
/** Removes the new file of a failed move, but only while it holds just the text that was moved. */
function takenBack(c: Call, path: string, data: Buffer): boolean {
  try {
    if (!bytesNow(c, path)?.equals(data)) return false;
    Plain.remove(c.root, path, false);
    return true;
  } catch { return false; }
}
/** Deletes the file (spec 056). A deny-listed one in a build folder isn't hidden (spec 217, D-251). */
const remove = (c: Call, file: Step): Promise<void> =>
  step(c, { ...file, hidden: c.s.files.hidden(file.rel) }, "deleted", () => { Plain.remove(c.root, file.path, true); return null; });

// ---- Reading ----

export async function readFile(c: Call, path: string | null, options: string | null): Promise<Answer> {
  const t = c.touch(c.s.files.read(path ?? "")), rel = t.display, o = await c.args(options);
  Reads.checkTextOptions(o);
  return c.run("read", `read ${rel}${Reads.describe(o)}`, { path: rel }, async () => {
    using f = opened(c, t);
    // Spec 061: a part of the file, by lines or bytes.
    if (Object.keys(o).length > 0) return await Reads.text(f, rel, o, c.signal);
    const { size } = f;
    if (size > Reads.MAX)
      throw new ApiError(`${rel} is ${size} bytes; readFile reads up to ${Reads.MAX} at a time: read it in parts with {fromLine, lines} or {offset, length}`
        + ", or use api.readBytes for binary files");
    const text = await inSlices(decoded(Reads.all(f, size)), c.signal);
    if (text === null) throw new ApiError(rel + " is not UTF-8 text; api.readBytes reads it as base64 or hex, or in another charset");
    return text;
  });
}
export async function readBytes(c: Call, path: string | null, options: string | null): Promise<Answer> {
  const t = c.touch(c.s.files.read(path ?? "")), rel = t.display, o = await c.args(options);
  Reads.checkByteOptions(o);
  return c.run("read", `read bytes of ${rel}${Reads.describe(o)}`, { path: rel }, async () => {
    using f = opened(c, t);
    return json(await Reads.bytes(f, rel, o, c.signal));
  });
}
function opened(c: Call, t: Target): OpenFile {
  if (!F.isFile(t.path)) throw F.isDirectory(t.path) ? new ApiError(t.display + " is a folder") : missing(c, t.path, t.display, "read");
  return open(c, t, t.display);
}

/** Whether a path exists, and its type, size and time (spec 079). */
export async function stat(c: Call, path: string | null): Promise<Answer> {
  const t = c.s.files.read(path ?? ""), rel = t.display;
  c.touch(t, F.isDirectory(t.path));
  return c.run("read", "stat " + rel, { path: rel }, () => {
    const s = F.linkInfo(t.path);
    if (s === null) {
      const why = shut(c, t.path, rel, "looked at", { right: constants.X_OK });
      if (why !== null) throw why;
      return json({ path: rel, exists: false, type: null });
    }
    const type = s.isDirectory() ? "folder" : s.isFile() ? "file" : s.isSymbolicLink() ? "link" : "other";
    return json({ path: rel, exists: true, type, ...type === "file" && { bytes: Number(s.size) }, modified: instant(s.mtimeNs) });
  });
}
/** A time in nanoseconds as Java's Instant shows it: with no fraction, or 3, 6 or 9 digits of it. */
export function instant(ns: bigint): string {
  const fraction = ((ns % 1_000_000_000n) + 1_000_000_000n) % 1_000_000_000n,
    seconds = new Date(Number((ns - fraction) / 1_000_000n)).toISOString().slice(0, 19);
  return `${seconds}${fraction === 0n ? "" : "." + String(fraction).padStart(9, "0").replace(/(000)+$/, "")}Z`;
}

/** Without what the deny list hides: a second line of defence behind the search's own exclusions. */
async function seen<T>(c: Call, all: readonly T[], path: (x: T) => string): Promise<T[]> {
  const turn = pacer(), out: T[] = [];
  for (const x of all) {
    await turn();
    if (!c.s.files.hidden(path(x))) out.push(x);
  }
  return out;
}
function max(a: Fields): number {
  const n = a["max"];
  if (n === undefined) return DEFAULT_MAX;
  if (typeof n !== "number" || Math.trunc(n) < 1 || Math.trunc(n) > MAX) throw new ApiError(`"max" must be 1 to ${MAX}`);
  return Math.trunc(n);
}
const folderOf = (a: Fields): string => (a["path"] === undefined ? "." : optText(a, "path")) ?? "";

export async function listFiles(c: Call, query: string | null): Promise<Answer> {
  const a = await c.args(query), path = folderOf(a), t = c.s.files.read(path), givenInBuildFolder = c.s.files.givenInBuildFolder(path), rel = t.display;
  c.touch(t, true);
  const glob = optText(a, "glob"), most = max(a);
  return c.run("read", `list ${rel}${glob === null ? "" : " " + glob}`, a, async () => {
    if (!F.isDirectory(t.path)) throw new ApiError(rel + " is not a folder");
    const r = await c.s.search.listFiles(t.path, { glob, max: most, givenInBuildFolder });
    return json({ files: await seen(c, r.files, f => f), truncated: r.truncated });
  });
}
export async function grep(c: Call, query: string | null): Promise<Answer> {
  const a = await c.args(query), pattern = optText(a, "pattern");
  if (pattern === null || pattern === "") throw new ApiError('grep needs a "pattern"');
  const path = folderOf(a), t = c.s.files.read(path), givenInBuildFolder = c.s.files.givenInBuildFolder(path);
  c.touch(t, F.isDirectory(t.path));
  const glob = optText(a, "glob"), most = max(a), ignoreCase = a["ignoreCase"] ?? false;
  if (typeof ignoreCase !== "boolean" || a["ignoreCase"] === null) throw new ApiError('"ignoreCase" must be true or false');
  return c.run("read", `grep ${pattern} in ${t.display}`, a, async () => {
    const r = await c.s.search.grep(pattern, t.path, { glob, max: most, ignoreCase, givenInBuildFolder });
    return json({ matches: await seen(c, r.matches, m => m.path), truncated: r.truncated });
  });
}

const MAX_CONTEXT = 200, RUN = 1000;
/** All names in order. A folder may have any number, so they are sorted in runs, and merged only as far as someone asks. */
async function* inOrder(names: readonly string[]): AsyncGenerator<string> {
  const runs: string[][] = [], turn = pacer();
  for (let i = 0; i < names.length; i += RUN) {
    await turn();
    // Backwards, as the next one is taken off the end.
    runs.push(names.slice(i, i + RUN).sort().reverse());
  }
  for (;;) {
    await turn();
    let least: string[] | null = null;
    for (const r of runs) if (r.length > 0 && (least === null || r.at(-1)! < least.at(-1)!)) least = r;
    if (least === null) return;
    yield least.pop()!;
  }
}
/** The first names in the workspace that aren't hidden, a folder's with a "/". */
async function first(c: Call, most: number): Promise<string[]> {
  const out: string[] = [];
  for await (const n of inOrder(await readdir(c.root))) {
    // The "/" moves a name back, past "a-b" for "a", and never forward.
    if (out.length >= most && n > out[most - 1]!) break;
    if (c.s.files.hidden(n)) continue;
    out.push(F.isDirectory(P.resolve(c.root, n)) ? n + "/" : n);
    out.sort();
  }
  return out.slice(0, most);
}
/** The names that Java gives systems and processors. */
const OS: Record<string, string> = { linux: "Linux", darwin: "Mac OS X" }, ARCH: Record<string, string> = { x64: "amd64", arm64: "aarch64" };
export const readContext = (c: Call): Promise<Answer> => c.run("read", "read workspace context", {}, async () => {
  const { s: { files, git }, root } = c, now = new Date(), two = (n: number): string => String(n).padStart(2, "0");
  let state: Fields | null = null;
  if (git && F.isDirectory(P.resolve(root, ".git"))) {
    const r = await git.run({ op: "status" }, p => files.hidden(p));
    if (r.exitCode === 0) {
      const [first = "", ...changes] = r.output.split("\n"), line = first.startsWith("## ") ? first.slice(3).replace(/^No commits yet on /, "") : "";
      state = { branch: line.includes("...") ? line.slice(0, line.indexOf("...")) : line.replace(/ .*/, ""), dirty: changes.some(l => !P.isBlank(l)) };
    }
  }
  return json({
    workspace: root, os: OS[process.platform] ?? process.platform, arch: ARCH[process.arch] ?? process.arch,
    date: `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`, git: state, mounts: files.mounts, files: await first(c, MAX_CONTEXT),
  });
});

// ---- Changing ----

/** `utf8`, in slices where there are halves of surrogate pairs to replace: agent code can send millions. */
const encoded = async (text: string, signal: AbortSignal): Promise<Buffer> => text.isWellFormed() ? utf8(text)
  : Buffer.concat(await inSlices(function* () {
    const parts: Buffer[] = [];
    for (let at = 0, end; at < text.length; at = end) {
      yield;
      parts.push(utf8(text.slice(at, end = chunkEnd(text, at))));
    }
    return parts;
  }(), signal));
export async function writeFile(c: Call, path: string | null, content: string | null): Promise<Answer> {
  const t = c.touch(c.s.files.write(path ?? "")), rel = t.display;
  if (content === null) throw new ApiError("content is missing");
  // Counted before anything is made of it, but for half a surrogate pair, which counts as the question mark that it becomes.
  const halves = content.isWellFormed() ? null : await encoded(content, c.signal), size = halves?.length ?? Buffer.byteLength(content);
  if (size > MAX_WRITE_BYTES) throw new ApiError(`content is ${size} bytes; the limit is ${MAX_WRITE_BYTES}`);
  const bytes = halves ?? utf8(content), diff = await Diffs.unified(rel, F.exists(t.path) ? await currentText(c, t.path) : null, content, c.signal);
  return c.run("write", `write ${rel} (${bytes.length} bytes)`, { path: rel, bytes: bytes.length, diff }, async () => {
    if (F.isDirectory(t.path)) throw new ApiError(rel + " is a folder");
    await locked([t.path], c.signal, () => change(c, { path: t.path, rel }, diff, bytes));
    return json({ path: rel, bytes: bytes.length });
  });
}

export async function editFile(c: Call, path: string | null, oldText: string | null, newText: string | null): Promise<Answer> {
  const t = c.touch(c.s.files.write(path ?? "")), rel = t.display;
  if (oldText === null || oldText === "" || newText === null) throw new ApiError("editFile needs a non-empty oldText and a newText");
  const replaced = (text: string, at: number): string => text.slice(0, at) + newText + text.slice(at + oldText.length);
  const before = await currentText(c, t.path), at = before === null ? -1 : (await inSlices(find(before, oldText), c.signal)).first;
  const diff = at < 0 ? "" : await Diffs.unified(rel, before, replaced(before!, at), c.signal);
  return c.run("write", "edit " + rel, { path: rel, diff }, () => locked([t.path], c.signal, async () => {
    if (!F.isFile(t.path)) throw missing(c, t.path, rel, "written");
    // Read again, as it may have changed while the question waited; the edit is the one that was shown.
    const old = bytesOf(c, t.path, MAX_WRITE_BYTES);
    if (old === null) throw new ApiError(rel + " is too large to edit");
    const text = await inSlices(decoded(old), c.signal);
    if (text === null) throw new ApiError(rel + " is not UTF-8 text");
    const { first, count } = await inSlices(find(text, oldText), c.signal);
    if (count === 0) throw new ApiError("oldText was not found in " + rel);
    if (count > 1) throw new ApiError(`oldText occurs ${count} times in ${rel}; include more context so it occurs once`);
    const after = replaced(text, first);
    await change(c, { path: t.path, rel, from: old }, await Diffs.unified(rel, text, after, c.signal), await encoded(after, c.signal));
    return json({ path: rel, replacements: 1 });
  }));
}
/**
 * Where `part` first occurs, or -1, and how often, overlapping ones too. Not with indexOf alone: agent code chooses both texts, and for some pairs of millions
 * of characters that compares each with each, in one go. This takes time in the sum of their lengths (Knuth, Morris and Pratt).
 */
export function* find(text: string, part: string): Generator<void, { first: number; count: number }> {
  let first = -1, count = 0;
  if (text.length * part.length < 1 << 20) {
    first = text.indexOf(part);
    for (let i = first; i >= 0; i = text.indexOf(part, i + 1)) count++;
    return { first, count };
  }
  /** For each start of the part: how much of it is also its own end. */
  const back = new Int32Array(part.length + 1);
  for (let i = 1, k = 0; i < part.length; back[++i] = k) {
    if (i % CHUNK === 0) yield;
    while (k > 0 && part.charCodeAt(i) !== part.charCodeAt(k)) k = back[k]!;
    if (part.charCodeAt(i) === part.charCodeAt(k)) k++;
  }
  for (let i = 0, k = 0; i < text.length; i++) {
    if (i % CHUNK === 0) yield;
    while (k > 0 && (k === part.length || text.charCodeAt(i) !== part.charCodeAt(k))) k = back[k]!;
    if (text.charCodeAt(i) === part.charCodeAt(k)) k++;
    if (k === part.length && ++count === 1) first = i + 1 - k;
  }
  return { first, count };
}

/**
 * Why a move of a file to itself is refused. Only when both are one entry of its folder, in another letter case on a disk that ignores it, does the way round
 * help; a link to the file is a name of its own.
 * @param to the new name as given
 * @param file the file's real path, with its name as the disk has it
 */
export function sameFile(to: string, file: string): string {
  const [given, name] = [to, file].map(p => p.slice(p.lastIndexOf("/") + 1).normalize("NFC")) as [string, string];
  const respelled = given !== name && Spelling.same(given, name) && !(there(to)?.isLink ?? false);
  return "from and to are the same file"
    + (respelled ? "; to change only the letter case of a name, move the file to another name first, then to the new one" : "");
}
/** Moves or renames one file (spec 079), decided like a write of both paths. The target must not exist; /undo brings both back. */
export async function moveFile(c: Call, from: string | null, to: string | null): Promise<Answer> {
  if (from === null || to === null) throw new ApiError("moveFile needs from and to");
  const a = c.s.files.delete(from), b = c.s.files.write(to), source = a.display, target = b.display;
  c.touch(a);
  c.touch(b);
  if (F.isRealDirectory(a.path)) throw new ApiError(source + " is a folder; moveFile moves one file");
  const { size } = plainFile(c, a.path, source, "moved");
  if (a.path === b.path) throw new ApiError(sameFile(P.normalize(P.resolve(c.root, to)), a.path));
  if (F.isThere(b.path)) throw new ApiError(target + " already exists; delete it first or pick another name");
  if (size > MAX_BYTES) throw new ApiError(`${source} is ${size} bytes; moveFile moves up to ${MAX_BYTES}, so that undo can bring it back`);
  const text = await currentText(c, a.path), diff = text === null ? "" : await Diffs.unified(target, null, text, c.signal);
  return c.run("write", `move ${source} to ${target} (${size} bytes)`, { path: target, from: source, bytes: size }, () => locked([a.path, b.path], c.signal,
    async () => {
    const now = plainFile(c, a.path, source, "moved");
    if (F.isThere(b.path)) throw new ApiError(target + " already exists");
    if (now.size > MAX_BYTES) throw new ApiError(`${source} grew past ${MAX_BYTES} bytes`);
    let moved: Plain.Kept | null;
    try { moved = Plain.keep(c.root, a.path); }
    catch (e) { throw refused(c, a.path, source, e, "moved"); }
    if (moved === null) throw new ApiError("no such file: " + source);
    await move(c, { path: a.path, rel: source }, { path: b.path, rel: target }, diff, moved);
    c.publish("file.changed", { path: source, diff: "", deleted: true, movedTo: target });
    return json({ from: source, to: target, bytes: size });
  }));
}

export async function deleteFile(c: Call, path: string | null): Promise<Answer> {
  const t = c.touch(c.s.files.delete(path ?? "")), rel = t.display;
  if (F.isRealDirectory(t.path)) throw new ApiError(rel + " is a folder; use api.deleteFolder");
  const { size } = plainFile(c, t.path, rel, "deleted");
  if (size > MAX_BYTES) throw new ApiError(`${rel} is ${size} bytes; deleteFile deletes up to ${MAX_BYTES}, so that undo can bring it back`);
  const before = await currentText(c, t.path), diff = before === null ? "" : await Diffs.unified(rel, before, null, c.signal);
  return c.run("write", `delete ${rel} (${size} bytes)`, { path: rel, bytes: size, diff, deleted: true }, async () => {
    await locked([t.path], c.signal, async () => {
      plainFile(c, t.path, rel, "deleted");
      await remove(c, { path: t.path, rel });
    });
    c.publish("file.changed", { path: rel, diff, deleted: true });
    return json({ path: rel, bytes: size });
  });
}

interface Held { readonly files: string[]; readonly folders: string[]; bytes: number }
/** Everything in a folder to delete, folders before what is in them. Refuses the folder for anything in it that may not go or couldn't be brought back. */
function* held(c: Call, folder: string, rel: string): Generator<void, Held> {
  const { files, files: { workspace } } = c.s, out: Held = { files: [], folders: [], bytes: 0 };
  /** What a message calls it: a file that the policy hides isn't named, but for git's and JHarness's own folders, whose names say nothing. */
  const shown = (r: string): string =>
    files.hidden(r) && ![".git", ".jharness"].includes(r.slice(r.lastIndexOf("/") + 1)) ? "something hidden from the agent" : r;
  /** What is still to be looked at, the next one last. */
  const todo: [path: string, a: Attributes | null][] = [[folder, lookAt(folder)]];
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    yield;
    const [p, a] = next, r = workspace.relative(p);
    /** What the system says of a file in it would name that one, which may be hidden. */
    const closed = (e: unknown): unknown => {
      const why = code(e) || e instanceof Plain.NotPlain && code(e.cause);
      return why !== "EACCES" && why !== "ENOENT" ? e
        : new ApiError(`${rel} wasn't deleted, as ${files.hidden(r) ? "a folder in it" : "the folder " + r} ${why === "EACCES" ? "can't be read" : "changed while it was looked at"}`);
    };
    // Spec 213 (D-249): what a build folder (node_modules, target) holds doesn't keep it.
    if (files.keepsFolder(r) || P.names(r).includes(".git")) throw new ApiError(`${rel} holds ${shown(r)}, which is off limits; the folder can't be deleted`);
    if (a === null) throw notText(files.hidden(r) ? shown(r) : P.fileName(p)!);
    // Never followed: a link could lead out of the workspace, and undo can't bring one back.
    if (a.isLink) throw new ApiError(files.hidden(r) ? `${rel} holds ${shown(r)}; the folder can't be deleted`
      : `${rel} holds the link ${r}; delete it with api.deleteFile first`);
    if (a.isFolder) {
      if (out.folders.push(p) > MAX_DELETE_FOLDERS) throw new ApiError(`${rel} has more than ${MAX_DELETE_FOLDERS} folders; delete smaller ones`);
      let left = MAX_DELETE_FILES;
      let inside: [string, Attributes | null][];
      try { inside = yield* Plain.entries(c.root, p, x => x.isFile && left-- === 0); }
      catch (e) { throw closed(e); }
      for (const [name, x] of inside) todo.push([P.resolve(p, name), x]);
      continue;
    }
    if (!a.isFile) throw new ApiError(`${rel} holds ${shown(r)}, which is not a file or folder`);
    if (a.size > MAX_BYTES)
      throw new ApiError(`${shown(r)} is ${a.size} bytes; a folder can be deleted only if every file is up to ${MAX_BYTES}, so that undo can bring it back`);
    out.bytes += a.size;
    if (out.files.push(p) > MAX_DELETE_FILES) throw new ApiError(`${rel} has more than ${MAX_DELETE_FILES} files; delete smaller folders`);
  }
  return out;
}
/** For a name that no call can open: what a listing shows for it would be another one. */
const notText = (name: string): FileError => new FileError("EINVAL", name + ": a name that isn't valid text here; refused");
function isOdd(root: string, path: string): boolean {
  try { return Plain.isOddName(root, path); }
  catch { return false; /* there is no such folder on the way */ }
}
/** The folders that build tools fill, each with the files beside it that show the tool is used there; without any, its name is enough. */
const FILLED: Readonly<Record<string, readonly string[]>> = {
  node_modules: [],
  target: ["pom.xml", "Cargo.toml"],
  build: ["build.gradle", "build.gradle.kts"],
};
/** Whether a file of the workspace lies in a folder that a build fills. A folder that is only called so may hold the user's own. */
function madeByBuild(root: string, file: string): boolean {
  const folders = file.split("/").slice(0, -1);
  return folders.some((name, i) => {
    const signs = Object.hasOwn(FILLED, name) ? FILLED[name]! : null;
    return signs !== null && (signs.length === 0 || signs.some(f => F.isFile(P.resolve(root, [...folders.slice(0, i), f].join("/")))));
  });
}
export async function deleteFolder(c: Call, path: string | null): Promise<Answer> {
  const t = c.touch(c.s.files.delete(path ?? "")), rel = t.display, { files: policy } = c.s, relative = (p: string): string => policy.workspace.relative(p);
  if (!F.isRealDirectory(t.path)) throw F.isThere(t.path) ? new ApiError(rel + " is not a folder; use api.deleteFile")
    : isOdd(c.root, t.path) ? notText(P.fileName(t.path)!) : new ApiError("no such folder: " + rel);
  let all: Held;
  try { all = await inSlices(held(c, t.path, rel), c.signal); }
  catch (e) { throw e instanceof Plain.NotPlain ? new ApiError(`${rel} changed while it was looked at (${e.message})`) : e; }
  const { files, folders, bytes } = all, count = files.length;
  // A hidden file is counted but never named. Deny-listed files in a build folder aren't hidden (spec 217, D-251).
  const first: string[] = [], pace = pacer();
  for (const f of files) {
    await pace();
    if (!policy.hidden(relative(f)) && first.push(relative(f)) === 20) break;
  }
  // For the rule check of deleted tests. What a build makes or fetches comes again, whatever it is called.
  let tests: string | true | null = null;
  for (const f of files) {
    await pace();
    const r = relative(f);
    if (!isTest(r, false) || madeByBuild(c.root, r)) continue;
    tests = policy.hidden(r) ? true : r;
    if (tests !== true) break;
  }
  const names = count === 0 ? "" : first.length === 0 ? ": …" : `: ${first.join(", ")}${count > first.length ? ", …" : ""}`;
  const summary = `delete folder ${rel}/ and its ${count}${count === 1 ? " file" : " files"} (${bytes} bytes)${names}`;
  return c.run("delete", summary, { path: rel, files: count, bytes, first, ...tests !== null && { tests } }, async () => {
    const turn = pacer();
    for (const f of files) {
      await turn();
      await locked([f], c.signal, async () => {
        c.live();
        if (there(f)?.isFile) await remove(c, { path: f, rel: relative(f) });
      });
    }
    // Deepest first, so each folder is empty when it goes.
    for (const f of folders.reverse()) {
      await turn();
      c.live();
      try { Plain.removeFolder(c.root, f); }
      catch (e) { if (code(e) !== "ENOENT") throw e; /* gone already */ }
    }
    c.publish("folder.deleted", { path: rel, files: count, bytes });
    return json({ path: rel, files: count, bytes });
  });
}
