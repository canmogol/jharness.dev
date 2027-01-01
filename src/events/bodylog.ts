// The model body log (spec 206, D-235), SESSION.bodies.jsonl beside the session log. One JSON line per model request, written
// before it is sent, and per response, written when it ends, fails or is cancelled. Secret header values, the given secret values
// and secret-looking URL parts are always [redacted]. The file is made with mode 0600 and O_EXCL and never through a link; a body
// or stream over MAX_BODY is cut, and the file stops at its cap with one notice line.
import { randomBytes } from "node:crypto";
import { closeSync, constants as c, fstatSync, ftruncateSync, lstatSync, openSync, type Stats } from "node:fs";
import { basename, dirname, join } from "node:path";
import { instant } from "./clock.ts";
import { isThere, reason } from "./files.ts";
import { parsing, utf8, write, writing, type Exact, type Fields } from "./json.ts";
import { Mutex } from "./mutex.ts";
import * as P from "./paths.ts";
import { dropSecretPrefix, MIN_SECRET, redact, redactHeaders, redacting, redactStream, redactUrl } from "./redact.ts";
import { bytes, code } from "./safefs.ts";
import { createPrivateDirs, pathFor as sessionLogFor, writeAll } from "./sessionlog.ts";
import { inSlices } from "./slices.ts";

/** The most bytes of one request body or response stream logged. */
export const MAX_BODY = 8 * 1024 * 1024;
/** The most bytes of one body log. */
export const MAX_FILE = 256 * 1024 * 1024;
/** Captured past MAX_BODY, so that redaction that shortens the text still leaves a full cut. */
export const SLACK = 64 * 1024;
export const SUFFIX = ".bodies.jsonl";

export type HeaderList = Iterable<readonly [string, string]>;
export interface Request {
  readonly agent: string;
  readonly profile: string;
  readonly attempt: number;
  readonly method: string;
  /** As it is sent, not normalised. */
  readonly url: string;
  readonly headers: HeaderList;
  readonly body: string | null;
  /** Values to redact in this exchange (the profile's key), besides the session's. */
  readonly secrets?: readonly string[];
}

/** The body log beside a session log file (ID.jsonl). */
export const beside = (sessionLog: string): string => join(dirname(sessionLog), basename(sessionLog, ".jsonl") + SUFFIX);

/** A request's body for its line: as JSON when it is, and cut when it is too large. */
function* body(text: string | null, secrets: readonly string[]): Generator<void, Fields> {
  if (text === null) return {};
  const red = yield* redacting(text, secrets), b = utf8(red);
  yield;
  if (b.length > MAX_BODY) return { body: cut(b), truncated: true, size: utf8(text).length };
  let json: Exact;
  try { json = yield* parsing(red); } catch { json = red; }
  return { body: json };
}
/** The first MAX_BODY bytes as text; a character cut in two is dropped. */
function cut(b: Buffer): string {
  let n = Math.min(b.length, MAX_BODY);
  while (n > 0 && n < b.length && (b[n]! & 0xc0) === 0x80) n--;
  return b.toString("utf8", 0, n);
}

export class BodyLog {
  readonly path: string;
  readonly #maxFile: number;
  /** Ids differ between runs that append to one file (a resumed session). */
  readonly #prefix = randomBytes(4).toString("hex");
  #next = 0;
  readonly #secrets: string[] = [];
  #notices: (notice: string) => void = () => {};
  #fd = -1;
  #size = 0;
  /** Set once the log won't write again: refused, full or closed. */
  #stopped = false;
  #failing = false;
  #closed = false;
  /** Lines are made and written one after the other, in the order they were asked for; a large one takes several turns of the event loop. */
  readonly #lines = new Mutex();
  readonly #append: (fd: number, b: Uint8Array) => void;

  /** The file is made when the first line is written. Tests give the cap, and an `append` that fails. */
  constructor(path: string, maxFile = MAX_FILE, append = writeAll) {
    this.path = P.resolve(process.cwd(), path);
    this.#maxFile = maxFile;
    this.#append = append;
  }
  static open(home: string, workspace: string, session: string): BodyLog { return new BodyLog(beside(sessionLogFor(home, workspace, session))); }

  /** Values replaced wherever they appear in every exchange (the session's tokens and the reviewer's key). */
  secrets(values: Iterable<string | null | undefined>): void { this.#secrets.push(...this.#fresh(values)); }
  #fresh(values: Iterable<string | null | undefined>): string[] {
    return [...new Set(values)].filter((v): v is string => typeof v === "string" && !P.isBlank(v) && !this.#secrets.includes(v));
  }
  /** Where a failure to write and the cap are said, once each. */
  onNotice(notices: (notice: string) => void): void { this.#notices = notices; }
  /** Whether the log was written to. */
  get exists(): boolean { return isThere(this.path); }

  /** Writes the request line and returns the exchange that its response belongs to. Await it before the request is sent, as its line then is in the file. */
  async request(r: Request): Promise<Exchange> {
    if (this.#closed) return NONE;
    const secrets = [...this.#secrets, ...this.#fresh(r.secrets ?? [])], id = `${this.#prefix}-${++this.#next}`;
    const o: Record<string, unknown> = {
      kind: "request", id, time: instant(Date.now()), agent: r.agent, profile: r.profile, attempt: r.attempt, method: r.method,
      url: redactUrl(r.url, secrets), headers: redactHeaders(r.headers, secrets),
    };
    return await this.#line(o, body(r.body, secrets)) ? new Exchange(id, secrets, (line, more) => this.#line(line, more)) : NONE;
  }

  /** Writes a line with the fields that `more` makes in its turn; says whether it was written. */
  #line(line: Fields, more: Generator<void, Fields>): Promise<boolean> {
    const write = (whole: Fields): Generator<void, boolean> => this.#write(whole);
    return this.#lines.run(() => this.#stopped ? false : inSlices(function* () { return yield* write({ ...line, ...yield* more }); }()));
  }
  *#write(line: Fields): Generator<void, boolean> {
    const parts: Buffer[] = [];
    let length = 1;
    for (const p of yield* writing(line)) {
      yield;
      length += parts[parts.push(utf8(p)) - 1]!.length;
    }
    parts.push(Buffer.from("\n"));
    try {
      if (this.#fd < 0) this.#open();
      if (this.#size + length > this.#maxFile) {
        this.#stopped = true;
        const max = this.#maxFile, mib = max / (1024 * 1024);
        const notice = `the model body log reached ${Number.isInteger(mib) ? mib + " MiB" : max + " bytes"}; later bodies aren't logged`;
        this.#append(this.#fd, utf8(write({ kind: "notice", time: instant(Date.now()), notice }) + "\n"));
        this.#notices(notice);
        return false;
      }
      for (const p of parts) { this.#append(this.#fd, p); yield; }
      this.#size += length;
      this.#failing = false;
      return true;
    } catch (e) {
      // A file that can't be made or is not one to write to: stop, said once.
      if (this.#fd < 0) this.#stopped = true;
      else try { ftruncateSync(this.#fd, this.#size); } catch { /* the reader skips a torn line */ }
      if (!this.#failing) this.#notices(`cannot write the model body log ${this.path}: ${reason(e)}; bodies are not being logged`);
      this.#failing = true;
      return false;
    }
  }
  /**
   * Creates the file 0600 with O_EXCL, so that it never exists at a wider mode and a planted link is refused; a file already there
   * (a resumed session) is opened without following a link and must be a regular file with no group or other permissions.
   */
  #open(): void {
    const folder = dirname(this.path);
    createPrivateDirs(homeOf(folder), folder);
    const flags = c.O_RDWR | c.O_APPEND | c.O_NOFOLLOW | c.O_NONBLOCK;
    try {
      this.#fd = openSync(this.path, flags | c.O_CREAT | c.O_EXCL, 0o600);
      return;
    } catch (e) { if (code(e) !== "EEXIST") throw e; }
    const fd = openSync(this.path, flags);
    try {
      const s = fstatSync(fd);
      if (!s.isFile()) throw new Error("it is not a regular file");
      if ((s.mode & 0o177) !== 0) throw new Error(`others may read it (mode ${permissions(s)}); delete it`);
      if (s.uid !== lstatSync(folder).uid) throw new Error("another user owns it");
      // A line torn by a crash: the next one starts on its own.
      const torn = s.size > 0 && bytes(fd, s.size - 1, 1)[0] !== 10;
      if (torn) writeAll(fd, Buffer.from("\n"));
      this.#size = s.size + (torn ? 1 : 0);
      this.#fd = fd;
    } catch (e) { closeSync(fd); throw e; }
  }

  /** Waits for the lines that were asked for, then writes nothing more. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#lines.run(() => {
      this.#stopped = true;
      if (this.#fd >= 0) closeSync(this.#fd);
    });
  }
}
const permissions = (s: Stats): string => [..."rwxrwxrwx"].map((l, i) => s.mode & (0o400 >> i) ? l : "-").join("");
/** The folder that holds .jharness, as the folders from there down are made 0700; else the folder itself. */
function homeOf(folder: string): string {
  for (let p = folder; dirname(p) !== p; p = dirname(p)) if (basename(p) === ".jharness") return dirname(p);
  return folder;
}

type Write = (line: Fields, more: Generator<void, Fields>) => Promise<unknown>;
/** One request and its response; NONE when nothing was logged. */
export class Exchange {
  readonly #started = performance.now();
  readonly #captured: Uint8Array[] = [];
  #kept = 0;
  #total = 0;
  #status: number | null = null;
  #headers: HeaderList = [];
  #ended = false;
  readonly #secrets: readonly string[];
  readonly #write: Write;
  /** @param id on both lines and on model.request and model.response, or null when nothing was logged */
  constructor(readonly id: string | null, secrets: readonly string[], write: Write) {
    this.#secrets = secrets;
    this.#write = write;
  }

  /** The response's status and headers, once they came. */
  received(status: number, headers: HeaderList): void {
    this.#status = status > 0 ? status : null;
    this.#headers = [...headers];
  }
  /** Keeps a copy of response bytes for the response line. */
  bytes(b: Uint8Array): void {
    if (this.id === null) return;
    this.#total += b.length;
    // Not slice(), which for a Buffer shares the memory that the reader may use again.
    const part = new Uint8Array(b.subarray(0, Math.max(0, MAX_BODY + SLACK - this.#kept)));
    if (part.length > 0) this.#captured.push(part);
    this.#kept += part.length;
  }
  /** The same bytes, keeping a copy of what is read. */
  async *capture(body: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array, void, undefined> {
    for await (const b of body) {
      this.bytes(b);
      yield b;
    }
  }

  /** Writes the response line, once; `why` is the reason of an error or a cancel; `closed`, that JHarness had enough of the reply (spec 264). */
  async ended(end: "complete" | "closed" | "error" | "cancelled", why?: string | null): Promise<void> {
    if (this.id === null || this.#ended) return;
    this.#ended = true;
    await this.#write({
      kind: "response", id: this.id, time: instant(Date.now()), status: this.#status, headers: redactHeaders(this.#headers, this.#secrets),
      durationMs: Math.trunc(performance.now() - this.#started),
    }, this.#stream(end, why));
  }
  *#stream(end: string, why: string | null | undefined): Generator<void, Fields> {
    const raw = Buffer.concat(this.#captured.splice(0)), torn = this.#total > raw.length;
    yield;
    const received = raw.toString("utf8");
    yield;
    let text = yield* redacting(yield* redactStream(received, this.#secrets), this.#secrets);
    // The capture stopped inside the stream: a secret it ends in the middle of loses what it shows.
    if (torn) text = dropSecretPrefix(text, this.#secrets);
    // So may the reply itself when it was closed, cancelled or broke off. A few characters say nothing, and are often no key at all.
    else if (end !== "complete") text = dropSecretPrefix(text, this.#secrets, MIN_SECRET);
    const b = utf8(text);
    yield;
    return {
      ...b.length > MAX_BODY || this.#total > MAX_BODY ? { stream: cut(b), truncated: true, size: this.#total } : { stream: text },
      end, ...end !== "complete" && typeof why === "string" && { reason: redact(why, this.#secrets) },
    };
  }
}
/** Logs nothing; its streams pass through. */
export const NONE = new Exchange(null, [], async () => {});
