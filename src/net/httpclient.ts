// The only HTTP client (constitution Article V): HTTP/1.1, always through the session's egress proxy.
//
// It is written on plain sockets because Bun's fetch goes around the proxy that it is given when NO_PROXY names the host, sends
// other text than the URL that was checked, and trusts any server under NODE_TLS_REJECT_UNAUTHORIZED=0. Nothing here reads the
// environment, and there is no way to connect to anything but the proxy. Redirects are the caller's to follow, answers are
// given as they came, never unpacked, and each request has a connection of its own.
import { connect as dial, type Socket } from "node:net";
import { connect as secure } from "node:tls";
import { trim } from "../config/units.ts";
import { read as readUri, type Uri } from "../config/uri.ts";
import { SYSTEM } from "../events/clock.ts";
import { utf8 } from "../events/json.ts";
import { VERSION } from "../events/version.ts";
import { Caller } from "../security/permissions.ts";
import { parse as parseAddress } from "./address.ts";
import { Conn, ConnError, connError, header, isToken, readHead, type Header } from "./conn.ts";
import { basic, NO_HALF_CLOSE, type Credentials, type ProxyAddress } from "./egressproxy.ts";

export interface HttpRequest {
  readonly method: string;
  /** Sent as it is, but that characters beyond ASCII are escaped. */
  readonly url: string;
  readonly headers: readonly Header[];
  readonly body?: string | null;
}
export interface HttpResponse {
  readonly status: number;
  /** With names in lower case, in the order they came. */
  readonly headers: readonly Header[];
  /** Must be read to its end or closed. */
  readonly body: Body;
}
export interface HttpClient {
  /** Ends when the answer's head is there. The signal cuts the request off at any time, also while the body is read; its reason is then what is thrown. */
  send(r: HttpRequest, signal?: AbortSignal): Promise<HttpResponse>;
}
export const USER_AGENT = "JHarness/" + VERSION;
export const NO_PROXY = "no egress proxy in this session, so no request can be sent";
/** What the message of a refused tunnel says before the proxy's status. */
export const TUNNEL_FAILED = "Tunnel failed, got: ";
const CONNECT_TIMEOUT_MS = 10_000;
export const CONNECT_TIMED_OUT = "HTTP connect timed out";
/** The most an answer's head may have, as in the original. */
const MAX_ANSWER_HEAD = 384 * 1024;
/** The most interim answers before the real one. */
const MAX_INTERIM = 20;

/** A call that failed after its request was checked (spec 016); the message is shown to the model. */
export class HttpException extends Error {
  /**
   * @param status the HTTP status that refused the request, such as GitHub's 401 or 403, or 0
   * @param pastDeadline whether this is the call's own deadline passing, not a failure whose words mention a timeout
   */
  constructor(message: string, readonly status = 0, readonly pastDeadline = false) { super(message); }
}
export class TimedOut extends Error {}
export class Cancelled extends Error {}
/** Runs `call` with a signal that cuts it off after `ms`, with a TimedOut, or when the caller's own signal aborts, with a Cancelled. */
export async function limited<T>(ms: number, signal: AbortSignal | undefined, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const cut = new AbortController(), stop = (): void => cut.abort(new Cancelled("cancelled"));
  if (signal?.aborted) throw new Cancelled("cancelled");
  if (!(ms > 0)) throw new TimedOut("timed out");
  const cancel = SYSTEM.after(ms, () => cut.abort(new TimedOut("timed out")));
  signal?.addEventListener("abort", stop, { once: true });
  try { return await call(cut.signal); }
  finally { cancel(); signal?.removeEventListener("abort", stop); }
}

type Proxy = { readonly address: ProxyAddress; readonly credentials: Credentials; readonly callers: ((caller: string) => Credentials) | null };
let current: Proxy | null = null;
/** Called when a session's egress proxy starts; clients made from then on use it. `callers` gives the credentials for an agent other than main, or a plugin. */
export function useProxy(address: ProxyAddress, credentials: Credentials,
  callers: ((caller: string) => Credentials) | null = null): void { current = { address, credentials, callers }; }
/** Called when that proxy closes; a newer session's proxy is left alone. */
export function stopProxy(address: ProxyAddress): void { if (current?.address.port === address.port) current = null; }
export const isProxied = (): boolean => current !== null;

/** A client whose connections carry the credentials of the caller that makes it, so that the proxy's questions name who asks. */
export function client(): HttpClient {
  const proxy = current, caller = Caller.current();
  if (!proxy) return { send: () => Promise.reject(new ConnError(NO_PROXY, "refused")) };
  const auth = basic(caller !== "main" && proxy.callers ? proxy.callers(caller) : proxy.credentials);
  return { send: (r, signal) => send(proxy.address, auth, r, signal) };
}

async function send(proxy: ProxyAddress, auth: string, r: HttpRequest, signal?: AbortSignal): Promise<HttpResponse> {
  const u = readUri(r.url), head = requestHead(r, u, auth);
  signal?.throwIfAborted();
  const line = new Line(signal);
  try {
    let c = await line.open(proxy);
    if (u.scheme!.toLowerCase() === "https") {
      const to = `${u.host}:${u.port < 0 ? 443 : u.port}`;
      await c.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\nProxy-Authorization: ${auth}\r\n${NO_HALF_CLOSE}: 1\r\n\r\n`);
      const said = await readHead(c), status = said?.start.split(" ")[1] ?? "nothing";
      if (status !== "200") throw new ConnError(TUNNEL_FAILED + status, status === "403" ? "denied" : "io");
      c = await line.secure(u.host!.replace(/^\[(.*)\]$/, "$1"));
    }
    await c.write(head);
    if (r.body) await c.write(utf8(r.body));
    for (let n = 0; ; n++) {
      if (n > MAX_INTERIM) throw new ConnError(`more than ${MAX_INTERIM} interim answers`);
      const a = await answer(c);
      // An interim answer, such as 100 Continue, comes before the real one.
      if (a.status >= 200) return { ...a, body: new Body(c, line, framing(r.method, a)) };
    }
  } catch (e) { throw line.close(e); }
}

/** The one connection of a request, whatever it is wrapped in, and what cuts it off. */
class Line {
  readonly #signal: AbortSignal | undefined;
  #socket: Socket | undefined;
  #conn: Conn | undefined;
  readonly #cut = (): void => {
    // A reset, as the proxy takes a plain end for a client that has only said all it has to say: it would then keep its connection
    // to a server that says nothing, such as a model that is still thinking.
    if (this.#signal?.aborted) this.#socket?.resetAndDestroy();
    this.#conn?.destroy();
    this.#socket?.destroy();
  };
  constructor(signal?: AbortSignal) {
    this.#signal = signal;
    signal?.addEventListener("abort", this.#cut, { once: true });
  }
  open(at: ProxyAddress): Promise<Conn> {
    const s = this.#socket = dial({ ...at, noDelay: true }), c = this.#conn = new Conn(s);
    return this.#ready(s, "connect", c, "refused");
  }
  /** Goes on with TLS, for a server that proves to be `host`. */
  async secure(host: string): Promise<Conn> {
    this.#conn!.release();
    const s = secure({ socket: this.#socket!, host, ...parseAddress(host) ? {} : { servername: host }, ALPNProtocols: ["http/1.1"] }),
      c = this.#conn = new Conn(s);
    await this.#ready(s, "secureConnect", c, "tls");
    // Told once more by the socket itself, as the environment can turn the check off that ends the handshake.
    if (s.authorized !== true) throw new ConnError(`the server's certificate isn't trusted: ${s.authorizationError}`, "tls");
    return c;
  }
  #ready(s: Socket, event: string, c: Conn, kind: ConnError["kind"]): Promise<Conn> {
    return new Promise((done, failed) => {
      const no = (e: unknown): void => { clearTimeout(t); failed(connError(e, kind)); };
      const t = setTimeout(() => no(new ConnError(CONNECT_TIMED_OUT, kind)), CONNECT_TIMEOUT_MS);
      s.once(event, () => { clearTimeout(t); done(c); });
      s.once("error", no);
      void c.closed.then(() => no(new ConnError(kind === "tls" ? "Remote host terminated the handshake" : "Socket closed", kind)));
    });
  }
  /** Ends the connection; the answer is what to throw for `e`: the signal's reason if that is what ended it. */
  close(e?: unknown): unknown {
    this.#cut();
    this.#signal?.removeEventListener("abort", this.#cut);
    return this.#signal?.aborted ? this.#signal.reason : e;
  }
}

/** Throws a RangeError for a request that can't be sent, before anything is; its message has no header's value, which may be a secret. */
export function check(r: HttpRequest): void { requestHead(r, readUri(r.url), ""); }
/** The request as it goes out. */
function requestHead({ method, headers, body }: HttpRequest, u: Uri, auth: string): Buffer {
  const tls = u.scheme?.toLowerCase() === "https";
  if (!tls && u.scheme?.toLowerCase() !== "http") throw new RangeError("invalid URI scheme " + u.scheme);
  if (u.host === null) throw new RangeError("unsupported URI: no host");
  if (method === "" || !isToken(method)) throw new RangeError(`illegal method "${method}"`);
  for (const [n, v] of headers) {
    if (n === "" || !isToken(n)) throw new RangeError(`invalid header name: "${n}"`);
    if (!/^[\t\x20-\x7e\x80-\xff]*$/.test(v)) throw new RangeError(`invalid value of the header "${n}"`);
  }
  const host = u.host + (u.port < 0 || u.port === (tls ? 443 : 80) ? "" : ":" + u.port), path = escaped((u.path || "/") + (u.query ? "?" + u.query : ""));
  const length = body ? utf8(body).length : /^(POST|PUT|PATCH)$/.test(method) ? 0 : null;
  const lines = [
    `${method} ${tls ? "" : "http://" + host}${path} HTTP/1.1`, "Host: " + host, ...tls ? [] : ["Proxy-Authorization: " + auth],
    ...length === null ? [] : ["Content-Length: " + length], "Connection: close", ...header(headers, "user-agent") === null ? ["User-Agent: " + USER_AGENT]
      : [],
    // As the original sends them: a character beyond ASCII is a question mark.
    ...headers.map(([n, v]) => `${n}: ${v.replace(/[^\0-\x7f]/g, "?")}`),
  ];
  return Buffer.from(lines.join("\r\n") + "\r\n\r\n", "latin1");
}
const escaped = (s: string): string => s.replace(/[^\0-\x7f]+/g, x => utf8(x.normalize("NFC")).toHex().replace(/../g, h => "%" + h.toUpperCase()));

/** Reads an answer's status line and headers, as leniently as the original: lines may end with LF alone, and a folded one is joined. */
async function answer(c: Conn): Promise<Omit<HttpResponse, "body">> {
  const bad = (why: string): never => { throw new ConnError(why); };
  let text = "";
  for (let end: RegExpExecArray | null = null; !end;) {
    const b = await c.read();
    if (b === null) return bad(text === "" ? "HTTP/1.1 header parser received no bytes" : "EOF reached while reading");
    const more = /\n\r?\n/g;
    more.lastIndex = Math.max(0, text.length - 2);
    text += b.toString("latin1");
    end = more.exec(text);
    if (end) {
      // A byte is a character here, and the end is always in what came last.
      c.unread(b.subarray(b.length - (text.length - more.lastIndex)));
      text = text.slice(0, end.index);
    }
    if (text.length > MAX_ANSWER_HEAD) bad(`Header size too big: ${text.length} > ${MAX_ANSWER_HEAD}`);
  }
  const [start = "", ...lines] = text.replace(/\r?\n[ \t]/g, " ").split(/\r?\n/), status = /^HTTP\/1\...([1-9][0-9]{2})/.exec(start);
  if (!status) return bad(`Invalid status line: "${start.replace(/\r$/, "")}"`);
  const headers = lines.flatMap((l): Header[] => {
    const at = l.indexOf(":"), name = l.slice(0, at), value = trim(l.slice(at + 1).replace(/\t/g, " "));
    if (at <= 0) return [];
    if (!isToken(name)) bad(`Invalid header name "${name}"`);
    if (/[\0-\x1f\x7f]/.test(value)) bad(`Invalid header value of "${name.toLowerCase()}"`);
    return [[name.toLowerCase(), value]];
  });
  return { status: Number(status[1]), headers };
}

/** How a body ends: after so many bytes, with a last chunk, or with the connection. */
type Framing = number | "chunked" | "close";
function framing(method: string, { status, headers }: Omit<HttpResponse, "body">): Framing {
  if (method === "HEAD" || status === 204 || status === 304) return 0;
  const coding = header(headers, "transfer-encoding"), length = header(headers, "content-length");
  if (coding !== null) return coding.toLowerCase() === "chunked" ? "chunked" : (() => { throw new ConnError("invalid content"); })();
  return length !== null && /^[0-9]{1,15}$/.test(length) ? Number(length) : "close";
}
/** An answer's body, read piece by piece; no more is taken from the server than is read. */
export class Body implements AsyncIterable<Buffer> {
  readonly #c: Conn;
  readonly #line: Line;
  readonly #framing: Framing;
  /** Bytes still to come of the body or the chunk. */
  #left: number;
  #got = 0;
  #done = false;
  constructor(c: Conn, line: Line, framing: Framing) {
    this.#c = c;
    this.#line = line;
    this.#framing = framing;
    this.#left = typeof framing === "number" ? framing : 0;
    if (framing === 0) this.close();
  }
  /** The next bytes, or null at the end. */
  async read(): Promise<Buffer | null> {
    if (this.#done) return null;
    try {
      if (this.#framing === "chunked" && this.#left === 0 && !await this.#chunk() || this.#framing === this.#got) { this.close(); return null; }
      const b = await this.#c.read(this.#framing === "close" ? Infinity : this.#left);
      if (b === null) {
        if (this.#framing !== "close") throw new ConnError(this.#framing === "chunked" ? "chunked transfer encoding, state: READING_DATA"
          : `fixed content-length: ${this.#framing}, bytes received: ${this.#got}`);
        this.close();
        return null;
      }
      this.#got += b.length;
      this.#left -= b.length;
      return b;
    } catch (e) {
      this.#done = true;
      throw this.#line.close(e);
    }
  }
  /** Reads the next chunk's size; false after the last. */
  async #chunk(): Promise<boolean> {
    if (this.#got > 0 && await this.#text() !== "") throw new ConnError("CR expected");
    const size = /^([0-9a-fA-F]{1,8})([;\s].*)?$/.exec(await this.#text());
    if (!size) throw new ConnError("invalid chunk header");
    this.#left = parseInt(size[1]!, 16);
    // What may follow the last chunk is of no use here.
    if (this.#left === 0) for (let i = 0; await this.#text() !== ""; i++) if (i > 100) throw new ConnError("too many trailers");
    return this.#left > 0;
  }
  /** A line of the framing, without its end. */
  async #text(): Promise<string> {
    let s = "";
    for (;;) {
      const b = await this.#c.read();
      if (b === null) throw new ConnError("chunked transfer encoding, state: READING_LENGTH");
      const at = b.indexOf(10);
      s += b.toString("latin1", 0, at < 0 ? b.length : at);
      if (at >= 0) this.#c.unread(b.subarray(at + 1));
      if (s.length > 2050) throw new ConnError("Chunk header size too long: " + s.length);
      if (at >= 0) return s.replace(/\r$/, "");
    }
  }
  /** Up to `limit` bytes of it, and whether there were more; the rest isn't read. */
  async take(limit: number): Promise<{ bytes: Buffer; truncated: boolean }> {
    // One buffer that grows: a server may send each byte as a chunk of its own, and a Buffer for each would take 200 times the body.
    let all = Buffer.allocUnsafeSlow(Math.min(limit, 16 * 1024)), size = 0;
    for (let b = await this.read(); b !== null; b = await this.read()) {
      const to = Math.min(limit, size + b.length);
      if (to > all.length) {
        const more = Buffer.allocUnsafeSlow(Math.min(limit, Math.max(to, 2 * all.length)));
        all.copy(more, 0, 0, size);
        all = more;
      }
      b.copy(all, size, 0, to - size);
      if (size + b.length > limit) { this.close(); return { bytes: all, truncated: true }; }
      size = to;
    }
    return { bytes: all.subarray(0, size), truncated: false };
  }
  /** Ends the connection; what wasn't read is lost. */
  close(): void {
    this.#done = true;
    this.#line.close();
  }
  async *[Symbol.asyncIterator](): AsyncGenerator<Buffer, void, undefined> {
    try { for (let b = await this.read(); b !== null; b = await this.read()) yield b; }
    finally { this.close(); }
  }
}
