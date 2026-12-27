// A connection that is read and written with promises, one step after the other as the original's threads do it, so that no more
// is taken from one side than the other side has room for.
import type { Duplex } from "node:stream";
import type { Uri } from "../config/uri.ts";

/** What stopped a connection, in the system's words as Java's messages have them. */
export class ConnError extends Error {
  /** @param kind refused: nothing was connected, so nothing was sent. denied: the proxy refused the host. timeout: a wait ended. */
  constructor(message: string, readonly kind: "refused" | "denied" | "timeout" | "tls" | "io" = "io") { super(message); this.name = "IOException"; }
}
const SAYS: Record<string, string> = {
  ECONNREFUSED: "Connection refused", ECONNRESET: "Connection reset", EPIPE: "Broken pipe", EHOSTUNREACH: "No route to host",
    ENETUNREACH: "Network is unreachable", ETIMEDOUT: "Connection timed out",
  EADDRNOTAVAIL: "Cannot assign requested address", EACCES: "Permission denied", EMFILE: "Too many open files", ERR_STREAM_DESTROYED: "Socket closed",
    ERR_STREAM_WRITE_AFTER_END: "Socket closed",
};
export function connError(e: unknown, kind: ConnError["kind"] = "io"): ConnError {
  if (e instanceof ConnError) return e;
  const { code = "", message = "" } = (e ?? {}) as NodeJS.ErrnoException;
  return new ConnError(SAYS[code] ?? message, kind);
}

/** The most that is taken from the system before someone reads it. */
const HELD = 64 * 1024;
/** How long reads that never wait may go on before others get a turn, and timers with them. */
const TURN_MS = 10;

export class Conn {
  readonly #s: Duplex;
  readonly #held: Buffer[] = [];
  readonly #take: (b: Buffer) => void;
  #size = 0;
  #ended = false;
  #error: ConnError | null = null;
  #wake: () => void = () => {};
  /** Refuses the writes still under way: a stream that is destroyed doesn't always answer for them. */
  readonly #writes = new Set<(e: unknown) => void>();
  /** When a reader last gave others a turn. */
  #turn = performance.now();
  /** Ends when both directions are closed. */
  readonly closed: Promise<void>;

  constructor(s: Duplex) {
    this.#s = s;
    const wake = (): void => this.#wake();
    this.#take = b => {
      if (b.length === 0) return;
      this.#held.push(b);
      if ((this.#size += b.length) >= HELD) s.pause();
      wake();
    };
    s.on("data", this.#take);
    s.on("end", () => { this.#ended = true; wake(); });
    // Always listened for, also when no one waits: an error no one listens for would end the program.
    s.on("error", e => { this.#error ??= connError(e); wake(); });
    this.closed = new Promise(r => s.on("close", () => {
      this.#error ??= this.#ended ? null : new ConnError("Socket closed"); this.#ended = true;
      wake();
      for (const no of [...this.#writes]) no({ code: "ERR_STREAM_DESTROYED" });
      r();
    }));
  }
  get destroyed(): boolean { return this.#s.destroyed; }

  /** The next bytes, at most `max`; null at the end. Waits `ms` at most. */
  async read(max = Infinity, ms = Infinity): Promise<Buffer | null> {
    if (performance.now() - this.#turn > TURN_MS) {
      await new Promise<void>(r => { setImmediate(r); });
      this.#turn = performance.now();
    }
    for (const until = performance.now() + ms; this.#held.length === 0;) {
      if (this.#error) throw this.#error;
      if (this.#ended) return null;
      const left = until - performance.now();
      if (left <= 0) throw new ConnError("Read timed out", "timeout");
      await new Promise<void>(r => {
        const t = left === Infinity ? undefined : setTimeout(r, left);
        this.#wake = () => { clearTimeout(t); r(); };
      });
      this.#wake = () => {};
    }
    const b = this.#held.shift()!, out = b.length <= max ? b : b.subarray(0, max);
    if (b.length > max) this.#held.unshift(b.subarray(max));
    this.#size -= out.length;
    if (this.#size < HELD && !this.#s.destroyed) this.#s.resume();
    return out;
  }
  /** Puts back bytes that were read too many. */
  unread(b: Buffer): void {
    if (b.length === 0) return;
    this.#held.unshift(b);
    this.#size += b.length;
  }
  /** Ends once the system has taken the bytes. */
  write(b: Uint8Array | string): Promise<void> {
    return new Promise((done, failed) => {
      const no = (e: unknown): void => { this.#writes.delete(no); failed(this.#error ?? connError(e)); };
      if (this.#s.destroyed) return no({ code: "ERR_STREAM_DESTROYED" });
      this.#writes.add(no);
      this.#s.write(b, e => { if (e) no(e); else { this.#writes.delete(no); done(); } });
    });
  }
  /** Says that no more comes from this side; the other may go on. */
  end(): void { if (!this.#s.destroyed && !this.#s.writableEnded) this.#s.end(); }
  destroy(): void { this.#s.destroy(); }
  /** Leaves what comes next to another reader. Throws when something came already that would be lost. */
  release(): void {
    if (this.#size > 0) throw new ConnError("unexpected bytes from the proxy");
    this.#s.off("data", this.#take);
  }
}

/** The most bytes of a request's or an answer's head. */
export const MAX_HEAD = 16 * 1024;
/** A head that was read to its end but is refused for how it is written. */
export class BadHead extends ConnError {}
export const HEAD_TOO_LONG = `the request head is over ${MAX_HEAD} bytes`, FOLDED_HEADER = "a header line is folded onto the one before it",
  NO_HEADER_NAME = "a header line has no name or no colon", BAD_HEADER_NAME = "a header name has whitespace or a character a name can't have",
  TWO_AUTHORIZATIONS = "the request has more than one Proxy-Authorization header";

export type Header = readonly [name: string, value: string];
/** The first header of a name, in lower case, or null. */
export const header = (headers: readonly Header[], name: string): string | null => headers.find(([n]) => n.toLowerCase() === name)?.[1] ?? null;
/** RFC 9110 5.6.2: the characters of a token, which a method and a field name are. */
export const isToken = (s: string): boolean => /^[!#$%&'*+.^_`|~0-9A-Za-z-]*$/.test(s);
/** Spaces and tabs off both ends, each in one pass: a pattern would go back over every run of spaces inside. */
export function trimOws(v: string): string {
  let from = 0, to = v.length;
  while (from < to && (v[from] === " " || v[from] === "\t")) from++;
  while (to > from && (v[to - 1] === " " || v[to - 1] === "\t")) to--;
  return v.slice(from, to);
}
/** A Content-Length's number, or -1 unless it is 1 to 18 digits. */
export const contentLength = (v: string): number => { const d = trimOws(v); return d.length <= 18 && /^[0-9]+$/.test(d) ? Number(d) : -1; };

/** The start line and headers of a request or an answer. */
export interface Head { readonly start: string; readonly headers: readonly Header[] }
/** The next head on a connection, or null when it ends before one; what follows the head stays to be read. */
export async function readHead(c: Conn, ms = Infinity): Promise<Head | null> {
  const got = Buffer.allocUnsafe(MAX_HEAD);
  for (let size = 0; ;) {
    const b = await c.read(MAX_HEAD, ms);
    if (b === null) {
      if (size === 0) return null;
      throw new ConnError("connection closed inside the head");
    }
    const from = Math.max(0, size - 3), n = b.copy(got, size), end = got.subarray(0, size + n).indexOf("\r\n\r\n", from, "latin1");
    if (end >= 0) {
      c.unread(b.subarray(end + 4 - size));
      return parseHead(got.toString("latin1", 0, end));
    }
    // One byte past the limit is one too many, wherever the end would have been.
    if (size + b.length > MAX_HEAD) throw new ConnError(`head over ${MAX_HEAD} bytes`);
    size += n;
  }
}
/**
 * Refuses what one reader could take another way than the next: a proxy that joined or stripped such lines could be made to read credentials that the client
 * never sent so.
 */
export function parseHead(text: string): Head {
  const [start = "", ...lines] = text.split("\r\n"), headers: Header[] = [];
  for (const l of lines) {
    if (l === "") continue;
    // RFC 9112 5.2: obsolete line folding is refused, not joined.
    if (/^[ \t]/.test(l)) throw new BadHead(FOLDED_HEADER);
    const colon = l.indexOf(":"), name = l.slice(0, colon);
    if (colon <= 0) throw new BadHead(NO_HEADER_NAME);
    // RFC 9112 5.1: no whitespace between a field name and its colon.
    if (!isToken(name)) throw new BadHead(BAD_HEADER_NAME);
    // Only spaces and tabs are trimmed, so that a control character at a value's end stays for the check that refuses it.
    headers.push([name, trimOws(l.slice(colon + 1))]);
  }
  // Two sets of credentials: whichever was read first would win.
  if (headers.filter(([n]) => n.toLowerCase() === "proxy-authorization").length > 1) throw new BadHead(TWO_AUTHORIZATIONS);
  return { start, headers };
}

const portOf = (u: Uri): number => u.port !== -1 ? u.port : u.scheme?.toLowerCase() === "https" ? 443 : 80;
/** Whether two addresses lead to the same server: scheme, host and port. */
export const sameServer = (a: Uri, b: Uri): boolean => a.host !== null && a.scheme?.toLowerCase() === b.scheme?.toLowerCase()
  && a.host.toLowerCase() === b.host?.toLowerCase() && portOf(a) === portOf(b);
