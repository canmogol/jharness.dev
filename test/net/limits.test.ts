// What a hostile page, server, project or client may cost: bounded memory, a loop that keeps turning, and an end.
import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:net";
import { DEFAULTS } from "../../src/config/httpsettings.ts";
import * as Timeouts from "../../src/config/timeouts.ts";
import { main } from "../../src/events/bus.ts";
import { inSlices } from "../../src/events/slices.ts";
import { literal } from "../../src/net/address.ts";
import { systemResolver } from "../../src/net/egressproxy.ts";
import { jsonOf } from "../../src/net/forgeclient.ts";
import * as Client from "../../src/net/httpclient.ts";
import { HttpOperations } from "../../src/net/httpoperations.ts";
import { decide, parse } from "../../src/net/networkrules.ts";
import { pageText } from "../../src/net/pagetext.ts";
import { redact } from "../../src/net/reviewsummary.ts";
import { until } from "../support/until.ts";
import { auth, Client as Raw, later, listen, requestOf, start, type Started, closeAll } from "./help.ts";

afterEach(closeAll);

const M = 1 << 20;
/** The error a call ends in. */
async function failed(call: () => unknown): Promise<Error> {
  try { await call(); } catch (e) { return e as Error; }
  throw new Error("nothing failed");
}
/**
 * That the loop never stood still for long while `f` ran: far more than a slice, and far less than what each of these once took. Time in
 * which other processes had the machine doesn't count, and a slow machine takes longer for every step.
 */
async function letsOthersWork(f: () => Promise<unknown>, what = ""): Promise<void> {
  const now = (): [number, number] => { const { user, system } = process.cpuUsage(); return [performance.now(), (user + system) / 1000]; };
  const start = performance.now();
  let last = now(), worst = 0, on = true;
  const turn = (): void => { const t = now(); worst = Math.max(worst, Math.min(t[0] - last[0], t[1] - last[1])); last = t; if (on) setImmediate(turn); };
  setImmediate(turn);
  await f();
  turn();
  on = false;
  expect(worst, what).toBeLessThan(Math.max(250, (performance.now() - start) / 4));
}

describe("pages", () => {
  const HREFS = `<base href="http://a.test/${"A".repeat(100_000)}/">` + "<a href=x>y</a>".repeat(20_000), LISTS = "<ul><li>".repeat(250) + "<li>x".repeat(150_000);
  test("the text stops a little after what is asked for, however much a small page would become", async () => {
    for (const page of [HREFS, LISTS, "<ul><li>".repeat(50_000)]) {
      const { text } = await pageText(page, "http://e.test/", 100_000);
      expect(text.length).toBeLessThan(120_000);
    }
    expect((await pageText(LISTS, "http://e.test/", 100_000)).text.length).toBeGreaterThan(100_000);
  }, 30_000);
  test("and is the same up to there", async () => {
    const page = "<title>T</title><h1>One  two</h1>" + "<br> \n".repeat(300) + "<ul><li>a<ul><li>b <b>c </b></ul><li></ul><p>\u2003 d<pre>\n  e \n\n\n f </pre><a href='x'>l</a> &nbsp; <p>g <hr><table><tr><td>h<td> i</table>";
    const { text } = await pageText(page, "http://e.test/");
    for (let max = 0; max < text.length + 5; max++) {
      const cut = await pageText(page, "http://e.test/", max);
      expect(cut.text.slice(0, max)).toBe(text.slice(0, max));
      expect(cut.text.length > max).toBe(text.length > max);
    }
  });
  test("a link that is too long for any request has no address", async () => {
    const long = "x".repeat(9000);
    for (const page of [`<a href="${long}">y</a>`, `<base href="http://a.test/${long}/"><a href=x>y</a>`]) expect((await pageText(page, "http://e.test/")).text).toBe("y");
    expect((await pageText(`<a href="${"x".repeat(7000)}">y</a>`, "http://e.test/")).text).toBe(`[y](http://e.test/${"x".repeat(7000)})`);
  });
  test("the time limit and a cancel end the reading of a page", async () => {
    const { port } = await listen(async c => { await requestOf(c); c.send(`HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n${"<b><p>x".repeat(M)}`); c.socket.end(); });
    const s = await start("allow site.test"), ops = new HttpOperations(s.bus, () => main(1), { ...DEFAULTS, maxResponseBytes: 16 * M, maxChars: 100 * M }, Timeouts.DEFAULTS);
    Client.useProxy(s.proxy.address, s.proxy.credentials);
    later(() => Client.stopProxy(s.proxy.address));
    expect((await failed(() => ops.fetchPage(ops.checkFetch({ url: `http://site.test:${port}/`, timeoutMs: 400 })))).message).toBe("timed out after 400 ms");
    expect(s.of("http.response").at(-1)!.body["error"]).toBe("timed out after 400 ms");
    const esc = new AbortController();
    setTimeout(() => esc.abort(), 400);
    expect((await failed(() => ops.fetchPage(ops.checkFetch({ url: `http://site.test:${port}/` }), esc.signal))).message).toBe("cancelled");
  }, 20_000);
  test("runs of <, of white space as references, and an attribute full of references let others work", async () => {
    for (const page of ["<".repeat(8 * M), "&#32;".repeat(2 * M), `<p title="${"&amp".repeat(2 * M)}">x`, "</>".repeat(2 * M)]) await letsOthersWork(() => pageText(page, "http://e.test/"), page.slice(0, 20));
    expect((await pageText("&#32;".repeat(10_000) + "a" + "<".repeat(10_000) + `<img alt="${"&amp;b".repeat(50_000)}">`, "http://e.test/")).text).toBe("a" + "<".repeat(10_000) + `[image: ${"&b".repeat(50_000)}]`);
  }, 30_000);
  test("work in slices ends with its signal's reason", async () => {
    const cut = new AbortController();
    setTimeout(() => cut.abort(new Error("enough")), 30);
    expect((await failed(() => inSlices((function* () { for (;;) yield; })(), cut.signal))).message).toBe("enough");
  });
});

describe("answers", () => {
  /** A server in a process of its own, as one that floods would hold up this one too: `head` once, then `unit` for ever. */
  async function flood(head: string, unit: string): Promise<void> {
    // It ends with its input, too, should this program be ended before the test is.
    const code = `process.stdin.on("end", () => process.exit()).resume(); const s = require("node:net").createServer(s => { s.on("error", () => {}); s.once("data", () => { s.write(${JSON.stringify(head)}); const b = Buffer.from(${JSON.stringify(unit)}.repeat(20000)); const go = () => { while (s.write(b)); s.once("drain", go); }; go(); }); }); s.listen(0, "127.0.0.1", () => console.log(s.address().port));`;
    const p = Bun.spawn([process.execPath, "-e", code], { env: { PATH: process.env["PATH"]! }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    later(() => { p.kill(); return p.exited; });
    const { value } = await p.stdout.getReader().read(), port = Number(new TextDecoder().decode(value));
    Client.useProxy({ host: "127.0.0.1", port }, { user: "u", password: "p" });
    later(() => Client.stopProxy({ host: "127.0.0.1", port }));
  }
  const taking = (ms: number): Promise<unknown> => Client.limited(ms, undefined, async signal => (await Client.client().send({ method: "GET", url: "http://h.test/", headers: [] }, signal)).body.take(200 * M));
  test("interim answers without end are refused", async () => {
    await flood("", "HTTP/1.1 100 Continue\r\n\r\n");
    expect((await failed(() => taking(10_000))).message).toBe("more than 20 interim answers");
  }, 20_000);
  test("a body in chunks of one byte doesn't hold up the deadline or anyone else", async () => {
    await flood("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n", "1\r\nx\r\n");
    const from = performance.now();
    let e: Error | undefined;
    await letsOthersWork(async () => { e = await failed(() => taking(1000)); });
    expect(e).toBeInstanceOf(Client.TimedOut);
    expect(performance.now() - from).toBeLessThan(3000);
  }, 20_000);
  test("small chunks are gathered into one buffer, and not one byte too many is given", async () => {
    await flood("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n", "1\r\nx\r\n2\r\nyz\r\n");
    const a = await Client.client().send({ method: "GET", url: "http://h.test/", headers: [] }), { bytes, truncated } = await a.body.take(100_000);
    expect(truncated).toBe(true);
    expect(bytes.toString()).toBe("xyz".repeat(33_334).slice(0, 100_000));
    expect(bytes.buffer.byteLength, "what holds them").toBeLessThan(M);
  });
  test("a large JSON answer is read in slices, with the same result", async () => {
    for (const text of [`[${"1,".repeat(5 * M)}1]`, `[${'{"a":1},'.repeat(M)}1]`, "[".repeat(10 * M)]) await letsOthersWork(() => jsonOf(text), text.slice(0, 20));
    const v = Array.from({ length: 20_000 }, (_, i) => ({ id: i, "__proto__x": null, title: "é\n\"".repeat(i % 5), nested: [i / 7, [true, { 2: i, 1: "" }]] }));
    expect(await jsonOf(JSON.stringify(v))).toEqual(v);
    expect(await jsonOf(JSON.stringify(v).slice(0, -1))).toEqual({});
  }, 60_000);
  test("a header that can't be sent, or came broken, is named without its value", async () => {
    Client.useProxy({ host: "127.0.0.1", port: 1 }, { user: "u", password: "p" });
    later(() => Client.stopProxy({ host: "127.0.0.1", port: 1 }));
    const e = await failed(() => Client.client().send({ method: "GET", url: "http://h.test/", headers: [["Authorization", "Bearer s3cret\x01"]] }));
    expect(e).toBeInstanceOf(RangeError);
    expect(e.message).toBe('invalid value of the header "Authorization"');
    const { port } = await listen(async c => { await requestOf(c); c.send("HTTP/1.1 200 OK\r\nSet-Cookie: s3\x01cret\r\n\r\n"); });
    Client.useProxy({ host: "127.0.0.1", port }, { user: "u", password: "p" });
    later(() => Client.stopProxy({ host: "127.0.0.1", port }));
    expect((await failed(() => Client.client().send({ method: "GET", url: "http://h.test/", headers: [] }))).message).toBe('Invalid header value of "set-cookie"');
  });
});

describe("redaction", () => {
  test("takes time in proportion to the text", () => {
    const from = performance.now();
    for (const unit of ["-eyJaaaaaaaa", "eyJ", "-eyJaaaaaaaa.bbbbbbbb.", "-----BEGIN A", "bearer ", "://a:b", "sk-", "-----BEGIN X PRIVATE KEY----------END "]) redact(unit.repeat(100_000));
    expect(performance.now() - from).toBeLessThan(3000);
  });
  test("web tokens are left out wherever they start, and only they", () => {
    const T = "eyJhbGciOiJI.eyJzdWIiOiIx.SflKxwRJSMeK";
    for (const [text, is] of [
      [T, "[redacted]"], [`a ${T} b`, "a [redacted] b"], [`x-${T}`, "x-[redacted]"], [`x_${T}`, `x_${T}`], [`x${T}`, `x${T}`], [`${T}.more`, "[redacted].more"], [`${T} ${T}`, "[redacted] [redacted]"],
      ["eyJshort.eyJzdWIiOiIx.SflKxwRJSMeK", "eyJshort.eyJzdWIiOiIx.SflKxwRJSMeK"], [`eyJ-${T}`, "[redacted]"], ["eyJaaaaaaaa.short." + T, "eyJaaaaaaaa.short.[redacted]"], [`eyJaaaaaaaa.${T}`, "[redacted].SflKxwRJSMeK"],
      [`sk-${"a".repeat(16)}${T}`, "[redacted].eyJzdWIiOiIx.SflKxwRJSMeK"], [`https://${T}:pw@h`, "https://[redacted]:pw@h"], [`bearer ${T}`, "[redacted]"], [`é${T}`, "é[redacted]"],
    ] as const) expect(redact(text), text).toBe(is);
  });
});

describe("redirects", () => {
  /** What the second server gets after the first one's redirect to it. */
  async function after(host: string, headers: Record<string, string>, same = false): Promise<string> {
    let got = "";
    const second = await listen(async c => { got = (await requestOf(c)).head; c.send("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"); });
    const first = await listen(async c => {
      const { head } = await requestOf(c);
      if (!head.startsWith("GET /from ")) got = head;
      c.send(head.startsWith("GET /from ") ? `HTTP/1.1 302 Found\r\nLocation: ${same ? "/to" : `http://${host}:${second.port}/to`}\r\nContent-Length: 0\r\n\r\n` : "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
    });
    const s = await start("allow site.test\nallow echo.test"), ops = new HttpOperations(s.bus, () => main(1), DEFAULTS, Timeouts.DEFAULTS);
    Client.useProxy(s.proxy.address, s.proxy.credentials);
    later(() => Client.stopProxy(s.proxy.address));
    await ops.http(ops.check({ url: `http://site.test:${first.port}/from`, headers }));
    return got;
  }
  const HEADERS = { Authorization: "Bearer t", Cookie: "c=1", "X-Api-Key": "k", Accept: "text/x" };
  test("secrets don't go along to another host or port", async () => {
    for (const host of ["echo.test", "site.test"]) {
      const head = await after(host, HEADERS);
      expect(head).toStartWith("GET /to ");
      expect(head).toContain("Accept: text/x");
      expect(head).not.toMatch(/bearer|cookie|x-api-key/i);
    }
  });
  test("but stay with the same server", async () => expect(await after("", HEADERS, true)).toMatch(/^GET \/to [^]*Authorization: Bearer t\r\nCookie: c=1\r\nX-Api-Key: k/));
});

describe("rules", () => {
  const PUBLIC = literal("93.184.216.34");
  test("a rules file as large as a project may bring decides at once", async () => {
    const distinct = Array.from({ length: 200_000 }, (_, i) => `deny h${i}.test\ndeny 10.${i >> 16}.${i >> 8 & 255}.${i & 255}\ndeny *.s${i}.test`).join("\n");
    const project = parse(distinct + "\nallow api.test", "project"), general = parse("default allow", "general");
    const from = performance.now();
    for (let i = 0; i < 1000; i++) decide({ general, project, trusted: false }, "api.test", 443, PUBLIC);
    expect(performance.now() - from).toBeLessThan(1000);
    expect(decide({ general, project, trusted: false }, "a.b.S199999.test.", 443, PUBLIC)).toEqual({ action: "deny", reason: "deny *.s199999.test (project:600000)" });
    expect(decide({ general, project, trusted: true }, "api.test", 443, literal("10.3.13.63")).reason).toBe("deny 10.3.13.63 (project:599999)");
  }, 30_000);
  test("a name with too many addresses is refused", async () => {
    const many = (n: number) => async () => Array.from({ length: n }, (_, i) => literal("93.184.216." + (i + 1)));
    const s = await start("default allow", { resolve: many(64) });
    expect(await s.proxy.check("h.test", 443)).not.toBeNull();
    const t = await start("default allow", { resolve: many(65) });
    expect(await t.proxy.check("h.test", 443)).toBeNull();
    expect(t.of("network.blocked").at(-1)!.body["reason"]).toBe("h.test has 65 addresses, more than the 64 that are checked");
  });
  test("names that a rules file or a resolver reads otherwise aren't looked up", async () => {
    for (const h of ["good.com#.evil.test", "*.com", "user@evil.test", "a,b.test", "a b.test", "a\tb", "a/b", ""]) expect(await systemResolver(h), h).toEqual([]);
  });
});

describe("clients that go away", () => {
  const settled = async (s: Started, within = 3000): Promise<void> => {
    const from = performance.now();
    await until("the connections to end", () => s.proxy.openConnections === 0);
    expect(performance.now() - from).toBeLessThan(within);
  };
  const request = (s: Started, how: string, port: number, more = ""): string => `${how === "tunnel" ? `CONNECT upstream.test:${port}` : `GET http://upstream.test:${port}/`} HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n${more}`;
  const silent = (): Promise<{ port: number; server: Server; clients: Raw[] }> => listen(() => {});
  for (const how of ["plain", "tunnel"]) {
    test(`${how}: a reset ends the server's connection too, though the server says nothing`, async () => {
      const up = await silent(), s = await start("allow upstream.test"), all = Array.from({ length: 20 }, () => Raw.to(s.proxy.address).send(request(s, how, up.port, "x")));
      await until("the servers' ends", () => up.clients.length === 20);
      for (const c of all) c.socket.resetAndDestroy();
      await settled(s);
    });
  }
  test("plain: a full close as well", async () => {
    const up = await silent(), s = await start("allow upstream.test"), all = Array.from({ length: 20 }, () => Raw.to(s.proxy.address).send(request(s, "plain", up.port)));
    await until("the servers' ends", () => up.clients.length === 20);
    for (const c of all) c.socket.destroy();
    await settled(s);
  });
  test("tunnel: a full close, when the server closes at the end as servers do", async () => {
    const up = await listen(async c => { await c.ended.promise; c.socket.end(); }), s = await start("allow upstream.test"), c = Raw.to(s.proxy.address).send(request(s, "tunnel", up.port));
    await c.until("200");
    c.socket.destroy();
    await settled(s);
  });
  test("a server that never reads or closes is left when the client is reset", async () => {
    // A server that takes connections and reads nothing.
    const held: { destroy(): void }[] = [], server = createServer({ pauseOnConnect: true, allowHalfOpen: true }, x => { held.push(x); });
    await new Promise<void>(r => { server.listen(0, "127.0.0.1", r); });
    later(() => { for (const x of held) x.destroy(); server.close(); });
    const s = await start("allow upstream.test"), c = Raw.to(s.proxy.address).send(request(s, "tunnel", (server.address() as { port: number }).port));
    await c.until("200");
    for (let i = 0; i < 64; i++) c.send(Buffer.alloc(256 * 1024));
    await Bun.sleep(300);
    c.socket.resetAndDestroy();
    await settled(s);
  });
  test("one that can't be told from a half-closed client is left after a long silence", async () => {
    const up = await silent(), s = await start("allow upstream.test", { timeouts: { connect: 1000, read: 1000, silent: 300 } }), a = auth(s.proxy.credentials);
    for (const r of [request(s, "tunnel", up.port), `GET http://upstream.test:${up.port}/ HTTP/1.0\r\n${a}\r\n`]) {
      const c = Raw.to(s.proxy.address).send(r), before = up.clients.length;
      await until("the server's end", () => up.clients.length > before);
      await Bun.sleep(500);
      expect(s.proxy.openConnections, "silence alone is no reason").toBe(2);
      c.socket.end();
      await settled(s);
    }
  });
  test("a silence counts only once the client has ended its side, or while the server takes nothing", async () => {
    const timeouts = { connect: 1000, read: 1000, silent: 300 };
    const up = await listen(async c => { c.send("hi"); for (;;) { await c.next(); c.send("ok"); } }), s = await start("allow upstream.test", { timeouts });
    // The server spoke, or bytes went both ways, and then nobody says anything for longer than that.
    const first = Raw.to(s.proxy.address).send(request(s, "tunnel", up.port)), c = Raw.to(s.proxy.address).send(request(s, "tunnel", up.port, "x"));
    await Promise.all([first.until("hi"), c.until("ok")]);
    await Bun.sleep(800);
    first.send("y");
    c.send("y");
    await Promise.all([first.until("ok"), c.until("okok")]);
    first.socket.end();
    c.socket.end();
    await settled(s);
    // A server that takes nothing any more ends it, though the client's side is open.
    const held: { destroy(): void }[] = [], server = createServer({ pauseOnConnect: true, allowHalfOpen: true }, x => { held.push(x); });
    await new Promise<void>(r => { server.listen(0, "127.0.0.1", r); });
    later(() => { for (const x of held) x.destroy(); server.close(); });
    const full = Raw.to(s.proxy.address).send(request(s, "tunnel", (server.address() as { port: number }).port));
    await full.until("200");
    for (let i = 0; i < 64; i++) full.send(Buffer.alloc(256 * 1024));
    await until("the server's end", () => held.length === 1);
    await settled(s, 10_000);
  });
  test("nor does it count while the client is the one that takes nothing", async () => {
    const size = 32 << 20, up = await listen(async c => { await c.ended.promise; c.socket.write(Buffer.alloc(size, "x")); c.socket.end(); });
    const s = await start("allow upstream.test", { timeouts: { connect: 1000, read: 1000, silent: 300 } }), c = Raw.to(s.proxy.address).send(request(s, "tunnel", up.port));
    await c.until("200");
    c.socket.end();
    c.socket.pause();
    await Bun.sleep(1000);
    c.socket.resume();
    const head = "HTTP/1.1 200 Connection Established\r\n\r\n";
    expect((await c.all()).length).toBe(head.length + size);
  });
  test("a connection that has ended leaves no timer for its silence", async () => {
    const SILENT = 1_234_567, real = [globalThis.setTimeout, globalThis.clearTimeout] as const, waiting = new Set<unknown>();
    let made = 0;
    globalThis.setTimeout = ((f: () => void, ms?: number) => { const t = real[0](f, ms); if (ms === SILENT) { waiting.add(t); made++; } return t; }) as typeof setTimeout;
    globalThis.clearTimeout = ((t: ReturnType<typeof setTimeout>) => { waiting.delete(t); real[1](t); }) as typeof clearTimeout;
    try {
      const up = await listen(async c => { await c.next(); await Bun.sleep(50); c.send("HTTP/1.1 200 OK\r\n\r\nbye"); c.socket.end(); }), s = await start("allow upstream.test", { timeouts: { silent: SILENT } });
      for (const how of ["tunnel", "plain"]) { const c = Raw.to(s.proxy.address).send(request(s, how, up.port, "x")); c.socket.end(); await c.all(); }
      await settled(s, 10_000);
      expect(made).toBeGreaterThan(0);
      expect(waiting.size).toBe(0);
    } finally { [globalThis.setTimeout, globalThis.clearTimeout] = real; for (const t of waiting) clearTimeout(t as Timer); }
  });
  test("our own client, cut off inside TLS where it can't be reset, leaves nothing at a server that never reads", async () => {
    const held: { destroy(): void }[] = [], server = createServer({ pauseOnConnect: true, allowHalfOpen: true }, x => { held.push(x); });
    await new Promise<void>(r => { server.listen(0, "127.0.0.1", r); });
    later(() => { for (const x of held) x.destroy(); server.close(); });
    const s = await start("allow upstream.test"), url = `https://upstream.test:${(server.address() as { port: number }).port}/`;
    Client.useProxy(s.proxy.address, s.proxy.credentials);
    later(() => Client.stopProxy(s.proxy.address));
    const e = await failed(() => Client.limited(300, undefined, signal => Client.client().send({ method: "GET", url, headers: [] }, signal)));
    expect(e).toBeInstanceOf(Client.TimedOut);
    expect(held, "it was in the tunnel").toHaveLength(1);
    await settled(s);
  });
  test("a client that only half-closes gets its answer", async () => {
    const up = await listen(async c => { await requestOf(c); await Bun.sleep(400); c.send("HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nlate"); c.socket.end(); }), s = await start("allow upstream.test"), a = auth(s.proxy.credentials);
    const plain = Raw.to(s.proxy.address).send(`GET http://upstream.test:${up.port}/ HTTP/1.1\r\n${a}\r\n`);
    plain.socket.end();
    expect(await plain.all()).toMatch(/^HTTP\/1\.1 100 Continue\r\n\r\nHTTP\/1\.1 200 OK\r\n[^]*\r\n\r\nlate$/);
    const old = Raw.to(s.proxy.address).send(`GET http://upstream.test:${up.port}/ HTTP/1.0\r\n${a}\r\n`);
    old.socket.end();
    expect(await old.all(), "HTTP/1.0 knows no interim answers").toMatch(/^HTTP\/1\.1 200 OK\r\n[^]*\r\n\r\nlate$/);
    const tunnel = Raw.to(s.proxy.address).send(`CONNECT upstream.test:${up.port} HTTP/1.1\r\n${a}\r\nGET / HTTP/1.1\r\n\r\n`);
    tunnel.socket.end();
    expect(await tunnel.all()).toEndWith("\r\n\r\nlate");
    await settled(s);
  });
  test("the last bytes of a client that is done still reach the server", async () => {
    const got: string[] = [], up = await listen(async c => { c.send("bye"); c.socket.end(); await c.ended.promise; got.push(c.got); }), s = await start("allow upstream.test");
    const c = Raw.to(s.proxy.address).send(request(s, "tunnel", up.port));
    await c.until("bye");
    c.send("z".repeat(200_000));
    c.socket.end();
    await until("the server to have it all", () => got[0]?.length === 200_000);
  });
});
