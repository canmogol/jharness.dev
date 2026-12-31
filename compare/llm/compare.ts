// Asks this port and the original's own classes the same random questions about requests, event streams, thinking, retry headers
// and error bodies. compare/llm/run.sh runs both sides and compares them.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as settings } from "../../src/config/settings.ts";
import { EventBus, main } from "../../src/events/bus.ts";
import { double, Num, parse, utf8, write, type Fields } from "../../src/events/json.ts";
import { root } from "../../src/llm/contextprobe.ts";
import { retryableStatus, retryAfter, unreachable, type HttpProvider } from "../../src/llm/httpprovider.ts";
import { completed } from "../../src/llm/modelevents.ts";
import { ModelException, type ChatRequest } from "../../src/llm/modelprovider.ts";
import { create } from "../../src/llm/modelproviders.ts";
import { ThinkSplitter } from "../../src/llm/thinksplitter.ts";
import { Gen } from "../../test/support/gen.ts";
import * as S from "../../test/support/streams.ts";

const [out = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
mkdirSync(out, { recursive: true });
const questions: Fields[] = [], answers: string[] = [];
async function ask(q: Fields, answer: () => string | Promise<string>): Promise<void> {
  let a: string;
  try { a = await answer(); }
  catch (e) { a = e instanceof ModelException ? failed(e) : "crash: " + (e as Error).stack; }
  questions.push(q);
  answers.push(a);
}
const failed = (e: ModelException): string => `failed${e.retryable ? " (retryable)" : ""}: ${e.message}`;
const some = <T>(from: readonly T[], min: number, max: number): T[] => Array.from({ length: min + g.below(max - min + 1) }, () => g.of(from));

const WORDS = ["", " ", "\n", "\r\n", "a", "Hello", "é", "日本", "😀", "\ud83d", "\0", "\x1f", '"', "\\", "```js\n1\n```", "<think>", "</think>", "<thi", "nk>", "</th", "ink>", "<", "\u00a0", "\u2028", "\ufeff", "x".repeat(300)];
const text = (): string => some(WORDS, 0, 4).join("");
const settingsOf = (kind: string): Fields => ({ models: { p: {
  provider: kind, baseUrl: "http://h:1/v1", model: g.of(["m-1", "claude-x"]), apiKeyEnv: "K", maxTokens: g.of([100, 8192]),
  ...kind === "anthropic" && g.below(2) ? { promptCache: g.below(3) > 0, promptCacheTtl: g.of(["5m", "1h"]) } : {},
  ...g.below(2) ? { price: { input: g.of([4, 0.1, 3.3]), output: g.of([20, 0]), ...g.below(2) ? { tiers: [{ above: 100, input: 9, output: 30 }] } : {} } } : {},
} } });
const requestOf = (): ChatRequest => ({ system: g.of([null, "", "You write JS.", text()]), maxTokens: g.of([0, 7]), cache: g.below(3) > 0,
  messages: Array.from({ length: 1 + g.below(4) }, (_, i) => ({ role: i % 2 ? "assistant" as const : "user" as const, content: text() })) });
const providerOf = (s: Fields): HttpProvider => create(settings(write(s), "test").models.resolve("p"), new EventBus("s-compare"), () => main(1), () => "k");

/** Values a field may have besides the right one. */
const odd = (): unknown => g.of([null, true, false, 0, 7, -3, 12.75, 500000000.5, "12", " 7 ", "x", "", [], {}, [1], { a: 1 }, "1e3", "+5", "1.5", ".5", "\u00a07"]);
/** A JSON value with some of its parts taken out or changed. */
function bent(v: unknown, rate: number): unknown {
  if (g.below(rate) === 0) return odd();
  if (Array.isArray(v)) return v.map(x => bent(x, rate));
  if (typeof v !== "object" || v === null) return v;
  return Object.fromEntries(Object.entries(v).filter(() => g.below(rate) > 0).map(([n, x]) => [n, bent(x, rate)]));
}
const n = (): number => g.below(400);
const messageEvents = (): Fields[] => [
  { type: "message_start", message: { model: g.of(["m-1", "claude-older"]), usage: { input_tokens: n(), output_tokens: 1, cache_read_input_tokens: n(), cache_creation_input_tokens: n(),
    ...g.below(3) === 0 && { cache_creation: { ephemeral_5m_input_tokens: n(), ephemeral_1h_input_tokens: n() } } } } },
  ...some<() => Fields>([
    () => ({ type: "ping" }), () => ({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    () => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text() } }),
    () => ({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: text() } }),
    () => ({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "s" } }),
  ], 0, 6).map(f => f()),
  ...g.below(12) === 0 ? [{ type: "error", error: { type: g.of(["overloaded_error", "api_error", "invalid_request_error"]), message: text() } }] : [],
  ...g.below(6) ? [] : [{ type: "message_delta", delta: {}, usage: { output_tokens: n() } }],
  { type: "message_delta", delta: { stop_reason: g.of(["end_turn", "max_tokens", null]) }, usage: { output_tokens: n(), ...g.below(3) === 0 && { input_tokens: n(), cache_read_input_tokens: n() } } },
  ...g.below(8) ? [{ type: "message_stop" }] : [],
];
const chatEvents = (): Fields[] => [
  ...some<() => Fields>([
    () => ({ delta: { content: text() } }), () => ({ delta: { content: text() } }), () => ({ delta: { reasoning_content: text() } }), () => ({ delta: { reasoning: text(), content: text() } }),
  ], 0, 7).map(f => ({ id: "c", model: "m", choices: [{ index: 0, ...f(), finish_reason: null }] })),
  ...g.below(12) === 0 ? [{ error: g.of<unknown>([{ message: text() }, "plain", { code: 3 }, null]) }] : [],
  ...g.below(5) ? [{ id: "c", choices: [{ index: 0, delta: {}, finish_reason: g.of(["stop", "length"]) }] }] : [],
  ...g.below(2) ? [{ id: "c", choices: [], usage: { prompt_tokens: n(), completion_tokens: n(), prompt_tokens_details: { cached_tokens: n() } } }] : [],
];
/** A stream's text, with what a careless or hostile server may do to its lines. */
function wire(events: Fields[], named: boolean): string {
  const bend = g.below(3) === 0, end = g.of(["\n", "\n", "\r\n", "\r"]);
  let s = "";
  for (const e of events) {
    const j = write(bend ? bent(e, 12) : e), name = named && g.below(10) ? `event: ${String(e["type"])}${end}` : "";
    s += name + (g.below(15) === 0 ? `data: ${j.slice(0, 9)}${end}data: ${j.slice(9)}` : `data:${g.of([" ", " ", ""])}${j}`) + end + (g.below(20) ? end : "") + (g.below(10) ? "" : `: note${end}`);
  }
  if (!named && g.below(6)) s += `data: [DONE]${end}${end}`;
  if (g.below(12) === 0) s = s.slice(0, g.below(s.length + 1));
  if (g.below(12) === 0) { const at = g.below(s.length + 1); s = s.slice(0, at) + g.of(["\n", "\r", "x", "{", "data:", "\ufeff", "event: x\n"]) + s.slice(at); }
  return s;
}
/** The bytes in parts of any size, so that every state can meet a part's end. */
async function* cut(s: string): AsyncGenerator<Uint8Array> {
  const b = utf8(s), most = g.of([1, 7, 100, 10_000]);
  for (let at = 0; at < b.length;) { const to = at + 1 + g.below(most); yield b.subarray(at, to); at = to; }
}
async function stream(s: Fields, request: ChatRequest, wired: string): Promise<void> {
  await ask({ kind: "stream", settings: s, request, text: wired }, async () => {
    const p = providerOf(s) as HttpProvider & { answeredBy: string | null }, ttl = request.cache ? p.cacheTtl : null;
    let said = "";
    try {
      const r = await p.parse(cut(wired), t => { said += t && "+" + t; return true; }, t => { said += t && "~" + t; }, request);
      const b = completed(p.provider, p.model, r, p.price, ttl);
      // As the event's line has it.
      if (typeof b["costUsd"] === "number") b["costUsd"] = new Num(double(b["costUsd"]), false);
      return `${said}|${write(b)}|${p.answeredBy}|${r.cacheWrite1hTokens}`;
    } catch (e) { if (e instanceof ModelException) return `${said}|${failed(e)}`; throw e; }
  });
}

const ANTHROPIC = "anthropic", OPENAI = "openai-compatible";
for (const all of Object.values(S)) if (typeof all === "string") for (const kind of [ANTHROPIC, OPENAI]) await stream(settingsOf(kind), requestOf(), all);
for (let i = 0; i < 6000 * k; i++) {
  const kind = g.of([ANTHROPIC, OPENAI]);
  await stream(settingsOf(kind), requestOf(), wire(kind === ANTHROPIC ? messageEvents() : chatEvents(), kind === ANTHROPIC));
}
for (let i = 0; i < 2000 * k; i++) {
  const s = settingsOf(g.of([ANTHROPIC, OPENAI])), request = requestOf();
  await ask({ kind: "body", settings: s, request }, () => write(providerOf(s).body(request)));
}
for (let i = 0; i < 3000 * k; i++) {
  const chunks = some(WORDS, 0, 8);
  await ask({ kind: "think", chunks }, () => {
    let said = "";
    const t = new ThinkSplitter(x => { said += "+" + x; }, x => { said += "~" + x; });
    for (const c of chunks) t.feed(c);
    t.finish();
    return said;
  });
}
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun", "mon"], MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "nov", "Foo"], two = (x: number): string => String(x).padStart(2, "0");
const header = (): string | null => {
  const at = Date.UTC(2026, 10, 23) + (g.below(200_000) - 100_000) * 60_000;
  const date = g.below(3) ? new Date(at).toUTCString().replace("GMT", g.of(["GMT", "GMT", "+0230", "-0130", "+0000"])) : `${g.of(DAYS)}, ${g.of([two(g.below(29)), g.below(10)])} ${g.of(MONTHS)} ${g.of([2026, 2024, 1999])} ${two(g.below(24))}:${two(g.below(61))}${g.of(["", ":" + two(g.below(62))])} ${g.of(["GMT", "+0000", "-0130", "+1900", "UTC", "gmt"])}`;
  const s = g.of([null, date, date, date.replace(/^\w+, /, ""), String(g.below(1000)), `${g.below(100)}.${g.below(100)}`, "-5", "1.", ".5", "1e3", "soon", "", "NaN", "99999999999", "Infinity", "-Infinity", "1e999", "9".repeat(400)]);
  return s === null || g.below(4) ? s : g.of([" ", "\t", "\u00a0"]) + s + " ";
};
for (let i = 0; i < 4000 * k; i++) {
  // The original takes NaN milliseconds for none at all; here it is a header that says nothing.
  const ms = g.below(3) ? null : header()?.replace("NaN", "7") ?? null, value = header(), now = Date.UTC(2026, 10, 23, 10) + g.below(1000);
  await ask({ kind: "after", ms, value, now }, () => {
    const wait = retryAfter(ms, value, now);
    // The longest there is, which a double can't hold.
    return wait === 2 ** 63 ? "9223372036854775807" : String(wait);
  });
}
for (let code = 300; code < 600; code++) await ask({ kind: "status", code }, () => String(retryableStatus(code)));
for (let i = 0; i < 300 * k; i++) {
  const t = some(["cannot reach ", "h:1", ": ", " ", "refused", "\n", ":"], 0, 7).join("");
  await ask({ kind: "unreachable", text: t }, () => unreachable(t));
  const r = "http://h" + some(["/", "/v1", "v1", "/api", "//"], 0, 4).join("");
  await ask({ kind: "root", text: r }, () => root(r));
}
for (let i = 0; i < 1500 * k; i++) {
  const s = settingsOf(g.of([ANTHROPIC, OPENAI])), t = write(bent({ type: "error", error: { type: "api_error", message: text(), code: 5 } }, 5));
  await ask({ kind: "error", settings: s, text: t }, () => providerOf(s).errorMessage(parse(t), t));
}
writeFileSync(join(out, "questions.json"), JSON.stringify(questions));
writeFileSync(join(out, "what"), questions.map(q => JSON.stringify(q) + "\n").join(""));
writeFileSync(join(out, "bun"), utf8(answers.map(a => write({ a }) + "\n").join("")));
