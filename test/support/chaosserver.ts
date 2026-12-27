import { createServer, type Server, type Socket } from "node:net";
import { once } from "node:events";

/**
 * A queued answer. respond: a full HTTP response, closed after the body. drop: response headers and `prefix`, then a TCP reset, as
 * a stream that drops mid-reply. stall: headers and `prefix`, then silence until `close` or `ms` pass. silent: no response at all
 * for `ms`. garbage: raw bytes that are not HTTP, then a close. flood: headers, then `bytes` of `fill` with no newline, as fast as the client
 * reads. reset: a reset as soon as the request is read.
 */
export type Fault =
  | { kind: "respond"; status: number; type: string; body: string; headers?: readonly string[] }
  | { kind: "drop"; type: string; prefix: string }
  | { kind: "stall"; type: string; prefix: string; ms: number }
  | { kind: "silent"; ms: number }
  | { kind: "garbage"; bytes: string }
  | { kind: "flood"; type: string; bytes: number; fill: string }
  | { kind: "reset" };
export const sse = (body: string): Fault => ({ kind: "respond", status: 200, type: "text/event-stream", body });
export const json = (status: number, body: string, ...headers: string[]): Fault => ({ kind: "respond", status, type: "application/json", body, headers });

/** The ports `refusedUrl` picks from: below the range the kernel hands out for port 0 (Linux 32768, macOS 49152). */
export const REFUSED_FROM = 20_000, REFUSED_TO = 30_000;
/**
 * A URL on 127.0.0.1 where nothing listens. The port is outside the range that a server asking for port 0 gets, so another test's
 * server can't take it in the meantime and answer instead.
 */
export async function refusedUrl(): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const port = REFUSED_FROM + Math.floor(Math.random() * (REFUSED_TO - REFUSED_FROM)), s = createServer();
    const free = await new Promise<boolean>(r => { s.once("error", () => r(false)); s.listen(port, "127.0.0.1", () => r(true)); });
    if (!free) continue;
    s.close();
    await once(s, "close");
    return "http://127.0.0.1:" + port;
  }
  throw new Error(`no free port between ${REFUSED_FROM} and ${REFUSED_TO}`);
}

/** Spec 066's context window probes: answered 404, like a server without them, and not counted as requests. */
const PROBES: ReadonlySet<string> = new Set(["/v1/models", "/props", "/api/v0/models", "/api/v1/models", "/api/ps", "/api/show"]);
const streamHead = (type: string): string => `HTTP/1.1 200 OK\r\nContent-Type: ${type}\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n`;

/** An HTTP server on 127.0.0.1 that answers each request with the next queued fault; with none left it resets the connection. */
export class ChaosServer {
  readonly port: number;
  /** The request lines and heads received, oldest first. */
  readonly requests: string[] = [];
  readonly #server: Server;
  readonly #faults: Fault[] = [];
  readonly #sockets = new Set<Socket>();
  readonly #closed = Promise.withResolvers<void>();
  private constructor(server: Server) {
    this.#server = server;
    this.port = (server.address() as { port: number }).port;
    server.on("connection", s => {
      this.#sockets.add(s);
      // The client going away is what some faults are for.
      s.on("error", () => {});
      s.on("close", () => this.#sockets.delete(s));
      this.#serve(s);
    });
  }
  static async start(): Promise<ChaosServer> {
    const s = createServer();
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    return new ChaosServer(s);
  }
  get url(): string { return "http://127.0.0.1:" + this.port; }
  /** Connections still being served. */
  get open(): number { return this.#sockets.size; }
  enqueue(...f: Fault[]): this { this.#faults.push(...f); return this; }

  #serve(s: Socket): void {
    let got = "", answered = false;
    s.on("data", d => {
      if (answered) return;
      got += d.toString("latin1");
      const end = got.indexOf("\r\n\r\n");
      if (end < 0) return;
      const head = got.slice(0, end + 4), length = Number(/^content-length:\s*(\d+)/im.exec(head)?.[1] ?? 0);
      if (got.length < end + 4 + length) return;
      answered = true;
      const path = head.split(" ")[1]!.replace(/\?.*/, "");
      if (PROBES.has(path)) { s.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); return; }
      this.requests.push(head);
      void this.#answer(s, this.#faults.shift() ?? { kind: "reset" });
    });
  }
  async #answer(s: Socket, f: Fault): Promise<void> {
    const pause = (ms: number): Promise<unknown> => Promise.race([Bun.sleep(ms), this.#closed.promise]);
    switch (f.kind) {
      case "reset": s.resetAndDestroy(); return;
      case "respond": {
        const b = Buffer.from(f.body);
        s.write(`HTTP/1.1 ${f.status} Chaos\r\nContent-Type: ${f.type}\r\n${(f.headers ?? []).map(h => h + "\r\n").join("")}Content-Length: ${b.length}\r\nConnection: close\r\n\r\n`);
        s.end(b);
        return;
      }
      case "drop":
        s.write(streamHead(f.type) + f.prefix);
        await pause(100);
        s.resetAndDestroy();
        return;
      case "stall":
        s.write(streamHead(f.type) + f.prefix);
        await pause(f.ms);
        s.end();
        return;
      case "silent": await pause(f.ms); s.end(); return;
      case "garbage": s.end(Buffer.from(f.bytes, "latin1")); return;
      case "flood": {
        s.write(streamHead(f.type));
        const chunk = Buffer.alloc(64 * 1024, f.fill, "latin1"), gone = once(s, "close").catch(() => {});
        for (let left = f.bytes; left > 0 && !s.destroyed; left -= chunk.length)
          if (!s.write(chunk.subarray(0, Math.min(chunk.length, left)))) await Promise.race([once(s, "drain"), gone, this.#closed.promise]).catch(() => {});
        s.end();
      }
    }
  }
  async close(): Promise<void> {
    this.#closed.resolve();
    this.#server.close();
    for (const s of this.#sockets) s.destroy();
  }
}
