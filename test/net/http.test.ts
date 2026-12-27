import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { createServer as tlsServer } from "node:tls";
import * as Timeouts from "../../src/config/timeouts.ts";
import { DEFAULTS } from "../../src/config/httpsettings.ts";
import { main } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import type { Header } from "../../src/net/conn.ts";
import { basic } from "../../src/net/egressproxy.ts";
import * as Client from "../../src/net/httpclient.ts";
import * as Http from "../../src/net/httpoperations.ts";
import { Caller } from "../../src/security/permissions.ts";
import { changesState } from "../../src/security/operation.ts";
import { until } from "../support/until.ts";
import { later, listen, requestOf, start, type Started, closeAll } from "./help.ts";

afterEach(closeAll);

/** The message of the error of a kind that a call must end in. */
async function failure(call: () => unknown, kind: new (...a: never[]) => Error = Client.HttpException): Promise<string> {
  try { await call(); }
  catch (e) { if (e instanceof kind) return e.message; throw e; }
  throw new Error("nothing was refused");
}
const PAGE = '<html><head><title>Guide</title><script>steal()</script></head><body><nav>menu</nav><h1>Intro</h1><p>Read <a href="/docs">the docs</a>.</p><ul><li>one</li><li>two</li></ul></body></html>';

describe("HttpOperationsTest", () => {
  let s: Started, ops: Http.HttpOperations, port: number, slow: number;
  const url = (path: string): string => `http://site.test:${port}${path}`;
  const operations = (more: object = {}): Http.HttpOperations =>
    new Http.HttpOperations(s.bus, () => main(1), { ...DEFAULTS, maxResponseBytes: 256 * 1024, maxChars: 100_000, ...more }, Timeouts.DEFAULTS);
  beforeEach(async () => {
    slow = 0;
    const text = (status: number, type: string, body: string | Uint8Array, headers: Record<string, string> = {}): Response => new Response(body as string, { status, headers: { "Content-Type": type, ...headers } });
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, async fetch(r) {
      const { pathname } = new URL(r.url);
      switch (pathname) {
        case "/page": return text(200, "text/html; charset=utf-8", PAGE);
        case "/json": { const h = new Headers({ "Content-Type": "application/json" }); h.append("X-Multi", "a"); h.append("X-Multi", "b"); return new Response('{"ok":true}', { headers: h }); }
        case "/latin1": return text(200, "text/plain; charset=ISO-8859-1", Buffer.from("café", "latin1"));
        case "/bin": return text(200, "application/octet-stream", "\0\x01binary");
        case "/big": return text(200, "text/plain", "x".repeat(200_000));
        case "/huge": return text(200, "text/plain", "y".repeat(300 * 1024));
        case "/missing": return text(404, "text/html", "<title>Not here</title><p>gone</p>");
        case "/redirect": return text(302, "text/plain", "", { Location: "/page" });
        case "/loop": return text(302, "text/plain", "", { Location: "/loop" });
        case "/to-denied": return text(302, "text/plain", "", { Location: "http://denied.test/" });
        case "/slow": slow++; await Bun.sleep(3000); return text(200, "text/plain", "late");
        case "/echo": return text(201, "text/plain", `${r.method}|${await r.text()}|${r.headers.get("X-Test")}|${r.headers.get("User-Agent")}`);
        default: return text(404, "text/plain", "");
      }
    } });
    later(() => server.stop(true));
    port = server.port!;
    s = await start("default deny\nallow site.test\n");
    Client.useProxy(s.proxy.address, s.proxy.credentials);
    ops = operations();
  });
  afterEach(() => { Client.stopProxy(s.proxy.address); });
  const http = (req: Fields, o = ops): Promise<Fields> => o.http(o.check(req)), page = (path: string): Promise<Fields> => ops.fetchPage(ops.checkFetch({ url: url(path) }));

  test("requestsAreChecked", () => {
    const u = url("/json");
    for (const bad of [
      {}, { url: "ftp://x/" }, { url: "file:///etc/passwd" }, { url: "/relative" }, { url: "http://user:pw@site.test/" }, { url: u, method: "TRACE" }, { url: u, body: "x" }, { url: u, method: "POST", body: {} }, { url: u, extra: 1 },
      { url: u, timeoutMs: 999999999 }, { url: `http://${"a".repeat(9000)}/` },
    ]) expect(() => ops.check(bad), JSON.stringify(bad).slice(0, 80)).toThrow(RangeError);
    expect(() => ops.checkFetch({ url: u, method: "GET" })).toThrow(RangeError);
    expect(ops.check({ url: u, method: "post", body: "x" }).method).toBe("POST");
  });
  test("headersAreChecked", () => {
    const check = (headers: object): Http.Request => ops.check({ url: url("/json"), headers });
    for (const h of ["Host", "content-length", "Connection", "Transfer-Encoding", "Upgrade", "Expect", "TE", "Proxy-Authorization", "proxy-connection", "bad name", ""]) expect(() => check({ [h]: "x" }), h).toThrow(RangeError);
    expect(() => check({ "X-A": "a\r\nX-Injected: 1" })).toThrow(RangeError);
    expect(() => check(Object.fromEntries(Array.from({ length: 51 }, (_, i) => ["X-" + i, "v"])))).toThrow(RangeError);
    expect(check({ Authorization: "Bearer abc", Accept: "application/json" }).headers).toHaveLength(2);
  });
  test("kindsAndRuleKeys", () => {
    expect(Http.kindOf(ops.check({ url: url("/") }))).toBe("http");
    expect(Http.kindOf(ops.check({ url: url("/"), method: "HEAD" }))).toBe("http");
    expect(Http.kindOf(ops.checkFetch({ url: url("/") }))).toBe("http");
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const r = ops.check({ url: "http://API.Example.com/x", method });
      expect(changesState(Http.kindOf(r))).toBe(true);
      expect(Http.detailOf(r)["op"]).toBe(method + " api.example.com");
    }
  });
  test("getReturnsTextAndHeaders", async () => {
    expect(await http({ url: url("/json") })).toMatchObject({ status: 200, body: '{"ok":true}', contentType: "application/json", headers: { "x-multi": "a, b" }, binary: false, truncated: false });
  });
  test("postSendsBodyHeadersAndUserAgent", async () => {
    expect(await http({ url: url("/echo"), method: "POST", body: "hello", headers: { "X-Test": "t" } })).toMatchObject({ status: 201, body: "POST|hello|t|" + Client.USER_AGENT });
    expect(await http({ url: url("/echo"), method: "PUT", headers: { "User-Agent": "mine" } })).toMatchObject({ body: "PUT||null|mine" });
  });
  test("charsetsBinaryAndCaps", async () => {
    expect((await http({ url: url("/latin1") }))["body"]).toBe("café");
    expect(await http({ url: url("/bin") })).toMatchObject({ binary: true, body: "", bytes: 8 });
    const big = await http({ url: url("/big") });
    expect([String(big["body"]).length, big["truncated"]], "maxChars").toEqual([100_000, true]);
    expect(await http({ url: url("/huge") }), "maxResponseBytes").toMatchObject({ bytes: 256 * 1024, truncated: true });
    expect(await http({ url: url("/json"), method: "HEAD" })).toMatchObject({ status: 200, body: "" });
  });
  test("redirectsAreFollowedForReadsOnly", async () => {
    expect(await http({ url: url("/redirect") })).toMatchObject({ status: 200, url: url("/page") });
    expect(await http({ url: url("/redirect"), method: "POST", body: "x" })).toMatchObject({ status: 302, headers: { location: "/page" } });
    expect(await failure(() => http({ url: url("/loop") }))).toContain("more than 5 redirects");
    expect(s.of("http.response").at(-1)!.body).toMatchObject({ status: 0, error: "more than 5 redirects (last to /loop)" });
  });
  test("deniedHostsFailAtTheProxy", async () => {
    for (const u of ["http://denied.test/", "https://denied.test/", url("/to-denied")]) expect(await failure(() => http({ url: u })), u).toBe("blocked by the network rules: denied.test (see /network list)");
    expect(s.types()).toContain("network.blocked");
  });
  test("noProxyMeansNoRequest", async () => {
    Client.stopProxy(s.proxy.address);
    expect(await failure(() => http({ url: url("/json") }))).toContain("no egress proxy");
    await expect(Client.client().send({ method: "GET", url: url("/json"), headers: [] }), "nor for anyone else (new here)").rejects.toThrow("no egress proxy");
  });
  test("timeoutsAndCancel", async () => {
    const from = performance.now();
    expect(await failure(() => http({ url: url("/slow"), timeoutMs: 300 }))).toBe("timed out after 300 ms");
    expect(performance.now() - from).toBeLessThan(2500);
    const cancel = new AbortController(), before = slow, going = failure(() => ops.http(ops.check({ url: url("/slow") }), cancel.signal));
    await until("the request at the server", () => slow > before);
    cancel.abort();
    expect(await going).toBe("cancelled");
    expect(s.of("http.response").at(-1)!.body["error"]).toBe("cancelled");
  });
  test("fetchReturnsPageText", async () => {
    expect(await page("/redirect")).toEqual({ status: 200, url: url("/page"), title: "Guide", text: `# Intro\n\nRead [the docs](${url("/docs")}).\n\n- one\n- two`, truncated: false });
  });
  test("fetchOfOtherTypes", async () => {
    expect((await page("/json"))["text"]).toBe('{"ok":true}');
    expect(await page("/missing")).toMatchObject({ status: 404, text: "gone" });
    expect(await failure(() => page("/bin"))).toBe("not a text page (application/octet-stream)");
  });
  test("eventsCarryNoHeadersOrBodies", async () => {
    await http({ url: url("/echo"), method: "POST", body: "secret-body", headers: { Authorization: "Bearer tok" } });
    const { durationMs, ...answer } = s.of("http.response")[0]!.body;
    expect(s.of("http.request")[0]!.body).toEqual({ method: "POST", url: url("/echo") });
    expect(answer).toEqual({ method: "POST", url: url("/echo"), status: 201, contentType: "text/plain", bytes: 27 + Client.USER_AGENT.length - 5, truncated: false, redirects: 0 });
    expect(durationMs).toBeNumber();
    expect(JSON.stringify(s.events)).not.toMatch(/secret-body|Bearer tok/);
  });
  const POST = (): Fields => ({ url: url("/echo"), method: "POST", body: "secret-body", headers: { Authorization: "Bearer tok", "X-Api-Key": "k1", "X-Test": "visible" } });
  const logged = async (more: object, req = POST()): Promise<[Fields, Fields]> => { s.events.length = 0; await http(req, operations(more)); return [s.of("http.request")[0]!.body, s.of("http.response")[0]!.body]; };
  test("debugLoggingAddsHeadersAndBodiesWithSecretsRedacted", async () => {
    const [req, resp] = await logged({ logHeaders: true, logBodies: true });
    expect(req["headers"]).toEqual({ authorization: "[redacted]", "user-agent": Client.USER_AGENT, "x-api-key": "[redacted]", "x-test": "visible" });
    expect(req["body"]).toBe("secret-body");
    expect(resp["headers"]).toMatchObject({ "content-type": "text/plain" });
    expect(resp["body"]).toStartWith("POST|secret-body|visible|");
    expect(JSON.stringify([req, resp])).not.toMatch(/Bearer tok|k1"/);
  });
  test("debugSwitchesAreSeparateAndRedactionCanBeTurnedOff", async () => {
    let [req, resp] = await logged({ logHeaders: true, redactSecrets: false });
    expect(req["headers"]).toMatchObject({ authorization: "Bearer tok" });
    expect("body" in req || "body" in resp).toBe(false);
    [req, resp] = await logged({ logBodies: true });
    expect("headers" in req || "headers" in resp).toBe(false);
    expect(req["body"]).toBe("secret-body");
    [, resp] = await logged({ logBodies: true }, { url: url("/bin") });
    expect("body" in resp, "binary bodies log only their size").toBe(false);
  });
  test("secretHeaderNames", () => {
    for (const n of ["Authorization", "Proxy-Authorization", "Cookie", "Set-Cookie", "X-Api-Key", "X-Auth-Token", "Private-Token", "X-Client-Secret"]) expect(Http.isSecret(n), n).toBe(true);
    for (const n of ["Accept", "Content-Type", "User-Agent", "WWW-Authenticate", "X-Test"]) expect(Http.isSecret(n), n).toBe(false);
  });
  test("eachRequestsClientIsShutDown", async () => {
    for (let i = 0; i < 20; i++) expect((await http({ url: url("/json") }))["status"]).toBe(200);
    await until("the requests' connections to end", () => s.proxy.openConnections === 0, 5000);
  });
});

/** A proxy that keeps what it is asked and answers as told. */
async function fake(...answers: string[]): Promise<{ address: { host: string; port: number }; heads: string[] }> {
  const heads: string[] = [], { port } = await listen(async c => { heads.push((await requestOf(c)).head); c.send(answers[Math.min(heads.length, answers.length) - 1]!); await Bun.sleep(5); c.socket.end(); }), address = { host: "127.0.0.1", port };
  later(() => Client.stopProxy(address));
  return { address, heads };
}
const OK = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok";
const MAIN = { user: "jharness", password: "main-token" };
const get = (url = "http://h.test/", headers: Header[] = []): Promise<Client.HttpResponse> => Client.client().send({ method: "GET", url, headers });

describe("HttpClientsCallerTest", () => {
  test("eachCallersClientAnswersWithItsOwnCredentials", async () => {
    const { address, heads } = await fake(OK);
    Client.useProxy(address, MAIN, caller => ({ user: "jharness", password: caller + "-token" }));
    const mine = Client.client(), plugin = Caller.as("plugin-x", Client.client);
    for (const c of [plugin, mine]) (await c.send({ method: "GET", url: "http://h.test/", headers: [] })).body.close();
    expect(heads.map(h => /Proxy-Authorization: (.*)\r/.exec(h)![1])).toEqual([basic({ user: "jharness", password: "plugin-x-token" }), basic(MAIN)]);
  });
  test("withoutPerCallerCredentialsEveryoneUsesTheSessions", async () => {
    const { address, heads } = await fake(OK);
    Client.useProxy(address, MAIN);
    (await Caller.as("plugin-x", () => get())).body.close();
    expect(heads[0]).toContain(basic(MAIN));
  });
  test("noProxyNoAuthenticator", async () => {
    const { address } = await fake(OK);
    Client.useProxy(address, MAIN);
    Client.stopProxy({ ...address, port: address.port + 1 });
    expect(Client.isProxied(), "a newer session's proxy is left alone").toBe(true);
    Client.stopProxy(address);
    expect(Client.isProxied()).toBe(false);
    await expect(Caller.as("plugin-x", () => get())).rejects.toThrow("no egress proxy");
  });
});

describe("the HTTP client (new here)", () => {
  const read = async (answer: string, method = "GET"): Promise<string> => {
    const { address } = await fake(answer);
    Client.useProxy(address, MAIN);
    const a = await Client.client().send({ method, url: "http://h.test/", headers: [] });
    return `${a.status} ${(await a.body.take(1000)).bytes.toString("latin1")}`;
  };
  test("sends what it was given, to the proxy, and nothing of its own but what HTTP needs", async () => {
    const { address, heads } = await fake(OK);
    Client.useProxy(address, MAIN);
    (await get("http://H.test:80/a%2Fb/../c?q=[1]&é", [["X-A", "v\u00e9"]])).body.close();
    expect(heads[0]).toBe(`GET http://H.test/a%2Fb/../c?q=[1]&%C3%A9 HTTP/1.1\r\nHost: H.test\r\nProxy-Authorization: ${basic(MAIN)}\r\nConnection: close\r\nUser-Agent: ${Client.USER_AGENT}\r\nX-A: v?\r\n\r\n`);
    await expect(get("https://secure.test/x"), "what follows a tunnel's 200 can't be the server's").rejects.toThrow("unexpected bytes from the proxy");
  });
  test("a tunnel's request says only where it goes", async () => {
    const { address, heads } = await fake("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    Client.useProxy(address, MAIN);
    await expect(get("https://secure.test/x?token=t", [["Authorization", "Bearer t"]])).rejects.toThrow("Tunnel failed, got: 502");
    expect(heads).toEqual([`CONNECT secure.test:443 HTTP/1.1\r\nHost: secure.test:443\r\nProxy-Authorization: ${basic(MAIN)}\r\nProxy-No-Half-Close: 1\r\n\r\n`]);
  });
  test("refuses headers that would be read as something else", async () => {
    const { address, heads } = await fake(OK);
    Client.useProxy(address, MAIN);
    for (const h of [["X", "a\r\nY: b"], ["X", "a\0"], ["X\r\n", "a"], ["X:", "a"], ["", "a"], ["X", "€"]] as const) await expect(get("http://h.test/", [h])).rejects.toThrow(RangeError);
    for (const u of ["http://h.test/a b", "http://h.test/\r\nX: y", "ftp://h.test/", "http:///x"]) await expect(get(u)).rejects.toThrow();
    expect(heads).toEqual([]);
  });
  test("answers in every framing", async () => {
    const chunked = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n";
    expect(await read(OK)).toBe("200 ok");
    expect(await read("HTTP/1.1 200 OK\r\n\r\nto the end")).toBe("200 to the end");
    expect(await read(chunked + "3;x=y\r\nabc\r\n0A\r\n0123456789\r\n0\r\nTrailer: x\r\n\r\n")).toBe("200 abc0123456789");
    expect(await read("HTTP/1.1 100 Continue\r\n\r\n" + OK)).toBe("200 ok");
    expect(await read("HTTP/1.0 204 No Content\r\n\r\n")).toBe("204 ");
    expect(await read("HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\n", "HEAD")).toBe("200 ");
    expect(await read("HTTP/1.1 200\nX: a\n b\nContent-Length: 2\n\nok"), "lines may end with LF alone").toBe("200 ok");
    for (const [answer, why] of [
      ["", "received no bytes"], ["HTTP/1.1 200 OK\r\nX", "EOF reached"], ["garbage\r\n\r\n", "Invalid status line"], ["HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nab", "fixed content-length: 9, bytes received: 2"],
      [chunked + "5\r\nab", "chunked transfer encoding"], [chunked + "x\r\n", "invalid chunk header"], [chunked + "2\r\nabcd\r\n", "CR expected"], [chunked, "chunked transfer encoding"], ["HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip\r\n\r\n", "invalid content"],
      ["HTTP/1.1 200 OK\r\nX: " + "a".repeat(400_000) + "\r\n\r\n", "Header size too big"],
    ] as const) expect(await failure(() => read(answer), Error), answer.slice(0, 60)).toContain(why);
  });
  test("a body is taken only as fast as it is read, and closing it ends the connection", async () => {
    const chunk = Buffer.alloc(64 * 1024);
    let given = 0, over = false;
    const { port } = await listen(async c => { await requestOf(c); c.send("HTTP/1.1 200 OK\r\n\r\n"); while (!c.socket.destroyed) await new Promise<void>(r => c.socket.write(chunk, e => { if (!e) given += chunk.length; r(); })); over = true; });
    const s = await start("allow site.test");
    Client.useProxy(s.proxy.address, s.proxy.credentials);
    later(() => Client.stopProxy(s.proxy.address));
    const a = await get(`http://site.test:${port}/`);
    await a.body.read();
    // What lies between the two fills up, however long that takes on a busy machine; then nothing more is taken. Without a limit it never stops.
    let held = -1, since = 0;
    await until("the server to be held", () => { if (given !== held) { held = given; since = performance.now(); } return performance.now() - since > 500; });
    expect(held).toBeLessThan(64 * 1024 * 1024);
    a.body.close();
    await until("the server to see the end", () => over && s.proxy.openConnections === 0);
  });
  test("an abort cuts off a request that waits, and a body that is read", async () => {
    const { port } = await listen(async c => { const { head } = await requestOf(c); if (head.startsWith("GET /body")) c.send("HTTP/1.1 200 OK\r\n\r\npart"); }), s = await start("allow site.test");
    Client.useProxy(s.proxy.address, s.proxy.credentials);
    later(() => Client.stopProxy(s.proxy.address));
    const send = (path: string, signal: AbortSignal): Promise<Client.HttpResponse> => Client.client().send({ method: "GET", url: `http://site.test:${port}${path}`, headers: [] }, signal);
    const first = new AbortController(), waits = failure(() => send("/", first.signal), Error);
    await Bun.sleep(50);
    first.abort(new Error("enough"));
    expect(await waits).toBe("enough");
    const second = new AbortController(), a = await send("/body", second.signal);
    expect((await a.body.read())?.toString()).toBe("part");
    const rest = failure(() => a.body.read(), Error);
    second.abort(new Error("enough"));
    expect(await rest).toBe("enough");
    await expect(send("/", AbortSignal.abort(new Error("before")))).rejects.toThrow("before");
  });
  test("neither NO_PROXY nor the proxy variables nor a switched-off TLS check change where a request goes and whom it trusts", async () => {
    const dir = join(import.meta.dir, "fixtures"), cert = join(dir, "site.test.crt"), hits: string[] = [];
    const server = tlsServer({ cert: readFileSync(cert), key: readFileSync(join(dir, "site.test.key")) }, c => { c.on("error", () => {}); c.on("data", d => { hits.push(d.toString().split("\r\n")[0]!); c.end("HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nsecure"); }); });
    server.on("tlsClientError", () => {});
    await new Promise<void>(r => { server.listen(0, "127.0.0.1", r); });
    later(() => server.close());
    const { port } = server.address() as { port: number };
    const probe = async (host: string, env: Record<string, string>): Promise<Fields> => {
      const p = Bun.spawn([process.execPath, join(import.meta.dir, "tls.probe.ts"), `https://${host}:${port}/x`], { env: { PATH: process.env["PATH"]!, HOME: "/nonexistent", ...env }, stderr: "ignore" });
      return JSON.parse(await new Response(p.stdout).text()) as Fields;
    };
    const around = { NO_PROXY: "*", no_proxy: "*", HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1", ALL_PROXY: "http://127.0.0.1:1", https_proxy: "http://127.0.0.1:1" };
    expect(await probe("site.test", { NODE_EXTRA_CA_CERTS: cert, ...around })).toEqual({ status: 200, body: "secure", events: ["network.allowed"] });
    expect(hits).toEqual(["GET /x HTTP/1.1"]);
    for (const [host, env] of [["site.test", {}], ["other.test", { NODE_EXTRA_CA_CERTS: cert }], ["site.test", { NODE_TLS_REJECT_UNAUTHORIZED: "0" }], ["other.test", { NODE_EXTRA_CA_CERTS: cert, NODE_TLS_REJECT_UNAUTHORIZED: "0" }], ["127.0.0.1", { NODE_EXTRA_CA_CERTS: cert }]] as const)
      expect(await probe(host, env), JSON.stringify([host, env])).toMatchObject({ kind: "tls", events: ["network.allowed"] });
    expect(hits, "nothing was sent to a server that isn't trusted").toHaveLength(1);
  }, 30_000);
});
