// Asks this port and the original's own classes the same random questions about MCP and language servers: lines and frames, messages and
// results, tool names, URIs, positions, diagnostics, workspace edits, and whole sessions with a fake language server. compare/mcplsp/run.sh
// runs both sides and compares them.
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve as absolute } from "node:path";
import { from, type Obj } from "../../src/config/jsonread.ts";
import { parse as settingsOf } from "../../src/config/languageserversettings.ts";
import { parse as allSettings } from "../../src/config/settings.ts";
import { EventBus, main as mainAt } from "../../src/events/bus.ts";
import { parseExact, utf8, write, type Exact, type Fields } from "../../src/events/json.ts";
import * as P from "../../src/events/paths.ts";
import { words } from "../../src/events/pieces.ts";
import { atOnce } from "../../src/events/slices.ts";
import { Failed, position, wordAt, type Edit } from "../../src/lsp/codeedits.ts";
import { count, diagnostic, missesFromMaven, seconds, shortly } from "../../src/lsp/diagnostics.ts";
import { languageIdFor, lineStarts, path, uri } from "../../src/lsp/documents.ts";
import { LanguageServers } from "../../src/lsp/languageservers.ts";
import { LspConnection, LspException, readMessage, refusedEdit } from "../../src/lsp/lspconnection.ts";
import { cause } from "../../src/lsp/lspserver.ts";
import { isCreated, plan, Refused, type Plan } from "../../src/lsp/workspaceedits.ts";
import { McpClient, McpException, texts } from "../../src/mcp/mcpclient.ts";
import { McpServers, type Server } from "../../src/mcp/mcpservers.ts";
import { client as http } from "../../src/net/httpclient.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { sessionPolicy } from "../../src/process/policy.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import { decoding, type Json } from "../../src/process/serverjson.ts";
import { Input, withoutCr } from "../../src/process/serverpipe.ts";
import { Gen } from "../../test/support/gen.ts";
import { proxied } from "../../test/support/proxied.ts";

const [given = "", seed = "1", size = "1"] = process.argv.slice(2), out = absolute(given), g = new Gen(Number(seed)), k = Number(size);
mkdirSync(out, { recursive: true });
const questions: Fields[] = [], answers: string[] = [];
async function ask(q: Fields, answer: () => string | Promise<string>): Promise<void> {
  let a: string;
  try { a = await answer(); }
  catch (e) { a = e instanceof Refused || e instanceof Failed ? "refused: " + e.message : "crash: " + (e as Error).stack; }
  questions.push(q);
  answers.push(a);
}
const some = <T>(all: readonly T[], min: number, max: number): T[] => Array.from({ length: min + g.below(max - min + 1) }, () => g.of(all));
const base64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");
/** The bytes in parts of any size, so that every state can meet a part's end. */
function pieces(b: Buffer): () => Promise<Uint8Array | null> {
  const most = g.of([1, 7, 1000]);
  let at = 0;
  return async () => at >= b.length ? null : b.subarray(at, at += 1 + g.below(most));
}

// ---- JSON as a server may write it ----

const SECRETS = ["tok-5f3a9c", "73519024", "abab", "x\"y\\z", "abc"];
const WORDS = ["", " ", "a", "Hello", "é", "日本", "😀", "\n", "\r\n", "\0", "\x1f", "\x85", '"', "\\", "tok-5f3a9c", "tok-5f", "3a9c", "73519024", "aba", "babab",
  "x\"y\\z", "\u2028", "\ufeff", "-"];
const text = (most = 4): string => some(WORDS, 0, most).join("");
const NUMBERS = ["0", "-0", "1", "-7", "73519024", "173519024", "73519024.0", "7.3519024e7", "7.3519024", "-73519024", "0.73519024", "735190.24e2",
  "73519024e-12", "1.0", "1.50", "1e400", "-1e400", "1e-400", "1E5",
  "12345678901234567890", "9223372036854775807", "9223372036854775808", "2147483647", "2147483648", "-2147483649", "4294967297", "3.99", "0.0001", "1e21",
    "123456789012345680000"];
function value(depth: number): string {
  const kind = g.below(depth > 0 ? 9 : 6);
  if (kind < 2) return JSON.stringify(text());
  if (kind < 4) return g.of(NUMBERS);
  if (kind < 6) return g.of(["true", "false", "null"]);
  if (kind === 6) return `[${Array.from({ length: g.below(4) }, () => value(depth - 1)).join()}]`;
  return object(depth - 1);
}
const NAMES = ["type", "text", "content", "isError", "name", "code", "message", "tok-5f3a9c", "1", "0", "__proto__", "é", "result", "id", "method"];
const object = (depth: number, extra: readonly string[] = []): string =>
  `{${[...extra, ...Array.from({ length: g.below(4) }, () => `${JSON.stringify(g.of(NAMES))}:${value(depth)}`)].join()}}`;
/** An object with some fields, any of which may be missing or be something else. */
function fields(of: Record<string, () => string>, rate = 12): string {
  const all = Object.entries(of).filter(() => g.below(rate) > 0).map(([n, v]) => `${JSON.stringify(n)}:${g.below(rate) ? v() : value(1)}`);
  if (g.below(rate) === 0) all.push(`${JSON.stringify(g.of(Object.keys(of)))}:${value(1)}`);
  return `{${all.join()}}`;
}
const list = (n: number, of: () => string): string => `[${Array.from({ length: g.below(n + 1) }, of).join()}]`;
const str = (s: string): string => JSON.stringify(s);

// ---- MCP ----

const JUNK = ["\n", "  \n", "\u2003\n", "not json\n", "[1,2]\n", "{}\n", '{"id":"x"}\n', '{"jsonrpc":"2.0","id":999,"result":{}}\n', '{"a":\n', "\ufeff{}\n",
  '{"jsonrpc":"2.0","method":"notifications/x"}\n', '"x"\n', "7\n"];
const serverAsks = (): string =>
  `{"jsonrpc":"2.0","id":${value(1)},"method":${g.of(['"ping"', '"ping"', '"sampling/createMessage"', "null", "7", '"é"', "{}"])}}\n`;
const content = (): string => list(3, () => fields({ type: () => g.of(['"text"', '"text"', '"image"']), text: () => str(text()) }, 8));
const mcpResult = (call: string): string => call === "init" ? fields({ protocolVersion: () => '"2025-06-18"', serverInfo: () => object(2) })
  // Without a next page, as the end of the output then races with another request.
  : call === "list" ? fields({ tools: () => list(3, () => fields({ name: () => str(text()), description: () => str(text()), inputSchema: () => object(2) })),
    nextCursor: () => "null" }, 5).replace(/"nextCursor":(?=["\d-])/g, '"next":')
  : fields({ content, isError: () => g.of(["true", "false"]), structuredContent: () => object(3) });
/** The answer to request `id`, or something like it. */
const answered = (call: string, id: number): string => {
  const own = g.below(8) ? String(id) : g.of([`${id}.0`, `"${id}"`, `${id}.7`, "1e0", "null", "999", "-1", "true", "18446744073709551617"]);
  return `{"jsonrpc":"2.0","id":${own},${g.below(6) ? `"result":${mcpResult(call)}` : `"error":${fields({ code: () => g.of([...NUMBERS, '"12"', '" 7 "', '"1e3"', '"x"', '"99999999999"']), message: () => str(text()) }, 5).replace(/("message":)-?[\d.eE-]+/g, "$10")}`}}`; // a number is cleaned like any other here, and shown there
};
async function said(c: McpClient, call: string): Promise<string> {
  try {
    const r: Json = await (call === "init" ? c.initialize(20_000) : call === "list" ? c.listTools(20_000)
      : c.callTool("t", parseExact('{"a":[1.0,"\\u001f"]}'), 20_000));
    return r === undefined ? "nothing" : `${write(r)}|${texts(r).join("|")}`;
  } catch (e) { if (e instanceof McpException) return "failed: " + e.message; throw e; }
}

for (let i = 0; i < 1500 * k; i++) {
  const b = Buffer.concat(some(["\n", "\r", "\r\n", "a", "é", "x".repeat(9), "y".repeat(40), "\r\r\n", "\0", "日"], 0, 9).map(s => Buffer.from(s))),
    max = g.of([1, 9, 10, 40]);
  await ask({ kind: "lines", bytes: base64(b), max }, async () => {
    const all: string[] = [], from = new Input(pieces(b));
    for (let l = await from.line(max); l !== null; l = await from.line(max)) all.push(l.tooLong ? "too long" : "=" + atOnce(decoding(withoutCr(l.bytes))));
    return all.join("|");
  });
}
for (let i = 0; i < 5000 * k; i++) {
  const call = g.of(["init", "list", "tool", "tool", "tool"]), secrets = some(SECRETS, 0, 3), pages = call === "list" ? 1 + g.below(3) : 1;
  // The end comes once the last request that is sure to come was written: the notification after a good initialize, or the last page's.
  const good = call === "init" && g.below(4) > 0, lines = good ? 2 : pages;
  const parts = Array.from({ length: pages }, (_, n) => {
    const noise = some<() => string>([() => g.of(JUNK), serverAsks], 0, 3).map(f => f()), id = n + 1;
    const a = good ? `{"jsonrpc":"2.0","id":${id},"result":${mcpResult(call)}}` : id < pages
      ? `{"id":${id},"result":{"tools":${list(3, () => object(2))},"nextCursor":${str("c" + text())}}}`
      : call === "init" ? g.of([`{"id":${id},"error":${fields({ code: () => g.of(NUMBERS), message: () => str(text()) }, 99)}}`, '{"id":999,"result":{}}',
        `{"id":"${id}","result":{}}`]) : g.below(12) ? answered(call, id) : "";
    return utf8(noise.join("") + a + g.of(["\n", "\n", "\r\n"]) + some(JUNK, 0, 2).join("")) as Buffer;
  });
  await ask({ kind: "stdio", call, secrets, parts: parts.map(base64), lines }, async () => {
    const own: string[] = [], replies: string[] = [], over = Promise.withResolvers<void>();
    let wake = Promise.withResolvers<void>(), requests = 0, given = 0, part: (() => Promise<Uint8Array | null>) | null = null;
    const from = new ReadableStream<Uint8Array>({ async pull(c) {
      for (;;) {
        const b = await part?.() ?? null;
        if (b) return c.enqueue(b);
        part = null;
        if (given < parts.length && requests > given) part = pieces(parts[given++]!);
        else if (given === parts.length && requests >= lines) { c.close(); over.resolve(); return; }
        else await wake.promise;
      }
    } }, { highWaterMark: 0 });
    const c = McpClient.stdio(from, { async write(b) {
      const l = Buffer.from(b).toString().slice(0, -1), isRequest = /^\{"jsonrpc":"2.0",("id":\d+,)?"method":/.test(l);
      (l.includes('"method":') && !l.includes('"error":') ? own : replies).push(l);
      if (isRequest) { requests++; wake.resolve(); wake = Promise.withResolvers(); }
    }, async end() {} }, secrets);
    const r = await said(c, call);
    // A call that failed asks no more.
    await Promise.race([over.promise, Bun.sleep(given === parts.length && requests >= lines ? 5000 : 30)]);
    for (let n = 0; n < 6; n++) await new Promise(f => { setImmediate(f); });
    return `${r}\n${own.join("\n")}\n--\n${replies.join("\n")}`;
  });
}
{
  let canned!: { status: number; type: string | null; body: Buffer };
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(x) {
    await x.arrayBuffer();
    return new Response(canned.body.length === 0 ? null : canned.body,
      { status: canned.status, headers: canned.type === null ? {} : { "content-type": canned.type } });
  } }), done = await proxied();
  for (let i = 0; i < 1200 * k; i++) {
    const secrets = some(SECRETS, 0, 3), sse = g.below(2) === 0, a = answered("tool", 1).replace("18446744073709551617", "7"), end = g.of(["\n", "\r\n"]);
    const data = (j: string): string => { const at = g.below(4) ? j.length
      : g.below(j.length); return [j.slice(0, at), j.slice(at)].filter(p => p !== "").map(p =>
      `data:${g.of([" ", ""])}${p}${g.of(["", "", " ", "\t"])}${end}`).join(""); };
    let body = !sse ? g.of(["", "", " ", "\ufeff"]) + a + g.of(["", "\n", " trailing"])
      : some<() => string>([() => ": note" + end, () => "event: message" + end, () => data('{"jsonrpc":"2.0","method":"n"}') + end,
        () => data(`{"id":1,"method":"x"}`) + end, () => data("oops tok-5f3a9c" + "y".repeat(90)) + end, () => end], 0, 2).map(f => f()).join("") + data(a)
        + g.of([end, end, ""]);
    if (g.below(15) === 0) body = g.of(["", "<html>tok-5f3a9c</html>", "x".repeat(70) + "tok-5f3a9c\n\u0001", "[]", "null", "{"]);
    canned = { status: g.below(10) ? 200 : g.of([200, 201, 299, 400, 404, 500, 503]), type: sse
      ? g.of(["text/event-stream", "text/event-stream; charset=utf-8"]) : g.of(["application/json", "text/plain", null, "Text/Event-Stream"]),
      body: utf8(body) };
    await ask({ kind: "http", secrets, ...canned, body: base64(canned.body) }, async () =>
      (await said(McpClient.http(http(), `http://127.0.0.1:${server.port}/mcp`, "tok", secrets), "tool")).replaceAll(`:${server.port}/`, ":PORT/"));
  }
  await done();
  await server.stop(true);
}
for (let i = 0; i < 800 * k; i++) {
  const all = Array.from({ length: g.below(2) }, () => ({ name: g.of(["a", "b"]),
    tools: parseExact(list(4, () => fields({ name: () => g.of(['"t"', '"u"', "7", "1.0", "null", "true"]), x: () => value(1) }, 6))) as Exact[],
    error: g.below(4) ? null : text() }));
  const server = g.of(["a", "a", "b", null]), tool = g.below(3) ? g.of(["t", "u", "7", "", "null", "1.0"]) : null;
  if (tool !== null && server === null) continue;
  await ask({ kind: "servers", servers: all, server, tool }, () => {
    const m = McpServers.of(new Map(all.map((s): [string, Server] => [s.name, { ...s, kind: "stdio", client: null, timeout: 1, process: null }])),
      new EventBus("s-compare"), () => mainAt(1));
    try { return tool === null ? write(m.list(server)) : m.check(server!, tool).name; }
    catch (e) { if (e instanceof RangeError) return "failed: " + e.message; throw e; }
  });
}

// ---- Language servers: frames and messages ----

function frame(body: string): Buffer {
  const b = utf8(body), n = g.below(25) ? b.length : g.of([b.length - 1, b.length + 1, -1, 0, 16777217, 99999999999]), end = g.of(["\r\n", "\r\n", "\n"]);
  const length = g.below(30)
    ? `${g.of(["Content-Length", "content-length", " CONTENT-LENGTH "])}:${g.of([" ", "", "\t "])}${g.of(["", "", "+"])}${n}${g.of(["", " "])}`
    : g.of(["Content-Length", ": 3", "Content-Length: x", "Content-Length: é", "Content-Length: 9223372036854775808", "Content-Length: 1.0", "z".repeat(1030)]);
  const more = g.below(4) ? "" : g.of(["Content-Type: application/vscode-jsonrpc; charset=utf-8", "X", "Content-Length: 2"]) + end;
  return Buffer.concat([Buffer.from((g.below(2) ? more : "") + length + end + more + end, "latin1"), b]);
}
const cutOff = (b: Buffer): Buffer => g.below(10) ? b : b.subarray(0, g.below(b.length + 1));
for (let i = 0; i < 2500 * k; i++) {
  const b = cutOff(Buffer.concat(Array.from({ length: g.below(4) }, () => frame(text()))));
  await ask({ kind: "frames", bytes: base64(b) }, async () => {
    const from = new Input(pieces(b));
    let all = "";
    try { for (let m = await readMessage(from); m !== null; m = await readMessage(from)) all += `=${base64(m)}|`; }
    catch (e) { all += (e as Error).message; }
    return all;
  });
}
const METHODS = ["workspace/configuration", "workspace/workspaceFolders", "client/registerCapability", "window/workDoneProgress/create",
  "window/showMessageRequest", "window/showDocument", "client/unregisterCapability", "workspace/applyEdit", "workspace/foldingRange/refresh", "é"];
for (let i = 0; i < 2500 * k; i++) {
  const messages = some<() => string>([
    () => `{"jsonrpc":"2.0","id":${value(1)},"method":${str(g.of(METHODS))}${g.below(4) ? `,"params":${fields({ items: () => g.of([list(3, () => value(1)), object(1)]) }, 6)}` : ""}}`,
    () => `{"jsonrpc":"2.0","method":${g.below(8) ? str("n/" + g.below(3)) : value(1)}${g.below(5) ? `,"params":${value(3)}` : ""}}`,
      () => g.of(["{", "", "[]", "7", '{"id":1}', "null"]),
  ], 0, 5).map(f => f());
  messages.splice(g.below(messages.length + 1), 0, ...g.below(8) ? [answered("tool", 1)] : []);
  const b = cutOff(Buffer.concat(messages.map(frame)));
  await ask({ kind: "connection", bytes: base64(b) }, async () => {
    const asked = Promise.withResolvers<void>(), over = Promise.withResolvers<void>(), next = pieces(b), sent: Buffer[] = [];
    let heard = "";
    const from = new ReadableStream<Uint8Array>({ async pull(c) { await asked.promise; const p = await next(); if (p) c.enqueue(p); else c.close(); } },
      { highWaterMark: 0 });
    const c = new LspConnection(from, { async write(p) { sent.push(Buffer.from(p)); asked.resolve(); }, async end() {} },
      { notification: (m, p) => { heard += `\n~${m} ${p === undefined ? "nothing" : write(p)}`; },
        closed: why => { heard += "\nclosed: " + why; over.resolve(); } }, [{ uri: "file:///w", name: "w" }]);
    let r: string;
    try { const n = await c.request("x", parseExact('{"é":1.0}'), 5000); r = n === undefined ? "nothing" : write(n); }
    catch (e) { if (!(e instanceof LspException)) throw e; r = "failed: " + e.message; }
    await over.promise;
    for (let n = 0; n < 6; n++) await new Promise(f => { setImmediate(f); });
    return `${r}${heard}\n${Buffer.concat(sent).toString()}`;
  });
}

// ---- Files, texts and positions ----

/** Whether a URI's escaped bytes are UTF-8. */
function isUtf8(u: string): boolean {
  try { for (const e of u.match(/(?:%[0-9a-f]{2})+/gi) ?? []) decodeURIComponent(e); return true; }
  catch { return false; }
}
const PARTS = ["a", "b.java", "é", "日本", "😀", " ", "%", "%25", "%2F", "#", "?", "[x]", "a;b", "a:b", "@&=+$,!~*'()-_.", "..", ".", "", "\\", "\"", "<>",
  "^`{|}", "\x7f", "\u00a0", "e\u0301", "C", "\n"];
for (let i = 0; i < 4000 * k; i++) {
  const p = P.of("/no-such/" + some(PARTS, 0, 5).join(g.of(["/", ""])));
  await ask({ kind: "uri", text: p }, () => uri(p));
  const u = g.of(["file:///", "file:///", "file:///", "file:/", "file://", "file:", "FILE:///", "file://localhost/", "http://h/", "untitled:", "", "/"])
    + some([...PARTS, "%C3%A9", "%c3%a9", "%00", "%zz", "%", "%F0%9F%98%80", "a//b", "a/./b", "a/../b", "/", "/", "%2e%2e", "%5B"], 0, 6).join(g.of(["/", ""]))
      + (g.below(10) ? "" : g.of(["#f", "?q", "/"]));
  // A name that isn't text is refused here, and a byte that isn't ASCII in the short form is replaced there.
  // One that ends with two slashes, or an escaped one, keeps one there, and names the same file.
  // One whose bytes aren't UTF-8 is refused here (product/differences.md).
  if (!/(%2F|\/)(%2F|\/)$|%2F$/i.test(u) && isUtf8(u)) await ask({ kind: "path", text: u }, () => String(path(u)));
}
{
  const own = { languageServers: { ada: { command: "x", files: ["src/**/*.ada", "*.{adb,ads}", "[a-c]?.x"] },
    all: { command: "y", files: ["docs/**", "**/deep/*.md", "Make*"] } } };
  writeFileSync(join(out, "settings.json"), write(own));
  const l = new LanguageServers({ settings: settingsOf(from(own.languageServers) as Obj, "test"), runner: null as never, workspace: "/w", home: "/h",
    trusted: true, bus: new EventBus("s-compare"), origin: () => mainAt(1), readable: () => true });
  for (let i = 0; i < 2500 * k; i++) {
    const rel = some(["a", "src", "docs", "deep", "x.ada", "y.adb", "a1.x", "d1.x", "Makefile", "A.java", "b.tsx", "c.py", "go.mod", "n.md", "é.go", ".ts",
      "x.PY"], 1, 4).join("/");
    await ask({ kind: "server", text: rel }, () => l.serverFor(rel)?.name ?? "none");
    const f = g.of(["a", "x.", "X.b.", "."]) + g.of(["java", "TS", "tsx", "KTS", "hpp", "rb", "constructor", "", "py i", "İ"]);
    await ask({ kind: "language", text: f }, () => languageIdFor(f, "other"));
    const ms = g.of([g.below(200), g.below(100_000), 50 * g.below(100)]);
    await ask({ kind: "seconds", ms }, () => seconds(ms) + count(ms, "x"));
    const file = g.of(["/w/pom.xml", "/w/a/pom.xml", "/w/A.java", "/elsewhere/pom.xml", "/w"]);
    const message = (): string => str(g.of(["", " ", "\n"]) + some([() => text(2), () => "words ".repeat(g.below(70)), () => "z".repeat(298 + g.below(5)),
      () => `Plugin ${g.of(["a:b:1", "a:b", "a:b:1:c:d:e", "$x:b:1"])} or one of its dependencies could not be resolved`,
      () => "Missing artifact " + g.of(["g:a:jar:1", "g", "g:é:1"]),
        () => `Non-resolvable ${g.of(["parent", "import", "x"])} POM for${"\u2003".repeat(g.below(3))} it could not be resolved: ${g.of(["a:b:1", "a"])}`,
        () => g.of(["\n", "\r", "\u2028", " \n "])], 0, 5).map(x => x()).join(g.of(["", " ", "Missing"])));
    const json = fields({ range: () => fields({ start: () => fields({ line: () => g.of(NUMBERS), character: () => g.of([...NUMBERS, '"3"']) }),
      end: () => object(1) }), severity: () => g.of(["1", "1", "1", "2", "3", "4", "5", "1.0", '"2"', "null"]),
      message, source: () => str(text(2)), code: () => g.of(["7", '"E1"', "null", "1.5", "{}", '" "', "true"]) });
    await ask({ kind: "diagnostic", json, file }, () => { const d = parseExact(json),
      x = diagnostic(d); return `${shortly(d)}\n${l.line(file, x)}\n${missesFromMaven(file, x)}`; });
  }
  await l.close();
}
for (let i = 0; i < 4000 * k; i++) {
  const t = some(["a", "foo", " ", "$x_1", "é", "😀", "日", "\n", "\n", "\r", "\r\n", ".", "\u0301", "٣", "ǅ"], 0, 12).join(""), line = g.below(6),
    column = g.below(9);
  await ask({ kind: "position", text: t, line, column }, () => { const s = atOnce(lineStarts(t)), p = position(t, s, line, column, "f"); return write(p)
    + wordAt(t, s, p); });
  const err = some(["java.io.IOException: x", "Caused by: a.b.C$DError: é", "\tat a.B(C.java:1)", "Traceback", "TypeError", "  ValueError: bad  ",
    "an Error here", "Errors", "xException\u2028y", "Error\x85", "é.Exception", "z".repeat(g.below(400))], 0, 9).join(g.of(["\n", "\n", "\r\n"]));
  await ask({ kind: "cause", text: err }, () => cause(err));
}

// ---- Workspace edits ----

const shownPlan = (p: Plan): string => `edits ${p.edits}` + p.changes.map(c =>
  `\n${c.path}|${c.before}|${c.after}|${c.edits}|${c.movedFrom}|${isCreated(c)}`).join("");
{
  const ws = join(out, "ws"), files: Record<string, string> = {
    "a.txt": "one two\nthree two\n", "b.txt": "", "crlf.txt": "a\r\nbc\r\n\r\nd", "cr.txt": "a\rb\r\r", "é ü.txt": "😀x\né日\n", "dir/c.txt": "deep\n",
      "dir/big.txt": "line of text\n".repeat(80), "nul.txt": "a\0b\n", "bom.txt": "\ufeffx\n", "u85.txt": "a\u0085b\u2028c\n",
  };
  rmSync(ws, { recursive: true, force: true });
  mkdirSync(join(ws, "dir"), { recursive: true });
  for (const [f, t] of Object.entries(files)) writeFileSync(join(ws, f), t);
  writeFileSync(join(ws, "latin.txt"), Buffer.from([0x61, 0xe9, 10]));
  symlinkSync("a.txt", join(ws, "link.txt"));
  symlinkSync("dir", join(ws, "linked"));
  symlinkSync("nowhere", join(ws, "dangling"));
  const root = uri(ws).slice(0, -1), NAMED = [...Object.keys(files), ...Object.keys(files), "latin.txt", "link.txt", "linked/c.txt", "linked/new.txt",
    "dangling", "dir", "none.txt", "new/x/y.txt", "../out.txt", "", "dir/../a.txt", "a.txt/x"];
  const u = (f = g.of(NAMED)): string => str(g.below(25) ? root + "/" + f.split("/").map(n => encodeURIComponent(n)).join("/")
    : g.of(["untitled:x", "file:///etc/passwd", root, "", "file://h/x"]));
  const pos = (): string => fields({ line: () => String(g.below(5) - (g.below(20) ? 0 : 1)), character: () => String(g.of([g.below(9), g.below(4), 99])) }, 40);
  const change = (sorted = g.below(3) > 0) => (_?: unknown, i = 0): string => {
    const line = sorted ? i : g.below(4), c = g.below(4);
    return fields({ range: () => sorted ? `{"start":{"line":${line},"character":${c}},"end":{"line":${line},"character":${c + g.below(3)}}}`
      : `{"start":${pos()},"end":${pos()}}`, newText: () => str(g.of(["", "X", "é", "new\n", "\ud83d", text(2)])) }, 60);
  };
  const edits = (): string => `[${Array.from({ length: g.below(5) }, change()).join()}]`;
  const document = (): string => {
    const kind = g.below(6);
    if (kind === 0) return `{"kind":"create","uri":${u()}${options()}}`;
    if (kind === 1) return `{"kind":"rename","oldUri":${u()},"newUri":${u()}${options()}}`;
    if (kind === 2 && g.below(4) === 0) return g.of([`{"kind":"delete","uri":${u()}}`, `{"kind":${value(1)},"uri":${u()}}`]);
    return fields({ textDocument: () => fields({ uri: u, version: () => g.of(["null", "null", "null", "0", "0", "1", "2", "-1", "1.0", '"1"', "3000000000"]) },
      40), edits }, 60);
  };
  const options = (): string => g.below(3) ? ""
    : `,"options":${fields({ overwrite: () => g.of(["true", "false", '"true"', "1"]), ignoreIfExists: () => g.of(["true", "false"]) }, 4)}`;
  /** An edit that mostly works: of files that are there by then, renamed once or more, with edits of different lines in any order. */
  const working = (): string => {
    const names = Object.keys(files), at = (f: string): string => str(root + "/" + f.split("/").map(encodeURIComponent).join("/")),
      pick = (): number => g.below(names.length);
    return `{"documentChanges":[${Array.from({ length: 1 + g.below(5) }, (_, n): string => {
      const kind = g.below(5), i = pick(), f = names[i]!, to = `${g.of(["", "dir/", "new/"])}n${n}.txt`;
      if (kind === 0) { names.push(to); return `{"kind":"create","uri":${at(to)}}`; }
      if (kind < 3) { names[i] = to; return `{"kind":"rename","oldUri":${at(f)},"newUri":${at(to)}}`; }
      const lines = [0, 1, 2, 3, 5, 8].slice(0, 1 + g.below(6)).sort(() => g.below(3) - 1);
      const change = (line: number): string => { const c = g.below(4), pos = (character: number): string => `{"line":${line},"character":${character}}`;
        return `{"range":{"start":${pos(c)},"end":${pos(c + g.below(3))}},"newText":${str(text(2))}}`; };
      return `{"textDocument":{"uri":${at(f)},"version":null},"edits":[${lines.slice(0, f.startsWith("n") || f === "b.txt" ? 1 : 6).map(change).join()}]}`;
    }).join()}]}`;
  };
  for (let i = 0; i < 9000 * k; i++) {
    // A column that large wraps there, once the line's start is added.
    const edit = i % 3 === 0 ? working() : (g.below(4) ? `{"documentChanges":${g.below(40) ? list(4, document) : value(1)}}` : g.below(20)
      ? `{"changes":${g.below(30) ? `{${Array.from({ length: g.below(4) }, () => `${u()}:${edits()}`).join()}}` : value(1)}}`
        : value(2)).replaceAll("2147483647", "99");
    const sent = Object.entries(files).filter(() => g.below(6) === 0).map(([file, t]) => ({ file, version: 1 + g.below(2), text: g.below(8) ? t : t + "x" })),
      old = some(Object.keys(files), 0, 3).join();
    const limits = g.of([[50, 5000, 4 << 20], [50, 5000, 4 << 20], [2, 6, 900], [1, 3, 20]]) as [number, number, number];
    await ask({ kind: "plan", ws, edit, sent, old, limits }, async () => shownPlan(await plan(parseExact(edit), {
      workspace: ws, sent: f => sent.find(s => join(ws, s.file) === f) ?? null, mayBeOld: f => old.includes(P.fileName(f)!),
        limits: { maxFiles: limits[0], maxEdits: limits[1], maxBytes: limits[2], request: 30_000 }, deadline: Infinity,
    })));
  }
}

// ---- Whole sessions ----

const shownEdit = (e: Edit): string =>
  `${e.op}|${e.server}|${e.title}|${e.commandName}|${e.commandTitle}|[${e.unchanged.join(", ")}]|${e.note}|${shownPlan(e.plan)}`;
type Step = { do: string; file?: string; text?: string; line?: number | null; column?: number | null; endLine?: number | null; endColumn?: number | null; symbol?: string | null; to?: string; uses?: string[]; complete?: boolean; apply?: boolean };
/** Writes a plan, as the host does, and tells the server. */
async function apply(l: LanguageServers, e: Edit, p: Plan): Promise<void> {
  for (const c of p.changes) {
    if (c.after === null) { rmSync(c.path); continue; }
    mkdirSync(P.parent(c.path)!, { recursive: true });
    writeFileSync(c.path, utf8(c.after));
  }
  await l.code.applied(e, p);
}
const FAKE = ["a.fake", "src/b.fake", "src/é c.fake"], TEXTS = ["def foo\nfoo()\n", "import b\nimport a\n\ndef foo\nERROR foo\n", "x = foo + food\nWARN\n",
  "BREAKS z.fake\ndef foo\ndef bar\n", "ERROR\r\nERROR two\nWARN\n", "é foo 😀 foo\n"];
const optional = (n: number): number | null => g.below(3) ? null : 1 + g.below(n);
async function run(q: { base: string; settings: string; steps: Step[] }): Promise<string> {
  const ws = join(q.base, "ws"), home = join(q.base, "home"), bus = new EventBus("s-compare"), who = mainAt(1);
  let all = "";
  bus.subscribe(e => {
    if (!["code.refused", "lsp.diagnostics", "lsp.stopped"].includes(e.type)) return;
    const { waitedMs: _, durationMs: __, ...body } = e.body;
    all += `\n! ${e.type} ${write(body)}`;
  });
  const sandbox = await ChildSandbox.detect(sessionPolicy(ws, join(q.base, "tmp"), home));
  if (!sandbox.available) throw new Error(sandbox.reason!);
  const l = new LanguageServers({ settings: allSettings(q.settings, "test").languageServers, runner: new ProcessRunner(bus, () => who, 4000, sandbox),
    workspace: ws, home, trusted: true, bus, origin: () => who, readable: p => !p.includes("secret") });
  const tried = async (step: () => Promise<string>): Promise<string> => { try { return await step(); } catch (e) { if (e instanceof Failed
    || e instanceof Refused) return `${e.constructor.name}: ${e.message}`; throw e; } };
  try {
    for (const s of q.steps) {
      const f = join(ws, s.file ?? "");
      const r = await tried(async () => {
        switch (s.do) {
          case "write":
            l.beginStep("main");
            mkdirSync(P.parent(f)!, { recursive: true });
            writeFileSync(f, s.text!);
            bus.publish(who, "file.changed", { path: s.file!, diff: "" });
            return l.afterStep(who, 1);
          case "rename": {
            const e = await l.code.rename(f, s, s.to!,
            () => ({ project: s.uses!.map(x => join(ws, x)), others: [], complete: s.complete! }));
            if (s.apply) {
              await apply(l, e, e.plan);
              await Bun.sleep(400); // what the server then says of the files is there before the next step
            }
            return shownEdit(e);
          }
          case "imports": return shownEdit(await l.code.organizeImports(f));
          case "actions": {
            const a = await l.code.actions(f, s.line!, s.column, s.endLine, s.endColumn);
            let said = write(a);
            for (const { id } of a["actions"] as { id: string }[]) {
              const done = await tried(async () => {
                const e = await l.code.action(id);
                if (e.commandName === null) return shownEdit(e);
                const c = await l.code.runCommand(e, async w => {
                  try {
                    const p = await l.code.plan(e, w);
                    said += "\nasked " + shownPlan(p);
                    // The others stay as they are, so that the actions after them aren't stale.
                    if (e.commandName === "fake.both") await apply(l, e, p);
                    return { applied: true };
                  }
                  catch (no) { if (no instanceof Refused) return refusedEdit(no.message); throw no; }
                });
                await Bun.sleep(e.commandName === "fake.both" ? 400 : 0);
                return `${shownEdit(e)}|${c.applyEdits}|${c.result}`;
              });
              said += "\n" + done;
            }
            return said;
          }
          default: return l.describe().map(words).join("\n").replace(/\d\d:\d\d:\d\d/g, "TIME");
        }
      });
      all += `\n# ${s.do}: ${r}`;
    }
  } finally { await l.close(); }
  return `${all}\n${readFileSync(join(ws, "got.log"), "utf8")}`;
}
for (let i = 0; i < 10 * k; i++) {
  const top = join(out, "session-" + i), template = join(top, "template"), base = join(top, "it"), here = import.meta.dir;
  const fresh = (): void => { rmSync(base, { recursive: true, force: true }); cpSync(template, base, { recursive: true }); };
  rmSync(top, { recursive: true, force: true });
  for (const d of ["ws/src", "home", "tmp"]) mkdirSync(join(template, d), { recursive: true });
  cpSync(join(here, "../../test/lsp/fake_lsp_server.py"), join(template, "ws/fake.py"));
  cpSync(join(here, "recording.py"), join(template, "ws/recording.py"));
  for (const f of FAKE) writeFileSync(join(template, "ws", f), g.of(TEXTS));
  writeFileSync(join(template, "ws/src/secret.fake"), "foo\n");
  const extra = g.of(["[]", "[]", '[{"kind": "delete", "uri": "{root}/a.fake"}]',
    '[{"kind": "rename", "oldUri": "{root}/src/b.fake", "newUri": "{root}/moved.fake"}]',
    '[{"textDocument": {"uri": "file:///etc/passwd", "version": null}, "edits": []}]']);
  writeFileSync(join(template, "ws/extra.json"), extra);
  const ws = join(base, "ws"), options = some(["--zero", "--signatures", "--unversioned", "--organize-command", "--rename-files", "--edit-on-open",
    "--empty-rename", "--no-edits"], 0, 2);
  if (g.below(4)) options.push("--two-edits");
  const settings = write({ languageServers: { fake: {
    command: "python3", args: ["-I", join(ws, "recording.py"), join(ws, "got.log"), join(ws, "fake.py"), "--extra", join(ws, "extra.json"), ...options],
      files: ["*.fake"], settle: "300ms", wait: "10s",
    maxDiagnostics: g.of([1, 20]), rootMarkers: g.of([[], ["none"]]), ...g.below(2) && { initializationOptions: { a: 1, b: [1.5, "é"], "2": null } },
      ...g.below(2) && { languageId: "fakery" },
  } } });
  const steps: Step[] = [{ do: "write", file: g.of(FAKE), text: g.of(TEXTS) }, ...Array.from({ length: 7 }, (): Step => {
    const file = g.of(FAKE);
    switch (g.below(6)) {
      case 0: case 1: return { do: "write", file, text: g.of(TEXTS) };
      case 2: case 3: return { do: "rename", file, to: g.of(["bar", "a\nb", "é"]), uses: some([...FAKE, "src/secret.fake", "none.fake"], 0, 4),
        complete: g.below(3) > 0, apply: g.below(3) > 0, ...g.below(2) ? { symbol: g.of(["foo", "bar", "no"]) } : { line: 1 + g.below(4), column: 1 + g.below(6) } };
      case 4: return { do: "imports", file };
      default: return { do: "actions", file, line: 1 + g.below(4), column: optional(6), endLine: optional(4), endColumn: optional(6) };
    }
    // An error there for sure, whose actions have commands with one edit and with two.
  }), { do: "write", file: FAKE[0]!, text: TEXTS[1]! }, { do: "actions", file: FAKE[0]!, line: 5 }, { do: "describe" }];
  const q = { kind: "session", base, settings, steps };
  fresh();
  await Bun.sleep(300); // file times are compared with the server's start
  await ask(q, () => run(q));
  fresh();
}

writeFileSync(join(out, "questions.json"), write(questions));
writeFileSync(join(out, "what"), questions.map(q => write(q) + "\n").join(""));
writeFileSync(join(out, "bun"), utf8(answers.map(a => write({ a }) + "\n").join("")));
const crashes = answers.filter(a => a.startsWith("crash: "));
if (crashes.length > 0) throw new Error(`${crashes.length} crashes, such as ${crashes[0]}`);
