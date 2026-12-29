// Asks src/events and src/web random questions and writes them with the answers, for JHarness's own classes to answer too (run.sh).
import { mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { BodyLog, SUFFIX, type HeaderList } from "../../src/events/bodylog.ts";
import { EventBus, toLine } from "../../src/events/bus.ts";
import { levelOf, LEVELS, shows, stampLine } from "../../src/events/eventlevel.ts";
import { DOUBLES, HOST_TYPES, type HostType } from "../../src/events/eventtypes.ts";
import { double, parse, parseExact, parseObject, plain, utf8, write, writing, type Fields } from "../../src/events/json.ts";
import { dropSecretPrefix, redact, redactStream, redactUrl } from "../../src/events/redact.ts";
import { createPrivateDirs, folderFor, pathFor, projectFolder, read, SessionLog } from "../../src/events/sessionlog.ts";
import * as SessionLogs from "../../src/events/sessionlogs.ts";
import { atOnce } from "../../src/events/slices.ts";
import type { Control } from "../../src/web/control.ts";
import { EventFeed } from "../../src/web/eventfeed.ts";
import { LogTail } from "../../src/web/logtail.ts";
import { QrCode, remainder } from "../../src/web/qrcode.ts";
import { hostName, query, SessionViewer } from "../../src/web/viewer.ts";
import { Gen } from "../../test/support/gen.ts";

const [out = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
mkdirSync(join(out, "tree/bun"), { recursive: true });
const tree = realpathSync(out) + "/tree/bun";

type Question = Record<string, unknown>;
type Kind = { count: number; ask: (n: number) => Question; answer: (q: any) => string | Promise<string> };
const list = <T>(min: number, max: number, f: () => T): T[] => Array.from({ length: min + g.below(max - min + 1) }, f);
const maybe = <T>(oneIn: number, a: () => T, b: () => T): T => g.below(oneIn) === 0 ? a() : b();

// --- Text and JSON

const ODD = ["\u0000", "\u0001", "\b", "\t", "\n", "\f", "\r", "\u001b", "\u001e", "\u001f", "\u007f", "\u0085", "\u00a0", "\u00ad", "\u00e9", "\u2028", "\u2029", "\u3000", "\ufeff", "\ufffd", "😀", "\ud83d", "\ude00",
  "\"", "\\", "/", "'", "$&", "$1", "<", "ª", "٣", "ﬁ", "€", "_", "\u0301"];
const char = (): string => maybe(3, () => g.of(ODD), () => String.fromCharCode(32 + g.below(95)));
const words = (max: number): string => list(0, max, char).join("");
const NUMBERS = ["0", "-0", "1", "-1", "7", "42", "1.0", "1.50", "0.1", "-0.0", "1e5", "1E5", "1e+21", "1e21", "1e-7", "123456789.125", "0.001", "0.00099", "9999999.0", "10000000.0", "9007199254740993", "-9223372036854775808",
  "9223372036854775808", "123456789012345678901234567890", "4.9e-324", "5e-324", "1e400", "-1e400", "1.7976931348623157e308", "2e-323", "2147483648", "0e5", "0.0e-3", "100", "3.0000000000000004"];
const number = (): string => maybe(3, () => String((g.below(2 ** 31) - 2 ** 30) * 10 ** (g.below(40) - 20)), () => g.of(NUMBERS));
const escaped = (s: string): string => [...s].map(c => maybe(8, () => [...Array(c.length).keys()].map(i => "\\u" + c.charCodeAt(i).toString(16).padStart(4, g.of(["0", "0"]))).join(""), () => JSON.stringify(c).slice(1, -1))).join("").replaceAll("/", maybe(3, () => "\\/", () => "/"));
const NAMES = ["a", "b", "type", "index", "text", "10", "2", "__proto__", "level", "agent", "", "ä", "constructor"];
const space = (): string => maybe(6, () => g.of([" ", "\n", "\t", "\r\n", "  ", "\r"]), () => "");
function json(depth: number): string {
  const s = space, kind = g.below(depth > 0 ? 9 : 6);
  if (kind < 2) return number();
  if (kind < 4) return `"${escaped(words(6))}"`;
  if (kind < 6) return g.of(["true", "false", "null", '""', "[]", "{}"]);
  if (kind === 6) return `[${list(0, 4, () => s() + json(depth - 1) + s()).join(",")}]`;
  return `{${list(0, 5, () => `${s()}"${maybe(5, () => escaped(words(3)), () => g.of(NAMES))}"${s()}:${s()}${json(depth - 1)}${s()}`).join(",")}}`;
}
const PIECES = ["{", "}", "[", "]", ",", ":", "\"", "\\", "\\u", "\\ud83d", "\\ude00", "\\ud83d\\ude00", "\\x", "\\'", "\\u00zz", "tru", "true", "truex", "false", "nul", "null", "null\u00e9", "NaN", "Nan", "Infinity", "INF", "-INF", "-Infinity", "-I", "-Inx",
  "+", "+1", "+Infinity", "+INF", "-", "-.5", ".5", "1.", "1.e5", "1e", "1e+", "1ex", "1.x", "01", "-01", "00", "0x1", "1", "a", "undefined", "//", "/", "#", "'", " ", "\n", "\r", "\r\n", "\t", "\u0000", "\u001e", "\u00a0", "\ufeff", "é", "😀", "x".repeat(300), "\"a\"", "\"a\":", "\u0301", "€"];
/** JSON with something wrong, or nearly JSON. */
function broken(): string {
  let t = g.below(4) === 0 ? list(0, 6, () => g.of(PIECES)).join("") : json(3);
  for (let i = g.below(3); i > 0; i--) {
    const at = g.below(t.length + 1);
    t = g.of([() => t.slice(0, at) + g.of(PIECES) + t.slice(at), () => t.slice(0, at), () => t.slice(0, at) + t.slice(at + 1 + g.below(3)), () => t + g.of(PIECES), () => t.slice(0, at) + char() + t.slice(at + 1)])();
  }
  return t;
}
/** JSON with a string longer than one chunk of src/events/slices.ts, with what may lie across the chunk's end; some of it broken. */
function long(): string {
  const s = "x".repeat(65_536 - 24 + g.below(24)) + list(4, 14, () => g.of(["\\\\", "\\\"", "\\n", "\\u00e9", "\\ud83d\\ude00", "\\ud83d", "😀", "é", "a", "\ud83d", "\ude00"])).join("");
  const t = g.of([() => `"${s}"`, () => `{"a":"${s}","b":[1.0,"${s}"]}`, () => `["${s}`, () => `["${s}\\`, () => `["${s}\\u00"]`, () => `["${s}\\x"]`, () => `["${s}\n"]`])();
  return g.below(3) === 0 ? t.slice(0, 65_530 + g.below(20)) : t;
}
const deep = (): string => { const n = 998 + g.below(5), o = g.below(2) === 0; return o ? '{"a":'.repeat(n) + "1" + "}".repeat(n) : "[".repeat(n) + "]".repeat(n); };

// --- Events

const TYPES = [...Object.keys(HOST_TYPES), "result", "agent.note", "custom.x", "plugin.x.a", "nope", ""];
const AGENTS = ["main", "sub-1", "plugin-x", "dictation", "plugin-", ""];
const VALUES: Record<string, string[]> = { outcome: ["timeout", "stopped", "ok", "deny", "answered"], by: ["auto", "host", "user"], reason: ["crashed", "limit", "start_failed", "idle", "exit"], stopReason: ["done", "interrupted"],
  background: [], on: [], process: [], notice: [], folder: [], level: [...LEVELS, "loud"] };
const value = (name: string): string => maybe(3, () => json(1), () => VALUES[name]?.length ? JSON.stringify(g.of(VALUES[name])) : g.of(["true", "false", "null", "1", "0", "0.0", '"true"', '" true "', '"no"', "[]", "{}", "1.5", "NaN".length ? "2" : ""]));
const body = (type: string, extra: string[] = []): string => {
  const names = [...(Object.hasOwn(HOST_TYPES, type) ? HOST_TYPES[type as HostType] : []).filter(() => g.below(12) > 0), ...list(0, 4, () => g.of([...Object.keys(VALUES), "id", "ts", "session", "turn", "source", "type", "costUsd", "confidence", ...NAMES.slice(0, 5)]))];
  return `{${[...extra, ...[...new Set(names)].map(n => `"${n}":${DOUBLES.has(n) ? g.of(["0.0", "1.0", "0.25", "12.5", "1.0E-4"]) : value(n)}`)].join(",")}}`;
};
/** Whether a plain value keeps the text's numbers and the order of its names; texts where it doesn't (product/differences.md) are asked in `json` and `stamp`. */
const keeps = (text: string, host: boolean): boolean => {
  try {
    const e = parseExact(text), whole = e instanceof Map && host ? new Map([...e].filter(([k]) => !DOUBLES.has(k))) : e;
    return write(whole) === write(plain(whole));
  } catch { return true; }
};
const fair = (host: boolean, make: () => string): string => { for (;;) { const t = make(); if (keeps(t, host)) return t; } };

// --- Bodies

const SECRETS = ["sk-ant-api03-Zq9w8e7r6t5y", "k/ey+with\"quote==", "abcd", "abcabcab", "abc", " pad-ded ", "ünï-kéy", "a$&b$1", "(x)!~*'", "aaaa", "line\nbreak", "😀key", "\ud83dlone", "tab\u001bkey", "    "];
const secretish = (secrets: string[]): string => {
  const s = secrets.length > 0 ? g.of(secrets) : "none";
  return g.of([() => s, () => s.slice(0, g.below(s.length + 1)), () => s.slice(g.below(s.length + 1)), () => JSON.stringify(s).slice(1, -1), () => encodeURIComponent(s.toWellFormed()).replaceAll("%20", "+"), () => words(4), () => s + s])();
};
const HEADERS = ["x-api-key", "Authorization", "PROXY-authorization", "Cookie", "set-cookie", "X-Token-Count", "content-type", "Content-Type", "x-echo", "anthropic-secret", "request-id", "sec-key"];
/** Those of one name together, as the other side's map has them. */
const headers = (secrets: string[]): [string, string][] => {
  const all = list(0, 4, (): [string, string] => [g.of(HEADERS), secretish(secrets)]), names = [...new Set(all.map(([n]) => n))];
  return names.flatMap(n => all.filter(([m]) => m === n));
};
/** Text cut into stream events, as Anthropic and OpenAI send it, with other places and lines between. */
function stream(secrets: string[]): string {
  const text = list(1, 4, () => secretish(secrets)).join("");
  let events = "";
  for (let at = 0; at < text.length;) {
    const part = JSON.stringify(text.slice(at, at += 1 + g.below(12))), i = g.of(["0", "0", "0", "1", "1.0", "\"0\"", "99999999999999999999"]), end = g.of(["\n\n", "\r\n\r\n", "\n"]);
    events += g.of([
      () => `event: d\ndata: {"type":"content_block_delta","index":${i},"delta":{"type":"text_delta","text":${part}}}${end}`,
      () => `data: {"id":"c","choices":[{"index":${i},"delta":{"content":${part}}}]}${end}`,
      () => `data:{"choices":[{"delta":{"tool_calls":[${g.of(["", '{"n":1.0},', '"x",[],'])}{"index":${i},"function":{"arguments":${part}}}]}}]}${end}`,
      () => `data: [${part},[${part}],{"10":${part},"2":1e5}]${end}`,
      () => `data: ${part.slice(1, -1)}${end}`, () => `: ping\n\n`, () => `data: [DONE]${end}`,
    ])();
  }
  // At times cut short, as Esc or a lost connection does; at times with a line longer than one chunk of src/events/slices.ts.
  if (g.below(3) === 0) events = events.slice(0, g.below(events.length + 1));
  if (g.below(100) === 0) events = `data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(secretish(secrets) + ("y".repeat(g.below(300)) + secretish(secrets)).repeat(900))}}}\n\n${events}`;
  return events + maybe(4, () => broken(), () => "");
}
const URLS = ["https://h.example/v1", "http://user:pa%20ss@h:8080/a", "https://sk-key@h/p", "http://127.0.0.1:1/v1/models", "https://h/?", "file:///x", "https://a:b@h/a:b@c"];
const PARAMS = ["key", "api_key", "access_token", "x_signature", "model", "q", "authx", "KEY", "sigh", "pass", "PassWord", "a"];

// --- The viewer

const control: Control = { state: () => "{}", send: () => "", stop: () => "", answer: () => "", mode: () => "" };
const viewers = [{}, { control }, { control, remote: { hosts: ["mac.ts.net", "b.ts.net"], path: "/x" } }].map(o => new SessionViewer(new EventFeed(), 0, o));
const cookies = viewers.map(v => v.controlToken === null ? "none" : `${v.pairing.cookieName}=${v.pairing.redeem(v.newPairingCode()).cookie}`);
const fill = (s: string | null, i: number): string | null => s && s.replaceAll("{port}", String(viewers[i]!.port)).replaceAll("{watch}", viewers[i]!.token).replaceAll("{control}", String(viewers[i]!.controlToken)).replaceAll("{cookie}", cookies[i]!);
const HOSTS = ["127.0.0.1:{port}", "127.0.0.1:{port}", "127.0.0.1:{port}", "localhost:{port}", "LOCALHOST:{port}", "127.0.0.1", "127.0.0.1:1", "evil.example:{port}", "mac.ts.net", "MAC.ts.net:443", "b.ts.net:443", "mac.ts.net:8443", "mac.ts.net.evil", "[::1]:{port}", "[::1]", "", null];
const ORIGINS = [null, null, "http://127.0.0.1:{port}", "http://127.0.0.1:{port}", "http://localhost:{port}", "https://127.0.0.1:{port}", "null", "", "http://evil.example", "https://mac.ts.net", "https://MAC.ts.net:443", "http://mac.ts.net", "https://b.ts.net:8443", "http://127.0.0.1:{port}/"];
const TOKENS = ["{watch}", "{control}", "{control}", "{control}", "", null, "null", "{watch}x", "{cookie}"];
const PATHS = ["/", "/", "/events", "/app.js", "/app%2Ejs", "/app.css", "/reopen.js", "/pair", "/control/state", "/control/state", "/control/send", "/control/send", "/control%2Fsend", "/control/dictation/chunk", "/control/dictation", "/control/", "/control/exec", "/control", "/nope", "/index.html", "/..", "/a%C3%A9", "/a%FF"];
const QUERIES = ["", "?t={watch}", "?t={watch}", "?t={control}", "?x=1&t={control}", "?t=", "?t", "?=&t={watch}", "?t=nope&t={watch}", "?T={watch}", "?tt={watch}", "?t={watch}#x", "?"];
const COOKIES = [null, null, null, "{cookie}", "a=1; {cookie}", "{cookie};b", "\u2003{cookie}\u2003", "{cookie}x", "x{cookie}", "jharness-1={control}", ""];
const TYPES_SENT = ["application/json", "application/json", "Application/JSON; charset=utf-8", "application/octet-stream", "text/plain", null, ""];

const base64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");
/** Lines of a log, some torn, blank or damaged. */
function damaged(): Buffer {
  const lines = list(0, 5, () => g.of([() => `{"n":${g.below(9)},"t":"${escaped(words(3))}"}`, () => fair(false, () => json(2).replace(/[\r\n]/g, " ")), () => fair(false, () => broken().replace(/[\r\n]/g, " ")), () => g.of(["", " ", "\u00a0", "\u2003", "\ufeff{}", "{} x"])])() + g.of(["\n", "\n", "\n", "\r\n", "\r"]));
  let b = utf8(lines.join("") + maybe(2, () => '{"id":"0193","ts":"20'.slice(0, g.below(22)), () => ""));
  if (g.below(12) === 0) b = Buffer.concat([b, Buffer.from([g.of([0xff, 0xc3, 0xed])]), utf8(g.of(["", "\n"]))]);
  if (g.below(40) === 0) b = Buffer.concat([b, Buffer.alloc(8180 + g.below(30), "x")]);
  return b;
}
const secrets = (): string[] => list(0, 3, () => g.of(SECRETS));
const mask = (s: string): string => s.replace(/"id":"[0-9a-f]{8}-/g, '"id":"X-').replace(/"time":"[^"]*"/g, '"time":"T"').replace(/"durationMs":\d+/g, '"durationMs":0');

const KINDS: Record<string, Kind> = {
  json: { count: 60_000, ask: n => ({ text: n % 2000 === 0 ? deep() : n % 200 === 1 ? long() : n % 3 === 0 ? json(4) : broken() }), answer: q => {
    // Both readers accept and refuse the same.
    let e: string, p = "";
    try {
      e = write(parseExact(q.text));
      if (atOnce(writing(parseExact(q.text))).join("") !== e) return "the writer with pauses writes something else";
    } catch (x) { e = "no: " + (x as Error).message; }
    try { parse(q.text); } catch (x) { p = "no: " + (x as Error).message; }
    if (p !== "" && p !== e || p === "" && e.startsWith("no: ")) return `the quick reader: ${p}, the exact one: ${e}`;
    return e;
  } },
  double: { count: 30_000, ask: () => {
    const b = new DataView(new ArrayBuffer(8));
    b.setUint32(0, g.below(2 ** 32));
    b.setUint32(4, g.below(2 ** 32));
    const v = g.of([() => b.getFloat64(0), () => g.below(2 ** 31) / 10 ** g.below(12), () => (1 + g.below(99)) * 10 ** (g.below(600) - 310), () => 2 ** (g.below(2098) - 1074), () => g.below(1000)])();
    return { text: Number.isFinite(v) ? String(v) : "0.5" };
  }, answer: q => `{"v":${double(Number(q.text))}}` },
  string: { count: 10_000, ask: () => ({ text: words(12) }), answer: q => utf8(write({ v: q.text })).toString("hex") },
  event: { count: 30_000, ask: () => {
    const by = g.of(["host", "host", "guest", "x", "changes", "Bad"]), type = by === "host" ? g.of(TYPES) : g.of([`plugin.${by}.a`, `plugin.${by}.`, `plugin.${by}..a`, "plugin.x.a.b", "agent.note", "custom.a-b_c.1", "agent.", "agent.é", "agent.a\n", "api.call", "custom.x"]);
    const typed = maybe(10, () => [], () => [`"type":${maybe(12, () => value("type"), () => JSON.stringify(type))}`]);
    return { by, type, agent: g.of(AGENTS), turn: g.below(5), at: 1_767_225_600_000 + g.of([0, 1, 500, 120, 999, 86_400_000]) + g.below(3) * 1000,
      raw: fair(by === "host", () => by === "host" ? body(type) : maybe(40, () => `{"type":"agent.big","t":"${g.of(["x", "é"]).repeat(32_740 + g.below(60))}"}`, () => maybe(15, broken, () => body(type, typed)))) };
  }, answer: q => {
    const bus = new EventBus("s-1", { millis: () => q.at }), o = { agent: q.agent, turn: q.turn };
    let line = "";
    for (let i = 0; i < 2; i++) line = toLine(q.by === "host" ? bus.publish(o, q.type, parseObject(q.raw)) : q.by === "guest" ? bus.publishGuest(o, q.raw) : bus.publishPlugin(o, q.by, q.raw));
    return line.slice(0, 23) + line.slice(29);
  } },
  level: { count: 30_000, ask: () => { const type = g.of(TYPES); return { agent: g.of(AGENTS), type, raw: fair(true, () => body(type)) }; }, answer: q => levelOf(q.agent, q.type, parse(q.raw) as Fields) },
  shows: { count: 200, ask: () => ({ choice: g.of([...LEVELS, "x", null]), level: g.of([...LEVELS, "x", null]) }), answer: q => String(shows(q.choice, q.level)) },
  stamp: { count: 15_000, ask: () => ({ text: maybe(6, broken, () => { const t = g.of(TYPES); return body(t, [`"agent":${maybe(6, () => value("a"), () => JSON.stringify(g.of(AGENTS)))}`, ...maybe(8, () => [], () => [`"type":${JSON.stringify(t)}`])]) + maybe(20, () => " x", () => ""); }) }),
    answer: q => stampLine(q.text) },
  folder: { count: 10_000, ask: () => ({ text: "/" + list(0, 12, () => maybe(3, () => g.of(["K", "İ", "Σ", ".x", "-", "..", "My Project (2)", "ß", "abcdefghijklmnopqrst"]), () => words(5).replaceAll("\0", ""))).join("/") }), answer: q => folderFor(q.text) },
  log: { count: 5000, ask: n => ({ n, bytes: base64(damaged()) }), answer: q => {
    const file = join(tree, `log-${q.n}.jsonl`), bytes = Buffer.from(q.bytes, "base64"), ws = join(tree, "ws"), home = join(tree, "home");
    writeFileSync(file, bytes);
    let b: string;
    // As values: numbers a plain value can't keep are asked in `json`.
    try { b = read(file).map(v => write(v) + " ").join(""); }
    catch (e) { b = e instanceof TypeError ? "not UTF-8" : "no: " + (e as Error).message; }
    mkdirSync(ws, { recursive: true });
    const at = pathFor(home, ws, "s-" + q.n);
    createPrivateDirs(home, dirname(at));
    writeFileSync(at, bytes);
    SessionLog.open(home, ws, "s-" + q.n).close();
    return `${b}| ${readFileSync(at).toString("hex")}`;
  } },
  find: { count: 400, ask: n => {
    const day = (): string => `2026-11-2${g.below(3)}T10000${g.below(3)}Z`, id = (): string => `s-${day()}-${g.of(["0000", "00ff", "ffff", "abcd", "ABCD", "00f"])}`;
    return { n, files: list(0, 9, () => ({ folder: g.of(["", "", "a-0123456", "other-abcdef0", "c8167f02dd776b79", "X-0123456"]), name: id() + g.of([".jsonl", ".jsonl", ".jsonl", ".jsonl", ".bodies.jsonl", ".txt"]), at: 1.8e12 + g.below(3) * 1000 })),
      args: ["last", ...list(3, 6, () => maybe(4, () => g.of(["s", "s-2026", "nope", "a_b", "", "x".repeat(65), "é", "no/such.jsonl", "S-2026"]), () => id().slice(0, 14 + g.below(12))))] };
  }, answer: q => {
    const home = join(tree, "find-" + q.n), ws = join(dirname(tree), "found");
    mkdirSync(ws, { recursive: true });
    for (const f of q.files) {
      const p = join(SessionLogs.root(home), f.folder || projectFolder(ws), f.name);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, "");
      utimesSync(p, f.at / 1000, f.at / 1000);
    }
    return SessionLogs.project(home, ws).map(e => `${e.id} ${e.started} `).join("") + "|" + SessionLogs.all(home).map(e => relative(home, e.file) + " ").join("") + q.args.map((a: string) => {
      try { return "|" + relative(home, SessionLogs.resolve(home, ws, a)); }
      catch (e) { if (e instanceof SessionLogs.LookupError) return "|" + e.message; throw e; }
    }).join("");
  } },
  redact: { count: 20_000, ask: () => { const s = secrets(); return { secrets: s, text: list(0, 5, () => maybe(3, () => words(5), () => secretish(s))).join("") }; }, answer: q => `${redact(q.text, q.secrets)} | ${dropSecretPrefix(q.text, q.secrets)}` },
  url: { count: 20_000, ask: () => { const s = secrets(); return { secrets: s, text: g.of(URLS) + maybe(8, () => "", () => "?" + list(0, 4, () => g.of(PARAMS) + maybe(6, () => "", () => "=" + encodeURIComponent(secretish(s).toWellFormed()))).join("&")) + maybe(8, () => "#key=x", () => "") }; },
    answer: q => redactUrl(q.text, q.secrets) },
  stream: { count: 20_000, ask: () => { const s = secrets(); return { secrets: s, text: stream(s) }; }, answer: q => atOnce(redactStream(q.text, q.secrets)) },
  bodies: { count: 1500, ask: n => { const s = secrets(), session = secrets(); return { n, max: maybe(12, () => 1, () => 1e8), secrets: s, session, requests: list(1, 4, () => ({
    headers: headers(s), body: g.of([() => null, () => json(3), () => broken(), () => JSON.stringify({ k: secretish([...s, ...session]) })])(), status: g.of([0, 200, 500]), answered: headers(session), stream: stream([...s, ...session, "none"]),
    end: g.of(["complete", "error", "cancelled"]), reason: g.of([() => null, () => secretish([...s, ...session])])() })) }; },
  answer: async q => {
    const file = join(tree, `bodies-${q.n}/.jharness/s${SUFFIX}`), log = new BodyLog(file, q.max);
    log.secrets(q.session);
    for (const r of q.requests) {
      const x = await log.request({ agent: "main", profile: "p", attempt: 1, method: "POST", url: "http://h/v1", headers: r.headers as HeaderList, body: r.body, secrets: q.secrets });
      x.received(r.status, r.answered);
      const all = utf8(r.stream);
      for (let at = 0; at < all.length; at += 100) x.bytes(all.subarray(at, at + 100));
      await x.ended(r.end, r.reason);
    }
    await log.close();
    return mask(readFileSync(file, "utf8"));
  } },
  qr: { count: 600, ask: () => ({ text: list(0, g.of([10, 60, 230]), () => maybe(8, () => g.of(["é", "€", "😀"]), () => String.fromCharCode(32 + g.below(95)))).join(""), quiet: g.below(5) }), answer: q => {
    const c = QrCode.of(q.text);
    let b = c.version + " ";
    for (let y = -1; y <= c.size; y++) for (let x = -1; x <= c.size; x++) b += c.dark(x, y) ? 1 : 0;
    return b + c.terminal(q.quiet, false) + c.terminal(q.quiet, true);
  } },
  solomon: { count: 2000, ask: () => ({ bytes: base64(Uint8Array.from(list(1, 60, () => g.below(256)))), degree: 1 + g.below(30) }), answer: q => Buffer.from(remainder(Buffer.from(q.bytes, "base64"), q.degree)).toString("hex") },
  refused: { count: 80_000, ask: () => ({ viewer: g.below(3), method: g.of(["GET", "GET", "GET", "POST", "POST", "PUT", "HEAD", "OPTIONS", "get"]), host: maybe(3, () => g.of(HOSTS), () => HOSTS[0]!), origin: g.of(ORIGINS), uri: g.of(PATHS) + g.of(QUERIES), token: g.of(TOKENS), type: g.of(TYPES_SENT), cookie: g.of(COOKIES) }),
    answer: q => {
      const i = q.viewer, host = fill(q.host, i);
      return `${viewers[i]!.refused({ method: q.method, host, origin: fill(q.origin, i), uri: fill(q.uri, i)!, token: fill(q.token, i), type: q.type, cookie: fill(q.cookie, i) })} ${hostName(host).replaceAll(String(viewers[i]!.port), "P")} ${query(q.uri.replace(/[{}]/g, ""), "t")}`;
    } },
  tail: { count: 400, ask: n => ({ n, parts: list(1, 5, () => maybe(12, () => null, () => base64(damaged()))) }), answer: async q => {
    const file = join(tree, "tail-" + q.n), feed = new EventFeed(), seen: string[] = [];
    writeFileSync(file, "");
    feed.attach(l => seen.push(l));
    const t = await LogTail.start(file, feed);
    for (const p of q.parts) {
      if (p === null) writeFileSync(file, ""); else writeFileSync(file, Buffer.from(p, "base64"), { flag: "a" });
      await t.readAvailable();
      seen.push("/");
    }
    t.close();
    return seen.join(" ");
  } },
};

const plant = process.env["JH_PLANT"] === "1", questions: string[] = [], what: string[] = [], answers: string[] = [], counts: string[] = [];
for (const [kind, { count, ask, answer }] of Object.entries(KINDS)) {
  let refusals = 0;
  for (let n = 0; n < count * k; n++) {
    // Through JSON, as the other side gets it.
    const line = JSON.stringify({ kind, ...ask(n) });
    let a: string;
    try { a = await answer(JSON.parse(line)); }
    catch (e) { a = "no: " + (e as Error).message; }
    if (a.startsWith("no: ")) refusals++;
    if (plant && n === count - 1) a += "!";
    questions.push(line);
    what.push(`${kind} ${line.slice(0, 1500)}`);
    answers.push(a.replace(/[^\x20-\x5b\x5d-\x7e]/g, c => "\\" + c.charCodeAt(0).toString(16).padStart(4, "0")));
  }
  counts.push(`${count * k} ${kind}${refusals ? ` (${refusals} refused)` : ""}`);
}
for (const v of viewers) await v.close();
for (const [name, l] of [["questions.jsonl", questions], ["what", what], ["bun", answers]] as const) writeFileSync(join(out, name), l.join("\n") + "\n");
console.log(counts.join(", "));
