// The HTTP, retry, event and error handling that both providers share. API keys never reach events.
import { MINUTE } from "../config/units.ts";
import { parse as parseUri } from "../config/uri.ts";
import { ANTHROPIC, cacheTtl, type CacheTtl, type ModelProfile } from "../config/modelprofiles.ts";
import type { ModelPrice } from "../config/modelprice.ts";
import type { Lookup } from "../config/secrets.ts";
import type { BodyLog, Exchange } from "../events/bodylog.ts";
import { NONE as NOT_LOGGED, MAX_BODY } from "../events/bodylog.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { SYSTEM, type HostClock } from "../events/clock.ts";
import { JsonError, parse, parseExact, write, writing, type Fields } from "../events/json.ts";
import { isBlank, strip } from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import { ConnError, header, type Header } from "../net/conn.ts";
import { DENIED } from "../net/egressproxy.ts";
import { Cancelled, check, client, CONNECT_TIMED_OUT, TimedOut, TUNNEL_FAILED, type Body, type HttpClient, type HttpRequest,
  type HttpResponse } from "../net/httpclient.ts";
import * as Probe from "./contextprobe.ts";
import * as Events from "./modelevents.ts";
import { Declined, DECLINED, estimate, ModelException, ModelProvider, systemText, type ChatReply, type ChatRequest, type OnDelta, type OnText } from "./modelprovider.ts";
import { ReplyEnd } from "./replyend.ts";

/** Waits before a retry (spec 020); false when the wait ended because the request was cancelled. Tests give one that doesn't wait. */
export type RetryWait = (ms: number) => Promise<boolean>;
export interface Options {
  /** For tests; null for the real wait, which `cancel` ends. */
  readonly waiter?: RetryWait | null;
  /** Spec 206 (D-235): the session's body log, used only when the profile's logBodies is on. */
  readonly bodies?: BodyLog | null;
  /** Spec 183 (D-219): what the retry back-off and a server's retry-after read. */
  readonly clock?: HostClock;
  /** Whether the session is offline (D-055), so that a request the egress proxy refused says so. */
  readonly offline?: boolean;
}

/** One failed request that may be sent again; `stream` decides. */
class Failure extends Error {
  constructor(message: string, readonly reason: string, readonly retryable: boolean, readonly retryAfter: number | null = null) { super(message); }
}
/** The server sent nothing for the response timeout, after its answer had started. */
class Stalled extends Error {}
/** The message a retry wait ends with when the user switched models (spec 171). */
export const SWITCHED = "stopped waiting to retry: switched to another model";
/** The most of an error's body that is read for its message. */
const ERROR_HEAD = 4096;
/** An error body that has no message, as the user reads it: with its numbers as they came, and only its start when it is long. */
export const shown = (text: string): string => text.length <= ERROR_HEAD ? write(parseExact(text)) : text.slice(0, ERROR_HEAD) + "…";

export abstract class HttpProvider extends ModelProvider {
  readonly #http: HttpClient = client();
  readonly #waiter: RetryWait;
  readonly #bodies: BodyLog | null;
  readonly #clock: HostClock;
  readonly #offline: boolean;
  #cut = new AbortController();
  #cancelled = false;
  #closed = false;
  /** Cuts off the question for the model's context, which is no part of a call: one may be under way. */
  #asking: AbortController | null = null;
  /** Spec 171: ends the retry wait that is under way; its answer says whether the request goes on. */
  #endWait: ((goOn: boolean) => void) | null = null;
  #pausing = false;
  #abandoned = false;
  /** Whether an answer began to come since `stream` was called. */
  #streamed = false;
  /** Spec 214: the model that the last response said answered it, or null when the provider doesn't say. */
  protected answeredBy: string | null = null;

  constructor(readonly profile: ModelProfile, readonly bus: EventBus, readonly origin: () => Origin, readonly env: Lookup, o: Options = {}) {
    super();
    this.#waiter = o.waiter ?? (ms => this.#pause(ms));
    this.#bodies = profile.logBodies ? o.bodies ?? null : null;
    this.#clock = o.clock ?? SYSTEM;
    this.#offline = o.offline ?? false;
  }
  override get provider(): string { return this.profile.provider; }
  override get model(): string { return this.profile.model; }
  /** Whether it sends nothing any more. */
  get closed(): boolean { return this.#closed; }
  /**
   * Spec 066 and 109: the profile's contextWindow when it is set, else what the server reported, else the default. A server that
   * reports less than the profile says wins, since longer requests would fail.
   */
  override get contextWindow(): number { return Probe.window(this.profile, Probe.reported(this.profile)); }
  override get maxTokens(): number { return this.profile.maxTokens; }
  override get summaryTokens(): number { return this.profile.summaryTokens; }
  override get price(): ModelPrice | null { return this.profile.price; }
  override get compactAt(): number { return this.profile.compactAt; }
  override get compactBelowTier(): boolean { return this.profile.compactBelowTier; }
  override get cacheTtl(): CacheTtl | null { return cacheTtl(this.profile); }

  abstract readonly endpoint: string;
  /** The headers besides content-type and accept; throws a ModelException when a key is needed and missing. */
  protected abstract headers(): Header[];
  /** The request's JSON body. */
  abstract body(req: ChatRequest): Fields;
  /** Reads the event stream; `delta` gets each part of the reply, and reading ends once it says no; `thinking` gets each part of the thinking. */
  abstract parse(body: AsyncIterable<Uint8Array>, delta: OnText, thinking: OnDelta, req: ChatRequest): Promise<ChatReply>;
  /** The message from an error body, whose text is `text`. */
  abstract errorMessage(body: unknown, text: string): string;
  /** Asks the server for the model's context. */
  protected abstract probe(o: Probe.Asking): Promise<Probe.Found | null>;
  /** What the user reads of the context window: what the server reported and the profile sets, or that nothing is known. */
  protected abstract contextNote(found: Probe.Found | null, window: number): string | null;
  /** Spec 205: the TTL this request's cache breakpoints carry, or null when it marks none. */
  protected ttl(req: ChatRequest): CacheTtl | null { return req.cache ? this.cacheTtl : null; }

  protected apiKey(required: boolean): string | null {
    const { apiKeyEnv, name } = this.profile;
    if (apiKeyEnv === null) {
      if (required) throw new ModelException(`profile ${name} needs "apiKeyEnv"`);
      return null;
    }
    const k = this.env(apiKeyEnv);
    if (k === null || k === undefined || isBlank(k)) {
      if (required) throw new ModelException(`set the environment variable ${apiKeyEnv} for model profile ${name}`);
      return null;
    }
    // Said here, as the client's own message would show the key.
    if (!/^[\t\x20-\x7e\x80-\xff]*$/.test(k)) throw new ModelException(`the key in ${apiKeyEnv} for model profile ${name} has a character that can't be sent, such as a line end`);
    return k;
  }

  override cancel(): void {
    this.#cancelled = true;
    this.#endWait?.(false);
    this.#cut.abort(new Cancelled("cancelled"));
    this.#asking?.abort(new Cancelled("cancelled"));
  }
  override get retrying(): boolean { return this.#pausing && !this.#abandoned && !this.#cancelled; }
  override abandonRetry(): boolean {
    if (!this.retrying) return false;
    this.#abandoned = true;
    this.#endWait?.(false);
    return true;
  }
  /** Spec 169: a call in flight fails, and none should be. Nothing is sent any more. */
  override close(): void {
    this.#closed = true;
    this.#endWait?.(true);
    this.#cut.abort(new ConnError("closed"));
    this.#asking?.abort(new Cancelled("closed"));
  }

  /** Spec 171: the host and port of baseUrl, which names the server to the user; never the path or a user part. */
  get #server(): string {
    const u = parseUri(this.profile.baseUrl);
    return !u?.host ? "" : u.host + (u.port >= 0 ? ":" + u.port : "");
  }
  #publish(type: Parameters<EventBus["publish"]>[1], body: Fields): void { this.bus.publish(this.origin(), type, body); }

  override async stream(req: ChatRequest, onDelta: OnDelta): Promise<ChatReply> {
    this.#cancelled = this.#abandoned = this.#pausing = this.#streamed = false;
    const { retries, retryMaxWait, name } = this.profile, attempts = retries + 1;
    let last: Failure | null = null, tried = 0;
    try {
      for (let n = 1; ; n++, last = null) {
        try {
          const r = await this.#attempt(req, onDelta, n), by = this.answeredBy;
          this.#publish("model.completed", {
            ...Events.completed(this.provider, this.model, r, this.price, this.ttl(req)),
            // Spec 214: the model that answered, when the response names another one (a safeguard's fallback).
            ...by && !by.startsWith(this.model) && { answeredBy: by },
          });
          // Without this a refused request looks like an empty answer.
          if (DECLINED.includes(r.stopReason)) {
            last = new Failure(`the model declined to answer (stop reason: ${r.stopReason})`, "declined: " + r.stopReason, false);
            tried = n;
            throw new Declined(last.message);
          }
          return r;
        } catch (e) {
          if (!(e instanceof Failure)) throw e;
          last = e;
        }
        const f: Failure = last;
        tried = n;
        if (this.#cancelled) throw new ModelException("interrupted");
        const gaveUp = n > 1 ? ` (gave up after ${n} attempts)` : "";
        if (!f.retryable || n >= attempts || this.#closed) throw new ModelException(f.message + gaveUp);
        if (f.retryAfter !== null && f.retryAfter > retryMaxWait)
          throw new ModelException(`${f.message}; the server asks to wait ${seconds(f.retryAfter)}, longer than retryMaxWait (${seconds(retryMaxWait)})${gaveUp}`);
        const waitMs = f.retryAfter ?? backoff(n, retryMaxWait);
        this.#publish("model.retry", {
          provider: this.provider, model: this.model, profile: name, attempt: n + 1, attempts, waitMs, reason: f.reason, message: f.message, server: this.#server,
          ...f.retryAfter !== null && { fromServer: true },
        });
        let waited: boolean;
        this.#pausing = true;
        try { waited = await this.#waiter(waitMs); }
        finally { this.#pausing = false; }
        if (this.#abandoned) {
          // Spec 171: the user switched models; the next attempt goes to the new one.
          last = null;
          throw new ModelException(SWITCHED);
        }
        if (!waited) throw new ModelException("interrupted");
        if (this.#closed) throw new ModelException(f.message);
      }
    } catch (e) {
      // Spec 171: with the last failed request's reason and how many attempts were made, so that the user reads what failed.
      if (e instanceof ModelException) e.streamed = this.#streamed;
      if (e instanceof ModelException) this.#publish("model.error", {
        provider: this.provider, message: e.message, profile: name, server: this.#server, ...last && { reason: last.reason, attempts: tried },
      });
      throw e;
    }
  }
  /** Waits, so that `cancel` and `abandonRetry` end it at once. */
  async #pause(ms: number): Promise<boolean> {
    if (this.#cancelled || this.#abandoned) return false;
    const { promise, resolve } = Promise.withResolvers<boolean>(), cancel = this.#clock.after(ms, () => resolve(true));
    this.#endWait = resolve;
    try { return await promise; }
    finally { cancel(); this.#endWait = null; }
  }

  /** Sends the request once. Nothing that was streamed to the user is ever sent again. */
  async #attempt(req: ChatRequest, onDelta: OnDelta, attempt: number): Promise<ChatReply> {
    const cut = this.#cut = new AbortController(), ttl = this.ttl(req), { name } = this.profile;
    const requested: Fields = {
      provider: this.provider, model: this.model, profile: name, messages: req.messages.length, attempt,
      // Spec 205: the TTL every cache breakpoint of this request carries.
      ...ttl !== null && { cacheTtl: ttl },
    };
    let r: HttpRequest;
    try {
      const body = (await inSlices(writing(this.body(req)))).join("");
      r = { method: "POST", url: this.endpoint, headers: [...this.headers(), ["content-type", "application/json"], ["accept", "text/event-stream"]], body };
      check(r);
    } catch (e) {
      this.#publish("model.request", requested);
      throw e instanceof RangeError ? new ModelException(e.message) : e;
    }
    // Spec 206: the request line is written before the request is sent.
    const ex = await this.#logged(r, attempt), id = ex.id === null ? {} : { bodyId: ex.id };
    this.#publish("model.request", { ...requested, ...id });
    try {
      const done = await this.#exchange(r, ex, id, req, onDelta, attempt, cut);
      await ex.ended(done.usageEstimated ? "closed" : "complete");
      return done;
    } catch (e) {
      await ex.ended(this.#cancelled ? "cancelled" : "error", (e as Error).message);
      throw e;
    }
  }
  #logged(r: HttpRequest, attempt: number): Promise<Exchange> {
    if (!this.#bodies) return Promise.resolve(NOT_LOGGED);
    const key = this.apiKey(false);
    return this.#bodies.request({ agent: this.origin().agent, profile: this.profile.name, attempt, method: r.method, url: r.url, headers: r.headers,
      body: r.body ?? null, secrets: key === null ? [] : [key] });
  }

  async #exchange(r: HttpRequest, ex: Exchange, id: Fields, req: ChatRequest, onDelta: OnDelta, attempt: number, cut: AbortController): Promise<ChatReply> {
    const { provider, model } = this, { baseUrl, responseTimeout } = this.profile, sent = performance.now();
    if (this.#closed) cut.abort(new ConnError("closed"));
    let resp: HttpResponse;
    const stop = SYSTEM.after(responseTimeout, () => cut.abort(new TimedOut("request timed out")));
    try { resp = await this.#http.send(r, cut.signal); }
    catch (e) {
      if (this.#cancelled) throw new ModelException("interrupted");
      if (!(e instanceof ConnError || e instanceof TimedOut)) throw e;
      const refused = tunnelStatus(e);
      if (this.#offline && refused === "403") throw this.#offlineRefused();
      // Spec 163: the proxy's reason isn't in the message; say whose failure it is.
      const why = refused === "502" ? " (the egress proxy could not connect to the server)" : "";
      throw new Failure(`cannot reach ${provider} at ${baseUrl}: ${javaName(e)}${e.message && " " + e.message}${why}`, "connection: " + javaName(e), retryableIo(e));
    } finally { stop(); }
    const { status, headers } = resp;
    ex.received(status, headers);
    this.#publish("model.response", { provider, model, attempt, status, durationMs: Math.trunc(performance.now() - sent), ...responded(resp), ...id });
    const watched = watch(resp.body, responseTimeout, cut);
    if (this.#offline && status === 403 && header(headers, DENIED.toLowerCase()) === "denied") {
      resp.body.close();
      throw this.#offlineRefused();
    }
    if (status !== 200) throw await this.#refused(status, headers, ex.id === null ? watched : ex.capture(watched), ex.id !== null);

    let streamed = false;
    const each = (type: "model.delta" | "model.thinking_delta", on: OnDelta): OnDelta => text => {
      if (text === "") return;
      cut.signal.throwIfAborted();
      streamed = true;
      this.#publish(type, { text });
      on(text);
    };
    const say = each("model.delta", onDelta), end = req.oneBlock ? new ReplyEnd(say, cut.signal) : null;
    try {
      const r = await this.parse(this.#noting(ex.capture(watched)), t => { if (end) return end.feed(t); say(t); return true; }, each("model.thinking_delta", () => {}), req);
      return end === null ? r : endedBy(end, r, req);
    }
    catch (e) {
      if (this.#cancelled && (e instanceof Cancelled || e instanceof ConnError || e instanceof Stalled)) throw new ModelException("interrupted");
      // Not sent again, as a request that timed out isn't.
      if (e instanceof Stalled) throw new Failure(`no data from ${provider} at ${baseUrl} for ${seconds(responseTimeout)} (responseTimeout); the stream stalled`, "stalled", false);
      if (e instanceof ModelException && e.retryable && !streamed && !this.#cancelled) throw new Failure(e.message, "stream error", true);
      if (e instanceof ConnError) throw new Failure(`the stream from ${provider} broke: ${javaName(e)}${e.message && " " + e.message}`, "stream: " + javaName(e), !streamed);
      throw e;
    } finally { resp.body.close(); }
  }
  async *#noting(body: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    for await (const part of body) {
      this.#streamed = true;
      yield part;
    }
  }
  /** The failure that an answer other than 200 is. */
  async #refused(status: number, headers: readonly Header[], body: AsyncIterable<Uint8Array>, all: boolean): Promise<Failure> {
    const parts: Uint8Array[] = [];
    let text = "", size = 0;
    try {
      // Spec 206: when it is logged the whole body is read, up to the log's limit.
      for await (const b of body) {
        if (size < ERROR_HEAD) parts.push(b.slice(0, ERROR_HEAD - size));
        if ((size += b.length) >= (all ? ERROR_HEAD + MAX_BODY : ERROR_HEAD)) break;
      }
      text = Buffer.concat(parts).toString();
    } catch (e) { if (!(e instanceof ConnError || e instanceof Stalled || e instanceof Cancelled)) throw e; }
    let message: string;
    try { message = this.errorMessage(parse(text), text); }
    catch (e) {
      if (!(e instanceof JsonError)) throw e;
      message = text.length > 300 ? text.slice(0, 300) + "…" : text;
    }
    const should = header(headers, "x-should-retry");
    return new Failure(`${this.provider} returned HTTP ${status}: ${message}`,
      status === 502 && header(headers, DENIED.toLowerCase()) === "upstream" ? unreachable(text) : "HTTP " + status,
      should === null ? retryableStatus(status) : should.toLowerCase() === "true",
      retryAfter(header(headers, "retry-after-ms"), header(headers, "retry-after"), this.#clock.millis()));
  }
  /** The egress proxy refused this model in offline mode. */
  #offlineRefused(): Failure { return new Failure(`offline mode doesn't allow ${this.provider} at ${this.profile.baseUrl}`, "offline", false); }

  override async discoverContext(): Promise<string | null> {
    const p = this.profile;
    let key: string | null;
    try { key = this.apiKey(false); }
    catch (e) { if (!(e instanceof ModelException)) throw e; key = null; }
    // Without a key Anthropic isn't asked, and the first request says that it is missing.
    if (key === null && p.provider === ANTHROPIC) return null;
    let found = Probe.reported(p);
    if (found === undefined) {
      const { signal } = this.#asking = new AbortController();
      if (this.#closed) this.#asking.abort(new Cancelled("closed"));
      let refused = false;
      found = await this.probe({ http: this.#http, profile: p, key, signal, bodies: this.#bodies, agent: this.origin().agent, onRefused: () => { refused = true; } });
      // What a cancelled lookup didn't say isn't what the server says, and another key may get an answer.
      if (!signal.aborted && (found !== null || !refused)) Probe.remember(p, found);
    }
    const window = Probe.window(p, found);
    this.#publish("model.context_window", {
      profile: p.name, model: p.model, window, from: window === found?.tokens ? "server" : p.contextWindowSet ? "profile" : "default",
      ...found && { server: found.server, reported: found.tokens }, ...p.contextWindowSet && { set: p.contextWindow },
    });
    return this.contextNote(found, window);
  }
}

/** Spec 163: ends a body that sends nothing for `ms`, so that a stream that stalls after its headers ends the call instead of hanging the turn. */
async function* watch(body: Body, ms: number, cut: AbortController): AsyncGenerator<Buffer, void, undefined> {
  try {
    for (;;) {
      const stop = SYSTEM.after(ms, () => cut.abort(new Stalled("stalled")));
      let b: Buffer | null;
      try { b = await body.read(); }
      finally { stop(); }
      // What came before it was cut off is still there to be read.
      cut.signal.throwIfAborted();
      if (b === null) return;
      yield b;
    }
  } finally { body.close(); }
}

/**
 * What the agent gets of a reply that `end` read. One that was ended while it still came has no count of its output, as providers give that last: it took at
 * least what its text and visible thinking would. Its prompt's count came first, or never; then the caller's stands, or without one what the text gives.
 */
function endedBy(end: ReplyEnd, r: ChatReply, req: ChatRequest): ChatReply {
  if (r.stopSequence !== null) end.met(r.stopSequence);
  end.finish();
  const read = { ...r, text: end.text, endedAt: end.ended ?? (r.stopSequence === null ? null : "sequence" as const) };
  if (!r.usageEstimated) return read;
  const guess = { ...read, stopReason: "ended", outputTokens: Math.max(r.outputTokens, estimate(r.text) + estimate(r.thinking)) };
  if (r.inputTokens > 0) return guess;
  const { tokens = 0, cached = 0 } = req.expected ?? {};
  const inputTokens = tokens || estimate(systemText(req.system)) + req.messages.reduce((n, m) => n + estimate(m.content), 0);
  return { ...guess, inputEstimated: true, inputTokens, cacheReadTokens: Math.min(cached, inputTokens) };
}

/** Response headers that go on model.response: none can hold a credential (spec 021 AC-02). */
const LOGGED = /^(retry-after|retry-after-ms|x-should-retry|content-type|anthropic-ratelimit-.*|x-ratelimit-.*)$/;
function responded({ headers }: HttpResponse): Fields {
  const requestId = header(headers, "request-id") ?? header(headers, "x-request-id"), logged = new Map<string, string>();
  for (const [n, v] of [...headers].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) if (LOGGED.test(n)) logged.set(n, logged.has(n) ? `${logged.get(n)}, ${v}` : v);
  return { ...requestId !== null && { requestId }, ...logged.size > 0 && { headers: Object.fromEntries(logged) } };
}

/** Statuses worth sending again, as the official SDKs do: 408, 409, 429 and every 5xx (529 is Anthropic's "overloaded"). */
export const retryableStatus = (code: number): boolean => code === 408 || code === 409 || code === 429 || code >= 500;
/** The proxy's status when it refused a tunnel, else null. */
const tunnelStatus = (e: Error): string | null => e.message.startsWith(TUNNEL_FAILED) ? e.message.slice(TUNNEL_FAILED.length) : null;
/**
 * Connection failures are worth a retry, except a response timeout (the profile's patience ran out) and a proxy that refused
 * the tunnel (the network rules, which won't change on their own).
 */
export const retryableIo = (e: Error): boolean => !(e instanceof TimedOut) && (tunnelStatus(e)?.startsWith("5") ?? true);
/** What the original's messages call an error; the user and scripts know these names. */
export const javaName = (e: ConnError | TimedOut): string => e instanceof TimedOut ? "HttpTimeoutException" : e.message === CONNECT_TIMED_OUT ? "HttpConnectTimeoutException"
  : e.kind === "refused" ? "ConnectException" : e.kind === "tls" ? "SSLHandshakeException" : "IOException";
/**
 * Spec 163: the egress proxy's 502 when it couldn't reach the server (`jharness egress proxy: cannot reach HOST:PORT: REASON`)
 * is a connection failure, not the server's answer: `unreachable: REASON`.
 */
export function unreachable(body: string): string {
  const at = body.indexOf("cannot reach "), colon = at < 0 ? -1 : body.indexOf(": ", at);
  return "unreachable: " + (colon < 0 ? "connection failed" : strip(body.slice(colon + 2)));
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" "), DAYS = "sun mon tue wed thu fri sat".split(" ");
const DATE = /^(?:([a-z]{3}), )?(\d{1,2}) ([a-z]{3}) (\d{4}) (\d\d):(\d\d)(?::(\d\d))? (?:GMT|([+-])(\d\d)(\d\d))$/i;
/** An HTTP date, in milliseconds since the epoch, or null when it isn't one. */
function httpDate(s: string): number | null {
  const [m, dow, day, name, year, h, min, sec = "0", sign, zh = "0", zm = "0"] = DATE.exec(s) ?? [];
  if (m === undefined) return null;
  const month = MONTHS.indexOf(name!.toLowerCase()), d = new Date(0);
  d.setUTCFullYear(Number(year), month, Number(day));
  if (month < 0 || d.getUTCMonth() !== month || d.getUTCDate() !== Number(day) || dow !== undefined && DAYS[d.getUTCDay()] !== dow.toLowerCase()) return null;
  if (Number(h) > 23 || Number(min) > 59 || Number(sec) > 59 || Number(zh) > 18 || Number(zm) > 59) return null;
  return d.setUTCHours(Number(h), Number(min), Number(sec)) - (sign === "-" ? -1 : 1) * (Number(zh) * 60 + Number(zm)) * MINUTE;
}
/** The longest time that the original can name, in milliseconds: what a server asks for that is longer, or without an end. */
const FOREVER = 2 ** 63;
/** How long the server asks to wait, in milliseconds: retry-after-ms, else retry-after in seconds or as an HTTP date; null when neither can be used. */
export function retryAfter(ms: string | null, value: string | null, now: number): number | null {
  if (ms !== null) {
    const n = strip(ms);
    return /^[+-]?((\d+\.?\d*|\.\d+)([eE][+-]?\d+)?|Infinity)$/.test(n) ? Math.min(FOREVER, Math.max(0, Math.round(Number(n)))) : null;
  }
  if (value === null) return null;
  const v = strip(value);
  if (/^[0-9]+(\.[0-9]+)?$/.test(v)) return Math.min(FOREVER, Math.round(Number(v) * 1000));
  const at = httpDate(v);
  return at === null ? null : Math.max(0, at - now);
}
/** 1 s, 2 s, 4 s … up to `max`, each cut to a random 50–100%, so that clients don't retry in step. */
export function backoff(failedAttempt: number, max: number): number {
  const half = Math.trunc(Math.min(max, 1000 * 2 ** Math.min(failedAttempt - 1, 20)) / 2);
  return half + Math.floor(Math.random() * (half + 1));
}
const seconds = (ms: number): string => Math.trunc((ms + 999) / 1000) + " s";
