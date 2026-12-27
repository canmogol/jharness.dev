import { createServer, type AddressInfo, type Server as NetServer } from "node:net";
import { parse, write, type Fields } from "../../src/events/json.ts";
import { McpClient, PROTOCOL } from "../../src/mcp/mcpclient.ts";
import type { Sink } from "../../src/process/serverpipe.ts";
import { mcp } from "../support/contracts.ts";

/** What a fake server does with the client's messages, at the other end of its pipes. */
export interface Ends {
  /** Sends text to the client. */
  say(text: string | Uint8Array): void;
  /** Ends the server's output. */
  bye(): void;
}
/** A client over the pipes of a server in this process, which gets each message, and each message in the order it came. */
export function stdio(on: (m: Fields, ends: Ends) => void, secrets: readonly string[] = []): { client: McpClient; sent: Fields[] } {
  let to!: ReadableStreamDefaultController<Uint8Array>, line = "", ended = false;
  const from = new ReadableStream<Uint8Array>({ start(c) { to = c; } }), sent: Fields[] = [], text = new TextDecoder();
  const ends: Ends = {
    say: t => { if (!ended) to.enqueue(typeof t === "string" ? Buffer.from(t) : t); },
    bye: () => { if (!ended) to.close(); ended = true; },
  };
  const sink: Sink = {
    async write(b) {
      const lines = (line + text.decode(b, { stream: true })).split("\n");
      line = lines.pop()!;
      for (const l of lines) { const m = parse(l) as Fields; sent.push(m); on(m, ends); }
    },
    async end() { ends.bye(); },
  };
  return { client: McpClient.stdio(from, sink, secrets), sent };
}
/** An answer that fits the MCP schema. */
export function answer(m: Fields, result: Fields): string {
  return write(mcp.requireFromServer({ jsonrpc: "2.0", id: m["id"], result }, String(m["method"]))) + "\n";
}
export const INFO = { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } };
/** The message of the error that a call must end in. */
export async function fails(call: Promise<unknown>): Promise<string> {
  try { await call; }
  catch (e) { return `${(e as Error).constructor.name}: ${(e as Error).message}`; }
  throw new Error("the call didn't fail");
}

/** An HTTP server for one test: each request gets the next canned answer as bytes, then the connection closes. */
export class RawHttp {
  readonly #s: NetServer;
  readonly requests: string[] = [];
  private constructor(s: NetServer) { this.#s = s; }
  static async start(answers: readonly string[]): Promise<RawHttp> {
    const left = [...answers], s = createServer(c => {
      let got = "";
      c.on("error", () => {});
      c.on("data", d => {
        got += d.toString("latin1");
        const end = got.indexOf("\r\n\r\n") + 4;
        if (end < 4 || got.length < end + Number(/content-length: *(\d+)/i.exec(got)?.[1] ?? 0)) return;
        raw.requests.push(got);
        got = "";
        c.end(Buffer.from(left.shift() ?? "", "latin1"));
      });
    });
    const raw = new RawHttp(s);
    await new Promise<void>(r => { s.listen(0, "127.0.0.1", () => r()); });
    return raw;
  }
  get url(): string { return `http://127.0.0.1:${(this.#s.address() as AddressInfo).port}/mcp`; }
  close(): void { this.#s.close(); }
}
export const ok = (json: string): string =>
  `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: ${json.length}\r\n\r\n${json}`;
