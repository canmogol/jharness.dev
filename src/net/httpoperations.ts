// api.http and api.fetch (spec 016, D-054). Requests are checked here and sent through the egress proxy and its rules, redirects
// are followed by hand, answers are read up to a cap and returned as text, and every call emits http.request and http.response.
// The events carry headers and bodies only when http.logHeaders or http.logBodies is on, for debugging; secret headers are then
// left out unless http.redactSecrets is off.
import type { HttpSettings } from "../config/httpsettings.ts";
import type { Timeouts } from "../config/timeouts.ts";
import { read as readUri, resolve, UriError, type Uri } from "../config/uri.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { isObject, utf8, type Fields } from "../events/json.ts";
import { isBlank, strip } from "../events/paths.ts";
import type { Kind } from "../security/operation.ts";
import { ConnError, header, sameServer, type Header } from "./conn.ts";
import { DENIED } from "./egressproxy.ts";
import { ForgeClient } from "./forgeclient.ts";
import { Cancelled, client, CONNECT_TIMED_OUT, HttpException, isProxied, limited, NO_PROXY, TimedOut, USER_AGENT } from "./httpclient.ts";
import { pageText, type PageText } from "./pagetext.ts";

const MAX_URL = 8192, MAX_BODY_BYTES = 1 << 20, MAX_HEADERS = 50, MAX_REDIRECTS = 5;
const METHODS = ["DELETE", "GET", "HEAD", "PATCH", "POST", "PUT"], READS = ["GET", "HEAD"], REDIRECTS = [301, 302, 303, 307, 308];
/** Headers the agent may not set: hop-by-hop, framing and the proxy's (AC-02). */
const FORBIDDEN = ["host", "content-length", "connection", "transfer-encoding", "upgrade", "keep-alive", "te", "trailer", "expect"];
const SECRET_HEADERS = ["authorization", "proxy-authorization", "cookie", "set-cookie"],
  SECRET_WORDS = ["token", "key", "secret", "auth", "password", "session"];

/** A checked request. */
export interface Request {
  readonly method: string;
  readonly url: string;
  readonly host: string;
  readonly headers: readonly Header[];
  readonly body: string | null;
  /** In milliseconds. */
  readonly timeout: number;
}
/** The permission kind (AC-04). */
export const kindOf = ({ method }: Request): Kind => READS.includes(method) ? "http" : "http-write";
/** One line for the question, such as POST https://api.example.com/items. */
export const summaryOf = ({ method, url }: Request): string => `${method} ${url}`;
/** Detail for the permission engine; `op` is the "always" rule's key. */
export const detailOf = ({ method, url, host }: Request): Fields => ({ method, url, host, op: `${method} ${host.toLowerCase()}` });

/** An answer read up to the cap, before it is shaped for the model. */
interface Answer {
  readonly status: number;
  readonly url: string;
  readonly headers: readonly Header[];
  readonly contentType: string;
  readonly text: string;
  readonly bytes: number;
  readonly truncated: boolean;
  readonly binary: boolean;
  readonly redirects: number;
}

export class HttpOperations {
  constructor(readonly bus: EventBus, readonly origin: () => Origin, readonly settings: HttpSettings, readonly timeouts: Timeouts) {}

  /** Every git host's pull request API (spec 172), through this session's proxy. */
  forges(): ForgeClient { return new ForgeClient({ maxBytes: this.settings.maxResponseBytes }); }

  // --- Checking (AC-01, AC-02)

  /** Checks an api.http request; a RangeError names the rule. */
  check(req: Fields): Request {
    onlyFields(req, ["body", "headers", "method", "timeoutMs", "url"], "http");
    const m = req["method"] ?? "GET", method = typeof m === "string" ? m.toUpperCase() : "";
    if (!METHODS.includes(method)) throw new RangeError(`"method" must be one of ${METHODS.join(", ")}`);
    const at = urlOf(req), headers = headersOf(req["headers"] ?? null), body = req["body"] ?? null;
    if (body !== null) {
      if (typeof body !== "string") throw new RangeError('"body" must be a string (use JSON.stringify for JSON)');
      if (READS.includes(method)) throw new RangeError(method + ' requests take no "body"');
      if (utf8(body).length > MAX_BODY_BYTES) throw new RangeError(`"body" is over ${MAX_BODY_BYTES} bytes`);
    }
    return { method, ...at, headers, body: body as string | null, timeout: this.#timeout(req) };
  }
  /** Checks an api.fetch request: a GET with the page Accept header. */
  checkFetch(req: Fields): Request {
    onlyFields(req, ["timeoutMs", "url"], "fetch");
    return { method: "GET", ...urlOf(req), headers: [["Accept", "text/html, text/plain;q=0.9, */*;q=0.1"]], body: null, timeout: this.#timeout(req) };
  }
  #timeout(req: Fields): number {
    const t = req["timeoutMs"] ?? null, max = this.timeouts.httpMax;
    if (t === null) return this.timeouts.http;
    if (typeof t !== "number" || !Number.isInteger(t) || t < 1 || t > max) throw new RangeError(`"timeoutMs" must be a whole number from 1 to ${max}`);
    return t;
  }

  // --- Sending (AC-03, AC-05, AC-07, AC-08)

  /** Sends an api.http request and returns its result. */
  async http(r: Request, signal?: AbortSignal): Promise<Fields> {
    const { a } = await this.#send(r, signal);
    return {
      status: a.status, url: a.url, headers: Object.fromEntries(headerMap(a.headers)), contentType: a.contentType,
        body: a.text.slice(0, this.settings.maxChars),
      bytes: a.bytes, truncated: a.truncated || a.text.length > this.settings.maxChars, binary: a.binary,
    };
  }
  /** Sends an api.fetch request and returns the page as text (AC-06). */
  async fetchPage(r: Request, signal?: AbortSignal): Promise<Fields> {
    const max = this.settings.maxChars, { a, page } = await this.#send(r, signal, (a, s) => a.binary ? null
      : /^(text\/html|application\/xhtml\+xml)/i.test(a.contentType) ? pageText(a.text, a.url, max, s) : { title: "", text: a.text });
    if (!page) throw new HttpException(`not a text page (${a.contentType})`);
    const { title, text } = page;
    return { status: a.status, url: a.url, title, text: text.slice(0, max), truncated: a.truncated || text.length > max };
  }

  /** @param read makes a page's text, which the time limit and a cancel cut off too */
  async #send(r: Request, signal?: AbortSignal,
    read?: (a: Answer, signal: AbortSignal) => PageText | Promise<PageText> | null): Promise<{ a: Answer; page: PageText | null }> {
    const from = performance.now(), { logHeaders, logBodies } = this.settings;
    const sent = new Map([["user-agent", USER_AGENT], ...r.headers.map(([n, v]) => [n.toLowerCase(), v] as const)]);
    this.bus.publish(this.origin(), "http.request", { method: r.method, url: r.url, ...logHeaders && { headers: this.#shown(sent) }, ...logBodies
      && r.body !== null && { body: r.body } });
    const done = (a: Answer | null, error?: string): void => {
      this.bus.publish(this.origin(), "http.response", {
        method: r.method, url: a?.url ?? r.url, status: a?.status ?? 0, contentType: a?.contentType ?? "", bytes: a?.bytes ?? 0, truncated: a?.truncated
          ?? false,
        durationMs: Math.trunc(performance.now() - from), redirects: a?.redirects ?? 0, ...error !== undefined && { error },
        ...a && logHeaders && { headers: this.#shown(headerMap(a.headers)) }, ...a && logBodies && !a.binary && { body: a.text },
      });
    };
    try {
      const got = await limited(r.timeout, signal, async s => { const a = await this.#follow(r, s); return { a, page: await read?.(a, s) ?? null }; });
      done(got.a);
      return got;
    } catch (e) {
      const x = e instanceof TimedOut ? new HttpException(`timed out after ${r.timeout} ms`) : e instanceof Cancelled ? new HttpException("cancelled")
        : e as Error;
      done(null, x.message);
      throw x;
    }
  }
  async #follow(r: Request, signal: AbortSignal): Promise<Answer> {
    let { url, headers } = r;
    for (let redirects = 0; ; redirects++) {
      const a = await this.#once({ ...r, headers }, url, redirects, signal), to = header(a.headers, "location");
      if (!REDIRECTS.includes(a.status) || to === null || !READS.includes(r.method)) return a;
      if (redirects === MAX_REDIRECTS) throw new HttpException(`more than ${MAX_REDIRECTS} redirects (last to ${to})`);
      const from = readUri(url);
      try { url = absolute(resolve(from, readUri(strip(to)))).url; }
      catch { throw new HttpException("bad redirect to " + to); }
      const next = readUri(url);
      // Any server may redirect anywhere: what a request proves itself with goes to no one else, and nothing goes from https to http.
      if (from.scheme === "https" && next.scheme !== "https") throw new HttpException("refused a redirect from https to http");
      if (!sameServer(from, next)) headers = headers.filter(([n]) => !isSecret(n));
    }
  }
  async #once(r: Request, url: string, redirects: number, signal: AbortSignal): Promise<Answer> {
    if (!isProxied()) throw new HttpException(NO_PROXY);
    const host = readUri(url).host!, blocked = (): HttpException => new HttpException(`blocked by the network rules: ${host} (see /network list)`);
    try {
      const a = await client().send({ ...r, url }, signal);
      if (a.status === 403 && header(a.headers, DENIED.toLowerCase()) !== null) { a.body.close(); throw blocked(); }
      const { bytes, truncated } = await a.body.take(r.method === "HEAD" ? 0 : this.settings.maxResponseBytes);
      const contentType = strip(header(a.headers, "content-type") ?? ""), binary = !isText(contentType);
      return { status: a.status, url, headers: a.headers, contentType, text: binary ? "" : decode(bytes, contentType), bytes: bytes.length, truncated, binary,
        redirects };
    } catch (e) {
      if (!(e instanceof ConnError)) throw e;
      if (e.kind === "denied") throw blocked();
      if (e.message === CONNECT_TIMED_OUT) throw new HttpException("timed out connecting to " + host);
      if (e.kind === "refused") throw new HttpException(`cannot connect to ${host}${e.message && ": " + e.message}`);
      throw new HttpException(`request to ${host} failed: ${e.kind === "tls" ? "SSLHandshakeException" : "IOException"}: ${e.message}`);
    }
  }
  #shown(headers: ReadonlyMap<string, string>): Fields {
    return Object.fromEntries([...headers].sort(([a], [b]) => a < b ? -1 : 1).map(([n, v]) =>
      [n, this.settings.redactSecrets && isSecret(n) ? "[redacted]" : v]));
  }
}

function onlyFields(req: Fields, allowed: readonly string[], api: string): void {
  for (const f of Object.keys(req)) if (!allowed.includes(f)) throw new RangeError(`${api} does not take "${f}" (takes: ${allowed.join(", ")})`);
}
function urlOf(req: Fields): { url: string; host: string } {
  const u = req["url"];
  if (typeof u !== "string" || isBlank(u)) throw new RangeError('"url" is required: an absolute http or https URL');
  const s = strip(u);
  if (s.length > MAX_URL) throw new RangeError(`"url" is over ${MAX_URL} characters`);
  try { return absolute(readUri(s)); }
  catch (e) { throw e instanceof UriError ? new RangeError('"url" is not a valid URL: ' + e.message) : e; }
}
/** An http or https URL with a host and no user info; the fragment is dropped. */
export function absolute(u: Uri): { url: string; host: string } {
  const scheme = u.scheme?.toLowerCase() ?? "";
  if (scheme !== "http" && scheme !== "https") throw new RangeError('"url" must start with http:// or https://');
  if (u.userInfo !== null) throw new RangeError('"url" may not contain a user name or password');
  if (u.host === null) throw new RangeError('"url" has no host');
  return { url: `${scheme}://${u.authority}${u.path || "/"}${u.query === null ? "" : "?" + u.query}`, host: u.host };
}
function headersOf(h: unknown): Header[] {
  if (h === null) return [];
  if (!isObject(h)) throw new RangeError('"headers" must be an object of name: value strings');
  const all = Object.entries(h), seen = new Set<string>();
  if (all.length > MAX_HEADERS) throw new RangeError(`at most ${MAX_HEADERS} headers`);
  return all.map(([name, v]): Header => {
    const no = (why: string): never => { throw new RangeError(`header ${why}`); }, lower = name.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/.test(name)) no(`name "${name}" is not a valid HTTP token`);
    if (FORBIDDEN.includes(lower) || lower.startsWith("proxy-")) no(`"${name}" is set by JHarness and the proxy, not by agent code`);
    if (seen.has(lower)) no(`"${name}" is given twice`);
    seen.add(lower);
    if (typeof v !== "string") return no(`"${name}" must have a string value`);
    if (/[\r\n\0]/.test(v)) no(`"${name}" contains a line break or NUL`);
    return [name, v];
  });
}

/** Names in lower case and in order; the values of one that comes more than once are joined with ", ". */
export function headerMap(headers: readonly Header[]): Map<string, string> {
  const all = Map.groupBy(headers, ([n]) => n.toLowerCase());
  return new Map([...all].sort(([a], [b]) => a < b ? -1 : 1).map(([n, vs]) => [n, vs.map(([, v]) => v).join(", ")]));
}
/** Whether a header's value is likely a credential. */
export function isSecret(name: string): boolean {
  const n = name.toLowerCase();
  return SECRET_HEADERS.includes(n) || n !== "www-authenticate" && SECRET_WORDS.some(w => n.includes(w));
}

/** Text types (AC-05); a missing type counts as text. */
export function isText(contentType: string): boolean {
  const t = strip(contentType.toLowerCase().split(";", 1)[0]!);
  return t === "" || t.startsWith("text/") || ["application/json", "application/xml", "application/javascript"].includes(t) || t.endsWith("+json")
    || t.endsWith("+xml");
}
/** Java's names for these two. */
const LATIN_1 = new Set(("iso-8859-1 iso8859-1 iso_8859-1 iso_8859_1 iso8859_1 8859_1 iso_8859-1:1987 iso-ir-100 latin1 l1"
  + " ibm-819 ibm819 cp819 819 csisolatin1").split(" "));
const ASCII = new Set(("us-ascii ascii ascii7 iso646-us iso_646.irv:1983 iso_646.irv:1991 ansi_x3.4-1968 ansi_x3.4-1986 646 cp367 ibm367 csascii"
  + " iso-ir-6 us").split(" "));
/** The text of a body in the charset that its type names; UTF-8 when it names none, or one that isn't known. */
export function decode(bytes: Uint8Array, contentType: string): string {
  const named = contentType.split(";").map(strip).find(p => /^charset=/i.test(p)),
    charset = strip((named ?? "charset=utf-8").slice(8).replaceAll('"', "")).toLowerCase();
  const as = (label: string): string => new TextDecoder(label as Bun.Encoding, { ignoreBOM: true }).decode(bytes);
  // To the web's decoder these are other charsets than to Java.
  if (LATIN_1.has(charset)) return Buffer.from(bytes).toString("latin1");
  if (ASCII.has(charset)) return Buffer.from(bytes).toString("latin1").replace(/[\x80-\xff]/g, "\ufffd");
  if (/^(utf-?16|utf_16|unicode|unicodebig)$/.test(charset)) return bytes[0] === 0xff && bytes[1] === 0xfe ? as("utf-16le").slice(1)
    : as("utf-16be").replace(/^\ufeff/, "");
  try { return as(charset); } catch { return as("utf-8"); }
}
