// Spec 180 (D-229): turns a server's WorkspaceEdit into a plan, every file's text before and after, without touching a file. The host
// applies the plan; a server never writes through it. Refused whole, with a reason, when it names a URI that isn't a file in the
// workspace, deletes a file, touches a folder, would overwrite a file, was made for another version or text than the server has from the
// host, has ranges outside the text or overlapping, edits a file that isn't UTF-8 text, goes over the server's `editFiles`, `editCount`
// or `editBytes`, or takes longer than its deadline to plan.
import type { Edits } from "../config/languageserversettings.ts";
import * as F from "../events/files.ts";
import { utf8Length, type Exact } from "../events/json.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { type Attributes, code, FileError, Folder, NotAFile, NotTheFileChecked, type OpenFile } from "../events/safefs.ts";
import { CHUNK, inSlices } from "../events/slices.ts";
import { Cancel } from "../process/cancel.ts";
import { asBool, asText, at, has, isInt, type Json } from "../process/serverjson.ts";
import { lineEnd, lineStarts, path } from "./documents.ts";
import type { Sent } from "./lspserver.ts";

/** An edit the host won't apply, and why. */
export class Refused extends Error {
  /** @param server the server whose edit it was, when known */
  constructor(message: string, readonly server: string | null = null) { super(message); }
}
/** One file the edit touches. */
export interface FileChange {
  readonly path: string;
  /** Its text before, null when it didn't exist. */
  readonly before: string | null;
  /** Its text after, null when the edit renamed it away. */
  readonly after: string | null;
  /** Text edits applied to it. */
  readonly edits: number;
  /** The file it was renamed from, or null. */
  readonly movedFrom: string | null;
}
export const isCreated = (c: FileChange): boolean => c.before === null && c.movedFrom === null;
/** What applying the edit does, file by file in the order the edit first names them. */
export interface Plan { readonly changes: readonly FileChange[]; readonly edits: number }
export const NONE: Plan = { changes: [], edits: 0 };

/**
 * How many times its `editBytes` an edit may make the host read and copy while it plans: every document change of a file rewrites the
 * whole file, so many small changes of one large file would otherwise hold the agent up.
 */
const SCAN_FACTOR = 8;
/** The longest path there is. */
const PATH_MAX = 4096;

export interface Planning {
  /** The workspace's real path; every file must be inside it. */
  readonly workspace: string;
  /** What the server has of a file from the host, null when it isn't open there. */
  readonly sent: (file: string) => Sent | null;
  /**
   * Whether a file the server doesn't have open changed since the server last had a reason to read it. LSP's version for such a file is
   * null, "the content on disk is the truth"; gopls sends 0, a version the host never gives. Both are edited as on disk, 0 only when the
   * server must have read this very text (spec 225).
   */
  readonly mayBeOld?: (file: string) => boolean;
  /**
   * Whether a path is hidden from the agent: an edit that names one is refused before anything is read, and the message doesn't name it, as the server chose it
   * and not the agent.
   */
  readonly hidden?: (path: string) => boolean;
  readonly limits: Edits;
  /** When planning gives up, by performance.now(); a cancelled call stops it too. */
  readonly deadline: number;
}
/** What a message calls a file that the server's edit names and the agent may not know of. */
export const HIDDEN = "a file hidden from the agent";
interface Entry { readonly path: string; readonly original: string | null; current: string | null; edits: number; movedFrom: string | null }

/** @param edit the server's WorkspaceEdit; null or an empty one is no change */
export const plan = (edit: Json, p: Planning): Promise<Plan> => inSlices(new Planner(p, Cancel.current()).plan(edit));

class Planner {
  readonly #p: Planning;
  readonly #limits: Edits;
  readonly #signal: AbortSignal | undefined;
  readonly #files = new Map<string, Entry>();
  /** The paths asked about, as an edit may name one file in many changes. */
  readonly #asked = new Map<string, boolean>();
  #count = 0;
  #scanned = 0;
  constructor(p: Planning, signal: AbortSignal | undefined) { this.#p = p; this.#limits = p.limits; this.#signal = signal; }

  *plan(edit: Json): Generator<void, Plan> {
    if (edit === undefined || edit === null) return NONE;
    if (!(edit instanceof Map)) throw new Refused("the server's edit isn't a WorkspaceEdit");
    const documents = at(edit, "documentChanges") ?? null, changes = at(edit, "changes") ?? null;
    if (documents !== null) {
      if (!Array.isArray(documents)) throw new Refused("the server's documentChanges isn't a list");
      // Counted before any work, so that a long list is refused without reading a file for it.
      this.#counts(documents.length);
      const current = yield* this.#refuseOlder(documents);
      for (const c of documents) {
        yield* this.#check();
        if (has(c, "kind")) { yield* this.#resource(c); continue; }
        const p = this.#path(at(c, "textDocument", "uri")), v = at(c, "textDocument", "version") ?? null;
        yield* this.#text(yield* this.#load(p), at(c, "edits"), v === null ? null : isInt(v) ? Number(v.text) : -1, current.has(p));
      }
    } else if (changes !== null) {
      if (!(changes instanceof Map)) throw new Refused("the server's changes isn't a map of URI to edits");
      for (const [uri, edits] of changes) {
        yield* this.#check();
        yield* this.#text(yield* this.#load(this.#path(uri)), edits, null, false);
      }
    }
    const out: FileChange[] = [];
    let edits = 0, bytes = 0;
    for (const e of this.#files.values()) {
      if (e.original === e.current && e.movedFrom === null) continue;
      out.push({ path: e.path, before: e.original, after: e.current, edits: e.edits, movedFrom: e.movedFrom });
      edits += e.edits;
      if (e.current !== null) bytes += utf8Length(e.current);
      yield;
    }
    const { maxFiles, maxBytes } = this.#limits;
    if (out.length > maxFiles) throw new Refused(`the edit touches ${out.length} files; at most ${maxFiles} (languageServers.NAME.editFiles)`);
    if (bytes > maxBytes) throw new Refused(`the edit writes ${bytes} bytes; at most ${maxBytes} (languageServers.NAME.editBytes)`);
    return { changes: out, edits };
  }

  /** Document changes and text edits together are at most `editCount`. */
  #counts(n: number): void {
    if ((this.#count += n) > this.#limits.maxEdits)
      throw new Refused(`the edit has more than ${this.#limits.maxEdits} changes (languageServers.NAME.editCount)`);
  }
  *#check(): Generator<void, void> {
    if (this.#signal?.aborted) throw new Refused("planning the edit was interrupted");
    if (performance.now() >= this.#p.deadline) throw new Refused("planning the edit took longer than languageServers.NAME.request");
    yield;
  }
  /** Reads each file once, the first time the edit names it. */
  *#load(p: string): Generator<void, Entry> {
    const known = this.#files.get(p), { maxFiles, maxBytes } = this.#limits;
    if (known) return known;
    if (this.#files.size >= maxFiles * 2 + 2) throw new Refused(`the edit names more than ${maxFiles} files (languageServers.NAME.editFiles)`);
    const original = yield* text(this.#p.workspace, p, maxBytes), e: Entry = { path: p, original, current: original, edits: 0, movedFrom: null };
    this.#files.set(p, e);
    return e;
  }
  /** After a look whether it is hidden, as every later message may name it. */
  #path(uri: Json): string {
    this.#refuseHidden(uri);
    return fileOf(uri, this.#p.workspace);
  }
  #refuseHidden(uri: Json): void {
    const p = typeof uri === "string" ? path(uri) : null;
    if (p === null || RealPath.reserved(p)) return;
    let hidden = this.#asked.get(p);
    if (hidden === undefined) this.#asked.set(p, hidden = this.#p.hidden?.(p) ?? false);
    if (hidden) throw new Refused(`the server's edit changes ${HIDDEN}; api.code doesn't apply that`);
  }

  /** A create, rename or delete of a file. Only create and rename are allowed, and neither may overwrite. */
  *#resource(c: Exact): Generator<void, void> {
    const kind = asText(at(c, "kind"), ""), overwrite = asBool(at(c, "options", "overwrite")), ignore = asBool(at(c, "options", "ignoreIfExists"));
    /** Whether there is nothing to do, as the file is there already and that was allowed for. */
    const taken = (e: Entry, what: string): boolean => {
      if (e.current === null) return false;
      if (overwrite) throw new Refused(`the server's edit would overwrite ${e.path}; api.code never overwrites a file`);
      if (ignore) return true;
      throw new Refused(`the server's edit ${what}, which already exists`);
    };
    switch (kind) {
      case "create": {
        const e = yield* this.#load(this.#path(at(c, "uri")));
        if (!taken(e, "creates " + e.path)) e.current = "";
        return;
      }
      case "rename": {
        const from = yield* this.#load(this.#path(at(c, "oldUri"))), to = yield* this.#load(this.#path(at(c, "newUri")));
        if (from.current === null) throw new Refused(`the server's edit renames ${from.path}, which doesn't exist`);
        if (from === to || taken(to, `renames ${from.path} to ${to.path}`)) return;
        Object.assign(to, { current: from.current, movedFrom: from.movedFrom ?? from.path, edits: to.edits + from.edits });
        Object.assign(from, { current: null, edits: 0, movedFrom: null });
        return;
      }
      case "delete":
        this.#refuseHidden(at(c, "uri"));
        throw new Refused(`the server's edit deletes ${cut(asText(at(c, "uri")))}; api.code doesn't let a server delete files`);
      default: throw new Refused(`the server's edit has a change of kind "${cut(kind)}", which api.code doesn't apply`);
    }
  }

  /**
   * Refuses an edit with version 0 for files that aren't open when the server may hold older texts of them. All of them are asked about
   * first, since asking tells the server of the change: the next answer is then right for every file. Answers with those with version 0
   * whose text on disk is the one the edit is for.
   */
  *#refuseOlder(changes: readonly Exact[]): Generator<void, ReadonlySet<string>> {
    const old = new Set<string>(), current = new Set<string>();
    for (const c of changes) {
      yield* this.#check();
      const v = at(c, "textDocument", "version");
      if (has(c, "kind") || !isInt(v) || Number(v.text) !== 0) continue;
      const p = this.#path(at(c, "textDocument", "uri"));
      if (this.#p.sent(p) !== null || old.has(p) || current.has(p)) continue;
      // A file that doesn't exist yet, made by this same edit, has no older text.
      ((yield* this.#load(p)).original !== null && (this.#p.mayBeOld ?? (() => true))(p) ? old : current).add(p);
    }
    const [first] = old, more = old.size - 1;
    if (first !== undefined) throw new Refused(`the server's edit of ${first}${more === 0 ? "" : ` and ${more} more file${more === 1 ? "" : "s"}`}`
      + " may be for an older text: changed on disk after the server started; ask again");
    return current;
  }

  /**
   * One file's text edits, all against its text before them, as LSP says.
   *
   * @param current whether version 0 stands for the text on disk: the file isn't open, and #refuseOlder found no older text the server may
   *   hold. A file closed only since then wasn't looked at
   */
  *#text(e: Entry, edits: Json, version: number | null, current: boolean): Generator<void, void> {
    const of = `the server's edit of ${e.path}`, sent = this.#p.sent(e.path);
    if (version !== null && version < 0) throw new Refused(of + " has a bad version");
    if (sent !== null && sent.text !== e.original) throw new Refused(of + " is stale: the file changed since the server got it; ask again");
    if (version !== null && !(version === 0 && sent === null && current)) {
      if (sent === null) throw new Refused(`the server's edit is for version ${version} of ${e.path}, which the server doesn't have open; ask again`);
      if (sent.version !== version)
        throw new Refused(`the server's edit is for version ${version} of ${e.path}, but it has version ${sent.version} from JHarness; ask again`);
    }
    if (e.current === null) throw new Refused(`the server's edit changes ${e.path}, which doesn't exist`);
    if (!Array.isArray(edits)) throw new Refused(`the server's edits of ${e.path} aren't a list`);
    this.#counts(edits.length);
    const text = e.current;
    // Every change of a file goes through and copies its whole text once, all of its edits in one pass.
    if ((this.#scanned += text.length) > SCAN_FACTOR * this.#limits.maxBytes)
      throw new Refused(`the edit rewrites its files too often: over ${SCAN_FACTOR} times languageServers.NAME.editBytes of text to go through`);
    const starts = yield* lineStarts(text), ends: number[] = [], texts: string[] = [];
    // Sorted by start and then by place in the list, as numbers: a long list sorts without a pause.
    const order = new Float64Array(edits.length);
    for (const [i, t] of edits.entries()) {
      const added = at(t, "newText");
      if (has(t, "snippet") || typeof added !== "string") throw new Refused(of + " has an edit without newText");
      const a = offset(text, starts, at(t, "range", "start"), e.path), b = offset(text, starts, at(t, "range", "end"), e.path);
      if (b < a) throw new Refused(of + " has a range that ends before it starts");
      order[i] = a * edits.length + i;
      ends.push(b);
      texts.push(added);
      if (i % 1024 === 1023) yield* this.#check();
    }
    order.sort();
    const parts: string[] = [];
    let from = 0;
    for (const k of order) {
      const i = k % edits.length, start = (k - i) / edits.length;
      if (start < from) throw new Refused(of + " has overlapping ranges");
      parts.push(text.slice(from, start), texts[i]!);
      from = ends[i]!;
    }
    yield;
    e.current = parts.join("") + text.slice(from);
    e.edits += edits.length;
  }
}

/** The offset of an LSP position (line from 0, UTF-16 character): a character past its line's end means the line's end. */
export function offset(text: string, starts: readonly number[], pos: Json, file: string): number {
  const l = at(pos, "line"), c = at(pos, "character"), line = isInt(l) ? Number(l.text) : -1, ch = isInt(c) ? Number(c.text) : -1;
  if (line < 0 || ch < 0) throw new Refused(`the server's edit of ${file} has a bad position`);
  if (line >= starts.length) {
    // One past the last line, at character 0, is the end of the text.
    if (line === starts.length && ch === 0 && text.endsWith("\n")) return text.length;
    throw new Refused(`the server's edit of ${file} names line ${line + 1}, past the file's ${starts.length} lines`);
  }
  return Math.min(starts[line]! + ch, lineEnd(text, starts[line]!, starts[line + 1] ?? text.length));
}
const cut = (s: string): string => s.length > 200 ? s.slice(0, 200) + "…" : s;

/** The workspace file a URI names; refused for anything else. */
export function fileOf(uri: Json, workspace: string): string {
  if (typeof uri !== "string") throw new Refused("the server's edit names a document without a URI");
  const p = path(uri);
  if (p === null) throw new Refused(`the server's edit names ${cut(uri)}, which isn't a file: URI`);
  const names = `the server's edit names ${cut(p)}, which `;
  if (!P.startsWith(p, workspace) || p === workspace || RealPath.reserved(p)) throw new Refused(names + "is outside the workspace");
  if (Buffer.byteLength(p) >= PATH_MAX) throw new Refused(names + "can't be checked: File name too long");
  // Through links neither: the nearest folder that exists must be where the path says, so nothing is read or written elsewhere.
  let existing = P.parent(p)!;
  while (existing !== "/" && !F.isThere(existing)) existing = P.parent(existing)!;
  let real: string;
  try { real = F.toRealPath(existing); }
  catch (e) { throw new Refused(`${names}can't be checked: ${F.reason(e)}`); }
  if (real !== existing) throw new Refused(names + "goes through a link; api.code edits only plain paths");
  return p;
}

/** The most of a file that is read or turned into text in one go. */
const BLOCK = 4 * CHUNK;
/**
 * The file's UTF-8 text, or null when it doesn't exist; refused for a link, a folder, a large or non-UTF-8 file. It is opened only for
 * reading, through folders opened one by one from `workspace` without following a link, so that a folder swapped for a link at any moment
 * is refused rather than read through; and never waiting, so that a FIFO, a device or a socket swapped in is refused at once.
 */
export const read = (workspace: string, p: string, maxBytes: number): Promise<string | null> => inSlices(text(workspace, p, maxBytes));
function* text(workspace: string, p: string, maxBytes: number): Generator<void, string | null> {
  const b = yield* bytes(workspace, p, maxBytes);
  if (b === null) return null;
  const s = yield* decoded(b);
  if (s === null) throw new Refused(p + " isn't UTF-8 text; api.code edits only UTF-8 files");
  return s;
}
/** Bytes as UTF-8 text, or null when they aren't. */
export function* decoded(b: Buffer): Generator<void, string | null> {
  const d = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }), parts: string[] = [];
  try {
    for (let from = 0; from < b.length; from += BLOCK) { parts.push(d.decode(b.subarray(from, from + BLOCK), { stream: true })); yield; }
    parts.push(d.decode());
  } catch { return null; }
  return parts.join("");
}
/** The file's bytes, read as `read` does; null when it doesn't exist. */
export function* bytes(workspace: string, p: string, maxBytes: number): Generator<void, Buffer | null> {
  const changed = (): Refused => new Refused(p + " changed while it was read");
  let file: OpenFile | null;
  try { file = open(workspace, p); }
  catch (e) {
    if (e instanceof NotAFile) throw new Refused(`${p} isn't a plain file (${e.kind} now); api.code edits only files`);
    if (e instanceof NotTheFileChecked) throw changed();
    throw e instanceof FileError ? new Refused(`${p} can't be read: ${e.message}`) : e;
  }
  if (file === null) return null;
  try {
    const { size } = file;
    if (size > maxBytes) throw new Refused(`${p} is larger than ${maxBytes} bytes (languageServers.NAME.editBytes)`);
    const all = Buffer.allocUnsafeSlow(size);
    let n = 0;
    // Until full or the end, if it shrank meanwhile.
    for (let part: Buffer; n < size && (part = file.read(n, Math.min(BLOCK, size - n))).length > 0; n += part.length) { all.set(part, n); yield; }
    if (file.read(n, 1).length > 0) throw changed();
    return all.subarray(0, n);
  } catch (e) { throw e instanceof FileError || code(e) !== "" ? new Refused(`${p} can't be read: ${F.reason(e)}`) : e; }
  finally { file.close(); }
}
/** The plain file `p` opened for reading; null when it or a folder on the way doesn't exist. */
function open(workspace: string, p: string): OpenFile | null {
  if (!P.startsWith(p, workspace) || p === workspace || P.normalize(p) !== p) throw new Refused(p + " is outside the workspace");
  const names = P.names(P.relativize(workspace, p)), name = names.pop()!;
  let dir = Folder.open(workspace), here = workspace;
  try {
    for (const n of names) {
      here = P.resolve(here, n);
      let next: Folder;
      try { next = dir.folder(n); }
      catch (e) {
        if (code(e) === "ENOENT") return null;
        throw e instanceof FileError ? new Refused(here + " isn't a plain folder (a link?); api.code edits only plain files") : e;
      }
      dir.close();
      dir = next;
    }
    let a: Attributes;
    try { a = dir.attributes(name); }
    catch (e) { if (code(e) === "ENOENT") return null; throw e; }
    if (a.isLink) throw new Refused(p + " is a link; api.code edits only plain files");
    if (!a.isFile) throw new Refused(`${p} is ${a.isFolder ? "a folder" : "not a plain file"}; api.code edits only files`);
    return dir.forReading(name, a.key);
  } finally { dir.close(); }
}
