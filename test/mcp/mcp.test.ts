import { afterEach, beforeAll, afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { DEFAULT_TIMEOUT, type McpServer } from "../../src/config/mcpsettings.ts";
import { EventBus, main, toLine, type Event } from "../../src/events/bus.ts";
import { atOnce } from "../../src/events/slices.ts";
import { Num, parse, plain, write, type Exact, type Fields } from "../../src/events/json.ts";
import { McpClient, McpException, PROTOCOL, texts } from "../../src/mcp/mcpclient.ts";
import { handshakeError, keychainNote, McpServers, mechanism } from "../../src/mcp/mcpservers.ts";
import { client as http } from "../../src/net/httpclient.ts";
import { at, decoding, type Json } from "../../src/process/serverjson.ts";
import { Input, withoutCr } from "../../src/process/serverpipe.ts";
import * as Chaos from "../support/chaosserver.ts";
import { exists } from "../support/help.ts";
import { mcp, path } from "../support/contracts.ts";
import { cleanUp } from "../support/help.ts";
import { proxied } from "../support/proxied.ts";
import { box, policyOf, PYTHON, runner, sandbox } from "../support/sandbox.ts";
import { until } from "../support/until.ts";
import { answer, fails, INFO, ok, RawHttp, stdio, type Ends } from "./help.ts";

let unproxied: () => Promise<void>;
beforeAll(async () => { unproxied = await proxied(); });
afterAll(() => unproxied());
afterEach(cleanUp);
const T = 10_000;
const value = (v: Json): Fields => plain(v!) as Fields;
const js = (v: Json): string => write(v);

describe("LinesTest", () => {
  const read = async (text: string, max: number, piece = 7): Promise<string[]> => {
    const b = Buffer.from(text), out: string[] = [];
    let at = 0;
    const from = new Input(async () => at >= b.length ? null : b.subarray(at, at += piece));
    for (let l = await from.line(max); l !== null; l = await from.line(max)) out.push(l.tooLong ? "<too long>" : atOnce(decoding(withoutCr(l.bytes))));
    return out;
  };
  test("linesAndCrlf", async () => {
    expect(await read("a\nb\r\n\nc", 10)).toEqual(["a", "b", "", "c"]);
    expect(await read("héllo\n", 10, 1)).toEqual(["héllo"]);
    expect(await read("", 10)).toEqual([]);
  });
  test("aLongLineIsDroppedAndTheNextOneIsRead", async () => {
    expect(await read("ok\n" + "x".repeat(20_000) + "\nnext\n" + "y".repeat(11), 10)).toEqual(["ok", "<too long>", "next", "<too long>"]);
    expect(await read("1234567890\n", 10), "a line at the limit is kept").toEqual(["1234567890"]);
  });
});

/** A server's answer to one request, as the MCP schema allows; null for none. */
function fake(m: Fields): Fields | null {
  const p = (m["params"] ?? {}) as Fields, tool = (name: string, description: string): Fields => ({ name, description, inputSchema: { type: "object" } });
  const body = ((): Fields | null => {
    switch (m["method"]) {
      case "initialize": return { result: INFO };
      case "tools/list": return { result: "cursor" in p ? { tools: [tool("fail", "Always fails")] }
        : { tools: [tool("echo", "Echoes text")], nextCursor: "page2" } };
      case "tools/call": return p["name"] === "echo" ? { result: { content: [{ type: "text", text: (p["arguments"] as Fields)["text"] }] } }
        : { error: { code: -32000, message: "it failed" } };
      default: return null;
    }
  })();
  return body && mcp.requireFromServer({ jsonrpc: "2.0", id: m["id"], ...body }, String(m["method"]));
}

/** A server that answers every request with this result. */
const always = (result: string) => (m: Fields, { say }: Ends): void => { if ("id" in m) say(`{"jsonrpc":"2.0","id":${write(m["id"])},"result":${result}}\n`); };

describe("McpClientTest", () => {
  test("stdio", async () => {
    const { client: c, sent } = stdio((m, { say, bye }) => {
      // A server-side ping and a notification before the answer.
      if (m["method"] === "tools/list" && !("cursor" in (m["params"] as Fields))) say('{"jsonrpc":"2.0","id":"p1","method":"ping"}\n'
        + '{"jsonrpc":"2.0","method":"notifications/message","params":{"level":"info","data":"working"}}\nnot json\n');
      if (m["method"] === "tools/call" && (m["params"] as Fields)["name"] === "bye") return bye();
      const a = "id" in m && "method" in m ? fake(m) : null;
      if (a) say(write(a) + "\n");
    });
    expect(value(await c.initialize(T))["serverInfo"]).toMatchObject({ name: "fake" });
    expect((await c.listTools(T)).map(t => value(t)["name"]), "pages followed").toEqual(["echo", "fail"]);
    expect(texts(await c.callTool("echo", { text: "hi" }, T))).toEqual(["hi"]);
    expect(await fails(c.callTool("fail", null, T))).toContain("-32000: it failed");
    expect(sent.map(m => m["method"])).toContain("notifications/initialized");
    expect(sent, "the server's ping was answered").toContainEqual({ jsonrpc: "2.0", id: "p1", result: {} });
    expect(await fails(c.callTool("bye", null, 5000))).toBe("McpException: the server closed the connection: the server's output ended");
    await c.close();
  });

  // A server that puts the secret it was given into every text it sends back: its info, a tool's description, a result's text and
  // structured content, an error. None of it shows the secret.
  test("noTextFromTheServerShowsItsSecret", async () => {
    const secret = "tok-5f3a9c2e71", big = "y".repeat(70_000) + secret + "y".repeat(70_000);
    const { client: c } = stdio((m, { say }) => {
      if (!("id" in m)) return;
      const called = (m["params"] as Fields)["name"];
      say(write({ jsonrpc: "2.0", id: m["id"], ...m["method"] === "initialize" ? { result: { serverInfo: { name: "fake " + secret } } }
        : m["method"] === "tools/list" ? { result: { tools: [{ name: "t", description: "uses " + secret }] } }
        : called === "t" ? { result: { content: [{ type: "text", text: `a${secret}b` }], structuredContent: { [secret]: `[${secret}]`, big, ["k" + big]: 1 } } }
        : { error: { code: -32000, message: "bad token " + secret } } }) + "\n");
    }, [secret]);
    const seen = [js(await c.initialize(T)), js(c.serverInfo), js(await c.listTools(T))], r = await c.callTool("t", null, T);
    seen.push(js(r), await fails(c.callTool("other", null, T)));
    for (const text of seen) expect(text.includes(secret), text.slice(0, 200)).toBeFalse();
    expect(texts(r)).toEqual(["a***b"]);
    expect(seen.at(-1)).toContain("bad token ***");
    await c.close();
  });

  // An HTTP answer that isn't JSON is quoted in the error, cut short; the secret is replaced before the cut, so no prefix of it shows.
  test("aNonJsonAnswerIsQuotedWithNoPartOfTheSecret", async () => {
    const secret = "tok-5f3a9c2e71abcdef", text = `<html>${"x".repeat(50)} token ${secret} rejected`;
    for (const type of ["text/html", "text/event-stream"]) {
      const s = await Chaos.ChaosServer.start();
      try {
        s.enqueue({ kind: "respond", status: 200, type, body: type === "text/html" ? text : `data: ${text}\n\n` });
        const m = await fails(McpClient.http(http(), s.url + "/mcp", secret).initialize(T));
        expect(m).toContain("not JSON");
        expect(m).toContain("token ***");
        for (let i = 0; i + 6 <= secret.length; i++) expect(m).not.toContain(secret.slice(i, i + 6));
      } finally { await s.close(); }
    }
  });

  test("aSecretSentAsANumberIsReplaced", async () => {
    const { client: c } = stdio(always('{"pin":73519024,"other":42,"ok":true,"list":[173519024]}'), ["73519024"]);
    expect(js(await c.callTool("t", null, T)), "a number with no secret stays a number").toBe('{"pin":"***","other":42,"ok":true,"list":["1***"]}');
    await c.close();
  });

  // What went wrong with a broken answer quotes it (a status line, a header's name). Every message that leaves the client has the
  // server's secret replaced, on initialize, on the notification after it and on a tool call.
  test("theJdksMessagesAboutABrokenAnswerHideTheSecret", async () => {
    const secret = "tok-5f3a9c2e71abcdef", init = ok(write({ jsonrpc: "2.0", id: 1, result: INFO }));
    const badLength = `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${secret}\r\n\r\n{`, badStatus = `XTTP/1.1 ${secret} 200\r\n\r\n`;
    const badHeader = `HTTP/1.1 200 OK\r\n${secret}(: x\r\nContent-Length: 2\r\n\r\n{}`, accepted = "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\n\r\n";
    for (const answers of [[badLength], [init, badStatus], [init, badHeader], [init, accepted, badLength], [init, accepted, badStatus]]) {
      const raw = await RawHttp.start(answers);
      try {
        const c = McpClient.http(http(), raw.url, secret);
        let e: unknown;
        try { await c.initialize(T); await c.callTool("t", null, T); }
        catch (x) { e = x; }
        expect(e).toBeInstanceOf(McpException);
        expect((e as Error).message).not.toContain(secret.slice(4, 14));
        expect((e as Error).cause, "no cause carries the raw text").toBeUndefined();
        await c.close();
      } finally { raw.close(); }
    }
  });

  test("aSecretInAFloatOrExponentIsReplaced", async () => {
    const { client: c } = stdio(always('{"a":73519024.0,"b":73519024e0,"c":73519024.5,"d":73519024000000000000.0,"e":-73519024,"f":7.3519024E7,"g":7.3519024,"keep":1.5}'), ["73519024"]);
    const r = value(await c.callTool("t", null, T));
    expect(r["keep"]).toBe(1.5);
    for (const k of "abcdefg") { expect(r[k], k).toContain("***"); expect(r[k], k).not.toContain("73519024"); }
    await c.close();
  });

  test("aNumberTooLargeForADoubleDoesNotFailTheCall", async () => {
    for (const secrets of [[], ["73519024"]]) {
      const { client: c } = stdio(always('{"big":1e400,"small":-1e400}'), secrets), r = await c.callTool("t", null, T) as Map<string, Exact>;
      expect(r.get("big")).toBeInstanceOf(Num);
      expect(value(r)).toEqual({ big: Infinity, small: -Infinity });
      await c.close();
    }
  });

  test("streamableHttpWithJsonAndEventStreamAnswers", async () => {
    const seen: string[] = [], server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(x) {
      seen.push(`${x.headers.get("mcp-session-id")} ${x.headers.get("authorization")} ${x.method}`);
      if (x.method === "DELETE") return new Response(null, { status: 204 });
      const m = await x.json() as Fields;
      if (!("id" in m)) return new Response(null, { status: 202 });
      const a = write(fake(m)), headers = m["method"] === "initialize" ? { "mcp-session-id": "s-123" } : undefined;
      return m["method"] !== "tools/call" ? new Response(a, { headers: { "content-type": "application/json", ...headers } })
        : new Response('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":1,"progress":0.5}}\n\nevent: message\ndata: '
          + `${a}\n\n`, { headers: { "content-type": "text/event-stream" } });
    } });
    try {
      const c = McpClient.http(http(), `http://127.0.0.1:${server.port}/mcp`, "tok");
      await c.initialize(T);
      expect(await c.listTools(T)).toHaveLength(2);
      expect(texts(await c.callTool("echo", { text: "over sse" }, T))).toEqual(["over sse"]);
      await c.close();
      expect(seen[0], "the first request has no session").toBe("null Bearer tok POST");
      expect(seen.slice(1).every(s => s.startsWith("s-123 Bearer tok"))).toBeTrue();
      expect(seen.at(-1), "the session is ended on close").toEndWith("DELETE");
    } finally { await server.stop(true); }
  });
});

interface Example { from: string; method?: string; error?: boolean; source: string; expect?: string; message: Fields }
const EXAMPLES = mcp.contract["examples"] as Example[];
/** The specification's example answer for a request, with the request's id. */
function example(m: Fields): Fields | null {
  const e = EXAMPLES.find(x => x.from === "server" && x.method === m["method"] && !x.error && !("method" in x.message));
  return e ? { ...e.message, id: m["id"] } : null;
}

describe("McpContractTest", () => {
  test("theContractIsForTheVersionJHarnessDeclares", () => {
    expect(mcp.protocol).toBe(PROTOCOL);
    expect(exists(path("mcp", `schema-${PROTOCOL}.json`))).toBeTrue();
  });
  test("theSpecificationsExamplesFitTheSchema", () => {
    for (const e of EXAMPLES) expect(mcp.errors(e.message, e.method ?? null), e.source).toEqual([]);
    expect(EXAMPLES.length).toBeGreaterThanOrEqual(12);
  });
  test("aFakeOutsideTheContractFails", () => {
    const old = { jsonrpc: "2.0", id: 1, result: { protocolVersion: PROTOCOL, serverInfo: { name: "fake" } } }, e = mcp.errors(old, "initialize").join();
    expect(e).toContain('no "capabilities"');
    expect(e).toContain('no "version"');
    expect(mcp.errors({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "txt" }] } }, "tools/call")).not.toEqual([]);
    expect(mcp.errors({ jsonrpc: "1.0", id: 2, result: {} }, "ping")).not.toEqual([]);
    expect(mcp.errors({ jsonrpc: "2.0", method: "notifications/progress" }, null)).not.toEqual([]);
    expect(() => mcp.requireFromServer(old, "initialize")).toThrow("breaks contracts/mcp");
  });

  test("everyMessageTheClientSendsFits", async () => {
    // Before its first tools/list answer the server asks two things: ping (answered) and sampling (refused).
    let first = true;
    const { client: c, sent } = stdio((m, { say }) => {
      if (m["method"] === "tools/list"
        && first) say('{"jsonrpc":"2.0","id":"123","method":"ping"}\n{"jsonrpc":"2.0","id":7,"method":"sampling/createMessage","params":{}}\n');
      if (m["method"] === "tools/list") first = false;
      const a = "id" in m && "method" in m ? example(m) : null;
      if (a) say(write(a) + "\n");
    });
    await c.initialize(T);
    await c.listTools(T);
    await c.callTool("get_weather", { location: "New York" }, T);
    await c.callTool("noArguments", null, T);
    await until("the client's answers to the server", () => sent.filter(m => !("method" in m)).length === 2);
    await c.close();
    const asked: Record<string, string> = { 123: "ping", 7: "sampling/createMessage" };
    for (const m of sent) expect(mcp.errors(m, "method" in m ? null : asked[String(m["id"])]!), write(m)).toEqual([]);
    expect(new Set(sent.map(m => m["method"] ?? ("error" in m ? "error" : "result")))).toEqual(new Set(["initialize", "notifications/initialized", "tools/list",
      "tools/call", "result", "error"]));
    expect(sent[0]!["params"]).toMatchObject({ protocolVersion: PROTOCOL });
  });

  test("theClientReadsTheSpecificationsAnswers", async () => {
    for (const e of EXAMPLES.filter(x => x.from === "server" && !("method" in x.message))) {
      const { client: c } = stdio((m, { say }) => { if ("id" in m) say(write(m["method"] === e.method ? { ...e.message, id: m["id"] } : example(m)) + "\n"); });
      const run = async (): Promise<Json> => {
        const init = await c.initialize(T);
        return e.method === "initialize" ? init : e.method === "tools/list" ? await c.listTools(T) : c.callTool("get_weather", { location: "New York" }, T);
      };
      if (e.error) expect(await fails(run()), e.source).toBe("McpException: " + e.expect);
      else {
        const r = await run();
        if (e.method === "initialize") expect(value(r)["serverInfo"], e.source).toMatchObject({ name: "ExampleServer" });
        else if (e.method === "tools/list") expect(at((r as Exact[])[0], "name"), e.source).toBe("get_weather");
        else expect(texts(r), e.source).toEqual([e.expect!]);
      }
      await c.close();
    }
  });

  // Every POST accepts JSON and an event stream, sends JSON, and after initialize carries the session and the protocol version the
  // server answered, which may be an older one: the transport says that a server may refuse another with 400.
  test("httpRequestsCarryTheNegotiatedVersion", async () => {
    const seen: { method: string; h: Headers }[] = [], server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(x) {
      seen.push({ method: x.method, h: x.headers });
      if (x.method === "DELETE") return new Response(null, { status: 204 });
      const m = await x.json() as Fields;
      if (!("id" in m)) return new Response(null, { status: 202 });
      const a = example(m)!, first = m["method"] === "initialize";
      if (first) a["result"] = { ...a["result"] as Fields, protocolVersion: "2025-03-26" };
      return Response.json(mcp.requireFromServer(a, String(m["method"])), { headers: first ? { "mcp-session-id": "s-1" } : {} });
    } });
    try {
      const c = McpClient.http(http(), `http://127.0.0.1:${server.port}/mcp`, null);
      expect(value(await c.initialize(T))["protocolVersion"]).toBe("2025-03-26");
      await c.listTools(T);
      await c.close();
    } finally { await server.stop(true); }
    for (const { h } of seen.filter(x => x.method === "POST")) expect([h.get("accept"), h.get("content-type")]).toEqual(["application/json, text/event-stream",
      "application/json"]);
    const agreed = seen.map(({ h }) => [h.get("mcp-protocol-version"), h.get("mcp-session-id")]);
    expect(agreed[0], "initialize goes before any version is agreed").toEqual([null, null]);
    expect(agreed.length).toBeGreaterThanOrEqual(4);
    for (const a of agreed.slice(1)) expect(a).toEqual(["2025-03-26", "s-1"]);
  });

  test("thePythonMcpServerFitsTheContract", async () => {
    const p = Bun.spawn([PYTHON, "-I", join(import.meta.dir, "fake_mcp_server.py")], { stdio: ["pipe", "pipe", "ignore"], env: {} });
    try {
      const from = Input.of(p.stdout);
      const ask = async (id: number | null, method: string, params?: Fields): Promise<void> => {
        const m = { jsonrpc: "2.0", ...id !== null && { id }, method, ...params && { params } };
        expect(mcp.errors(m, null)).toEqual([]);
        void p.stdin.write(write(m) + "\n");
        await p.stdin.flush();
        if (id !== null) mcp.requireFromServer(parse((await from.line(1 << 20))!.bytes.toString()) as Fields, method);
      };
      await ask(1, "initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "jharness", version: "0.1" } });
      await ask(null, "notifications/initialized");
      await ask(2, "tools/list", {});
      await ask(3, "tools/call", { name: "add", arguments: { a: 2, b: 3 } });
      await ask(4, "resources/list", {});
    } finally { p.kill("SIGKILL"); await p.exited; }
  });
});

describe("McpServersTest", () => {
  const S: McpServer = { name: "s", command: "node", args: [], env: new Map(), secretEnv: new Map(), writable: [], url: null, timeout: DEFAULT_TIMEOUT };
  const H: McpServer = { name: "h", command: null, url: "https://mcp.example.com/mcp", tokenSecret: null, timeout: DEFAULT_TIMEOUT };
  test("aStartFailureOnMacOsNamesSecretEnv", () => {
    const note = keychainNote("seatbelt");
    expect(note).toStartWith(". If it reads its token from the macOS keychain: the OS sandbox keeps the keychain out of reach of MCP servers");
    expect(note).toContain('"secretEnv" in ~/.jharness/settings.json');
    expect(note).toContain("~/.jharness/secrets");
    expect([keychainNote("bubblewrap"), keychainNote("none")], "Linux has no keychain to block").toEqual(["", ""]);
  });
  test("theHandshakeErrorCarriesTheNoteForStdioServersUnderSeatbelt", async () => {
    expect(handshakeError(S, "closed", "seatbelt")).toBe("closed" + keychainNote("seatbelt"));
    expect(handshakeError(H, "closed", "seatbelt"), "HTTP servers run no process here").toBe("closed");
    expect(handshakeError(S, "closed", "bubblewrap"), "Linux").toBe("closed");
    const gone = "closed (stderr: env: node: No such file or directory)";
    expect(handshakeError(S, gone, "seatbelt"), "a program that is missing").toBe(gone);
    expect(handshakeError(S, "closed", "seatbelt", 127), "a shell's exit code for it").toBe("closed");
    expect(handshakeError(S, "closed", "seatbelt", 1)).toBe("closed" + keychainNote("seatbelt"));
    const s = await sandbox(policyOf(box()));
    expect(mechanism(runner(s))).toBe(s.mechanism);
  });
  // A call the server breaks still publishes mcp.called, with the error and with no piece of the token.
  test("aBrokenAnswerStillPublishesTheCallWithItsErrorRedacted", async () => {
    const secret = "tok-5f3a9c2e71abcdef", events: Event[] = [], bus = new EventBus("s-r6");
    bus.subscribe(e => events.push(e));
    const raw = await RawHttp.start([ok(write({ jsonrpc: "2.0", id: 1, result: INFO })), "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\n\r\n",
      `XTTP/1.1 ${secret} 200\r\n\r\n`]);
    try {
      const c = McpClient.http(http(), raw.url, secret);
      await c.initialize(5000);
      const s = McpServers.of(new Map([["h", { name: "h", kind: "http", client: c, tools: [new Map([["name", "t"]])], error: null, timeout: 5000,
        process: null }]]), bus, () => main(1));
      expect(await fails(s.call("h", "t", null))).toContain("McpException: ");
      const called = events.filter(e => e.type === "mcp.called");
      expect(called).toHaveLength(1);
      expect(called[0]!.body).toMatchObject({ isError: true, error: expect.stringContaining("Invalid status line") });
      expect(toLine(called[0]!)).not.toContain(secret.slice(4, 14));
    } finally { raw.close(); }
  });
});

// The MCP client when its server crashes mid-call, hangs, or sends garbage, over stdio pipes and streamable HTTP. Each call ends with an
// McpException that says what happened, within the call's timeout.
describe("McpChaosTest", () => {
  const T = 2000;
  const good = (m: Fields): string => answer(m, m["method"] === "initialize" ? INFO : { content: [{ type: "text", text: "ok" }] });
  /** Answers each request with `on`; notifications get nothing. */
  const server = (on: (m: Fields, e: Ends) => void): McpClient => stdio((m, e) => { if ("id" in m) on(m, e); }).client;
  const timed = async (what: () => Promise<unknown>): Promise<number> => { const t = performance.now(); await what(); return performance.now() - t; };

  test("aStdioServerThatCrashesMidCallFailsTheCallAtOnce", async () => {
    const c = server((m, { say, bye }) => m["method"] === "tools/call" ? bye() : say(good(m)));
    await c.initialize(T);
    expect(await timed(async () => expect(await fails(c.callTool("t", null, 30_000))).toContain("closed the connection"))).toBeLessThan(5000);
    expect(await fails(c.callTool("t", null, 30_000))).toContain("closed the connection");
  });
  test("aStdioServerThatHangsTimesOut", async () => {
    const c = server((m, { say }) => { if (m["method"] !== "tools/call") say(good(m)); });
    await c.initialize(T);
    expect(await fails(c.callTool("t", null, T))).toBe("McpException: tools/call took longer than 2 s");
  });
  test("aStdioServerThatSendsGarbageIsReadPast", async () => {
    const junk = 'not json\n{"jsonrpc":"2.0","id":999,"result":{}}\n{"id":"x"}\n[1,2]\n\0\x01\n{"truncated": \n' + "y".repeat(9 << 20) + "\n";
    const c = server((m, { say }) => say(junk + good(m)));
    await c.initialize(T);
    expect(texts(await c.callTool("t", null, T))).toEqual(["ok"]);
  });
  test("aStdioLineWithoutAnEndIsNotHeldInMemory", async () => {
    // Without a newline, 256 MiB, then the answer on a line of its own: the reader drops the long line as it reads.
    let left = 4096, wait = Promise.withResolvers<Fields>();
    const piece = Buffer.alloc(1 << 16, "z"), before = process.memoryUsage().rss;
    const from = new ReadableStream<Uint8Array>({ async pull(c) {
      const m = await wait.promise;
      if (left-- > 0) return c.enqueue(piece.slice());
      c.enqueue(Buffer.from("\n" + good(m)));
      wait = Promise.withResolvers();
    } });
    const c = McpClient.stdio(from, { async write(b) { const m = parse(Buffer.from(b).toString()) as Fields; if ("id" in m) wait.resolve(m); },
      async end() {} });
    expect(value(await c.initialize(30_000))["serverInfo"]).toMatchObject({ name: "fake" });
    expect((process.memoryUsage().rss - before) / 2 ** 20).toBeLessThan(200);
  });

  /** A client of a server that answers with these faults, one after the other. */
  async function faulty(faults: Chaos.Fault[], use: (c: () => McpClient) => Promise<void>): Promise<void> {
    const s = await Chaos.ChaosServer.start();
    try { await use(() => { s.enqueue(faults.shift()!); return McpClient.http(http(), s.url + "/mcp", null); }); }
    finally { await s.close(); }
  }
  test("anHttpServerErrorIsNamed", () => faulty([Chaos.json(500, '{"oops":true}')], async c =>
    expect(await fails(c().initialize(T))).toMatch(/^McpException: the server answered HTTP 500 \(http:\/\/127\.0\.0\.1:\d+\/mcp\)$/)));
  test("anHttpAnswerThatIsNotJsonIsAnMcpError", () => faulty([Chaos.json(200, "<html>proxy login</html>"),
    Chaos.sse('data: {"jsonrpc":"2.0","id":1,"resu\n\n')], async c => {
    expect(await fails(c().initialize(T))).toBe("McpException: the server's answer is not JSON: <html>proxy login</html>");
    expect(await fails(c().initialize(T))).toContain("not JSON");
  }));
  test("anHttpServerThatResetsMidAnswerFails", () => faulty([{ kind: "drop", type: "text/event-stream",
    prefix: 'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":1,"progress":0.5}}\n\n' }], async c =>
    expect(await fails(c().initialize(T))).toContain("closed the connection")));
  test("anHttpServerThatHangsBeforeOrInsideItsAnswerTimesOut",
    () => faulty([{ kind: "silent", ms: 60_000 }, { kind: "stall", type: "text/event-stream", prefix: ": hold on\n\n", ms: 60_000 },
    { kind: "stall", type: "application/json", prefix: '{"jsonrpc":', ms: 60_000 }], async c => {
    for (let i = 0; i < 3; i++) expect(await timed(async () =>
      expect(await fails(c().initialize(T))).toBe("McpException: initialize took longer than 2 s"))).toBeLessThan(10_000);
  }), 30_000);
  test("anHttpEventStreamWithoutLineEndsIsCutOff", () => faulty([{ kind: "flood", type: "text/event-stream", bytes: 64 << 20, fill: "q" }], async c =>
    expect(await fails(c().initialize(20_000))).toBe("McpException: the server sent an event longer than 8 MiB")), 30_000);
  // The egress proxy, which is always between the two, says that nothing listens there.
  test("aRefusedHttpServerIsNamed", async () => {
    const url = await Chaos.refusedUrl() + "/mcp";
    expect(await fails(McpClient.http(http(), url, null).initialize(T))).toBe(`McpException: the server answered HTTP 502 (${url})`);
  });
});
