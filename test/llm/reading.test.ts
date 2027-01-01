import { describe, expect, test } from "bun:test";
import type { ModelPrice } from "../../src/config/modelprice.ts";
import { EventBus, main, type Event } from "../../src/events/bus.ts";
import { parse } from "../../src/events/json.ts";
import { ConnError } from "../../src/net/conn.ts";
import { TimedOut } from "../../src/net/httpclient.ts";
import { backoff, javaName, retryableIo, retryableStatus, retryAfter, unreachable } from "../../src/llm/httpprovider.ts";
import { completed, MAX_CHARS } from "../../src/llm/modelevents.ts";
import { chat, ModelException, reply, user } from "../../src/llm/modelprovider.ts";
import { ReplayProvider } from "../../src/llm/replay.ts";
import { asCount } from "../../src/net/jsonfields.ts";
import * as Sse from "../../src/llm/sse.ts";
import { ThinkSplitter } from "../../src/llm/thinksplitter.ts";
import { fair, longestWait } from "../support/holds.ts";
import { Kit, OPENAI, REQ } from "./help.ts";

async function* parts<T>(...all: T[]): AsyncGenerator<T> { yield* all; }
const bytes = (...all: string[]): AsyncGenerator<Uint8Array> => parts(...all.map(s => Buffer.from(s)));
const price = (input: number, output: number, cacheRead: number, cacheWrite: number, more: Partial<ModelPrice> = {}): ModelPrice =>
  ({ input, output, cacheRead, cacheWrite, cacheWrite1h: 0, tiers: [], ...more });

describe("SseTest", () => {
  const lines = (...text: string[]): Promise<string[]> => Array.fromAsync(Sse.lines(parts(...text))).then(l => l.flat());
  test("linesEndAtLfCrOrCrlf", async () => {
    expect(await lines("a\nb\r\nc\r\rd")).toEqual(["a", "b", "c", "", "d"]);
    expect(await lines("last")).toEqual(["last"]);
    expect(await lines("")).toEqual([]);
    expect(await lines("\n\r\n")).toEqual(["", ""]);
  });
  test("aCrlfSplitAcrossReadsIsOneLineEnd", async () => {
    expect(await lines("x\r", "\nnext\n")).toEqual(["x", "next"]);
    expect(await lines("x\r", "", "\nnext", "\n")).toEqual(["x", "next"]);
    expect(await lines("x\r", "next")).toEqual(["x", "next"]);
  });
  test("eventsAreReadAcrossLineEnds", async () => {
    const got: string[] = [];
    expect(await Sse.read(bytes("event: a\r\ndata: 1\r\ndata: 2\r\n\r\n: comment\rdata:3\r\r"), (e, d) => got.push(e + "=" + d) > 0)).toBe(false);
    expect(got).toEqual(["a=1\n2", "null=3"]);
  });
  test("aLineOverTheLimitIsAnErrorNotAnAllocation", async () => {
    let read = 0;
    async function* endless(): AsyncGenerator<Uint8Array> { for (const b = Buffer.alloc(64 * 1024, "y"); read < 64 * Sse.MAX_LINE; read += b.length) yield b; }
    await expect(Sse.read(endless(), () => true)).rejects.toThrow(new ModelException("the server sent an event longer than 4 MiB"));
    await Sse.read(endless(), () => true).catch(() => {});
    expect(read).toBeLessThan(4 * Sse.MAX_LINE);
    const half = "data: " + "z".repeat(Sse.MAX_LINE / 2) + "\n";
    await expect(Sse.read(bytes(half, half, "\n"), () => true)).rejects.toThrow("longer than");
  });
});

describe("a server that sends a lot", () => {
  const read = (text: string, on: (data: string) => unknown = () => {}): Promise<boolean> => Sse.read(bytes(...text.match(/[^]{1,65536}/g)!), async (_, d) => { on(d); return true; });
  test("many small events leave the thread free", async () => {
    let n = 0;
    const { longest, took } = await longestWait(() => read('data: {"a":1}\n\n'.repeat(400_000), () => { n++; }));
    expect(n).toBe(400_000);
    expect(longest).toBeLessThan(fair(took));
  });
  test("one large event leaves it free too", async () => {
    const p = new Kit().provider(OPENAI, "http://127.0.0.1:1"), event = `data: {"choices":[${"{},".repeat(1_300_000)}{}]}\n\ndata: [DONE]\n\n`;
    const { longest, took } = await longestWait(() => p.parse(bytes(...event.match(/[^]{1,65536}/g)!), () => true, () => {}, REQ));
    expect(longest).toBeLessThan(fair(took));
  });
  test("nor does a list of a great many parts hold it", async () => {
    const p = new Kit().provider(OPENAI, "http://127.0.0.1:1"), n = 140_000, part = '{"type":"text","text":"a"}',
      event = `data: {"choices":[{"delta":{"content":[${(part + ",").repeat(n)}${part}]}}]}\n\ndata: [DONE]\n\n`;
    let deltas = 0, thoughts = 0, text = "";
    const { longest, took } = await longestWait(async () => { ({ text } = await p.parse(bytes(...event.match(/[^]{1,65536}/g)!), () => { deltas++; return true; }, () => { thoughts++; }, REQ)); });
    expect(text).toBe("a".repeat(n + 1));
    expect(deltas, "one for the list, not one for each part").toBe(1);
    expect(thoughts, "none for a list without thinking").toBe(0);
    expect(longest).toBeLessThan(fair(took));
  });
  test("a reply that ends inside a list of parts is read no further", async () => {
    const p = new Kit().provider(OPENAI, "http://127.0.0.1:1"), chunk = (s: string): string => `data: {"choices":[{"delta":{"content":[{"type":"text","text":"${s}"}]}}]}\n\n`;
    let asked = 0;
    async function* body(): AsyncGenerator<Uint8Array> { for (const s of ["one", "two", "three"]) { asked++; yield Buffer.from(chunk(s)); } }
    const r = await p.parse(body(), s => s !== "two", () => {}, REQ);
    expect([r.text, r.usageEstimated, asked]).toEqual(["onetwo", true, 2]);
  });
});

describe("ThinkSplitterTest", () => {
  function split(...chunks: string[]): [string, string] {
    let text = "", thinking = "";
    const s = new ThinkSplitter(t => { text += t; }, t => { thinking += t; });
    for (const c of chunks) s.feed(c);
    s.finish();
    return [text, thinking];
  }
  test("noTags", () => {
    expect(split("Hi", " there")).toEqual(["Hi there", ""]);
    expect(split("\n\n", "Hi")).toEqual(["Hi", ""]);
    expect(split("<b>", "bold</b>")).toEqual(["<b>bold</b>", ""]);
    // Only a leading block is thinking.
    expect(split("a <think>x</think>")).toEqual(["a <think>x</think>", ""]);
  });
  test("leadingThinkBlock", () => {
    expect(split("<think>plan it</think>\n\nAnswer.")).toEqual(["Answer.", "plan it"]);
    expect(split("\n<think>\nplan it\n</think>\n\nAnswer.")).toEqual(["Answer.", "\nplan it\n"]);
  });
  test("tagsSplitAcrossChunks", () => {
    for (const chunks of [["<", "thi", "nk>", "step 1", "</th", "ink", ">", "\n", "Done"], ["<think>step 1<", "/think>Done"], ["<think>step", " 1</think", ">\n\nDone"]])
      expect(split(...chunks)).toEqual(["Done", "step 1"]);
  });
  test("codeInsideThinkingIsNotText", () => {
    const [text, thinking] = split("<think>maybe\n```js\napi.writeFile('x','y')\n```\n</think>", "Let me check first.");
    expect(text).toBe("Let me check first.");
    expect(thinking).toContain("api.writeFile");
  });
  test("endsEarly", () => {
    expect(split("<think>never closed")).toEqual(["", "never closed"]);
    expect(split("<thi")).toEqual(["<thi", ""]);
    expect(split("\n\n")).toEqual(["", ""]);
  });
  test("a server that sends only white space costs no time", () => {
    const s = new ThinkSplitter(() => {}, () => {}), blank = " ".repeat(1000), start = performance.now();
    for (let i = 0; i < 20_000; i++) s.feed(blank);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("RetryRulesTest", () => {
  test("statuses", () => {
    expect([408, 409, 429, 500, 502, 503, 504, 529].filter(c => !retryableStatus(c))).toEqual([]);
    expect([400, 401, 403, 404, 413, 422].filter(retryableStatus)).toEqual([]);
  });
  test("connectionFailures", () => {
    for (const e of [new ConnError("Connection refused", "refused"), new ConnError("HTTP connect timed out"), new ConnError("Connection reset"), new ConnError("Tunnel failed, got: 502")])
      expect(retryableIo(e)).toBe(true);
    // The response timeout is the profile's patience, and the network rules refused the other two.
    for (const e of [new TimedOut("request timed out"), new ConnError("Tunnel failed, got: 403", "denied"), new ConnError("Tunnel failed, got: 407")])
      expect(retryableIo(e)).toBe(false);
  });
  test("theProxysUpstream502IsAnUnreachableServer", () => {
    expect(unreachable("jharness egress proxy: cannot reach 127.0.0.1:8080: Connection refused\n")).toBe("unreachable: Connection refused");
    expect(unreachable("")).toBe("unreachable: connection failed");
  });
  test("retryAfterHeaders", () => {
    const now = Date.parse("2026-11-23T10:00:00Z"), at = (ms: string | null, v: string | null): number | null => retryAfter(ms, v, now);
    expect(at(null, "7")).toBe(7000);
    expect(at(null, "1.5")).toBe(1500);
    expect(at("250", "7")).toBe(250);
    expect(at(null, "Mon, 23 Nov 2026 10:00:30 GMT")).toBe(30_000);
    expect(at(null, "Mon, 23 Nov 2026 09:00:00 GMT")).toBe(0);
    expect(at(null, null)).toBeNull();
    expect(at(null, "soon")).toBeNull();
  });
  test("a connection that isn't made in time is tried again, under its own name", () => {
    expect(javaName(new ConnError("HTTP connect timed out"))).toBe("HttpConnectTimeoutException");
    expect(javaName(new TimedOut("request timed out"))).toBe("HttpTimeoutException");
  });
  test("counts that are too large are the largest", () =>
    // eslint-disable-next-line no-loss-of-precision -- larger than any number
    expect([3e9, 1e400, -3e9, 3_000_000_000, 7.5, "12", null].map(asCount)).toEqual([2 ** 31 - 1, 2 ** 31 - 1, -(2 ** 31), 2 ** 31 - 1, 7, 12, 0]));
  test("backoffDoublesUpToTheMaximum", () => {
    const within = (n: number, low: number, high: number): void => { expect(n).toBeGreaterThanOrEqual(low); expect(n).toBeLessThanOrEqual(high); };
    for (let i = 0; i < 50; i++) {
      within(backoff(1, 60_000), 500, 1000);
      within(backoff(4, 60_000), 4000, 8000);
      within(backoff(9, 10_000), 5000, 10_000);
    }
  });
});

describe("ModelEventsTest", () => {
  test("textAndThinkingAreCapped", () => {
    const big = "x".repeat(MAX_CHARS + 10), b = completed("p", "m", reply({ text: big, thinking: big + "yy", stopReason: "stop", inputTokens: 1, outputTokens: 2 }));
    expect((b["text"] as string).length).toBe(MAX_CHARS);
    expect(b).toMatchObject({ textCut: 10, thinkingCut: 12, stopReason: "stop", outputTokens: 2 });
  });
  test("smallTextIsWhole", () =>
    expect(completed("p", "m", reply({ text: "hi", stopReason: "stop" }))).toEqual({ provider: "p", model: "m", stopReason: "stop", inputTokens: 0, outputTokens: 0, text: "hi" }));
  test("costIsAddedWithAPrice", () => {
    const r = reply({ text: "hi", stopReason: "stop", inputTokens: 10_000, outputTokens: 2000, cacheReadTokens: 6000, cacheWriteTokens: 1000 });
    expect(completed("p", "m", r)).not.toHaveProperty("costUsd");
    expect(completed("p", "m", r, price(3, 15, 0.3, 3.75))["costUsd"]).toBeCloseTo(0.04455, 9);
  });
  test("aTieredPriceNamesTheTier", () => {
    const tiered = price(0.1, 0.5, 0.01, 0.125, { tiers: [{ above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625, cacheWrite1h: 0 }] });
    const r = (inputTokens: number, cacheReadTokens: number, cacheWriteTokens: number) => reply({ text: "hi", stopReason: "stop", inputTokens, outputTokens: 10, cacheReadTokens, cacheWriteTokens });
    const under = completed("p", "m", r(100_000, 90_000, 0), tiered), over = completed("p", "m", r(100_001, 90_000, 5000), tiered);
    expect(under["priceTier"]).toBe(0);
    expect(under).not.toHaveProperty("priceTierAbove");
    expect(over).toMatchObject({ priceTier: 1, priceTierAbove: 100_000 });
    expect(over["costUsd"]).toBeCloseTo((5001 * 0.5 + 90_000 * 0.05 + 5000 * 0.625 + 10 * 2.5) / 1e6, 8);
    expect(completed("p", "m", r(500_000, 0, 0), price(1, 1, 1, 1))).not.toHaveProperty("priceTier");
  });
  test("aReplayedReplyWithBothTtlCountsIsPricedPerTtl", async () => {
    const bus = new EventBus("s-ttl"), seen: Event[] = [];
    bus.subscribe(e => seen.push(e));
    const line = parse('{"reply": "hi", "inputTokens": 10000, "outputTokens": 100, "cacheReadTokens": 6000, "cacheWriteTokens": 1000, "cacheWrite1hTokens": 400}');
    const r = await new ReplayProvider([line], bus, () => main(1), { price: price(4, 20, 0.2, 5, { cacheWrite1h: 8 }) }).stream(chat("s", [user("x")]), () => {});
    expect(r.cacheWrite1hTokens).toBe(400);
    const done = seen.find(e => e.type === "model.completed")!.body;
    expect(done).toMatchObject({ cacheWriteTokens: 1000, cacheWrite1hTokens: 400 });
    expect(done).not.toHaveProperty("cacheTtl");
    expect(done["costUsd"]).toBeCloseTo((3000 * 4 + 6000 * 0.2 + 600 * 5 + 400 * 8 + 100 * 20) / 1e6, 9);
  });
  test("theTtlIsOnTheEvent", () => {
    const b = completed("anthropic", "m", reply({ text: "hi", stopReason: "end_turn", inputTokens: 10, outputTokens: 1, cacheWriteTokens: 5 }), null, "1h");
    expect(b["cacheTtl"]).toBe("1h");
    expect(b).not.toHaveProperty("cacheWrite1hTokens");
    expect(completed("p", "m", reply({ text: "hi", stopReason: "stop" }))).not.toHaveProperty("cacheTtl");
  });
});
