import { createServer, connect as dial, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { EventBus, main, type Event } from "../../src/events/bus.ts";
import { literal } from "../../src/net/address.ts";
import { basic, EgressProxy, type Credentials, type Options } from "../../src/net/egressproxy.ts";
import { load } from "../../src/net/networkrules.ts";
import type { Answer, Prompter } from "../../src/security/permissions.ts";
import { cleanUp, file, temp } from "../support/help.ts";

const closing: (() => unknown)[] = [];
/** Runs `f` after the test, in a file that has `afterEach(closeAll)`. */
export const later = (f: () => unknown): void => { closing.push(f); };
/** For each test file's afterEach: a hook made in a file that is only imported holds for the first test file alone. */
export const closeAll = async (): Promise<void> => { for (const f of closing.splice(0).reverse()) await f(); cleanUp(); };

/** upstream.test, echo.test and site.test are this machine; bad.test is nothing; every other name has a public address. */
export const resolve: NonNullable<Options["resolve"]> = async host => {
  if (["upstream.test", "echo.test", "site.test"].includes(host)) return [literal("127.0.0.1")];
  if (host === "rebind.example.com") return [literal("93.184.216.34"), literal("10.0.0.7")];
  if (host === "bad.test") throw new Error(host);
  return [literal("93.184.216.34")];
};
export const always = (answer: Answer): Prompter => async () => ({ answer });

export interface Started { readonly proxy: EgressProxy; readonly bus: EventBus; readonly events: Event[]; readonly tmp: string; readonly project: string; types(): string[]; of(type: string): Event[] }
/** A proxy with the user's rules as given, whose project is `tmp`/ws. */
export async function start(general: string, { trusted = true, prompter = null, turn = 1, ...more }: { trusted?: boolean; prompter?: Prompter | null; turn?: number } & Partial<Options> = {}): Promise<Started> {
  const tmp = temp(), g = file(join(tmp, "home/.jharness/network.rules"), general), project = join(tmp, "ws/.jharness/network.rules");
  const bus = new EventBus("s-net"), events: Event[] = [];
  bus.subscribe(e => events.push(e));
  const proxy = await EgressProxy.start({
    rules: () => ({ general: load(g), project: load(project), trusted }), prompter, bus, origin: () => main(turn), projectRules: project, resolve, ...more,
  });
  later(() => proxy.close());
  return { proxy, bus, events, tmp, project, types: () => events.map(e => e.type).filter(t => t.startsWith("network.")), of: type => events.filter(e => e.type === type) };
}
export const auth = (c: Credentials): string => `Proxy-Authorization: ${basic(c)}\r\n`;

/** One connection, read to its end: what a test sends and gets, byte by byte as Latin-1. */
export class Client {
  got = "";
  /** Whether the connection was reset rather than ended. */
  reset = false;
  readonly ended = Promise.withResolvers<void>();
  #wake = Promise.withResolvers<void>();
  constructor(readonly socket: Socket) {
    socket.on("data", d => { this.got += d.toString("latin1"); this.#ring(); });
    socket.on("error", () => { this.reset = true; });
    for (const e of ["end", "close"]) socket.on(e, () => { this.ended.resolve(); this.#ring(); });
    later(() => socket.destroy());
  }
  static to(at: { port: number } | { path: string }): Client { return new Client(dial({ ...at, ...("port" in at ? { host: "127.0.0.1" } : {}), allowHalfOpen: true })); }
  #ring(): void { this.#wake.resolve(); this.#wake = Promise.withResolvers(); }
  send(s: string | Uint8Array): this { this.socket.write(typeof s === "string" ? Buffer.from(s, "latin1") : s); return this; }
  /** Everything that came until the other side ended. */
  async all(): Promise<string> { await this.ended.promise; return this.got; }
  /** Waits until what came includes `s`. */
  async until(s: string): Promise<void> { while (!this.got.includes(s)) await this.next(); }
  /** Waits until more came. */
  async next(): Promise<void> {
    if (this.socket.destroyed) throw new Error("ended after " + JSON.stringify(this.got));
    await this.#wake.promise;
  }
}
/** Sends one request to the proxy and reads to the end of the connection. */
export const through = (p: EgressProxy, request: string): Promise<string> => Client.to(p.address).send(request).all();

/** A server on this machine; `serve` gets each connection. */
export async function listen(serve: (c: Client) => unknown): Promise<{ port: number; server: Server; clients: Client[] }> {
  // A server's own trouble with a client that went away is what some tests are for.
  const run = async (c: Client): Promise<void> => { try { await serve(c); } catch { c.socket.destroy(); } };
  const clients: Client[] = [], server = createServer({ allowHalfOpen: true }, s => { const c = new Client(s); clients.push(c); void run(c); });
  await new Promise<void>(r => { server.listen(0, "127.0.0.1", r); });
  later(() => { server.close(); for (const c of clients) c.socket.destroy(); });
  return { port: (server.address() as { port: number }).port, server, clients };
}
/** The head and body of the request that a server got. */
export async function requestOf(c: Client): Promise<{ head: string; body: string }> {
  await c.until("\r\n\r\n");
  const at = c.got.indexOf("\r\n\r\n") + 4, head = c.got.slice(0, at), length = Number(/^content-length: *(\d+)/im.exec(head)?.[1] ?? 0);
  while (c.got.length < at + length) await c.next();
  return { head, body: c.got.slice(at, at + length) };
}
/** A server that records each request and answers it with the given parts, the second once `more` is resolved. */
export async function upstream(...parts: string[]): Promise<{ port: number; requests: { head: string; body: string }[]; more: PromiseWithResolvers<void> }> {
  const requests: { head: string; body: string }[] = [], more = Promise.withResolvers<void>();
  const { port } = await listen(async c => {
    requests.push(await requestOf(c));
    for (const [i, p] of parts.entries()) { if (i > 0) await more.promise; c.send(p); }
    c.socket.end();
  });
  return { port, requests, more };
}
/**
 * A port that refuses connections until the test ends: the near end of a connection that stays open. One that was only closed again may go to the next who listens.
 * It is bound by `localAddress`, as Linux may give one that it chose itself to the next who connects too: who then connects to it is connected with itself.
 */
export async function closedPort(): Promise<number> {
  const { port } = await listen(() => {}), c = dial({ port, host: "127.0.0.1", localAddress: "127.0.0.1" });
  later(() => { c.destroy(); });
  await new Promise<void>((done, failed) => { c.once("connect", done).once("error", failed); });
  return c.localPort!;
}
/** A port to listen on. */
export async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>(r => { s.listen(0, "127.0.0.1", r); });
  const { port } = s.address() as { port: number };
  await new Promise(r => s.close(r));
  return port;
}
