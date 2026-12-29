// A small LSP client connection (spec 166, D-202): JSON-RPC 2.0 over a language server's stdin and stdout, each message framed by a
// Content-Length header. Answers find their requests by id, notifications go to the listener, and the few requests that servers send a
// client are answered: workspace/configuration (no settings), workspace/workspaceFolders, capability registration and progress tokens;
// any other gets "method not found". Spec 180 (D-229): workspace/applyEdit goes to the listener, which answers it with `reply`.
import { trim } from "../config/units.ts";
import { JsonError, type Exact, type Fields } from "../events/json.ts";
import { inSlices } from "../events/slices.ts";
import { ConnError } from "../net/conn.ts";
import { Cancelled, TimedOut } from "../net/httpclient.ts";
import { Cancel } from "../process/cancel.ts";
import { asInt, asText, at, cleaning, has, items, reading, said, type Json } from "../process/serverjson.ts";
import { Input, Peer, waiting, withoutCr, type Pending, type Sink } from "../process/serverpipe.ts";

/** Longest message accepted from a server; a longer one ends the connection. */
export const MAX_MESSAGE = 16 << 20;
/** Longest header line. */
export const MAX_HEADER = 1024;
/** The most settings that one question of a server's gets an answer for. */
const MAX_ITEMS = 10_000;

/** What the server sends that isn't an answer. */
export interface Listener {
  /** The next message is read once it is done. */
  notification(method: string, params: Json): void | Promise<void>;
  /** The server's output ended or broke; called once. */
  closed(why: string): void;
  /**
   * Spec 180: the server asks the client to apply an edit; must answer with `reply`, now or later. The next message is read once it is done. Without it,
   * it is refused.
   * @param at when the request began to come, by performance.now()
   */
  applyEdit?(c: LspConnection, id: Exact, params: Json, at: number): void | Promise<void>;
}
/** An ApplyWorkspaceEditResult that says no. */
export const refusedEdit = (why: string): Fields => ({ applied: false, failureReason: why });
/** A failed request: the server's JSON-RPC error, a timeout or a broken connection. */
export class LspException extends Error {}

/**
 * One framed message's body, or null at the end of the stream before a header. Throws a ConnError for a missing or bad Content-Length,
 * a message over MAX_MESSAGE, or a cut one.
 *
 * @param began hears when its first byte came
 */
export async function readMessage(from: Input, began: (at: number) => void = () => {}): Promise<Buffer | null> {
  let length: bigint | null = null;
  for (let first = true; ; first = false) {
    const l = await from.line(MAX_HEADER, true);
    if (l === null && first) return null;
    if (l && first) began(l.at);
    if (l?.tooLong) throw new ConnError(`the server sent a header line over ${MAX_HEADER} bytes`);
    if (!l?.ended) throw new ConnError("the server's output ended inside a header");
    const line = withoutCr(l.bytes).toString("latin1").replace(/[\x80-\xff]/g, "\ufffd"), colon = line.indexOf(":");
    if (line === "") break;
    if (colon <= 0 || trim(line.slice(0, colon)).toLowerCase() !== "content-length") continue;
    const digits = trim(line.slice(colon + 1)), n = /^[+-]?[0-9]+$/.test(digits) ? BigInt(digits.replace("+", "")) : null;
    if (n === null || BigInt.asIntN(64, n) !== n) throw new ConnError("the server sent a bad Content-Length: " + line);
    length = n;
  }
  if (length === null || length < 0n) throw new ConnError("the server sent a message without Content-Length");
  if (length > MAX_MESSAGE) throw new ConnError(`the server sent a message of ${length} bytes (at most ${MAX_MESSAGE})`);
  const body = await from.take(Number(length));
  if (body.length < length) throw new ConnError("the server's output ended inside a message");
  return body;
}

export class LspConnection {
  readonly #peer: Peer;
  readonly #listener: Listener;
  readonly #folders: readonly Fields[];
  readonly #secrets: readonly string[];
  #ids = 0;
  /**
   * @param folders the workspace folders to answer workspace/workspaceFolders with
   * @param secrets what the server was given (the proxy's password): nothing it sends shows them
   */
  constructor(from: ReadableStream<Uint8Array>, to: Sink, listener: Listener, folders: readonly Fields[], secrets: readonly string[] = []) {
    this.#peer = new Peer(to, "length");
    this.#listener = listener;
    this.#folders = folders;
    this.#secrets = secrets;
    void this.#read(Input.of(from)).then(() => "the server's output ended", (e: Error) => e.message || "the server's output broke")
      .then(why => { if (this.#peer.end(why)) listener.closed(why); });
  }
  get open(): boolean { return this.#peer.closed === null; }

  async #read(from: Input): Promise<void> {
    let came = 0;
    const next = (): Promise<Buffer | null> => readMessage(from, at => { came = at; });
    for (let body = await next(); body !== null; body = await next()) {
      let m: Exact;
      try { m = await inSlices(reading(body)); }
      catch (e) { if (e instanceof JsonError) continue; throw e; }
      if (this.#secrets.length > 0) m = await inSlices(cleaning(m, this.#secrets));
      if (!has(m, "method")) { this.#peer.answered(m, body.length); continue; }
      const method = asText(at(m, "method")), params = at(m, "params");
      if (has(m, "id")) await this.#answer(at(m, "id")!, method, params, came);
      // A listener's bug must not end the connection.
      else try { await this.#listener.notification(method, params); } catch { /* the next message goes on */ }
    }
  }
  /** Answers a request from the server. */
  async #answer(id: Exact, method: string, params: Json, came: number): Promise<void> {
    const result = (r: unknown): Promise<void> => this.#peer.reply(id, { result: r });
    switch (method) {
      case "workspace/applyEdit":
        if (!this.#listener.applyEdit) return result(refusedEdit("JHarness applies a language server's edits only through api.code"));
        try { return await this.#listener.applyEdit(this, id, params, came); }
        catch (e) { return result(refusedEdit("JHarness couldn't take the edit: " + (e as Error).message)); }
      case "workspace/configuration": {
        const asked = at(params, "items");
        return result(Array.from({ length: Math.min(MAX_ITEMS, Array.isArray(asked) ? asked.length : [...items(asked)].length) }, () => null));
      }
      case "workspace/workspaceFolders": return result(this.#folders);
      case "client/registerCapability": case "client/unregisterCapability": case "window/workDoneProgress/create":
      case "window/showMessageRequest": case "window/showDocument":
        return result(null);
      default: return this.#peer.refuse(id, method);
    }
  }
  /** Spec 180: answers a request the server sent, with this result. Never fails; takes time when many answers wait to be read already. */
  reply(id: Exact, result: unknown): Promise<void> { return this.#peer.reply(id, { result }); }

  /** Spec 180: sends a request without waiting for its answer; `result` reads that. Drop it in the end. */
  ask(method: string, params: unknown = {}): Pending { return this.#peer.ask(++this.#ids, method, params); }
  /** The result of an answer; fails with an LspException. */
  async result(p: Pending, method: string, ms: number): Promise<Json> {
    let m: Exact;
    try { m = (await waiting(p.answer, Math.max(1, ms), Cancel.current())).message; }
    catch (e) { throw failure(e, method, ms); }
    finally { p.drop(); }
    if (has(m, "error")) throw new LspException(`the server answered ${asInt(at(m, "error", "code"))}: ${said(asText(at(m, "error", "message")))}`);
    return at(m, "result");
  }
  request(method: string, params: unknown, ms: number): Promise<Json> { return this.result(this.ask(method, params), method, ms); }
  /** Settles when the server's pipe has taken it, which has no time limit of its own; fails with an LspException. */
  async notify(method: string, params: unknown = {}): Promise<void> {
    try { await this.#peer.send(() => ({ method, params })); }
    catch (e) { throw failure(e, method, 0); }
  }
  /** Closes the pipe to the server; the reading ends when the server's output does. */
  close(): void { this.#peer.close(); }
}
/** What to throw for a wait for `what` that ended with `e`. */
export function failure(e: unknown, what: string, ms: number): unknown {
  return e instanceof TimedOut ? new LspException(`${what} took longer than ${Math.max(1, Math.trunc(ms / 1000))} s`)
    : e instanceof Cancelled ? new LspException("interrupted")
    : e instanceof ConnError ? new LspException("the server closed the connection: " + e.message) : e;
}
