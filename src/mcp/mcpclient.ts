// A small MCP client (spec 037, D-023, D-076): JSON-RPC 2.0 over a stdio server's pipes or a streamable HTTP endpoint. It speaks
// initialize, tools/list and tools/call; it answers a server's ping and refuses its other requests.
import { JsonError, parsing, writing, type Exact, type Fields } from "../events/json.ts";
import { isBlank, strip } from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import { ConnError, header, type Header } from "../net/conn.ts";
import { Cancelled, CONNECT_TIMED_OUT, limited, TimedOut, type HttpClient, type HttpRequest, type HttpResponse } from "../net/httpclient.ts";
import { Cancel } from "../process/cancel.ts";
import { Input, Peer, waiting, withoutCr, type Answer, type Sink } from "../process/serverpipe.ts";
import { answers, asInt, asText, at, cleaning, decoding, has, items, reading, said, type Json } from "../process/serverjson.ts";
import { redact } from "../process/streamredactor.ts";

export const PROTOCOL = "2025-06-18";
/** Longest JSON message accepted from a server, in bytes. */
export const MAX_MESSAGE = 8 << 20;
const TOO_LONG = `the server sent an event longer than ${MAX_MESSAGE >> 20} MiB`;
/** What a list of tools may have in all: a server that never ends its pages can't fill the memory. */
const MAX_PAGES = 50, MAX_TOOLS = 10_000;

/** A failed call: the server's JSON-RPC error, or a broken connection. */
export class McpException extends Error {}
/** Spec 163: the server answered, but not with what MCP expects: an HTTP error, text that isn't JSON, a line too long. */
class BadAnswer extends Error {
  /** @param quoted the server's own text that this quotes, whole, so that it is redacted before the cut */
  constructor(message: string, readonly quoted = "") { super(message); }
  /** The message, with the quoted text's secrets replaced first and only then cut to 80 characters. */
  shown(secrets: readonly string[]): string {
    const q = redact(this.quoted, secrets);
    return this.message + (q.length > 80 ? q.slice(0, 80) + "…" : q).replace(/[\0-\x1f\x7f]/g, " ");
  }
}

/** One way to send messages to a server. */
interface Transport {
  request(id: number, method: string, params: Fields, ms: number, signal?: AbortSignal): Promise<Answer>;
  notify(method: string, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

export class McpClient {
  readonly #to: Transport;
  readonly #secrets: readonly string[];
  #ids = 0;
  /** What the server said of itself. */
  serverInfo: Json;
  private constructor(to: Transport, secrets: readonly string[]) { this.#to = to; this.#secrets = secrets; }

  /**
   * Over a stdio server's pipes: one JSON message per line.
   * @param secrets what this server was given (spec 193): no text it sends back (results, errors, tool lists) shows them
   */
  static stdio(from: ReadableStream<Uint8Array>, to: Sink, secrets: readonly string[] = []): McpClient { return new McpClient(new Stdio(from, to), secrets); }
  /** Over streamable HTTP; `token` is sent as a bearer token, or null. */
  static http(client: HttpClient, url: string, token: string | null, secrets: readonly string[] = token === null ? [] : [token]): McpClient {
    return new McpClient(new Http(client, url, token), secrets);
  }

  /** `initialize`, then `notifications/initialized`. */
  async initialize(ms: number): Promise<Json> {
    const { result } = await this.#call("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "jharness", version: "0.1" } }, ms);
    this.serverInfo = result;
    await this.#guarded(() => this.#to.notify("notifications/initialized", Cancel.current()));
    return result;
  }
  /** Every tool, following `nextCursor`. */
  async listTools(ms: number): Promise<Exact[]> {
    const all: Exact[] = [];
    let cursor: string | null = null, size = 0;
    for (let page = 0; page < MAX_PAGES && all.length < MAX_TOOLS; page++) {
      const r = await this.#call("tools/list", cursor === null ? {} : { cursor }, ms), next = at(r.result, "nextCursor");
      if ((size += r.size) > MAX_MESSAGE) throw new McpException(`the server's list of tools is longer than ${MAX_MESSAGE >> 20} MiB`);
      for (const t of items(at(r.result, "tools"))) {
        if (all.length === MAX_TOOLS) break;
        all.push(t);
      }
      cursor = typeof next === "string" ? next : null;
      if (cursor === null) break;
    }
    return all;
  }
  /** `tools/call`: the result object (`content`, `isError`, `structuredContent`). */
  async callTool(name: string, args: unknown, ms: number): Promise<Json> {
    return (await this.#call("tools/call", { name, arguments: args ?? {} }, ms)).result;
  }
  /** Ends the session; it never fails, as there is nothing to report and the text could quote the server. */
  close(): Promise<void> { return this.#to.close(); }

  /**
   * Every answer and every error passes here, so this is the one place a server's secrets are taken out of what it sends back, before
   * any of it reaches events, the session log or the model.
   */
  #call(method: string, params: Fields, ms: number): Promise<{ result: Json; size: number }> {
    return this.#guarded(async () => {
      let r: Answer;
      try { r = await this.#to.request(++this.#ids, method, params, ms, Cancel.current()); }
      catch (e) {
        if (e instanceof TimedOut || e instanceof ConnError && e.message === CONNECT_TIMED_OUT)
          throw new McpException(`${method} took longer than ${Math.trunc(ms / 1000)} s`);
        throw e instanceof BadAnswer ? new McpException(e.shown(this.#secrets)) : e;
      }
      const m = r.message, clean = async (v: Json): Promise<Json> => v === undefined ? v : inSlices(cleaning(v, this.#secrets));
      if (has(m, "error")) {
        const message = said(asText(await clean(at(m, "error", "message"))));
        throw new McpException(`the server answered ${asInt(at(m, "error", "code"))}: ${message}`);
      }
      return { result: await clean(at(m, "result")), size: r.size };
    });
  }
  /**
   * Every request and notification runs here, so that no error's text leaves the client with a server's secret in it: the HTTP client
   * quotes what the server sent (a status line, a header's name). Each is redacted and thrown as an McpException, with no cause to
   * carry the raw text.
   */
  async #guarded<T>(step: () => Promise<T>): Promise<T> {
    try { return await step(); }
    catch (e) {
      const text = (e as Error).message || (e as Error).name;
      throw new McpException(e instanceof Cancelled ? "interrupted" : said(redact(e instanceof McpException ? text
        : (e instanceof ConnError || e instanceof TimedOut ? "the server closed the connection: " : "the server's answer couldn't be read: ") + text,
          this.#secrets)));
    }
  }
}

/** Newline-delimited JSON over pipes. */
class Stdio implements Transport {
  readonly #peer: Peer;
  constructor(from: ReadableStream<Uint8Array>, to: Sink) {
    this.#peer = new Peer(to, "line");
    void this.#read(Input.of(from)).then(() => "the server's output ended", (e: Error) => e.message || "the server's output broke")
      .then(why => { this.#peer.end(why); });
  }
  async #read(from: Input): Promise<void> {
    for (let l = await from.line(MAX_MESSAGE); l !== null; l = await from.line(MAX_MESSAGE)) {
      if (l.tooLong || l.bytes.length === 0) continue;
      let m: Exact;
      try { m = await inSlices(reading(withoutCr(l.bytes))); }
      catch (e) { if (e instanceof JsonError) continue; throw e; }
      if (!has(m, "method")) this.#peer.answered(m, l.bytes.length);
      // A request from the server: ping is answered; nothing else is offered.
      else if (has(m, "id")) await this.#answer(at(m, "id")!, asText(at(m, "method")));
    }
  }
  #answer(id: Exact, method: string): Promise<void> { return method === "ping" ? this.#peer.reply(id, { result: {} }) : this.#peer.refuse(id, method); }

  async request(id: number, method: string, params: Fields, ms: number, signal?: AbortSignal): Promise<Answer> {
    const p = this.#peer.ask(id, method, params);
    try { return await waiting(p.answer, ms, signal); }
    finally { p.drop(); }
  }
  notify(method: string, signal?: AbortSignal): Promise<void> { return waiting(this.#peer.send(() => ({ method })), NOTIFY_MS, signal); }
  close(): Promise<void> { this.#peer.close(); return Promise.resolve(); }
}
/** The longest wait for a notification to be taken, and for a session to be ended. */
const NOTIFY_MS = 30_000, END_MS = 5000;

/** Streamable HTTP: each message is a POST; the answer is JSON or a server-sent event stream. */
class Http implements Transport {
  readonly #http: HttpClient;
  readonly #url: string;
  readonly #token: string | null;
  #session: string | null = null;
  /** Spec 168: the protocol version the server answered to initialize, sent on every later request; null before. */
  #version: string | null = null;
  constructor(http: HttpClient, url: string, token: string | null) { this.#http = http; this.#url = url; this.#token = token; }

  /** What every request carries besides what is its own. */
  #headers(...own: Header[]): Header[] {
    return [...own, ...this.#token === null ? [] : [["Authorization", "Bearer " + this.#token] as const],
      ...this.#session === null ? [] : [["Mcp-Session-Id", this.#session] as const],
      ...this.#version === null ? [] : [["MCP-Protocol-Version", this.#version] as const]];
  }
  async #post(m: Fields, signal: AbortSignal): Promise<HttpResponse> {
    const body = (await inSlices(writing({ jsonrpc: "2.0", ...m }), signal)).join("");
    const request: HttpRequest = { method: "POST", url: this.#url,
      headers: this.#headers(["Content-Type", "application/json"], ["Accept", "application/json, text/event-stream"]), body };
    return this.#http.send(request, signal);
  }
  #refused(r: HttpResponse): BadAnswer | null {
    return Math.trunc(r.status / 100) === 2 ? null : new BadAnswer(`the server answered HTTP ${r.status} (${this.#url})`);
  }

  request(id: number, method: string, params: Fields, ms: number, signal?: AbortSignal): Promise<Answer> {
    // Spec 163: the body gets what the head left of the call's time.
    return limited(ms, signal, async cut => {
      const r = await this.#post({ id, method, params }, cut);
      try {
        this.#session = header(r.headers, "mcp-session-id") ?? this.#session;
        const no = this.#refused(r);
        if (no) throw no;
        const a = (header(r.headers, "content-type") ?? "").startsWith("text/event-stream") ? await event(r, id, cut) : await whole(r, cut);
        if (method === "initialize") {
          // Spec 168: later requests carry the version the server answered (the transport's MCP-Protocol-Version).
          const v = at(a.message, "result", "protocolVersion");
          this.#version = typeof v === "string" && !isBlank(v) ? v : PROTOCOL;
        }
        return a;
      } finally { r.body.close(); }
    });
  }
  async notify(method: string, signal?: AbortSignal): Promise<void> {
    await limited(NOTIFY_MS, signal, async cut => {
      const r = await this.#post({ method }, cut), no = this.#refused(r);
      r.body.close();
      if (no) throw no;
    });
  }
  async close(): Promise<void> {
    if (this.#session === null) return;
    const request: HttpRequest = { method: "DELETE", url: this.#url, headers: this.#headers() };
    try { await limited(END_MS, undefined, async cut => (await this.#http.send(request, cut)).body.close()); }
    catch { /* the server forgets the session on its own */ }
  }
}

async function parsed(text: string, cut: AbortSignal): Promise<Answer> {
  try { return { message: await inSlices(parsing(text), cut), size: text.length }; }
  catch (e) { throw e instanceof JsonError ? new BadAnswer("the server's answer is not JSON: ", text.slice(0, 65_536)) : e; }
}
async function whole(r: HttpResponse, cut: AbortSignal): Promise<Answer> {
  return parsed(await inSlices(decoding((await r.body.take(MAX_MESSAGE)).bytes), cut), cut);
}
/** How many parts of an event's data are joined at a time: a server may send each character on a line of its own. */
const JOINED = 1024;
/** The first event whose data is the answer to `id`. */
async function event(r: HttpResponse, id: number, cut: AbortSignal): Promise<Answer> {
  const from = new Input(() => r.body.read());
  let parts: string[] = [], few: string[] = [], length = 0;
  const take = async (): Promise<Answer> => {
    const text = parts.join("") + few.join("");
    [parts, few, length] = [[], [], 0];
    return parsed(text, cut);
  };
  const isFor = (m: Exact): boolean => { const x = at(m, "id"); return (typeof x === "string" || typeof x === "boolean" ? asInt(x, -1) : answers(x)) === id; };
  for (let l = await from.line(MAX_MESSAGE); l !== null; l = await from.line(MAX_MESSAGE)) {
    const line = l.tooLong ? "" : await inSlices(decoding(withoutCr(l.bytes)), cut);
    if (l.tooLong || length + line.length > MAX_MESSAGE) throw new BadAnswer(TOO_LONG);
    if (line.startsWith("data:")) {
      const data = strip(line.slice(5));
      few.push(data);
      length += data.length;
      if (few.length === JOINED) { parts.push(few.join("")); few = []; }
    } else if (line === "" && length > 0) {
      const a = await take();
      if (!has(a.message, "method") && isFor(a.message)) return a;
    }
  }
  if (length > 0) {
    const a = await take();
    if (isFor(a.message)) return a;
  }
  throw new ConnError("the event stream ended without an answer");
}

/** The texts of a result's content. */
export const texts = (result: Json): string[] =>
  [...items(at(result, "content"))].filter(c => asText(at(c, "type")) === "text").map(c => asText(at(c, "text")));
