import { afterEach, describe, expect, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import * as Uri from "../../src/config/uri.ts";
import { lock } from "../../src/events/libc.ts";
import { EventBus, main } from "../../src/events/bus.ts";
import { literal } from "../../src/net/address.ts";
import { contentLength, MAX_HEAD, trimOws } from "../../src/net/conn.ts";
import * as E from "../../src/net/egressproxy.ts";
import { decide, empty, load } from "../../src/net/networkrules.ts";
import { Caller, type Answer, type Prompter } from "../../src/security/permissions.ts";
import type { Operation } from "../../src/security/operation.ts";
import { dir, file, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { always, auth, Client, closeAll, closedPort, later, listen, requestOf, resolve, start, through, upstream, type Started } from "./help.ts";

afterEach(closeAll);

const WRONG = `Proxy-Authorization: ${E.basic({ user: "jharness", password: "wrong" })}\r\n`;
const refused = (s: Started, status: number): string[] => s.of("network.refused").filter(e => e.body["status"] === status).map(e => String(e.body["reason"]));
const reasons = (s: Started, type: string): unknown[] => s.of(type).map(e => e.body["reason"]);

describe("EgressProxyTest", () => {
  test("owsIsTrimmedFromTheEndsOnlyInOnePass", () => {
    const inner = " ".repeat(200_000);
    expect(trimOws(`\t \ta${inner}\x01${inner}b \t `) === `a${inner}\x01${inner}b`).toBe(true);
    expect(trimOws(" x\x01"), "a control character at the end stays").toBe("x\x01");
    expect(trimOws(" \t" + inner)).toBe("");
    expect(trimOws("a b")).toBe("a b");
  });
  test("aContentLengthIsReadInOnePass", () => {
    expect(contentLength("1" + " ".repeat(16_000) + "1")).toBe(-1);
    expect(contentLength(" \t5\t ")).toBe(5);
    // eslint-disable-next-line no-loss-of-precision -- as near as a number gets
    expect(contentLength("123456789012345678")).toBe(123456789012345678);
    for (const bad of ["", " ", "+3", "-3", "0x3", "3,3", "3 3", "1234567890123456789", "\u0663", "3\x0b"]) expect(contentLength(bad), bad).toBe(-1);
  });
  test("requiresTheSessionCredentials", async () => {
    const s = await start("");
    for (const h of ["", WRONG]) {
      const r = await through(s.proxy, `CONNECT echo.test:443 HTTP/1.1\r\nHost: echo.test:443\r\n${h}\r\n`);
      expect(r).toStartWith("HTTP/1.1 407");
      expect(r).toContain('Proxy-Authenticate: Basic realm="jharness"');
    }
    expect(s.types(), "no decision without credentials").toEqual(["network.refused", "network.refused"]);
    expect(s.events.map(e => e.body)).toEqual([
      { status: 407, reason: "the request came without proxy credentials", request: "CONNECT echo.test:443" },
      { status: 407, reason: "the request's proxy credentials are not this session's", request: "CONNECT echo.test:443" },
    ]);
    expect(s.proxy.address.host).toBe("127.0.0.1");
  });
  test("headsWrittenToSlipCredentialsPastAreRefused", async () => {
    const s = await start("allow echo.test"), own = auth(s.proxy.credentials), good = own.slice("Proxy-Authorization: ".length);
    const variants = ["Proxy-Authorization : " + good, "Proxy-Authorization\t: " + good, "X-Note: hi\r\n " + own, "X-Note: hi\r\n\tmore\r\n", own + "Proxy-Authorization: Basic d3Jvbmc=\r\n", "Proxy Authorization: " + good];
    for (const v of variants) expect(await through(s.proxy, `CONNECT echo.test:443 HTTP/1.1\r\n${v}\r\n`), v).toStartWith("HTTP/1.1 400");
    expect(s.types(), "none reaches the rules").not.toContain("network.allowed");
    expect(refused(s, 400)).toHaveLength(variants.length);
  });
  test("aBurstOfRefusalsWritesABoundedLog", async () => {
    const s = await start("");
    let now = 0;
    s.proxy.now = () => now;
    const ask = (host: string): Promise<string> => through(s.proxy, `CONNECT ${host}:443 HTTP/1.1\r\n\r\n`), events = (): Record<string, unknown>[] => s.of("network.refused").map(e => e.body);
    for (let i = 0; i < 100; i++) expect(await ask(`x${i}.test`)).toStartWith("HTTP/1.1 407");
    expect(events()).toHaveLength(E.REFUSALS_PER_MINUTE);
    now += E.MINUTE_MS;
    await ask("y.test");
    expect(events(), "the summary, then the next minute's first").toHaveLength(E.REFUSALS_PER_MINUTE + 2);
    expect(events()[E.REFUSALS_PER_MINUTE]).toEqual({
      status: 407, reason: "80 more in a minute weren't logged one by one: the request came without proxy credentials", suppressed: 80, hosts: ["x20.test:443", "x21.test:443", "x22.test:443"],
    });
    expect(events().at(-1)!["request"]).toBe("CONNECT y.test:443");
    for (let i = 0; i < 30; i++) await ask("z.test");
    await s.proxy.close();
    expect(events().at(-1)!["suppressed"], "closing logs what is still counted").toBe(11);
  });
  test("a new minute starts a minute after the last one did, and a summary without hosts names none", async () => {
    const s = await start("");
    let now = 0;
    s.proxy.now = () => now;
    const refuse = (): void => s.proxy.refusedEvent(null, 400, "the request's URL is not valid", null), events = (): Record<string, unknown>[] => s.of("network.refused").map(e => e.body);
    for (let i = 0; i < E.REFUSALS_PER_MINUTE; i++) refuse();
    now = E.MINUTE_MS / 2;
    refuse();
    expect(events()).toHaveLength(E.REFUSALS_PER_MINUTE);
    now = E.MINUTE_MS;
    refuse();
    expect(events().slice(E.REFUSALS_PER_MINUTE)).toEqual([
      { status: 400, reason: "1 more in a minute weren't logged one by one: the request's URL is not valid", suppressed: 1 }, { status: 400, reason: "the request's URL is not valid" }]);
  });
  test("refusalReasonsAreAFixedSet", () => {
    expect([...E.REFUSAL_REASONS].sort()).toEqual([
      "the request came without proxy credentials", "the request's proxy credentials are not this session's", `the request head is over ${MAX_HEAD} bytes`,
      "the request line is not METHOD TARGET VERSION", "only CONNECT and absolute http:// requests are proxied", "the CONNECT target is not host:port", "the request's URL is not valid",
      "the request's URL has no host", "a request body must have a Content-Length", "the request's Content-Length is not 1 to 18 digits", "the request has more than one Content-Length",
      "a line of the request head has a control character", "the request's method is not a token", "the request's version is not HTTP/1.0 or HTTP/1.1", "the request body stalled or broke off",
      "the request body ended before its Content-Length", "a header line is folded onto the one before it", "a header line has no name or no colon",
      "a header name has whitespace or a character a name can't have", "the request has more than one Proxy-Authorization header", "the request was refused",
    ].sort());
    expect(E.summaryHost(`CONNECT ${"h".repeat(200)}.test:443 HTTP/1.1`)).toHaveLength(E.SUMMARY_HOST_LENGTH);
    expect(E.summaryHost("GET http://user:pw@a.test:80/secret?token=x HTTP/1.1")).toBe("a.test:80");
    expect(E.summaryHost("GET /relative HTTP/1.1")).toBeNull();
  });
  test("a reason that isn't one of them is logged as none in particular (new here)", async () => {
    const s = await start("");
    s.proxy.refusedEvent(null, 400, "what the request said", null);
    expect(reasons(s, "network.refused")).toEqual(["the request was refused"]);
  });
  test("challengesDontCrowdOutOtherRefusals", async () => {
    const s = await start("");
    s.proxy.now = () => 0;
    for (let i = 0; i < E.REFUSALS_PER_MINUTE + 5; i++) await through(s.proxy, "CONNECT a.test:443 HTTP/1.1\r\n\r\n");
    expect(await through(s.proxy, `CONNECT b.test:443 HTTP/1.1\r\n${WRONG}\r\n`)).toStartWith("HTTP/1.1 407");
    expect(s.events.at(-1)!.body, "the wrong password is logged on its own").toMatchObject({ reason: "the request's proxy credentials are not this session's", request: "CONNECT b.test:443" });
    await s.proxy.close();
    const summaries = s.events.filter(e => "suppressed" in e.body);
    expect(summaries.map(e => e.body["suppressed"])).toEqual([5]);
    expect(summaries[0]!.body["reason"]).toContain("the request came without proxy credentials");
  });
  test("headerLinesWithoutANameOrColonAreRefused", async () => {
    const s = await start("allow echo.test");
    for (const l of ["no colon here", ": x", auth(s.proxy.credentials) + "broken"]) expect(await through(s.proxy, `CONNECT echo.test:443 HTTP/1.1\r\n${l}\r\n\r\n`), l).toStartWith("HTTP/1.1 400");
    expect(refused(s, 400)).toHaveLength(3);
  });
  test("a head over the limit isn't answered but logged; one at the limit is read (new here)", async () => {
    const s = await start("default deny"), head = `CONNECT a.test:1 HTTP/1.1\r\n${auth(s.proxy.credentials)}X: `, fill = (n: number): string => head + "a".repeat(n - head.length - 4) + "\r\n\r\n";
    expect(await through(s.proxy, fill(MAX_HEAD))).toStartWith("HTTP/1.1 403");
    expect(await through(s.proxy, fill(MAX_HEAD + 1))).toBe("");
    expect(refused(s, 431)).toEqual([`the request head is over ${MAX_HEAD} bytes`]);
    const slow = Client.to(s.proxy.address);
    for (const c of `CONNECT a.test:1 HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`) { slow.send(c); await Bun.sleep(0); }
    expect(await slow.all(), "one byte at a time").toStartWith("HTTP/1.1 403");
  });

  test("endedConnectionsLeaveNoSocketsBehind", async () => {
    const { port } = await listen(async c => {
      while (c.got === "") await c.next();
      if (c.got.startsWith("x")) c.send("x");
      else { await requestOf(c); c.send("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"); }
      c.socket.end();
    });
    const s = await start(`allow upstream.test:${port}`), get = `GET http://upstream.test:${port}/ HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`;
    for (let i = 0; i < 5; i++) expect(await through(s.proxy, get)).toEndWith("ok");
    for (let i = 0; i < 5; i++) expect(await through(s.proxy, `CONNECT upstream.test:${port} HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\nx`)).toEndWith("\r\n\r\nx");
    const path = join(s.tmp, "live.sock");
    await s.proxy.serveUnix(path);
    for (let i = 0; i < 5; i++) expect(await Client.to({ path }).send(get).all()).toEndWith("ok");
    await until("the connections to end", () => s.proxy.openConnections === 0, 5000);
  });
  test("anAlwaysAnsweredDuringCloseIsLogged", async () => {
    const s: Started = await start("", { prompter: async () => { await s.proxy.close(); return { answer: "always" }; } });
    expect(await s.proxy.check("newhost.example", 443)).not.toBeNull();
    expect(readFileSync(s.project, "utf8")).toBe("allow newhost.example:443\n");
    expect(s.types()).toEqual(["network.asked", "network.allowed"]);
  });
  /** A request that waits for a server that never answers. */
  async function waiting(): Promise<{ s: Started; client: Client }> {
    const { port, clients } = await listen(() => {});
    const s = await start(`allow upstream.test:${port}`), client = Client.to(s.proxy.address).send(`GET http://upstream.test:${port}/ HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`);
    await until("the request to reach the server", () => clients.length === 1 && s.proxy.openConnections === 2);
    return { s, client };
  }
  test("closingEndsOpenConnectionsAndLogsNothingAfter", async () => {
    const { s, client } = await waiting(), before = s.events.length;
    await s.proxy.close();
    expect(await client.all(), "the client's connection was closed with the proxy").toBe("");
    await until("the connections to end", () => s.proxy.openConnections === 0);
    expect(s.events).toHaveLength(before);
    await expect(Client.to(s.proxy.address).all(), "and no new one is taken").resolves.toBe("");
  });
  test("closingNeverAnswersTheConnectionsItCuts", async () => {
    const { s, client } = await waiting(), before = s.events.length;
    s.proxy.afterUpstreamsClosed = () => until("the relay to handle the cut upstream", () => s.proxy.openConnections <= 1);
    await s.proxy.close();
    expect(await client.all(), "the client's connection only ended").toBe("");
    await until("the connection to end", () => s.proxy.openConnections === 0);
    expect(s.events).toHaveLength(before);
  });
  // The same for a tunnel that is still connecting: its connect fails because of the close, which is no answer.
  test("closingNeverAnswersATunnelThatIsStillConnecting", async () => {
    const s = await start("allow upstream.test"), connecting = Promise.withResolvers<void>(), cut = Promise.withResolvers<void>();
    s.proxy.beforeTunnelConnects = () => { connecting.resolve(); return cut.promise; };
    const c = Client.to(s.proxy.address).send(`CONNECT upstream.test:443 HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`);
    await connecting.promise;
    s.proxy.afterUpstreamsClosed = () => { cut.resolve(); return until("the tunnel to handle the close", () => s.proxy.openConnections === 0); };
    await s.proxy.close();
    expect(await c.all(), "the client's connection only ended").toBe("");
    expect(s.types()).not.toContain("network.failed");
  });
  // Tests change these on their own proxy; every other one has the real limits.
  test("aProxyStartsWithTheRealLimits", async () => {
    expect((await start("")).proxy.timeouts).toEqual({ connect: 10_000, read: 30_000, silent: 600_000, drain: 2000 });
  });
  test("aClientsShortBodyIsNotTheHostsFailure", async () => {
    const up = await upstream("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"), s = await start(`allow upstream.test:${up.port}`);
    const c = Client.to(s.proxy.address).send(`POST http://upstream.test:${up.port}/ HTTP/1.1\r\n${auth(s.proxy.credentials)}Content-Length: 10\r\n\r\nabc`);
    c.socket.end();
    expect(await c.all()).toStartWith("HTTP/1.1 400");
    expect(s.types()).not.toContain("network.failed");
    expect(reasons(s, "network.refused")).toEqual(["the request body ended before its Content-Length"]);
  });
  test("refusalEventsLeaveOutWhatAUrlCanCarry", () => {
    for (const [request, says] of [
      ["GET http://u:secret@registry.npmjs.org/left-pad?token=t HTTP/1.1", "GET http://registry.npmjs.org"], ["GET http://h.test:8080/x HTTP/1.1", "GET http://h.test:8080"],
      ["CONNECT u:secret@registry.npmjs.org:443 HTTP/1.1", "CONNECT registry.npmjs.org:443"], ["GET /relative?token=t HTTP/1.1", "GET (a target that is not an absolute URL)"],
      ["garbage", "garbage"], ["GET \x01http://x\0 HTTP/1.1", "GET http://x"],
    ] as const) expect(E.requestSummary(request)).toBe(says);
  });
  test("anUnreachableAllowedHostIsLogged", async () => {
    const port = await closedPort(), s = await start("allow upstream.test");
    expect(await through(s.proxy, `CONNECT upstream.test:${port} HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`)).toStartWith("HTTP/1.1 502");
    expect(s.of("network.failed").map(e => e.body)).toEqual([{ host: "upstream.test", port, reason: "Connection refused" }]);
  });
  test("plainHttpIsRelayedAsItArrives", async () => {
    const up = await upstream("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: keep-alive\r\n\r\ndata: one\n\n", "data: two\n\n"), s = await start(`allow upstream.test:${up.port}`), body = '{"q":1}';
    const c = Client.to(s.proxy.address).send(`POST http://upstream.test:${up.port}/v1/chat?x=1 HTTP/1.1\r\nHost: upstream.test:${up.port}\r\n${auth(s.proxy.credentials)}Connection: keep-alive\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
    await c.until("data: one\n\n");
    expect(c.got, "the first part arrives before the server sends the second").toBe("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: one\n\n");
    up.more.resolve();
    expect(await c.all()).toEndWith("data: one\n\ndata: two\n\n");
    expect(up.requests).toEqual([{ head: `POST /v1/chat?x=1 HTTP/1.1\r\nHost: upstream.test:${up.port}\r\nContent-Length: 7\r\nConnection: close\r\n\r\n`, body }]);
    const { reason, ...allowed } = s.of("network.allowed")[0]!.body;
    expect(allowed).toEqual({ host: "upstream.test", port: up.port, ip: "127.0.0.1" });
    expect(reason).toStartWith(`allow upstream.test:${up.port} (`);
  });
  test("connectTunnelsBytesBothWays", async () => {
    const { port } = await listen(c => { c.socket.pipe(c.socket); }), s = await start("allow echo.test");
    const c = Client.to(s.proxy.address).send(`CONNECT echo.test:${port} HTTP/1.1\r\nHost: echo.test\r\n${auth(s.proxy.credentials)}\r\n`);
    await c.until("\r\n\r\n");
    expect(c.got).toBe("HTTP/1.1 200 Connection Established\r\n\r\n");
    c.send("\x16\x03\x01 binary-ish hello\n");
    await c.until("\x16\x03\x01 binary-ish hello\n");
    expect(s.types()).toEqual(["network.allowed"]);
  });
  test("an allowed host without an address is a failure of the network, not of a rule", async () => {
    // Such as without a network at all: the user would look at rules that are right, and a model's request wouldn't be tried again.
    const s = await start("default allow\ndeny gone.test");
    for (const target of ["CONNECT bad.test:443", "GET http://bad.test/x"]) {
      const said = await through(s.proxy, `${target} HTTP/1.1\r\nHost: x\r\n${auth(s.proxy.credentials)}\r\n`);
      expect(said, target).toStartWith("HTTP/1.1 502");
      expect(said).toContain("cannot resolve bad.test");
    }
    expect(reasons(s, "network.failed")).toEqual(["cannot resolve bad.test", "cannot resolve bad.test"]);
    expect(await through(s.proxy, `CONNECT gone.test:443 HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`), "a rule names it").toStartWith("HTTP/1.1 403");
  });
  test("a host that can't be found or is refused gets one answer, whole, and nothing after it", async () => {
    const s = await start("default allow\ndeny evil.test"), ask = (target: string): Promise<string> => through(s.proxy, `${target} HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`);
    for (const target of ["CONNECT bad.test:443", "GET http://bad.test:443/x"]) expect(await ask(target), target).toBe(E.badGateway("bad.test:443", new Error("cannot resolve bad.test")).toString());
    for (const target of ["CONNECT evil.test:443", "GET http://evil.test/x"])
      expect(await ask(target), target).toBe("HTTP/1.1 403 Forbidden\r\nX-JHarness-Proxy: denied\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
  });
  test("a request line of other than three parts, and a target that isn't plain http, are refused for that", async () => {
    const s = await start("default allow");
    for (const line of ["CONNECT upstream.test:80 HTTP/1.1 x", "GET http://upstream.test/ x HTTP/1.1", "GET http://upstream.test/"])
      expect(await through(s.proxy, `${line}\r\n${auth(s.proxy.credentials)}\r\n`), line).toStartWith("HTTP/1.1 400");
    for (const target of ["https://upstream.test/", "ftp://upstream.test/", "/relative", "upstream.test:80"])
      expect(await through(s.proxy, `GET ${target} HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`), target).toStartWith("HTTP/1.1 400");
    expect(reasons(s, "network.refused")).toEqual([...Array<string>(3).fill("the request line is not METHOD TARGET VERSION"), ...Array<string>(4).fill("only CONNECT and absolute http:// requests are proxied")]);
    expect(s.types(), "no server is asked").not.toContain("network.allowed");
  });
  test("a port of 0 is that port, not the one that is meant when none is named", async () => {
    const s = await start("default deny");
    await through(s.proxy, `GET http://upstream.test:0/ HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`);
    expect(s.of("network.blocked").map(e => e.body["port"])).toEqual([0]);
    expect(E.hostHeader(Uri.parse("http://a.test:0/")!)).toBe("a.test:0");
  });
  test("a client that vanishes inside its body is no refusal, and one that vanishes before its tunnel is made gets none", async () => {
    const up = await listen(() => {}), s = await start(`allow upstream.test:${up.port}`);
    const c = Client.to(s.proxy.address).send(`POST http://upstream.test:${up.port}/ HTTP/1.1\r\n${auth(s.proxy.credentials)}Content-Length: 10\r\n\r\nabc`);
    await until("the server's end", () => up.clients.length === 1);
    c.socket.resetAndDestroy();
    await until("the connections to end", () => s.proxy.openConnections === 0);
    expect(s.types()).toEqual(["network.allowed"]);
    const held = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>();
    s.proxy.beforeTunnelConnects = () => { reached.resolve(); return held.promise; };
    const t = Client.to(s.proxy.address).send(`CONNECT upstream.test:${up.port} HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`);
    await reached.promise;
    t.socket.resetAndDestroy();
    // The proxy hears of it on its own connection.
    await Bun.sleep(100);
    held.resolve();
    await until("the connections to end", () => s.proxy.openConnections === 0);
    await Bun.sleep(100);
    expect(up.clients, "the server isn't even reached").toHaveLength(1);
    expect(s.types()).not.toContain("network.refused");
  });
  test("a question that fails ends the connection, and isn't said to be the host's failure", async () => {
    const s = await start("", { prompter: async () => { throw new Error("no terminal any more"); } });
    expect(await through(s.proxy, `CONNECT api.example.com:443 HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`)).toBe("");
    expect(s.types()).toEqual(["network.asked"]);
  });
  test("closing never answers a request whose host is still being looked up", async () => {
    const asked = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    const s = await start("default allow", { resolve: async () => { asked.resolve(); await gate.promise; return []; }, timeouts: { drain: 50 } });
    const c = Client.to(s.proxy.address).send(`CONNECT slow.test:443 HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`);
    await asked.promise;
    s.proxy.afterUpstreamsClosed = () => { gate.resolve(); return until("the request to handle the close", () => s.proxy.openConnections === 0); };
    await s.proxy.close();
    expect(await c.all()).toBe("");
  });
  test("a tunnel ends with its server, whatever time the proxy's own answers have", async () => {
    const up = await listen(async c => { await c.until("x"); c.send("bye"); c.socket.end(); }), s = await start("allow upstream.test", { timeouts: { drain: 3_600_000 } });
    const c = Client.to(s.proxy.address).send(`CONNECT upstream.test:${up.port} HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\nx`);
    expect(await c.all()).toEndWith("\r\n\r\nbye");
    await until("the connections to end", () => s.proxy.openConnections === 0, 4000);
  });
  test("a client on the Unix socket that only ends its side gets its answer", async () => {
    const up = await listen(async c => { await requestOf(c); await Bun.sleep(100); c.send("HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nlate"); c.socket.end(); });
    const s = await start("allow upstream.test"), path = join(s.tmp, "half.sock");
    await s.proxy.serveUnix(path);
    const c = Client.to({ path }).send(`GET http://upstream.test:${up.port}/ HTTP/1.0\r\n${auth(s.proxy.credentials)}\r\n`);
    c.socket.end();
    expect(await c.all()).toEndWith("\r\n\r\nlate");
  });
  test("blockedHostsGet403AndAnEvent", async () => {
    const s = await start("default deny\nallow *.example.com");
    for (const target of ["CONNECT evil.test:443", "GET http://evil.test/x", "CONNECT rebind.example.com:443", "CONNECT bad.test:443", "CONNECT upstream.test:80"])
      expect(await through(s.proxy, `${target} HTTP/1.1\r\nHost: x\r\n${auth(s.proxy.credentials)}\r\n`), target).toStartWith("HTTP/1.1 403");
    const why = reasons(s, "network.blocked");
    expect(why).toHaveLength(5);
    expect(why[0]).toStartWith("default deny");
    expect(why[2], "DNS rebinding to a private address").toStartWith("built-in deny");
    expect(why[3], "its rule, as nobody looks it up").toStartWith("default deny");
    expect(why[4], "a name of this machine's isn't looked up either").toStartWith("default deny");
    expect(s.types()).not.toContain("network.allowed");
  });
  test("offline, a name without an address is refused too, and not said to be out of reach", async () => {
    const none = empty("none"), offline = { rules: () => ({ general: none, project: none, trusted: false, offline: true }) }, connect = "CONNECT bad.test:443 HTTP/1.1\r\nHost: x\r\n";
    const s = await start("", offline);
    expect(await through(s.proxy, connect + auth(s.proxy.credentials) + "\r\n")).toStartWith("HTTP/1.1 403");
    expect(reasons(s, "network.blocked")).toEqual(["offline mode: no allow rule matches bad.test"]);
    const online = await start("default allow");
    expect(await through(online.proxy, connect + auth(online.proxy.credentials) + "\r\n"), "online it is").toStartWith("HTTP/1.1 502");
  });
  test("badRequests", async () => {
    const s = await start("allow upstream.test");
    for (const r of ["GET /relative HTTP/1.1\r\n", "CONNECT nohost HTTP/1.1\r\n", "garbage\r\n", "POST http://upstream.test/ HTTP/1.1\r\nTransfer-Encoding: chunked\r\n"])
      expect(await through(s.proxy, r + auth(s.proxy.credentials) + "\r\n"), r).toMatch(/^HTTP\/1\.1 4(00|11)/);
    expect(s.of("network.refused").map(e => e.body["status"])).toEqual([400, 400, 400, 411]);
  });

  // --- Ask (AC-06); check() decides without connecting

  /** A prompter that gives one answer and keeps what it was asked. */
  const keeping = (answer: Answer, asked: Operation[], meanwhile = (): void => {}): Prompter => async op => { asked.push(op); meanwhile(); return { answer }; };
  test("onceAllowsForTheSession", async () => {
    const asked: Operation[] = [], s = await start("", { prompter: keeping("once", asked) });
    expect(await s.proxy.check("api.example.com", 443)).not.toBeNull();
    expect(await s.proxy.check("api.example.com", 443)).not.toBeNull();
    expect(asked, "asked once per session").toEqual([{ api: "network", kind: "network", summary: "connect api.example.com:443", detail: { host: "api.example.com", port: 443 } }]);
    expect(s.types()).toEqual(["network.asked", "network.allowed", "network.allowed"]);
    expect([...s.proxy.sessionAllows]).toEqual(["api.example.com:443"]);
    expect(existsSync(s.project), "once doesn't write the file").toBe(false);
  });
  test("many connections at once ask one question (new here)", async () => {
    const asked: Operation[] = [], s = await start("", { prompter: async op => { asked.push(op); await Bun.sleep(20); return { answer: "once" }; } });
    const all = await Promise.all(Array.from({ length: 10 }, () => s.proxy.check("api.example.com", 443)));
    expect(all.every(a => a !== null)).toBe(true);
    expect(asked).toHaveLength(1);
  });
  test("a host that was allowed doesn't wait for a question about another", async () => {
    const later1 = Promise.withResolvers<{ answer: Answer }>(), s = await start("", { prompter: async op => op.summary.includes("slow") ? later1.promise : { answer: "once" } });
    expect(await s.proxy.check("api.example.com", 443)).not.toBeNull();
    const slow = s.proxy.check("slow.example.com", 443);
    await until("the question", () => s.of("network.asked").length === 2);
    expect(await s.proxy.check("api.example.com", 443)).not.toBeNull();
    later1.resolve({ answer: "deny" });
    expect(await slow).toBeNull();
  });
  const PUBLIC = literal("93.184.216.34");
  test("alwaysAppendsToTheProjectFile", async () => {
    const s = await start("", { prompter: always("always") });
    file(s.project, "deny tracker.example.com");
    expect(await s.proxy.check("API.example.com", 443)).not.toBeNull();
    expect(readFileSync(s.project, "utf8")).toBe("deny tracker.example.com\nallow api.example.com:443\n");
    expect(decide(s.proxy.rules, "api.example.com", 443, PUBLIC).action, "reloaded: the new rule decides now").toBe("allow");
    expect(reasons(s, "network.allowed")).toEqual(["allowed by the user; saved to " + s.project]);
  });
  test("alwaysWaitsForAnotherJHarnessAndSaysWhenItCantBeSaved", async () => {
    const s = await start("", { prompter: always("always") }), folder = dirname(s.project), text = "deny tracker.example.com\n";
    file(s.project, text);
    const held = openSync(folder, "r");
    expect(lock(held)).toBe("ours");
    expect(await s.proxy.check("a.example.com", 443), "the yes counts all the same").not.toBeNull();
    expect(readFileSync(s.project, "utf8")).toBe(text);
    expect(s.of("session.log_notice").at(-1)!.body["notice"]).toBe(
      `The rule for a.example.com:443 wasn't saved, so it counts for this session only: another jharness is changing files in ${folder}; nothing was written`);
    // What the other one writes meanwhile stays.
    const next = s.proxy.check("b.example.com", 443);
    await Bun.sleep(100);
    file(s.project, text + "deny other.example.com\n");
    closeSync(held);
    expect(await next).not.toBeNull();
    expect(readFileSync(s.project, "utf8")).toBe(text + "deny other.example.com\nallow b.example.com:443\n");
  }, 10_000);
  test("an always is saved only when its line reads back as what was asked (new here)", async () => {
    for (const [host, saved] of [
      ["my_bucket.example.com", null], ["example.com.", null], ["good.com#.evil.test", null], ["*.com", null], ["a b.test", null], [" c.test", null], ["x.test:443\nallow y.test", null], ["fe80::1%1", null],
      ["1.2.3.4", "1.2.3.4:443"], ["2606:4700::1111", "[2606:4700::1111]:443"], ["Xn--e1.Test", "xn--e1.test:443"],
    ] as const) {
      const s = await start("", { prompter: always("always") });
      expect(await s.proxy.check(host, 443), host).not.toBeNull();
      expect(await s.proxy.check(host, 443), "for the session at least").not.toBeNull();
      expect(existsSync(s.project) ? readFileSync(s.project, "utf8") : null, host).toBe(saved && `allow ${saved}\n`);
      if (saved === null) expect(s.of("session.log_notice").at(-1)!.body["notice"]).toBe(`The rule for ${E.keyOf(host, 443)} wasn't saved, so it counts for this session only: a line of a rules file can't name exactly this host`);
    }
  });
  test("alwaysInAnUntrustedProjectIsWrittenButInactive", async () => {
    const s = await start("", { trusted: false, prompter: always("always") });
    expect(await s.proxy.check("api.example.com", 443), "allowed for this session").not.toBeNull();
    expect(readFileSync(s.project, "utf8")).toBe("allow api.example.com:443\n");
    expect(decide(s.proxy.rules, "api.example.com", 443, PUBLIC).action, "the line counts only once the project is trusted (D-047)").toBe("ask");
  });
  test("denyAndHeadlessBlock", async () => {
    const s = await start("", { prompter: always("deny") });
    expect(await s.proxy.check("api.example.com", 443)).toBeNull();
    expect(reasons(s, "network.blocked")).toEqual(["denied by the user"]);
    const headless = await start("");
    expect(await headless.proxy.check("api.example.com", 443)).toBeNull();
    expect(reasons(headless, "network.blocked"), "no user said no").toEqual(["no one could answer, as this run has no prompt"]);
  });
  test("aUnixSocketThatCannotBeBoundIsClosed", async () => {
    const s = await start("", { prompter: always("deny") }), missing = join(s.tmp, "no-such-folder/proxy.sock");
    const open = (): number => process.platform === "linux" ? readdirSync("/proc/self/fd").length : 0, before = open();
    for (let i = 0; i < 200; i++) await expect(s.proxy.serveUnix(missing)).rejects.toThrow();
    expect(open() - before).toBeLessThan(50);
    const path = join(s.tmp, "proxy.sock");
    await s.proxy.serveUnix(path);
    expect(existsSync(path)).toBe(true);
    await expect(s.proxy.serveUnix(path)).rejects.toThrow("already serving " + path);
    await s.proxy.close();
    expect(existsSync(path)).toBe(false);
  });
  test("hostPortParsing", () => {
    expect(E.hostPort("example.com:443")).toEqual({ host: "example.com", port: 443 });
    expect(E.hostPort("[::1]:8443")).toEqual({ host: "::1", port: 8443 });
    for (const port of [1, 65535]) expect(E.hostPort("a:" + port)).toEqual({ host: "a", port });
    for (const bad of ["example.com", "example.com:0", ":443", "[::1]", "[::1", "[]:1", "a:65536", "a:123456", "a:-1"]) expect(E.hostPort(bad), bad).toBeNull();
    expect(E.keyOf("::1", 80)).toBe("[::1]:80");
  });
  test("plainHttpSendsTheCheckedHostNotTheClients", async () => {
    const up = await upstream("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"), s = await start(`allow upstream.test:${up.port}`);
    expect(await through(s.proxy, `GET http://upstream.test:${up.port}/x HTTP/1.1\r\nHost: evil.example\r\n${auth(s.proxy.credentials)}host: second.example\r\n\r\n`)).toStartWith("HTTP/1.1 200");
    expect(up.requests[0]!.head).toBe(`GET /x HTTP/1.1\r\nHost: upstream.test:${up.port}\r\nConnection: close\r\n\r\n`);
  });
  test("theHostHeaderNamesTheDefaultPortAndIpv6TargetsAsTheUrlDoes", () => {
    for (const [u, h] of [["http://upstream.test/a", "upstream.test"], ["http://u:p@upstream.test:8080/a", "upstream.test:8080"], ["http://[::1]:81/", "[::1]:81"]] as const) expect(E.hostHeader(Uri.read(u))).toBe(h);
  });
  /** Sends each request, all of which must get a 400 before any rule, and none reach the server. */
  async function all400(make: (url: string, auth: string) => string[]): Promise<Started> {
    const up = await upstream("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"), s = await start(`allow upstream.test:${up.port}`), bad = make(`http://upstream.test:${up.port}/x`, auth(s.proxy.credentials));
    for (const r of bad) {
      const c = Client.to(s.proxy.address).send(r);
      c.socket.end();
      expect(await c.all(), JSON.stringify(r)).toStartWith("HTTP/1.1 400");
    }
    expect(up.requests, "nothing reached the server").toEqual([]);
    expect(refused(s, 400)).toHaveLength(bad.length);
    expect(s.types(), "refused before the rules").not.toContain("network.allowed");
    for (const e of s.events) for (const v of Object.values(e.body)) expect(String(v)).not.toMatch(/[\r\n]/);
    return s;
  }
  test("ambiguousContentLengthsAreRefused", async () => {
    const lengths = ["3\r\nContent-Length: 3", "3\r\ncontent-length: 30", "+3", "-3", "", "3 3", "0x3", "3,3", "1234567890123456789"];
    const s = await all400((u, a) => lengths.map(l => `POST ${u} HTTP/1.1\r\n${a}Content-Length: ${l}\r\n\r\nabc`));
    for (const why of refused(s, 400)) expect(why).toContain("Content-Length");
  });
  test("bareLineBreaksAndOtherVersionsAreRefused", () => all400((u, a) => [
    ["HTTP/1.1", "X-A: a\nHost: other.vhost\r\n"], ["HTTP/1.1", "X-A: a\nTransfer-Encoding: chunked\r\n"], ["HTTP/1.1", "X-A: a\rHost: other.vhost\r\n"], ["HTTP/1.1\nHost: other.vhost", ""],
    ["HTTP/1.1\r", ""], ["HTTP/2.0", ""], ["HTTP/1.1x", ""], ["http/1.1", ""], ["HTTP/1", ""],
  ].map(([version, more]) => `GET ${u} ${version}\r\n${a}${more}\r\n`)).then(() => {}));
  test("controlCharactersAndMethodsThatAreNotTokensAreRefused", async () => {
    await all400((u, a) => [
      ...["a\0b", "a\x01b", "a\x0bb", "a\x7fb", "\x0ba", "a\x0c", "a\x1c", "\x1fa"].map(v => `GET ${u} HTTP/1.1\r\n${a}X-A: ${v}\r\n\r\n`),
      ...[`GET ${u}\0y`, `G@T ${u}`, `GE/T ${u}`, `G\xe9T ${u}`].map(l => `${l} HTTP/1.1\r\n${a}\r\n`),
    ]);
    const up = await upstream("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"), s = await start(`allow upstream.test:${up.port}`);
    expect(await through(s.proxy, `GET http://upstream.test:${up.port}/x HTTP/1.1\r\n${auth(s.proxy.credentials)}X-A: a\tb\xe9\r\n\r\n`), "a tab and a byte beyond ASCII may stand in a value").toStartWith("HTTP/1.1 200");
    expect(up.requests[0]!.head).toContain("\r\nX-A: a\tb\xe9\r\n");
  });
  test("aPlainDigitContentLengthStillWorks", async () => {
    const up = await upstream("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"), s = await start(`allow upstream.test:${up.port}`);
    expect(await through(s.proxy, `POST http://upstream.test:${up.port}/ HTTP/1.1\r\n${auth(s.proxy.credentials)}Content-Length:  003 \r\n\r\nabc`)).toStartWith("HTTP/1.1 200");
    expect(up.requests[0]!.body).toBe("abc");
  });
  test("aBodyCutOffByClosingTheProxyLogsNoRefusal", async () => {
    const { port, clients } = await listen(() => {}), s = await start(`allow upstream.test:${port}`), path = join(s.tmp, "p.sock");
    await s.proxy.serveUnix(path);
    Client.to({ path }).send(`POST http://upstream.test:${port}/ HTTP/1.1\r\n${auth(s.proxy.credentials)}Content-Length: 10\r\n\r\nabc`);
    await until("the server to get the head and the first bytes", () => clients[0]?.got.endsWith("\r\n\r\nabc") ?? false);
    await s.proxy.close();
    await until("the connection to end", () => s.proxy.openConnections === 0);
    expect(s.types()).not.toContain("network.refused");
  });
  test("aRefusalAfterCloseIsNotLogged", async () => {
    const s = await start("");
    await s.proxy.close();
    s.proxy.refusedEvent(null, 400, "the request body ended before its Content-Length", "POST http://upstream.test/");
    expect(s.types()).toEqual([]);
  });
  test("aRefusalAlwaysArrives", async () => {
    const s = await start("default deny\n"), body = "x".repeat(200_000);
    for (let i = 0; i < 300; i++) {
      const challenged = await through(s.proxy, `POST http://api.example.com/v1 HTTP/1.1\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
      expect(challenged, "a challenge, run " + i).toStartWith("HTTP/1.1 407 ");
      const plain = await through(s.proxy, `POST http://api.example.com/v1 HTTP/1.1\r\n${auth(s.proxy.credentials)}Content-Length: ${body.length}\r\n\r\n${body}`);
      expect(plain, "http, run " + i).toStartWith("HTTP/1.1 403 Forbidden\r\nX-JHarness-Proxy: denied\r\n");
      expect(await through(s.proxy, `CONNECT api.example.com:443 HTTP/1.1\r\nHost: api.example.com:443\r\n${auth(s.proxy.credentials)}\r\n`), "https, run " + i).toStartWith("HTTP/1.1 403 ");
    }
  }, 60_000);
  test("aTricklingBodyDoesNotHoldARefusalOpen", async () => {
    const s = await start("default deny\n"), c = Client.to(s.proxy.address).send(`POST http://api.example.com/v1 HTTP/1.1\r\n${auth(s.proxy.credentials)}Content-Length: 1000000\r\n\r\n`), from = performance.now();
    expect(await c.all(), "answered before the body came").toStartWith("HTTP/1.1 403 ");
    while (!c.reset && performance.now() - from < 20_000) { c.send("x"); await Bun.sleep(50); }
    expect(performance.now() - from).toBeLessThan(10_000);
    await until("the connection to end", () => s.proxy.openConnections === 0);
  }, 30_000);
  test("anEndlessBodyDoesNotHoldARefusalOpen", async () => {
    const s = await start("default deny\n"), c = Client.to(s.proxy.address).send(`POST http://api.example.com/v1 HTTP/1.1\r\n${auth(s.proxy.credentials)}Content-Length: 99999999999\r\n\r\n`), chunk = Buffer.alloc(64 * 1024);
    let sent = 0;
    while (sent < 2 ** 30 && !c.socket.destroyed && !c.reset) await new Promise<void>(r => c.socket.write(chunk, e => { if (!e) sent += chunk.length; r(); }));
    expect(sent, "what the proxy took").toBeLessThan(64 << 20);
    await until("the connection to end", () => s.proxy.openConnections === 0);
  }, 30_000);

  // --- What an "always" counts for

  /** One "always" from a project's folder, whose files `meanwhile` changes while the question waits. */
  async function yes(folder: string, { trusted = true, everywhere = (): boolean => false, meanwhile = (): void => {} } = {}): Promise<{ says: unknown; notices: string }> {
    const rules = join(folder, "network.rules"), bus = new EventBus("s-always"), notices: string[] = [], asked: Operation[] = [];
    bus.subscribe(e => { if (e.type === "session.log_notice") notices.push(String(e.body["notice"])); });
    const p = await E.EgressProxy.start({
      rules: () => ({ general: empty(rules), project: load(rules), trusted }), prompter: keeping("always", asked, meanwhile), bus, origin: () => main(1), projectRules: rules, resolve,
    });
    later(() => p.close());
    p.rulesCountEverywhere(everywhere);
    expect(await p.check("api.example.com", 443)).not.toBeNull();
    expect(await p.check("api.example.com", 443)).not.toBeNull();
    expect(asked, "it counts for the session").toHaveLength(1);
    return { says: asked[0]!.detail!["always"], notices: notices.join("\n") };
  }
  test("alwaysIsNotSavedThroughALink", async () => {
    const t = temp(), kept = file(join(t, "other/network.rules"), "# kept\n");
    symlinkSync(join(t, "other"), join(dir(t, "a"), ".jharness"));
    symlinkSync(kept, join(dir(t, "b/.jharness"), "network.rules"));
    for (const [ws, link] of [["a", ".jharness"], ["b", "network.rules"]] as const) {
      const { says, notices } = await yes(join(t, ws, ".jharness"));
      expect(readFileSync(kept, "utf8"), "nothing written through the link").toBe("# kept\n");
      expect(says).toBe(`for this session (${link} is a link)`);
      expect(notices).toContain("this session only");
    }
  });
  test("aYesForTheSessionIsNotSavedOnceTheLinkIsGone", async () => {
    const t = temp(), at = join(dir(t, "ws"), ".jharness");
    symlinkSync(dir(t, "elsewhere"), at);
    const { says, notices } = await yes(at, { meanwhile: () => { rmSync(at); mkdirSync(at); } });
    expect(says).toStartWith("for this session");
    expect(existsSync(join(at, "network.rules")), "nothing saved for the project").toBe(false);
    expect(notices).toContain("this session only");
  });
  test("aYesForTheProjectIsNotSavedForEveryProject", async () => {
    const at = dir(temp(), "ws/.jharness");
    let wide = false;
    const { says, notices } = await yes(at, { everywhere: () => wide, meanwhile: () => { wide = true; } });
    expect(says, "for this project").toBeUndefined();
    expect(existsSync(join(at, "network.rules")), "nothing saved").toBe(false);
    expect(notices).toContain(`this session only: ${join(at, "network.rules")} changed while the question waited`);
    expect((await yes(dir(temp(), "home/.jharness"), { everywhere: () => true })).says).toBe("for every project");
  });
  test("aSavedRuleInAFileThatDoesNotLoadIsNotCalledUnsaved", async () => {
    const at = dir(temp(), "ws/.jharness"), f = join(at, "network.rules"), { notices } = await yes(at, { meanwhile: () => { file(f, "frobnicate\n"); } });
    expect(readFileSync(f, "utf8")).toBe("frobnicate\nallow api.example.com:443\n");
    expect(notices).not.toContain("wasn't saved");
    expect(notices).toContain("was saved to " + f);
  });
  test("alwaysInAnUntrustedProjectSaysItWaitsForTrust", async () => {
    const at = dir(temp(), "ws/.jharness");
    expect((await yes(at, { trusted: false })).says).toBe("for this project, once you trust it");
    expect(readFileSync(join(at, "network.rules"), "utf8")).toBe("allow api.example.com:443\n");
  });
});

describe("addresses and names (new here)", () => {
  test("the system's names: odd spellings are the address they spell or nothing", async () => {
    const r = async (h: string): Promise<string[]> => (await E.systemResolver(h).catch(() => [])).map(a => a.bytes.join("."));
    // Without the system, which may ask a name server for them.
    for (const h of ["localhost", "LOCALHOST.", "data.localhost", "a.b.LocalHost."]) expect(await r(h), h).toEqual(["127.0.0.1"]);
    for (const h of ["127.1", "2130706433", "::ffff:127.0.0.1", "::ffff:7f00:1"]) expect(await r(h), h).toEqual(["127.0.0.1"]);
    for (const h of ["0x7f.1", "0x7f000001", "127.0.0.0x1", "localhost\0.evil.com", "local\xadhost", "ｌocalhost", "a b", "[::1]x", "::1%nope", "256.1.1.1", "127.0.0.1.", "0x7f.1.", "q..localhost", ".localhost", "x".repeat(64) + ".localhost", "x.".repeat(123) + "localhost"]) expect(await r(h), h).toEqual([]);
  });
  test("each spelling of this machine is refused, as is a name whose answer holds one", async () => {
    const { port, clients } = await listen(() => {}), s = await start("default allow", { resolve: E.systemResolver });
    for (const h of ["127.0.0.1", "127.1", "2130706433", "0", "[::1]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "localhost", "LOCALHOST"])
      expect(await through(s.proxy, `CONNECT ${h}:${port} HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`), h).toStartWith("HTTP/1.1 403");
    expect(clients).toHaveLength(0);
    for (const answer of [["8.8.8.8", "::ffff:10.0.0.1"], ["::ffff:169.254.169.254"], ["fe80::1"], ["fd00::1"]]) {
      const own = await start("default allow", { resolve: async () => answer.map(literal) });
      expect(await own.proxy.check("x.example.com", 443), answer.join()).toBeNull();
    }
    const none = await start("default allow", { resolve: async () => [] });
    expect(await none.proxy.check("x.example.com", 443).catch((e: Error) => e.message), "no answer: nothing to connect to").toBe("cannot resolve x.example.com");
  });
  test("the address that was checked is the one connected to, though the name's answer changes", async () => {
    const up = await upstream("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
    let asked = 0;
    const s = await start("allow 127.0.0.1", { resolve: async () => [literal(asked++ === 0 ? "127.0.0.1" : "10.0.0.1")] });
    expect(await through(s.proxy, `GET http://changes.test:${up.port}/ HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`)).toEndWith("ok");
    expect(asked, "one question for one connection").toBe(1);
  });
  test("a question is the session's, not that of whoever opened the connection's code", async () => {
    const callers: string[] = [], s = await start("", { prompter: async () => { callers.push(Caller.current()); return { answer: "deny" }; } });
    await Caller.as("plugin-x", () => through(s.proxy, `CONNECT a.test:443 HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`));
    expect(callers).toEqual(["main"]);
  });
});

describe("EgressProxyChaosTest", () => {
  const get = async (port: number, line = `GET http://upstream.test:${port}/x`): Promise<string> => {
    const { proxy } = await start("allow upstream.test\n", { prompter: always("deny") });
    return through(proxy, `${line} HTTP/1.1\r\nHost: upstream.test\r\n${auth(proxy.credentials)}\r\n`);
  };
  /** A server that reads the request's head and then does `then`. */
  const server = async (then: (c: Client) => unknown): Promise<number> => (await listen(async c => { await requestOf(c); await then(c); })).port;

  test("aRefusedUpstreamGetsA502ThatSaysSo", async () => {
    const port = await closedPort(), r = await get(port), body = `jharness egress proxy: cannot reach upstream.test:${port}: Connection refused\n`;
    expect(r).toBe(`HTTP/1.1 502 Bad Gateway\r\nX-JHarness-Proxy: upstream\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
  });
  test("aRefusedTunnelGetsA502ThatSaysSo", async () => {
    const port = await closedPort(), r = await get(port, `CONNECT upstream.test:${port}`);
    expect(r).toStartWith("HTTP/1.1 502 Bad Gateway\r\n");
    expect(r).toContain(`cannot reach upstream.test:${port}: Connection refused`);
  });
  test("anUpstreamResetMidBodyIsACutNotA502InTheBody", async () => {
    const r = await get(await server(async c => { c.send("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: one\n\n"); await Bun.sleep(50); c.socket.resetAndDestroy(); }));
    expect(r).toStartWith("HTTP/1.1 200 OK\r\n");
    expect(r).toEndWith("data: one\n\n");
  });
  test("anUpstreamThatClosesWithoutAnAnswerGetsA502", async () => {
    const port = await server(c => c.socket.end()), r = await get(port);
    expect(r).toStartWith("HTTP/1.1 502 Bad Gateway\r\n");
    expect(r).toContain(`cannot reach upstream.test:${port}: the server closed the connection without an answer`);
  });
  test("anUpstreamThatResetsInsideItsHeadGetsA502", async () => {
    const port = await server(async c => { c.send("HTTP/1.1 200 OK\r\nContent-Ty"); await Bun.sleep(20); c.socket.resetAndDestroy(); }), r = await get(port);
    expect(r).toStartWith("HTTP/1.1 502 Bad Gateway\r\n");
    expect(r).toContain(`cannot reach upstream.test:${port}: Connection reset`);
  });
  test("aSlowUpstreamIsRelayedAsItArrives", async () => {
    const port = await server(async c => {
      c.send("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n");
      for (let i = 0; i < 5; i++) { c.send(`data: ${i}\n\n`); await Bun.sleep(200); }
      c.socket.end();
    }), from = performance.now();
    expect(await get(port)).toEndWith("data: 0\n\ndata: 1\n\ndata: 2\n\ndata: 3\n\ndata: 4\n\n");
    expect(performance.now() - from, "it waited for the slow server").toBeGreaterThan(800);
  });
  test("aBadGatewayNamesTheFailureOnOneLine", () => {
    const none = new Error("");
    none.name = "SocketException";
    expect(E.badGateway("h.test:1", none).toString()).toEndWith("\r\n\r\njharness egress proxy: cannot reach h.test:1: SocketException\n");
    const r = E.badGateway("h.test:1", new Error("two\r\nlines\nhere")).toString(), body = "jharness egress proxy: cannot reach h.test:1: two lines here\n";
    expect(r).toEndWith("\r\n\r\n" + body);
    expect(r).toContain(`Content-Length: ${body.length}\r\n`);
  });
  test("aUnixSocketThatCannotBeBoundLeavesTheTcpListenerWorking", async () => {
    const up = await upstream("HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n"), { proxy, tmp } = await start("allow upstream.test\n");
    await expect(proxy.serveUnix(join(tmp, "missing/proxy.sock"))).rejects.toThrow();
    expect(await through(proxy, `GET http://upstream.test:${up.port}/ HTTP/1.1\r\n${auth(proxy.credentials)}\r\n`)).toStartWith("HTTP/1.1 204 No Content\r\n");
  });
  test("a slow reader holds the sender back, on both sides (new here)", async () => {
    const chunk = Buffer.alloc(64 * 1024), total = 64 << 20;
    let given = 0;
    const flood = async (c: Client): Promise<void> => { while (given < total && !c.socket.destroyed) await new Promise<void>(r => c.socket.write(chunk, e => { if (!e) given += chunk.length; r(); })); c.socket.end(); };
    const { port } = await listen(flood), { proxy } = await start("allow upstream.test\n");
    const c = Client.to(proxy.address).send(`CONNECT upstream.test:${port} HTTP/1.1\r\n${auth(proxy.credentials)}\r\n`);
    await c.until("\r\n\r\n");
    c.socket.pause();
    await Bun.sleep(300);
    const held = given;
    await Bun.sleep(300);
    expect(given, "it stopped").toBe(held);
    expect(held).toBeLessThan(32 << 20);
    let got = 0;
    c.socket.removeAllListeners("data").on("data", d => { got += d.length; }).resume();
    await c.ended.promise;
    expect(got, "and nothing was lost").toBeGreaterThanOrEqual(total - (1 << 20));
  }, 30_000);
  test("a client that stalls is given up on (new here)", async () => {
    const silent = await listen(() => {}), s = await start("allow upstream.test", { timeouts: { connect: 200, read: 200 } }), a = auth(s.proxy.credentials);
    for (const part of ["", "GET http://upstream", `GET http://upstream.test/ HTTP/1.1\r\n${a}`]) expect(await through(s.proxy, part), "inside the head: " + part).toBe("");
    expect(await through(s.proxy, `POST http://upstream.test:${silent.port}/ HTTP/1.1\r\n${a}Content-Length: 9\r\n\r\nabc`), "inside the body").toStartWith("HTTP/1.1 400");
    expect(reasons(s, "network.refused")).toEqual(["the request body stalled or broke off"]);
    expect(s.types()).not.toContain("network.failed");
    await until("the connections to end", () => s.proxy.openConnections === 0);
  });
  test("IPv6 too: by address, checked and connected to (new here)", async () => {
    const server = createServer(c => { c.on("error", () => {}); c.once("data", () => c.end("HTTP/1.1 200 OK\r\n\r\nsix")); });
    if (!await new Promise<boolean>(r => { server.once("error", () => r(false)); server.listen(0, "::1", () => r(true)); })) return;
    later(() => server.close());
    const { port } = server.address() as { port: number }, get = (s: Started, h: string): Promise<string> => through(s.proxy, `GET http://${h}:${port}/ HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`);
    expect(await get(await start("allow [::1]", { resolve: E.systemResolver }), "[0:0::1]")).toEndWith("six");
    expect(await get(await start("default allow", { resolve: E.systemResolver }), "[::1]")).toStartWith("HTTP/1.1 403");
  });
  test("peers that vanish at any point leave nothing behind (new here)", async () => {
    const { port } = await listen(async c => { await Bun.sleep(c.got.length % 7); if (Math.random() < 0.5) c.socket.resetAndDestroy(); else { c.send("HTTP/1.1 200 OK\r\n\r\nx"); await Bun.sleep(3); c.socket.destroy(); } });
    const { proxy } = await start("allow upstream.test\n"), a = auth(proxy.credentials);
    await Promise.all(Array.from({ length: 150 }, async (_, i) => {
      const whole = i % 2 ? `CONNECT upstream.test:${port} HTTP/1.1\r\n${a}\r\nhello` : `POST http://upstream.test:${port}/ HTTP/1.1\r\n${a}Content-Length: 9\r\n\r\nhello`;
      const c = Client.to(proxy.address).send(whole.slice(0, 1 + i * 7 % whole.length));
      await Bun.sleep(i % 11);
      if (i % 3 === 0) c.socket.resetAndDestroy(); else if (i % 3 === 1) c.socket.destroy(); else c.socket.end();
    }));
    await until("the connections to end", () => proxy.openConnections === 0);
  });
});

describe("CallerCredentialsTest", () => {
  const callers = async (general: string, answer: Answer): Promise<Started & { prompted: string[] }> => {
    const prompted: string[] = [], s = await start(general, { turn: 3, prompter: async op => { prompted.push(op.summary); return { answer }; } });
    return { ...s, prompted };
  };
  const connect = (s: Started, c: E.Credentials): Promise<string> => through(s.proxy, `CONNECT blocked.example.com:443 HTTP/1.1\r\n${auth(c)}\r\n`);
  test("eachCallerHasItsOwnCredentials", async () => {
    const { proxy } = await start(""), main = proxy.credentials, plugin = proxy.credentialsFor("plugin-x");
    expect(proxy.credentialsFor("main")).toEqual(main);
    expect(proxy.credentialsFor(null)).toEqual(main);
    expect(plugin.user).toBe(main.user);
    expect(plugin.password).not.toBe(main.password);
    expect(proxy.credentialsFor("plugin-x"), "the same caller keeps its credentials").toEqual(plugin);
    expect(proxy.credentialsFor("sub-1").password).not.toBe(plugin.password);
    expect(plugin.password, "32 random bytes in hex").toMatch(/^[0-9a-f]{64}$/);
  });
  test("aCallersConnectionIsDecidedAsTheCallers", async () => {
    const s = await callers("default deny", "once");
    expect(await connect(s, s.proxy.credentialsFor("plugin-x"))).toStartWith("HTTP/1.1 403");
    expect(await connect(s, s.proxy.credentials)).toStartWith("HTTP/1.1 403");
    expect(await connect(s, { user: "jharness", password: "0".repeat(64) }), "credentials the proxy never gave out").toStartWith("HTTP/1.1 407");
    expect(s.of("network.blocked").map(e => [e.agent, e.turn])).toEqual([["plugin-x", 3], ["main", 3]]);
    // A refusal names its caller too, and main as nobody in particular.
    for (const caller of ["plugin-x", "main"]) await through(s.proxy, `CONNECT nohost HTTP/1.1\r\n${auth(s.proxy.credentialsFor(caller))}\r\n`);
    expect(s.of("network.refused").slice(-2).map(e => [e.agent, e.body["caller"]])).toEqual([["plugin-x", "plugin-x"], ["main", undefined]]);
  });
  test("theCallerAskerAnswersForItsCallers", async () => {
    const s = await callers("", "once"), asked: [string, Operation][] = [];
    s.proxy.askAs(async (caller, op) => { asked.push([caller, op]); return { answer: "deny" }; });
    expect(await s.proxy.check("api.example.com", 443, "plugin-x")).toBeNull();
    expect(asked).toEqual([["plugin-x", { api: "network", kind: "network", summary: "connect api.example.com:443 (for plugin-x)", detail: { host: "api.example.com", port: 443, caller: "plugin-x" } }]]);
    expect(s.prompted, "the session's prompter isn't asked for another caller").toEqual([]);
    expect(s.events.map(e => [e.type, e.agent, e.body["caller"], e.body["reason"]])).toEqual([["network.asked", "plugin-x", "plugin-x", "no rule matched"], ["network.blocked", "plugin-x", undefined, "denied by the user"]]);
    expect(await s.proxy.check("api.example.com", 443, "main"), "main still asks the session's prompter").not.toBeNull();
    expect(s.prompted).toEqual(["connect api.example.com:443"]);
    expect(asked).toHaveLength(1);
    expect(s.of("network.allowed").map(e => [e.agent, e.body["reason"]])).toEqual([["main", "allowed by the user for this session"]]);
  });
  test("aCallersOnceAllowsTheHostForTheSession", async () => {
    const s = await callers("", "deny");
    s.proxy.askAs(async () => ({ answer: "once" }));
    expect(await s.proxy.check("api.example.com", 443, "sub-2")).not.toBeNull();
    expect(await s.proxy.check("api.example.com", 443, "main"), "a session allow").not.toBeNull();
    expect(s.prompted).toEqual([]);
    expect(s.of("network.allowed").map(e => [e.agent, e.body["reason"]])).toEqual([["sub-2", "allowed by the user for this session"], ["main", "allowed for this session"]]);
  });
  test("anUnattendedCallerIsBlockedAndSaysWhy", async () => {
    const s = await callers("", "once");
    s.proxy.askAs(async () => ({ answer: "unattended" }));
    expect(await s.proxy.check("api.example.com", 443, "sub-3")).toBeNull();
    expect(s.of("network.blocked").map(e => [e.agent, e.body["reason"]])).toEqual([["sub-3", "no one could answer (no turn was running, or a background subagent asked)"]]);
  });
  test("withoutACallerAskerTheSessionsPrompterAsks", async () => {
    const s = await callers("", "deny");
    expect(await s.proxy.check("api.example.com", 443, "plugin-y")).toBeNull();
    expect(s.prompted).toEqual(["connect api.example.com:443"]);
    expect(s.of("network.blocked")[0]!.agent).toBe("plugin-y");
  });
});
