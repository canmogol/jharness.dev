// The session log: every event but the live stream chunks as one JSON line in
// HOME/.jharness/sessions/PROJECT-FOLDER/SESSION-ID.jsonl (D-038, D-070). Folders are 0700 and the file 0600.
import { chmodSync, closeSync, existsSync, fstatSync, fsync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, statSync, truncateSync,
  writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { toLine, type Event } from "./bus.ts";
import { isDirectory, reason } from "./files.ts";
import { parse, utf8 } from "./json.ts";
import { lock, unlock } from "./libc.ts";
import * as P from "./paths.ts";
import * as RealPath from "./realpath.ts";
import { bytes } from "./safefs.ts";

/** Streamed chunks: live subscribers see them; the log has the whole text on model.completed (D-046). */
const LIVE_ONLY: ReadonlySet<string> = new Set(["model.delta", "model.thinking_delta"]);

/** Longest slug part of a project folder name. */
const SLUG_CHARS = 80;
/** A project folder name: a slug, '-', and 7 hex characters. */
export const FOLDER = /^[a-z0-9.-]{1,80}-[0-9a-f]{7}$/;
/** The folder name for a real path: a lower-case slug, then the first 7 hex characters of the path's SHA-256. */
export function folderFor(real: string): string {
  let s = real.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  // The end of a path names the project, so a long slug keeps its last characters.
  if (s.length > SLUG_CHARS) s = s.slice(-SLUG_CHARS).replace(/^[-.]+/, "");
  return `${s || "root"}-${new Bun.CryptoHasher("sha256").update(utf8(real)).digest("hex").slice(0, 7)}`;
}
/** The folder for a workspace under sessions/, projects/ and checkpoints/ (D-070), such as users-xyz-projects-jharness.dev-2787870. */
export const projectFolder = (workspace: string): string => folderFor(RealPath.of(workspace));
export const pathFor = (home: string, workspace: string, session: string): string =>
  join(home, ".jharness", "sessions", projectFolder(workspace), session + ".jsonl");

/** Creates each missing folder from HOME/.jharness down to `dir` with mode 0700. */
export function createPrivateDirs(home: string, dir: string): void {
  const base = join(home, ".jharness"), chain: string[] = [];
  for (let p = dir; P.startsWith(p, base); p = dirname(p)) chain.unshift(p);
  for (const p of chain) {
    if (isDirectory(p)) continue;
    mkdirSync(p, { recursive: true, mode: 0o700 });
    chmodSync(p, 0o700);
  }
}

/** Writes all of it, or throws. */
export function writeAll(fd: number, b: Uint8Array): void {
  for (let at = 0; at < b.length;) at += writeSync(fd, b, at);
}
/** Where a log's lines go; a test's own makes writes fail (spec 163). */
export interface Sink {
  write(line: Uint8Array): void;
  /** Gets what forcing it to the disk failed with, later than the write. */
  failed?: (e: unknown) => void;
  close(): void;
}
/**
 * A line is with the system when `write` returns, so that no end of this program loses it. Forcing it to the disk, for a power cut, goes on beside: on a disk
 * that others keep busy each takes a quarter of a second and more, and the one thread would have no time for keys. One runs at a time, for all lines until then.
 */
function sink(fd: number): Sink {
  let busy = false, more = false, closed = false;
  const force = (): void => {
    if (busy) { more = true; return; }
    busy = true;
    SessionLog.force(fd, e => {
      busy = false;
      if (closed) return;
      if (e) s.failed?.(e);
      if (more) { more = false; force(); }
    });
  };
  const s: Sink = { write: b => { writeAll(fd, b); force(); }, close: () => {
    closed = true;
    // The program is at its end, and nobody types.
    try { if (busy) fsyncSync(fd); }
    catch { /* The program ends, and the lines are with the system. */ }
    finally {
      // The one beside may still be under way, and would keep the session taken.
      unlock(fd);
      closeSync(fd);
    }
  } };
  return s;
}

/**
 * Spec 163: a log that ends inside a line (a crash or power loss mid-write) is cut back to its last whole line, so that the next
 * event starts a line of its own instead of joining the torn one. Returns the length after the cut.
 */
function cutTornTail(file: string): number {
  const fd = openSync(file, "r+");
  try {
    const length = fstatSync(fd).size;
    let whole = 0;
    for (let end = length; end > 0 && whole === 0;) {
      const from = Math.max(0, end - 8192), at = bytes(fd, from, end - from).lastIndexOf(10);
      if (at >= 0) whole = from + at + 1;
      end = from;
    }
    if (whole !== length) ftruncateSync(fd, whole);
    return whole;
  } finally { closeSync(fd); }
}

export class SessionLog {
  readonly path: string;
  readonly #out: Sink;
  /** The length of the file up to the last line written whole. */
  #good: number;
  /** Events not written since the last failure began, or -1 while writes work. */
  #failing = -1;
  #lost = 0;
  /** Spec 185: after close an event writes nothing; a failed write's clean-up could touch a session folder that is being deleted. */
  #closed = false;
  #notices: (notice: string) => void = () => {};

  /** For tests, as another file system. */
  static lock = lock;
  /** For tests, as a slow or a broken disk. */
  static force: (fd: number, done: (e: Error | null) => void) => void = fsync;
  /** Whether no other program can open the session now; false where the file system has no locks. */
  locked = true;

  /** A log over a file that is there. */
  constructor(path: string, out: Sink, good = statSync(path).size) {
    this.path = path;
    this.#out = out;
    this.#good = good;
    let told = false;
    // Once: the notice is an event itself, whose line would fail in the same way.
    out.failed = e => {
      if (!told) this.#notices(`the session log ${path} is written, but not forced to the disk: ${reason(e)}; a power cut could lose its last events`);
      told = true;
    };
  }
  /**
   * Opens the log of a session and with it the session, for one program at a time: two would share its turn numbers, checkpoints and saved state. The open file
   * is the lock, so nothing is left behind that a dead program could still seem to hold. An Error says that another one has it.
   */
  static open(home: string, workspace: string, session: string): SessionLog {
    const file = pathFor(home, workspace, session);
    createPrivateDirs(home, dirname(file));
    if (!existsSync(file)) closeSync(openSync(file, "wx", 0o600));
    const fd = openSync(file, "a");
    try {
      const got = SessionLog.lock(fd);
      if (got === "taken") throw new Error(`session ${session} is open in another jharness; close it there, or go on from a copy of it with --fork ${session}`);
      chmodSync(file, 0o600);
      const log = new SessionLog(file, sink(fd), cutTornTail(file));
      log.locked = got === "ours";
      return log;
    } catch (e) { closeSync(fd); throw e; }
  }

  /** Whether another program has the session now; null where the file system has no locks. */
  static running(home: string, workspace: string, session: string): boolean | null {
    let fd: number;
    try { fd = openSync(pathFor(home, workspace, session), "r"); }
    catch { return false; }
    try {
      const got = SessionLog.lock(fd);
      if (got === "ours") unlock(fd);
      return got === "unsupported" ? null : got === "taken";
    } finally { closeSync(fd); }
  }

  /**
   * Spec 163: where the log says that it can't write (a full disk, say) and when it writes again. Called inside the bus, so it must not publish there itself.
   */
  onNotice(notices: (notice: string) => void): void { this.#notices = notices; }
  /** Events that could not be written. */
  get lost(): number { return this.#lost; }
  /** From here on another program may have the session. */
  get closed(): boolean { return this.#closed; }

  /**
   * The bus's subscriber: writes the event as one line, which is forced to the disk soon after. Spec 163: a write that fails is cut back off
   * the file, so no half line stays; the event still reaches the other subscribers.
   */
  readonly accept = (e: Event): void => {
    if (this.#closed || LIVE_ONLY.has(e.type)) return;
    const line = utf8(toLine(e) + "\n");
    try { this.#out.write(line); }
    catch (x) { return this.#failed(x); }
    this.#good += line.length;
    if (this.#failing < 0) return;
    const n = this.#failing;
    this.#failing = -1;
    this.#notices(`the session log is written again; ${n}${n === 1 ? " event was" : " events were"} lost`);
  };
  #failed(e: unknown): void {
    this.#lost++;
    try { if (statSync(this.path).size > this.#good) truncateSync(this.path, this.#good); }
    catch { /* The next write that works starts after whatever is left; read skips a torn line at the end. */ }
    if (this.#failing >= 0) { this.#failing++; return; }
    this.#failing = 1;
    this.#notices(`cannot write the session log ${this.path}: ${reason(e)}; events are not being saved`);
  }
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#out.close();
  }
}

const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** Reads a session log back, one JSON value per line; a torn last line (a crash mid-write) is skipped, any other bad line is an error. */
export function read(file: string): unknown[] {
  const text = strict.decode(readFileSync(file)), lines = text.split(/\r\n|\r|\n/), out: unknown[] = [];
  if (lines.at(-1) === "") lines.pop();
  for (const [i, line] of lines.entries()) {
    if (P.isBlank(line)) continue;
    try { out.push(parse(line)); }
    catch (e) {
      if (i === lines.length - 1 && !text.endsWith("\n")) break;
      throw e;
    }
  }
  return out;
}
