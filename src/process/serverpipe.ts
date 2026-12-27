// Messages to and from a server over its pipes, for MCP servers and language servers: nothing it sends, or doesn't read, holds the
// thread or fills the memory.
import { Mutex } from "../events/mutex.ts";
import { utf8, writing, type Exact, type Fields } from "../events/json.ts";
import { Breath, CHUNK, inSlices } from "../events/slices.ts";
import { ConnError, connError } from "../net/conn.ts";
import { limited } from "../net/httpclient.ts";
import { answers, at } from "./serverjson.ts";

/** Bytes that come in pieces, in a buffer that grows: a server may send each byte as a piece of its own. */
class Gathered {
  #all = Buffer.alloc(0);
  size = 0;
  add(b: Uint8Array): void {
    if (this.size + b.length > this.#all.length) {
      const more = Buffer.allocUnsafeSlow(Math.max(this.size + b.length, 2 * this.#all.length));
      this.#all.copy(more, 0, 0, this.size);
      this.#all = more;
    }
    this.#all.set(b, this.size);
    this.size += b.length;
  }
  get bytes(): Buffer { return this.#all.subarray(0, this.size); }
}

export interface Line {
  /** Without its end; empty when it was too long. */
  readonly bytes: Buffer;
  readonly tooLong: boolean;
  /** Whether it had an end, and not only the stream. */
  readonly ended: boolean;
  /** When its first byte came, with whatever else was in the same piece; by performance.now(). */
  readonly at: number;
}
/** Reads a stream by lines or by length; no more is taken from it than is read. */
export class Input {
  readonly #next: () => Promise<Uint8Array | null>;
  #piece: Buffer = Buffer.alloc(0);
  #cameAt = 0;
  readonly #breath = new Breath();
  /** @param next gives the next bytes, or null at the end */
  constructor(next: () => Promise<Uint8Array | null>) { this.#next = next; }
  static of(s: ReadableStream<Uint8Array>): Input {
    const r = s.getReader();
    return new Input(async () => (await r.read()).value ?? null);
  }
  /** Whether there is a byte more. */
  async #more(): Promise<boolean> {
    await this.#breath.take();
    while (this.#piece.length === 0) {
      const b = await this.#next();
      if (b === null) return false;
      this.#piece = Buffer.from(b.buffer, b.byteOffset, b.length);
      this.#cameAt = performance.now();
    }
    return true;
  }
  /**
   * The next line, which ends with LF; null at the end of the stream. One over `max` bytes is dropped as it arrives, so that a server
   * that sends megabytes without a line end can't fill the memory (spec 163); with `giveUp` its end isn't looked for.
   */
  async line(max: number, giveUp = false): Promise<Line | null> {
    let all: Gathered | null = null, tooLong = false, at = 0;
    while (await this.#more()) {
      const lf = this.#piece.indexOf(10), part = lf < 0 ? this.#piece : this.#piece.subarray(0, lf);
      if (all === null) { all = new Gathered(); at = this.#cameAt; }
      if (!tooLong && all.size + part.length > max) { tooLong = true; all = new Gathered(); }
      if (!tooLong) all.add(part);
      this.#piece = this.#piece.subarray(lf < 0 ? this.#piece.length : lf + 1);
      if (lf >= 0 || tooLong && giveUp) return { bytes: all.bytes, tooLong, ended: lf >= 0, at };
    }
    return all && { bytes: all.bytes, tooLong, ended: false, at };
  }
  /** The next `n` bytes; fewer only at the end of the stream. */
  async take(n: number): Promise<Buffer> {
    const all = new Gathered();
    while (all.size < n && await this.#more()) {
      const part = this.#piece.subarray(0, n - all.size);
      all.add(part);
      this.#piece = this.#piece.subarray(part.length);
    }
    return all.bytes;
  }
}
/** A line's bytes without the CR before its LF. */
export const withoutCr = (b: Buffer): Buffer => b.at(-1) === 13 ? b.subarray(0, -1) : b;

/** What `p` gives, unless `ms` pass first (a TimedOut) or the call is cancelled (a Cancelled). */
export function waiting<T>(p: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  p.catch(() => {}); // for a call that was cancelled before it waits
  return limited(ms, signal, cut => new Promise((done, failed) => {
    p.then(done, failed);
    cut.addEventListener("abort", () => failed(cut.reason), { once: true });
  }));
}

/** Where messages go: a process's stdin. */
export interface Sink { write(data: Uint8Array): Promise<void>; end(): Promise<void> }
/** A server's whole answer, and how long it was. */
export interface Answer { readonly message: Exact; readonly size: number }
/** A request that was sent, or will be when it is its turn. */
export interface Pending {
  /** Fails with a ConnError when the connection ends first. */
  readonly answer: Promise<Answer>;
  /** Nobody waits for it any more; it isn't sent if it wasn't yet. */
  drop(): void;
}
/** How many answers to the server's own requests may wait to be sent before nothing more is read from it. */
const MAX_REPLIES = 16;
function* framed(m: unknown, length: boolean): Generator<void, Buffer[]> {
  const parts = yield* writing(m), out: Buffer[] = [];
  let size = 0;
  for (const p of parts) {
    const b = utf8(p);
    out.push(b);
    size += b.length;
    if (p.length >= CHUNK) yield;
  }
  return length ? [Buffer.from(`Content-Length: ${size}\r\n\r\n`), ...out] : [...out, Buffer.from("\n")];
}

/** JSON-RPC 2.0 with a server over its pipes: messages go out whole, one after the other, and answers find their requests by id. */
export class Peer {
  readonly #to: Sink;
  readonly #length: boolean;
  readonly #sending = new Mutex();
  readonly #waiting = new Map<number, PromiseWithResolvers<Answer>>();
  #replies = 0;
  /** Why nothing comes any more, or null. */
  closed: string | null = null;
  /** @param framing whether a message has its length before it, or a line end after it */
  constructor(to: Sink, framing: "length" | "line") {
    this.#to = to;
    this.#length = framing === "length";
  }

  /**
   * Settles when the server's pipe has taken it; fails with a ConnError.
   * @param message asked for when it is its turn: null for one that nobody wants any more
   */
  send(message: () => Fields | null): Promise<void> {
    // Asked only now: what was on its way when the server's output ended still goes to it.
    if (this.closed !== null) return Promise.reject(new ConnError(this.closed));
    return this.#sending.run(async () => {
      const m = message();
      if (m === null) return;
      const parts = await inSlices(framed({ jsonrpc: "2.0", ...m }, this.#length));
      try {
        // Small parts go in one write, as most messages are one.
        for (const b of parts.length < 4 ? [Buffer.concat(parts)] : parts) await this.#to.write(b);
      } catch (e) { throw connError(e); }
    });
  }
  ask(id: number, method: string, params: unknown): Pending {
    const r = Promise.withResolvers<Answer>();
    r.promise.catch(() => {}); // for one that was dropped
    this.#waiting.set(id, r);
    // Let go of with the call: a server that reads nothing would keep the arguments of every one.
    let message: Fields | null = { id, method, params };
    const drop = (): void => { this.#waiting.delete(id); message = null; };
    this.send(() => message).catch((e: unknown) => { drop(); r.reject(e); });
    return { answer: r.promise, drop };
  }
  /** Gives an answer to the request it is for, if there is one. */
  answered(message: Exact, size: number): void {
    const id = answers(at(message, "id")), r = id === null ? undefined : this.#waiting.get(id);
    if (r === undefined) return;
    this.#waiting.delete(id!);
    r.resolve({ message, size });
  }
  /** Answers a request of the server's; never fails. Await it before the next is read: it takes time only when the server doesn't read its answers. */
  reply(id: Exact, body: { result: unknown } | { error: Fields }): Promise<void> {
    this.#replies++;
    // Whoever reads from the server sees the end.
    const sent = this.send(() => ({ id, ...body })).catch(() => {}).finally(() => { this.#replies--; });
    return this.#replies > MAX_REPLIES ? sent : Promise.resolve();
  }
  /** Refuses an asked-for method. */
  refuse(id: Exact, method: string): Promise<void> { return this.reply(id, { error: { code: -32601, message: "JHarness doesn't offer " + method } }); }
  /** The server's output ended: nothing is answered any more. Says whether it hadn't before. */
  end(why: string): boolean {
    if (this.closed !== null) return false;
    this.closed = why;
    for (const r of this.#waiting.values()) r.reject(new ConnError(why));
    this.#waiting.clear();
    return true;
  }
  /** Closes the pipe to the server. Not awaited, as one that is written to and not read closes only once its process is gone; it never fails. */
  close(): void { void this.#to.end(); }
}
