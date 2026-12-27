import { heapSize } from "bun:jsc";
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { stampLine } from "../../src/events/eventlevel.ts";
import { Refused, type Control } from "../../src/web/control.ts";
import { EventFeed, MAX_BACKLOG } from "../../src/web/eventfeed.ts";
import { LogTail } from "../../src/web/logtail.ts";
import { FILES, REOPEN_PAGE } from "../../src/web/page.ts";
import { PAIR_TRIES } from "../../src/web/pairing.ts";
import { CSP, MAX_BODY, MAX_CHUNK, MAX_CLIENTS, SessionViewer, type Asked, type Options } from "../../src/web/viewer.ts";
import { CLIENT_QUEUE } from "../../src/web/watcher.ts";
import { file, temp } from "../support/help.ts";
import { SimClock } from "../support/simclock.ts";
import { until } from "../support/until.ts";

let viewer: SessionViewer;
const start = (o: Options = {}, feed = new EventFeed()): SessionViewer => viewer = new SessionViewer(feed, 0, o);
afterEach(async () => { await viewer?.close(); });

const at = (path: string): string => `http://127.0.0.1:${viewer.port}${path}`;
const get = (path: string, headers: Record<string, string> = {}): Promise<Response> => fetch(at(path), { headers, redirect: "manual", signal: AbortSignal.timeout(5000) });
const status = async (r: Promise<Response>): Promise<number> => (await r).status;
interface Post { token?: string | null; origin?: string | null; type?: string | null }
/** A control request as the page sends it, but for what is given. */
const post = (path: string, body: string | Uint8Array<ArrayBuffer>, { token = viewer.controlToken, origin = at("").replace(/\/$/, ""), type = "application/json" }: Post = {}): Promise<Response> =>
  fetch(at(path), { method: "POST", body: typeof body === "string" ? Buffer.from(body) : body, signal: AbortSignal.timeout(5000),
    headers: { ...token !== null && { "X-JHarness-Token": token }, ...origin !== null && { Origin: origin }, ...type !== null && { "Content-Type": type } } });
/** A request as Tailscale Serve forwards it: the browser's Host and headers, on the loopback port. */
const raw = (request: string): Promise<string> => new Promise((done, fail) => {
  let got = "";
  const c = connect(viewer.port, "127.0.0.1", () => c.write(request.replaceAll("\n", "\r\n") + "Connection: close\r\n\r\n"));
  c.on("data", d => { got += d; });
  c.on("error", fail);
  c.on("close", () => done(got));
});
const refused = (a: Partial<Asked>): string | null => viewer.refused({ method: "GET", host: "127.0.0.1:" + viewer.port, uri: "/", ...a });

/** The data of the event stream's messages, as they come. */
async function* messages(r: Response): AsyncGenerator<string, void> {
  let rest = "";
  const decoder = new TextDecoder();
  for await (const b of r.body!) {
    const parts = (rest + decoder.decode(b, { stream: true })).split("\n\n");
    rest = parts.pop()!;
    for (const p of parts) if (p.startsWith("data: ")) yield p.slice(6);
  }
}
async function take(from: AsyncGenerator<string, void>, n: number): Promise<string[]> {
  const out: string[] = [];
  while (out.length < n) {
    const next = await from.next();
    if (next.done) break;
    out.push(next.value);
  }
  return out;
}

/** Spec 097: a Control that records what it was asked. */
class Recorder implements Control {
  readonly calls: string[] = [];
  state(): string { return '{"busy":false,"mode":"ask","modes":["ask"],"queued":0,"questions":[]}'; }
  send(text: string): string {
    if (text === "busy") throw Refused.notNow("The session is ending.");
    if (text === "bug") throw new Error("a secret of the host");
    if (text.trim() === "") throw Refused.bad("Write a message first.");
    this.calls.push("send " + text);
    return "Sent.";
  }
  stop(): string { this.calls.push("stop"); return "Stopping."; }
  answer(id: number, choice: string): string { this.calls.push(`answer ${id} ${choice}`); return "Answered."; }
  async mode(mode: string): Promise<string> { this.calls.push("mode " + mode); return `The mode is ${mode}.`; }
  act(action: string, args: Record<string, unknown>): string {
    if (action !== "todo") throw Refused.bad("unknown action " + action);
    this.calls.push(`act ${action} ${args["value"]}`);
    return "Changed.";
  }
}
const TS = "mac-mini.tail1a2b3.ts.net", REMOTE = { hosts: [TS], path: "/my-website" };

describe("SessionViewerTest", () => {
  test("servesThePageOnlyWithTheToken", async () => {
    start();
    expect(viewer.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?t=[A-Za-z0-9_-]{43}$/);
    const t = viewer.token, page = await get("/?t=" + t);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(`<script src="app.js?t=${t}"`);
    expect(Object.fromEntries(page.headers)).toMatchObject({
      "content-type": "text/html; charset=utf-8", "content-security-policy": CSP, "permissions-policy": "camera=(), geolocation=(), microphone=(self), payment=(), usb=()", "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer", "x-frame-options": "DENY", "cross-origin-resource-policy": "same-origin", "cache-control": "no-store",
    });
    expect(await status(get("/app.js?t=" + t))).toBe(200);
    expect((await get("/app.css?t=" + t)).headers.get("Content-Type")).toStartWith("text/css");
    expect(await status(get("/")), "no token").toBe(403);
    expect(await status(get(`/?t=${t.slice(1)}x`)), "wrong token").toBe(403);
    expect(await status(get("/app.js")), "assets need it too").toBe(403);
    expect(await raw(`GET /../../etc/passwd?t=${t} HTTP/1.1\nHost: 127.0.0.1:${viewer.port}\n`)).toStartWith("HTTP/1.1 404 ");
    expect(await status(fetch(at("/?t=" + t), { method: "POST", body: "x" })), "read-only").toBe(405);
  });
  test("theReopeningScriptNavigatesNowhere", () => {
    const code = FILES.get("/reopen.js")!.text.replace(/\/\/.*$/gm, "");
    for (const nav of ["location.replace", "location.assign", "location.href", "location.search", "location =", "pushState", "replaceState", "window.open"]) expect(code).not.toContain(nav);
    expect(code).toContain('fetch(location.pathname + "?t="');
    expect(code).toContain("document.write(html)");
  });
  test("anAddressWithoutTheTokenGetsThePageThatReopens", async () => {
    start();
    const t = viewer.token, reopen = await get("/"), page = await reopen.text(), js = await get("/reopen.js"), script = await js.text();
    expect(reopen.status).toBe(403);
    expect(reopen.headers.get("Content-Type")).toStartWith("text/html");
    expect(page).toContain('<script src="reopen.js"></script>');
    expect(reopen.headers.get("Content-Security-Policy"), "no inline script runs").toBe(CSP);
    expect(js.status).toBe(200);
    expect(script).toContain("sessionStorage.getItem(key)");
    expect((page + script).includes(t), "no token in either").toBe(false);
    expect(await (await get(`/?t=${t.slice(1)}x`)).text(), "a wrong token: the plain refusal").toBe("403 missing or wrong token");
    for (const p of ["/app.js", "/events"]) expect(await status(get(p))).toBe(403);
    const app = FILES.get("/app.js")!.text;
    expect(app, "the page drops the token and keeps it").toContain("history.replaceState(");
    expect(app).toContain('sessionStorage.setItem("jharness.t:"');
  });
  test("theCspRunsOnlyThePagesOwnFiles", async () => {
    const directives = CSP.split(";").map(d => d.trim());
    expect(directives).toEqual(expect.arrayContaining(["default-src 'none'", "script-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"]));
    const words = directives.flatMap(d => d.split(" "));
    for (const loose of ["'unsafe-inline'", "'unsafe-eval'", "'unsafe-hashes'", "'wasm-unsafe-eval'", "*", "http:", "https:", "blob:"]) expect(words).not.toContain(loose);
    start();
    const r = await get("/");
    expect([r.status, r.headers.get("Content-Security-Policy"), r.headers.get("X-Frame-Options")]).toEqual([403, CSP, "DENY"]);
  });
  test("itListensOnTheLoopbackAddressOnly", async () => {
    start();
    const others = Object.values(networkInterfaces()).flatMap(n => n ?? []).filter(a => a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254."));
    for (const { address } of others) {
      const reached = await new Promise<boolean>(done => {
        const c = connect({ host: address, port: viewer.port, timeout: 2000 });
        c.on("connect", () => { c.destroy(); done(true); });
        c.on("error", () => done(false));
        c.on("timeout", () => { c.destroy(); done(false); });
      });
      expect(reached, "reached the viewer at " + address).toBe(false);
    }
  });
  test("thePagesOwnLinksLoad", async () => {
    start();
    const html = await (await fetch(viewer.url)).text(), links = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]!);
    // Spec 052: an empty inline icon, so the browser doesn't ask for /favicon.ico without the token (a 403).
    expect(links).toContain("data:,");
    expect(CSP).toMatch(/img-src [^;]*data:/);
    const own = links.filter(l => l !== "data:,");
    expect(own.length, "app.css, highlight.js, markdown.js and app.js").toBe(4);
    for (const l of own) {
      expect(l).toEndWith("?t=" + viewer.token);
      expect(await status(fetch(new URL(l, viewer.url))), l + " as the browser asks for it").toBe(200);
    }
  });
  test("hostAndOriginMustBeThisViewer", () => {
    start();
    const p = viewer.port, uri = "/?t=" + viewer.token;
    expect(refused({ uri })).toBeNull();
    expect(refused({ uri, host: "localhost:" + p, origin: "http://localhost:" + p })).toBeNull();
    expect(refused({ uri, origin: "http://127.0.0.1:" + p })).toBeNull();
    expect(refused({ uri, host: "evil.example:" + p }), "DNS rebinding").toBe("403 wrong Host");
    expect(refused({ uri, host: null })).toBe("403 wrong Host");
    expect(refused({ uri, origin: "http://evil.example" })).toBe("403 wrong Origin");
    expect(refused({ uri, origin: "null" })).toBe("403 wrong Origin");
    expect(refused({ uri, method: "PUT" })).toStartWith("405");
    expect(refused({ uri: "/events?x=1&t=" + viewer.token }), "token anywhere in the query").toBeNull();
  });
  test("eventsStreamTheBacklogThenLiveLines", async () => {
    const feed = new EventFeed();
    feed.add('{"type":"session.started","n":1}');
    feed.add('{"type":"turn.started","prompt":"a\\nb"}');
    start({}, feed);
    const r = await get("/events?t=" + viewer.token), lines = messages(r);
    expect(r.status).toBe(200);
    expect(r.headers.get("Content-Type")).toStartWith("text/event-stream");
    // Spec 176: lines without a level (an older log's) get the host's.
    expect(await take(lines, 2)).toEqual(['{"type":"session.started","level":"all","n":1}', '{"type":"turn.started","level":"none","prompt":"a\\nb"}']);
    const live = '{"type":"model.delta","level":"none","text":"hi"}';
    feed.add(live);
    expect(await take(lines, 1), "a stamped line stays as it is").toEqual([live]);
    expect(viewer.viewers).toBe(1);
    await lines.return();
    await until("the viewer that went away to be noticed", () => viewer.viewers === 0);
  });
  test("theTailFollowsALog", async () => {
    const f = file(join(temp(), "s.jsonl"), '{"a":1}\n{"a":2}\n{"a":'), feed = new EventFeed(), tail = await LogTail.start(f, feed);
    try {
      expect(feed.size, "only complete lines").toBe(2);
      appendFileSync(f, "3}\n");
      await until("the third line", () => feed.size >= 3);
      const seen: string[] = [];
      feed.attach(l => seen.push(l));
      expect(seen).toEqual(['{"a":1}', '{"a":2}', '{"a":3}']);
      writeFileSync(f, '{"b":1}\n');
      await tail.readAvailable();
      expect(seen.at(-1), "a file that was cut starts again").toBe('{"b":1}');
    } finally { tail.close(); }
    await expect(LogTail.start(f + "x", new EventFeed())).rejects.toThrow(f + "x is not a session log");
  });
  test("thePageNeverTurnsEventTextIntoMarkup", () => {
    for (const f of ["/app.js", "/markdown.js", "/highlight.js", "/dictation-worklet.js"])
      for (const sink of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "setAttribute", "srcdoc"]) expect(FILES.get(f)!.text.includes(sink), f + " uses " + sink).toBe(false);
    const html = FILES.get("/")!.text;
    for (const inline of ["<script>", "onclick", "http"]) expect(html).not.toContain(inline);
  });
  test("theControlLinkIsSeparateFromTheWatchLink", async () => {
    start();
    expect(viewer.controlUrl, "no Control, no control link").toBeNull();
    expect(await status(get("/control/state", { "X-JHarness-Token": viewer.token }))).toBe(404);
    await viewer.close();
    const r = new Recorder();
    start({ control: r });
    const w = viewer.token, c = viewer.controlToken!;
    expect(c).not.toBe(w);
    expect(viewer.controlUrl).toEndWith("/?t=" + c);
    expect(await (await get("/?t=" + w)).text(), "the watch link is read-only").toContain('data-control=""');
    const page = await (await get("/?t=" + c)).text();
    expect(page).toContain('data-control="1"');
    expect(page, "its assets load with the token it was opened with").toContain("app.js?t=" + c);
    expect(await status(get("/app.js?t=" + c))).toBe(200);
    expect(refused({ uri: "/events?t=" + c }), "the control link watches too").toBeNull();
    const ok = await post("/control/send", '{"text":"fix the test"}');
    expect([ok.status, await ok.text(), ok.headers.get("Content-Type")]).toEqual([200, '{"ok":true,"message":"Sent."}', "application/json; charset=utf-8"]);
    expect(await status(post("/control/answer", '{"id":3,"choice":"y"}'))).toBe(200);
    expect(await status(post("/control/stop", "{}", { type: "application/json; charset=utf-8" }))).toBe(200);
    expect(await status(post("/control/mode", '{"mode":"plan"}', { origin: "http://localhost:" + viewer.port }))).toBe(200);
    expect(await status(post("/control/act", '{"action":"todo","value":"x"}'))).toBe(200);
    const unknown = await post("/control/act", '{"action":"rm"}');
    expect([unknown.status, await unknown.text()]).toEqual([400, '{"ok":false,"message":"unknown action rm"}']);
    expect(await status(post("/control/act", "{}")), "no action").toBe(400);
    expect(await status(post("/control/act", '{"action":"todo"}', { token: w })), "the watch token").toBe(403);
    expect(r.calls).toEqual(["send fix the test", "answer 3 y", "stop", "mode plan", "act todo x"]);
    const st = await get("/control/state", { "X-JHarness-Token": c });
    expect(st.status).toBe(200);
    expect(await st.text()).toContain('"questions":[]');
  });
  test("controlRequestsAreRefusedWithoutEveryCheck", async () => {
    const r = new Recorder(), body = '{"text":"x"}';
    start({ control: r });
    const w = viewer.token, c = viewer.controlToken!;
    const cases: [number, string, string, Post, string][] = [
      [403, "/control/send", body, { token: null }, "no token"], [403, "/control/send", body, { token: w }, "the watch token can't control"],
      [403, "/control/send", body, { token: c.slice(1) + "x" }, "wrong token"], [403, "/control/send?t=" + c, body, { token: null }, "not in the address"],
      [403, "/control/send", body, { origin: null }, "a POST needs its Origin"], [403, "/control/send", body, { origin: "http://evil.example" }, "another site"],
      [403, "/control/send", body, { origin: "null" }, "a sandboxed page"], [415, "/control/send", body, { type: "text/plain" }, "a form can't send JSON"], [415, "/control/send", body, { type: null }, "no type"],
      [405, "/control/state", "{}", {}, "state is GET"], [405, "/control/exec", "{}", {}, "only the known actions"], [405, "/?t=" + c, "{}", {}, "the page is GET only"],
      [413, "/control/send", `{"text":"${"x".repeat(MAX_BODY)}"}`, {}, "too large"], [413, "/control/send", `{"text":"${"x".repeat(20 * MAX_BODY)}"}`, {}, "far too large"], [400, "/control/send", "[1]", {}, "no object"], [400, "/control/send", '{"text":1}', {}, "no text"],
      [400, "/control/answer", '{"id":"x","choice":"y"}', {}, "no number"], [400, "/control/answer", '{"id":1e400,"choice":"y"}', {}, "no whole number"], [409, "/control/send", '{"text":"busy"}', {}, "not now"],
    ];
    for (const [want, path, b, o, why] of cases) expect(await status(post(path, b, o)), why).toBe(want);
    expect(await status(get("/control/send", { "X-JHarness-Token": c })), "sending needs POST").toBe(405);
    expect(await status(get("/control/state?t=" + c)), "state needs the header too").toBe(403);
    expect(await (await post("/control/send", '{"text":" "}')).text()).toBe('{"ok":false,"message":"Write a message first."}');
    expect(r.calls, "nothing refused reached the session").toEqual([]);
    expect(refused({ method: "POST", host: "evil.example:" + viewer.port, origin: at("").slice(0, -1), uri: "/control/send", token: c, type: "application/json" })).toBe("403 wrong Host");
    const bug = await post("/control/send", '{"text":"bug"}');
    expect([bug.status, await bug.text(), bug.headers.get("Content-Security-Policy")], "a bug's text stays in the host").toEqual([500, "500 internal error", CSP]);
  });
  test("aLateViewerGetsTheWholeBacklog", async () => {
    const feed = new EventFeed(), lines = Array.from({ length: CLIENT_QUEUE + 5000 }, (_, i) => `{"type":"model.delta","n":${i}}`);
    for (const l of lines) feed.add(l);
    start({}, feed);
    const got = await take(messages(await fetch(at("/events?t=" + viewer.token))), lines.length);
    expect(got.length, "every line").toBe(lines.length);
    expect(Bun.deepEquals(got, lines.map(stampLine)), "in order").toBe(true);
  });
  /** A viewer that asks for the events and then reads nothing. What it returns waits for the server to end the connection, still without reading. */
  const stuck = async (feed: EventFeed, clock?: SimClock): Promise<() => Promise<void>> => {
    start(clock ? { clock } : {}, feed);
    let over = false;
    const c = connect(viewer.port, "127.0.0.1", () => c.write(`GET /events?t=${viewer.token} HTTP/1.1\r\nHost: 127.0.0.1:${viewer.port}\r\n\r\n`));
    c.pause();
    c.on("error", () => {});
    c.on("close", () => { over = true; });
    await until("the stuck viewer took a slot", () => viewer.viewers === 1);
    return async () => {
      // Only a write tells one that doesn't read that the other side is gone. It also starts the server's timer again, so it comes
      // after a wait that is longer than Bun's timer takes for a second, which is up to about 4.
      for (const wait of [5000, 9000]) {
        await Bun.sleep(wait);
        c.write("\r\n");
        await Bun.sleep(200);
        if (over) return;
      }
      c.destroy();
      throw new Error("the server left the stuck connection open");
    };
  };
  const line = `{"type":"model.delta","level":"none","text":"${"x".repeat(100)}"}`;
  test("aViewerThatStopsReadingIsCutAndFreesItsSlot", async () => {
    const feed = new EventFeed(), ended = await stuck(feed);
    // More lines than the queue and the connection's buffers hold.
    for (let i = 0; i < 3 * (MAX_BACKLOG + CLIENT_QUEUE) && viewer.viewers > 0; i++) { feed.add(line); if (i % 10_000 === 0) await Bun.sleep(1); }
    expect(viewer.viewers).toBe(0);
    const r = await fetch(at("/events?t=" + viewer.token));
    expect(r.status, "a new viewer gets the slot").toBe(200);
    await r.body!.cancel();
    await ended();
  }, 30_000);
  test("a write that is stuck for 15 seconds cuts the viewer when the next line comes", async () => {
    const feed = new EventFeed(), clock = new SimClock(), ended = await stuck(feed, clock);
    for (let i = 0; i < 100_000; i++) feed.add(line);
    // The connection takes some of it, then no more.
    await Bun.sleep(300);
    clock.advance(15_000);
    feed.add(line);
    expect(viewer.viewers, "not yet").toBe(1);
    clock.advance(1);
    feed.add(line);
    expect(viewer.viewers).toBe(0);
    await ended();
  }, 30_000);
  test("a quiet stream has a ping every 15 seconds", async () => {
    const clock = new SimClock();
    start({ clock });
    const r = await get("/events?t=" + viewer.token), reader = r.body!.getReader();
    for (let i = 0; i < 2; i++) {
      await until("the stream to wait", () => clock.parked === 1);
      clock.advance(15_000);
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(": ping\n\n");
    }
    await reader.cancel();
  });
  test("at most eight watch at once", async () => {
    start();
    const open = await Promise.all(Array.from({ length: MAX_CLIENTS }, () => fetch(at("/events?t=" + viewer.token)))), ninth = await get("/events?t=" + viewer.token);
    expect([ninth.status, await ninth.text()]).toEqual([503, "503 at most 8 viewers at once"]);
    await open[0]!.body!.cancel();
    await until("a slot", () => viewer.viewers === MAX_CLIENTS - 1);
    expect(await status(fetch(at("/events?t=" + viewer.token)))).toBe(200);
  });
  test("theBacklogIsCapped", () => {
    const feed = new EventFeed(), n = 2 * MAX_BACKLOG + 5;
    for (let i = 0; i < n; i++) feed.add(`{"i":${i}}`);
    expect([feed.size, feed.dropped]).toEqual([MAX_BACKLOG, n - MAX_BACKLOG]);
    const seen: string[] = [];
    feed.attach(l => seen.push(l));
    expect([seen.length, seen[0], seen.at(-1)]).toEqual([MAX_BACKLOG, `{"i":${n - MAX_BACKLOG}}`, `{"i":${n - 1}}`]);
  });

  test("a line that is dropped is freed", () => {
    // A line of its own memory each; twice as many as are kept, but one.
    const feed = new EventFeed(), add = (n: number): void => { for (let i = 0; i < n; i++) feed.add(`{"i":${i},"t":"${String(i % 10).repeat(500)}","level":"all"}`); };
    const used = (): number => { Bun.gc(true); return heapSize(); };
    const empty = used();
    add(MAX_BACKLOG);
    const full = used() - empty;
    add(MAX_BACKLOG - 1);
    expect(feed.dropped).toBe(MAX_BACKLOG - 1);
    expect((used() - empty) / full).toBeLessThan(1.3);
  });
  test("the built program takes request headers of 100 kB, as cookies of other ports on this host come along", async () => {
    // Bun has this limit for the whole program only, so build.sh gives it.
    const flag = /--compile-exec-argv=(--max-http-header-size=\d+)/.exec(readFileSync(join(import.meta.dir, "../../build.sh"), "utf8"))?.[1], dir = temp();
    expect(flag).toBeDefined();
    const main = file(join(dir, "main.ts"), `import { EventFeed } from ${JSON.stringify(join(import.meta.dir, "../../src/web/eventfeed.ts"))};
      import { SessionViewer } from ${JSON.stringify(join(import.meta.dir, "../../src/web/viewer.ts"))};
      const v = new SessionViewer(new EventFeed(), 0), r = await fetch(v.url, { headers: { Cookie: "a=" + "x".repeat(100_000) } });
      console.log(r.status); await v.close();`);
    const p = Bun.spawn([process.execPath, flag!, main], { cwd: dir, env: {}, stdout: "pipe", stderr: "inherit" });
    expect((await p.stdout.text()).trim()).toBe("200");
  });

  // --- Spec 100: remote access through Tailscale Serve

  test("remoteHostNamesAreAnsweredAtTheirHttpsOrigin", async () => {
    start({ control: new Recorder(), remote: REMOTE });
    const w = viewer.token, c = viewer.controlToken!, uri = "/?t=" + w;
    for (const host of [TS, TS + ":443", "MAC-MINI.tail1a2b3.TS.NET", "127.0.0.1:" + viewer.port]) expect(refused({ host, uri }), host).toBeNull();
    for (const host of ["evil.example", TS + ".evil.example", TS + ":8443"]) expect(refused({ host, uri }), host).toBe("403 wrong Host");
    const send = { method: "POST", host: TS, uri: "/control/send", token: c, type: "application/json" };
    expect(refused({ ...send, origin: "https://" + TS })).toBeNull();
    expect(refused({ ...send, origin: "http://" + TS }), "https only").toBe("403 wrong Origin");
    expect(refused({ ...send, origin: "https://evil.example" })).toBe("403 wrong Origin");
    expect(viewer.remoteUrl).toBe(`https://${TS}/my-website/?t=${w}`);
    expect(viewer.remoteControlUrl).toBe(`https://${TS}/my-website/?t=${c}`);
    // Without a Remote, nothing changes.
    await viewer.close();
    start({ control: new Recorder() });
    expect(refused({ host: TS, uri: "/?t=" + viewer.token })).toBe("403 wrong Host");
    expect(viewer.remoteUrl).toBeNull();
    expect(() => new SessionViewer(new EventFeed(), 0, { remote: { hosts: [], path: "" } })).toThrow("no host names");
  });
  test("aPairingCodeGivesACookieOnce", async () => {
    const said: string[] = [], r: Control = new Recorder();
    r.paired = (host, ok, voided) => { said.push(`${host} ${ok} ${voided}`); };
    start({ control: r, remote: REMOTE });
    const code = viewer.newPairingCode(), pair = (c: string): Promise<string> => raw(`GET /pair?c=${c} HTTP/1.1\nHost: ${TS}\n`), cookieOf = (s: string): string | undefined => /^Set-Cookie: ([^\r\n]*)/im.exec(s)?.[1];
    expect(code).toMatch(/^[23456789A-HJ-NP-Z]{4}-[23456789A-HJ-NP-Z]{4}$/);
    expect(viewer.pairUrl(code)).toBe(`https://${TS}/my-website/pair?c=${code}`);
    const wrong = await pair("AAAA-AAAA");
    expect(wrong).toStartWith("HTTP/1.1 403");
    expect(cookieOf(wrong)).toBeUndefined();
    const ok = await pair(code.toLowerCase()), cookie = cookieOf(ok)!;
    expect(ok).toStartWith("HTTP/1.1 303");
    expect(ok).toMatch(/\r\nLocation: \.\/\r\n/i);
    expect(cookie).toMatch(new RegExp(`^jharness-${viewer.port}=[A-Za-z0-9_-]{43}; Path=/my-website/; Max-Age=86400; HttpOnly; SameSite=Strict; Secure$`));
    const value = cookie.slice(0, cookie.indexOf(";"));
    expect(value.includes(viewer.controlToken!) || value.includes(viewer.token), "the cookie is its own token").toBe(false);
    expect(await pair(code), "a code works once").toStartWith("HTTP/1.1 403");
    expect(said).toEqual([TS + " false false", TS + " true false", TS + " false false"]);
    // The cookie opens the control page without a token in the address.
    const page = await raw(`GET / HTTP/1.1\nHost: ${TS}\nCookie: other=1; ${value}\n`);
    expect(page).toStartWith("HTTP/1.1 200");
    expect(page).toContain('data-control="1"');
    expect(page, "the page carries the control token for its requests").toContain("app.js?t=" + viewer.controlToken);
    const as = (a: Partial<Asked>): string | null => refused({ host: TS, cookie: value, ...a });
    expect(as({ uri: "/events" })).toBeNull();
    // Never for a control request, and not with another token in the address, nor a cookie it didn't give.
    expect(as({ uri: "/control/state" })).toBe("403 missing or wrong control token");
    expect(as({ method: "POST", origin: "https://" + TS, uri: "/control/send", type: "application/json" })).toBe("403 missing or wrong control token");
    expect(as({ uri: "/?t=nope" })).toBe("403 missing or wrong token");
    expect(as({ cookie: `jharness-${viewer.port}=${viewer.controlToken}` })).toBe("403 missing or wrong token");
    expect(as({ cookie: "jharness-1=" + value.split("=")[1] })).toBe("403 missing or wrong token");
  });
  test("aPairingCodeIsVoidedByWrongTriesAndTime", async () => {
    const clock = new SimClock(), said: boolean[] = [], control: Control = new Recorder();
    control.paired = (_, _ok, voided) => { said.push(voided); };
    start({ control, clock });
    const code = viewer.newPairingCode(), pair = (c: string): Promise<Response> => get("/pair?c=" + c);
    expect(viewer.pairUrl(code), "without a Remote, on this machine").toBe(at("/pair?c=" + code));
    for (let i = 0; i < PAIR_TRIES; i++) expect(await status(pair("2222-2222"))).toBe(403);
    expect(said).toEqual([false, false, false, false, true]);
    expect(await status(pair(code)), "voided by the wrong tries").toBe(403);
    const next = viewer.newPairingCode(), old = viewer.newPairingCode();
    expect(await status(pair(next)), "a new code replaces the one before").toBe(403);
    clock.advance(10 * 60_000);
    expect(await status(pair(old)), "expired").toBe(403);
    const fresh = viewer.newPairingCode();
    clock.advance(10 * 60_000 - 1);
    const ok = await pair(fresh), cookie = ok.headers.get("Set-Cookie")!;
    expect(ok.status).toBe(303);
    expect(cookie, "on this machine: plain http, the whole host").toContain("; Path=/;");
    expect(cookie).not.toContain("Secure");
    // A read-only viewer has no pairing.
    await viewer.close();
    start();
    expect(() => viewer.newPairingCode()).toThrow("a read-only viewer has no pairing");
    expect(await status(pair("2222-2222"))).toBe(404);
  });
  test("the oldest of nine paired browsers is dropped", () => {
    start({ control: new Recorder() });
    const cookies = Array.from({ length: 9 }, () => `${viewer.pairing.cookieName}=${viewer.pairing.redeem(viewer.newPairingCode()).cookie}`);
    expect(cookies.map(c => viewer.pairing.knows(c))).toEqual([false, ...Array<boolean>(8).fill(true)]);
  });
  test("a port that is taken is said by its code", () => {
    start();
    let code: unknown;
    try { new SessionViewer(new EventFeed(), viewer.port); } catch (e) { code = (e as NodeJS.ErrnoException).code; }
    expect(code).toBe("EADDRINUSE");
  });
  test("the page's files are the ones in assets/web", () => {
    for (const [path, f] of [...FILES, ["/reopen.html", REOPEN_PAGE] as const]) expect(f.text, path).toBe(readFileSync(join(import.meta.dir, "../../assets/web", path === "/" ? "index.html" : path), "utf8"));
  });
});

describe("DictationEndpointTest", () => {
  class Dictation extends Recorder {
    dictation(op: string, id: string | null, reason: string | null): string {
      if (op === "start" && this.calls.some(c => c.startsWith("start"))) throw new Refused(409, "Another recording is on.");
      this.calls.push(`${op} ${id} ${reason}`);
      return '{"ok":true,"id":"abc"}';
    }
    dictationChunk(id: string, seq: number, pcm: Uint8Array): string {
      if (id !== "abc") throw new Refused(404, "This recording is unknown or has ended.");
      this.calls.push(`chunk ${id} ${seq} ${pcm.length}`);
      return '{"ok":true,"final":"","draft":"hello"}';
    }
  }
  const AUDIO = { type: "application/octet-stream" }, json = (body: string): Promise<Response> => post("/control/dictation", body);

  test("theControlLinkDictates", async () => {
    const d = new Dictation();
    start({ control: d });
    const started = await json('{"op":"start"}');
    expect([started.status, await started.text()]).toEqual([200, '{"ok":true,"id":"abc"}']);
    const chunk = await post("/control/dictation/chunk?id=abc&seq=0", new Uint8Array(32_000), AUDIO);
    expect(chunk.status).toBe(200);
    expect(await chunk.text()).toContain('"draft":"hello"');
    expect(await status(json('{"op":"stop","id":"abc"}'))).toBe(200);
    expect(await status(json('{"op":"cancel","id":"abc","reason":"no-permission"}'))).toBe(200);
    expect(d.calls).toEqual(["start null null", "chunk abc 0 32000", "stop abc null", "cancel abc no-permission"]);
  });
  test("everyCheckComesFirst", async () => {
    const d = new Dictation(), audio = new Uint8Array(3200), chunk = "/control/dictation/chunk?id=abc&seq=0";
    start({ control: d });
    const cases: [number, string, Uint8Array<ArrayBuffer> | string, Post, string][] = [
      [403, chunk, audio, { ...AUDIO, token: viewer.token }, "the watch link has no dictation"], [403, chunk, audio, { ...AUDIO, token: null }, "no token"], [403, chunk, audio, { ...AUDIO, origin: null }, "a POST needs its Origin"],
      [403, chunk, audio, { ...AUDIO, origin: "http://evil.example" }, "another site"], [415, chunk, audio, {}, "audio as audio"], [415, chunk, audio, { type: "text/plain" }, "a form can't send it"],
      [415, "/control/dictation", '{"op":"start"}', AUDIO, "JSON as JSON"], [403, "/control/dictation", '{"op":"start"}', { token: viewer.token }, "the watch token"],
      [413, chunk, new Uint8Array(MAX_CHUNK + 1), AUDIO, "too large"], [400, "/control/dictation/chunk?seq=0", audio, AUDIO, "no id"], [400, "/control/dictation/chunk?id=abc", audio, AUDIO, "no seq"],
      [400, "/control/dictation/chunk?id=a%2Fb&seq=0", audio, AUDIO, "a bad id"], [400, "/control/dictation/chunk?id=abc&seq=-1", audio, AUDIO, "a bad seq"], [400, "/control/dictation/chunk?id=abc&seq=99999999999", audio, AUDIO, "a long seq"],
      [400, "/control/dictation", '{"op":1}', {}, "no op"],
    ];
    for (const [want, path, body, o, why] of cases) expect(await status(post(path, body, o)), why).toBe(want);
    expect(d.calls, "nothing refused reached the session").toEqual([]);
    expect(await status(post(chunk, new Uint8Array(MAX_CHUNK), AUDIO)), "the cap itself is fine").toBe(200);
  });
  test("theSessionsRefusalsKeepTheirStatus", async () => {
    start({ control: new Dictation() });
    expect(await status(json('{"op":"start"}'))).toBe(200);
    const second = await json('{"op":"start"}');
    expect([second.status, await second.text()]).toEqual([409, '{"ok":false,"message":"Another recording is on."}']);
    const unknown = await post("/control/dictation/chunk?id=zzz&seq=0", new Uint8Array(2), AUDIO);
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).toContain("unknown or has ended");
  });
  test("aControlWithoutDictationRefusesIt", async () => {
    start({ control: new Recorder() });
    expect(await status(json('{"op":"start"}'))).toBe(404);
    expect(await status(post("/control/dictation/chunk?id=abc&seq=0", new Uint8Array(2), AUDIO))).toBe(404);
  });
  test("permissionsPolicyAndTheWorklet", async () => {
    start({ control: new Dictation() });
    const policy = (await fetch(viewer.controlUrl!)).headers.get("Permissions-Policy")!;
    expect(policy).toContain("microphone=(self)");
    expect(policy).toContain("camera=()");
    const worklet = await get("/dictation-worklet.js?t=" + viewer.controlToken);
    expect(worklet.status).toBe(200);
    expect(worklet.headers.get("Content-Type")).toStartWith("text/javascript");
    expect(await worklet.text()).toContain('registerProcessor("jharness-dictation"');
    expect(await status(get("/dictation-worklet.js")), "it needs the token too").toBe(403);
  });
});
