// Whatever the proxy answers by itself reaches the client whole, also when the client is still sending its body: a connection closed with unread bytes is reset,
// and the client then often loses the answer.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { literal } from "../../src/net/address.ts";
import { Body, DRAIN_BYTES } from "../../src/net/egressproxy.ts";
import { until } from "../support/until.ts";
import { auth, Client, closeAll, closedPort, listen, start, type Started } from "./help.ts";

afterEach(closeAll);
setDefaultTimeout(60_000);

/** More than the proxy's first read takes, and less than the sockets hold, so sending it never waits. */
const SMALL = 48 * 1024;
/** More than the sockets' buffers hold, so it can be sent only while the proxy reads; under the drain's limit. */
const LARGE = 12 << 20;
const HOUR = 3_600_000;

let s: Started;
/** The proxy resolves a host, and so gets on with the request, only once this is open. */
let gate: PromiseWithResolvers<void>;
/** The tests end the drain by sending all or by closing, never by its time, which a busy machine could use up. */
const proxy = async (timeouts = {}): Promise<Started> => start("allow upstream.test\ndeny denied.test\n",
  { resolve: async () => { await gate.promise; return [literal("127.0.0.1")]; }, timeouts: { drain: HOUR, ...timeouts } });
beforeEach(async () => { gate = Promise.withResolvers(); s = await proxy(); });

const client = (at: { port: number } | { path: string } = s.proxy.address): Client => Client.to(at);
const post = (port: number, length: number): string => `POST http://upstream.test:${port}/v1 HTTP/1.1\r\n${auth(s.proxy.credentials)}Content-Length: ${length}\r\n\r\n`;
/** Ends once the system has taken all of it; fails on a connection that takes no more. */
const send = (c: Client, head: string, body: number): Promise<void> =>
  new Promise((done, no) => { c.socket.write(Buffer.concat([Buffer.from(head, "latin1"), Buffer.alloc(body, "x")]), e => { if (e) no(e); else done(); }); });
const count = (type: string): number => s.of(type).length;
/** Everything up to the answer's end, which comes while the connection still takes the client's rest. */
async function answer(c: Client): Promise<string> {
  const r = await c.all();
  expect(c.reset, r).toBeFalse();
  return r;
}
/** The rest of the body, which nobody would take if the proxy had closed the connection. */
async function rest(c: Client, body: number): Promise<void> {
  await send(c, "", body);
  expect(c.reset).toBeFalse();
}
function whole502(r: string, says: string): void {
  expect(r).toStartWith("HTTP/1.1 502 Bad Gateway\r\n");
  expect(r).toContain(says);
  expect(r).toEndWith("\n");
}
const ends = (): Promise<void> => until("the connection to end", () => s.proxy.openConnections === 0, 30_000);

describe("EgressProxyAnswerTest", () => {
  // Part of the body is there, unread, before the proxy answers, and the client goes on sending after it.

  test("aFailedConnectionsAnswerArrivesThoughTheBodyWasNotRead", async () => {
    const port = await closedPort(), c = client();
    await send(c, post(port, SMALL + LARGE), SMALL);
    gate.resolve();
    whole502(await answer(c), `cannot reach upstream.test:${port}: Connection refused`);
    await rest(c, LARGE);
    expect(count("network.failed")).toBe(1);
  });

  test.each(["upstream.test", "denied.test"])("aFailedOrDeniedTunnelsAnswerArrivesThoughTheClientSentAhead %s", async host => {
    const c = client();
    await send(c, `CONNECT ${host}:${await closedPort()} HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`, SMALL);
    gate.resolve();
    const r = await answer(c);
    expect(r).toStartWith(host === "denied.test" ? "HTTP/1.1 403 " : "HTTP/1.1 502 ");
    expect(r).toContain("\r\n\r\n");
    await rest(c, LARGE);
  });

  // The Linux sandbox reaches the proxy through its Unix socket.
  test("aFailedConnectionsAnswerArrivesThroughTheUnixSocket", async () => {
    const path = join(s.tmp, "proxy.sock"), port = await closedPort();
    await s.proxy.serveUnix(path);
    const c = client({ path });
    await send(c, post(port, SMALL + LARGE), SMALL);
    gate.resolve();
    whole502(await answer(c), `cannot reach upstream.test:${port}: Connection refused`);
    await rest(c, LARGE);
    expect(count("network.failed")).toBe(1);
  });

  // The port's own: a host that no rule refuses and that has no address is answered with 502 too, before anything of the body is read.
  test("the answer for a host without an address arrives, whatever the client still sends", async () => {
    gate.resolve();
    s = await start("default allow", { timeouts: { drain: HOUR } });
    for (const [head, body] of [[`POST http://bad.test/ HTTP/1.1\r\n${auth(s.proxy.credentials)}Content-Length: ${SMALL + LARGE}\r\n\r\n`, SMALL],
      [`CONNECT bad.test:443 HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`, SMALL]] as const) {
      const c = client();
      await send(c, head, body);
      whole502(await answer(c), "cannot resolve bad.test");
      await rest(c, LARGE);
    }
  });

  // The upstream fails while the body is on its way.

  test("anAnswerArrivesWhenTheServerResetsInsideTheBody", async () => {
    gate.resolve();
    const { port } = await listen(async up => { await up.until("\r\n\r\n"); up.socket.resetAndDestroy(); }), c = client();
    await send(c, post(port, LARGE), LARGE);
    whole502(await answer(c), `cannot reach upstream.test:${port}: `);
    expect(count("network.failed")).toBe(1);
    // The client keeps its side open: the proxy ends the connection because it has read the whole body.
    await ends();
  });

  // The client reads the whole answer first and then sends the rest: the answer never waits for the body.

  test("theAnswerToAFailedConnectionGoesOutBeforeTheBodyIsRead", async () => {
    gate.resolve();
    const port = await closedPort(), c = client();
    await send(c, post(port, LARGE), 0);
    whole502(await answer(c), `cannot reach upstream.test:${port}: Connection refused`);
    await rest(c, LARGE);
  });

  test("aClientThatStalledGetsItsAnswerAndMaySendTheRest", async () => {
    gate.resolve();
    s = await proxy({ read: 200 });
    const { port } = await listen(() => {}), c = client();
    await send(c, post(port, LARGE), 3);
    expect(await answer(c)).toStartWith("HTTP/1.1 400 ");
    await rest(c, LARGE - 3);
    expect(count("network.refused")).toBe(1);
    expect(count("network.failed"), "the host did nothing wrong").toBe(0);
  });

  test.each([
    "400 POST http://upstream.test/ HTTP/1.1\r\nAUTHBad Name: x\r\nContent-Length: LARGE\r\n\r\n",
    "400 POST http://upstream.test/ HTTP/1.1\r\nAUTHX: a\u0001b\r\nContent-Length: LARGE\r\n\r\n",
    "400 P@ST http://upstream.test/ HTTP/1.1\r\nAUTHContent-Length: LARGE\r\n\r\n",
    "400 POST http://upstream.test/ HTTP/3\r\nAUTHContent-Length: LARGE\r\n\r\n",
    "400 POST http://upstream.test/ a HTTP/1.1\r\nAUTHContent-Length: LARGE\r\n\r\n",
    "400 POST /relative HTTP/1.1\r\nAUTHContent-Length: LARGE\r\n\r\n",
    "400 POST http://up{stream/ HTTP/1.1\r\nAUTHContent-Length: LARGE\r\n\r\n",
    "400 POST http:///x HTTP/1.1\r\nAUTHContent-Length: LARGE\r\n\r\n",
    "400 POST http://upstream.test/ HTTP/1.1\r\nAUTHContent-Length: 1\r\nContent-Length: LARGE\r\n\r\n",
    "400 POST http://upstream.test/ HTTP/1.1\r\nAUTHContent-Length: +LARGE\r\n\r\n",
    "411 POST http://upstream.test/ HTTP/1.1\r\nAUTHTransfer-Encoding: chunked\r\n\r\n",
    "400 CONNECT upstream.test HTTP/1.1\r\nAUTH\r\n",
    "403 CONNECT denied.test:443 HTTP/1.1\r\nAUTH\r\n",
    "403 POST http://denied.test/ HTTP/1.1\r\nAUTHContent-Length: LARGE\r\n\r\n",
    "407 POST http://upstream.test/ HTTP/1.1\r\nContent-Length: LARGE\r\n\r\n",
  ])("everyRefusalArrivesAndTheClientMaySendTheRest %j", async given => {
    gate.resolve();
    const c = client();
    await send(c, given.slice(4).replace("AUTH", auth(s.proxy.credentials)).replace("LARGE", String(LARGE)), 0);
    expect(await answer(c)).toStartWith("HTTP/1.1 " + given.slice(0, 4));
    await rest(c, LARGE);
  });

  // The drain's limits.

  // The client keeps its side open and sends nothing more: only the drain's time ends the connection.
  test.each([
    "POST http://upstream.test:PORT/ HTTP/1.1\r\nAUTHContent-Length: 9\r\n\r\n", "POST http://upstream.test:PORT/ HTTP/1.1\r\nAUTHTransfer-Encoding: chunked\r\n\r\n",
    "CONNECT upstream.test:PORT HTTP/1.1\r\nAUTH\r\n", "CONNECT upstream.test:PORT HTTP/1.1\r\n\r\n",
  ])("aSilentClientIsLetGoWhenTheTimeIsUp %j", async given => {
    gate.resolve();
    s = await proxy({ drain: 50 });
    const c = client();
    await send(c, given.replace("AUTH", auth(s.proxy.credentials)).replace("PORT", String(await closedPort())), 0);
    expect(await answer(c)).toStartWith("HTTP/1.1 ");
    await ends();
  });

  test("closingTheProxyCutsAConnectionItStillReads", async () => {
    gate.resolve();
    const c = client();
    await send(c, post(await closedPort(), 9), 0);
    expect(await answer(c)).toStartWith("HTTP/1.1 502 ");
    expect(s.proxy.openConnections, "the proxy waits for the body").toBe(1);
    await s.proxy.close();
    await ends();
  });

  test("theDrainsLimitsStay", async () => {
    expect((await start("")).proxy.timeouts.drain).toBe(2000);
    expect(DRAIN_BYTES).toBe(16 << 20);
  });

  /** A client whose body has this many bytes, and which fails when more is asked for: that would wait until the time is up. */
  class Counted {
    got = 0;
    constructor(readonly size: number) {}
    async read(max = Infinity): Promise<Buffer | null> {
      if (this.got >= this.size) throw new Error("asked for more than the client declared");
      const n = Math.min(max, 8192, this.size - this.got);
      this.got += n;
      return Buffer.alloc(n);
    }
    end(): void {}
  }
  const body = (c: Counted, name: string, value: string): Body => new Body(c, { start: "POST http://h.test/ HTTP/1.1", headers: [[name, value]] });

  test("theDrainReadsOnlyWhatIsLeftOfABodyThatWasPartlyRelayed", async () => {
    const c = new Counted(100_000), b = body(c, "Content-Length", "100000");
    let writes = 0;
    await expect(b.relay(async () => { if (++writes === 3) throw new Error("the server went away"); }, HOUR)).rejects.toThrow("the server went away");
    expect(c.got).toBe(3 * 8192);
    await b.drain(HOUR);
    expect(c.got).toBe(100_000);
  });

  test.each([["Content-Length", "999999999"], ["Transfer-Encoding", "chunked"], ["Content-Length", "x"]])("theDrainStopsAtItsLimitOfBytes %s: %s",
    async (name, value) => {
      const c = new Counted(Infinity);
      await body(c, name, value).drain(HOUR);
      expect(c.got).toBe(DRAIN_BYTES);
    });

  test("aServerThatClosesWithoutAnAnswerIsLoggedOnce", async () => {
    gate.resolve();
    // Everything the proxy sends is read, so this close is a plain end, not a reset.
    const { port } = await listen(async up => { await up.until("\r\n\r\nxxx"); up.socket.end(); }), c = client();
    await send(c, post(port, 3), 3);
    whole502(await answer(c), ": the server closed the connection without an answer");
    expect(count("network.failed")).toBe(1);
  });
});
