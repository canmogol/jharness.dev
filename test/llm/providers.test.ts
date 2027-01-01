import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as Secrets from "../../src/config/secrets.ts";
import { BodyLog } from "../../src/events/bodylog.ts";
import { REDACTED } from "../../src/events/redact.ts";
import { toLine } from "../../src/events/bus.ts";
import { parse, type Fields } from "../../src/events/json.ts";
import { forgetReported, reported } from "../../src/llm/contextprobe.ts";
import type { HttpProvider } from "../../src/llm/httpprovider.ts";
import { assistant, chat, ModelException, user, type ModelProvider } from "../../src/llm/modelprovider.ts";
import { ChaosServer, json as answer, refusedUrl, sse as stream } from "../support/chaosserver.ts";
import { proxied } from "../support/proxied.ts";
import * as S from "../support/streams.ts";
import { hanging, json, sse, StubModel } from "../support/stubmodel.ts";
import { until } from "../support/until.ts";
import { ANTHROPIC, fails, Kit, OPENAI, REQ } from "./help.ts";

let stop: () => Promise<void>, stub: StubModel, kit: Kit;
beforeAll(async () => { stop = await proxied(); });
afterAll(() => stop());
beforeEach(() => { stub = new StubModel(); kit = new Kit(); forgetReported(); });
afterEach(() => stub[Symbol.dispose]());
const nothing = (): void => {};
const claude = (profile: Fields = {}, key: string | null = "key", o = {}): ModelProvider => kit.provider(ANTHROPIC, stub.baseUrl, profile, key, o);
const openAi = (profile: Fields = {}): HttpProvider => kit.provider(OPENAI, stub.baseUrl, profile);
const sent = (i = 0): any => parse(stub.requests[i]!.body);
const THREE = chat("You write JS.", [user("read a"), assistant("ok"), user("result")]);
const usage = (u: string): string => S.ANTHROPIC_OK.replace('"usage":{"input_tokens":25,"output_tokens":1}', `"usage":{${u}}`);

describe("ProvidersTest", () => {
  test("openAiStreamsDeltasAndReturnsTheReply", async () => {
    stub.enqueue(sse(S.OPENAI_OK));
    const seen: string[] = [], r = await openAi().stream(REQ, t => seen.push(t));
    expect(r).toMatchObject({ text: "```js\napi.readFile('a')\n```", stopReason: "stop", inputTokens: 12, outputTokens: 9 });
    expect(seen).toEqual(["```js\n", "api.readFile('a')\n```"]);
    expect(kit.deltas).toEqual(seen);
    expect(stub.requests[0]!.path).toBe("/v1/chat/completions");
    expect(stub.requests[0]!.headers.has("authorization")).toBe(false);
    expect(sent()).toMatchObject({ model: "m-1", stream: true, max_tokens: 100, messages: [{ role: "system" }, { role: "user", content: "read a" }] });
    expect(kit.types).toEqual(["model.request", "model.response", "model.delta", "model.delta", "model.completed"]);
  });
  test("openAiErrors", async () => {
    stub.enqueue(json(404, S.OPENAI_ERROR), sse(S.OPENAI_CUT));
    expect(await fails(openAi())).toMatch(/HTTP 404.*not found/);
    expect(kit.types.at(-1)).toBe("model.error");
    expect(await fails(openAi())).toContain("ended before");
  });
  test("openAiSendsABearerKeyWhenConfigured", async () => {
    stub.enqueue(sse(S.OPENAI_OK));
    await kit.provider(OPENAI, stub.baseUrl, { apiKeyEnv: "TEST_KEY" }, "sk-secret").stream(REQ, nothing);
    expect(stub.requests[0]!.headers.get("authorization")).toBe("Bearer sk-secret");
    expect(kit.says("sk-secret")).toBe(false);
  });
  test("anthropicStreamsDeltasAndReturnsTheReply", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK));
    expect(await claude({}, "sk-ant-test").stream(REQ, nothing)).toMatchObject({ text: "Hello, world", stopReason: "end_turn", inputTokens: 25, outputTokens: 4 });
    expect(kit.deltas).toEqual(["Hello", ", world"]);
    const { path, headers } = stub.requests[0]!;
    expect([path, headers.get("x-api-key"), headers.get("anthropic-version")]).toEqual(["/v1/messages", "sk-ant-test", "2023-06-01"]);
    expect(sent()).toMatchObject({ system: [{ text: "You write JS." }], messages: [{ role: "user" }] });
    expect(kit.says("sk-ant-test")).toBe(false);
  });
  test("anthropicNamesAnotherModelThatAnswered", async () => {
    const by = (model: string): string => S.ANTHROPIC_OK.replace('"model":"claude-test"', `"model":"${model}"`), p = claude();
    stub.enqueue(sse(by("claude-older")), sse(by("m-1-20261221")));
    await p.stream(REQ, nothing);
    await p.stream(REQ, nothing);
    const [older, dated] = kit.of("model.completed");
    expect(older!["answeredBy"]).toBe("claude-older");
    expect(dated).not.toHaveProperty("answeredBy");
  });
  test("anthropicMarksTheSystemPromptAndTheLastMessageForTheCache", async () => {
    stub.enqueue(sse(usage('"input_tokens":25,"cache_creation_input_tokens":300,"cache_read_input_tokens":4000,"output_tokens":1')));
    const r = await claude().stream(THREE, nothing), marked = (text: string): object => ({ type: "text", text, cache_control: { type: "ephemeral" } });
    expect(sent().system).toEqual([marked("You write JS.")]);
    expect(sent().messages.map((m: any) => m.content)).toEqual(["read a", "ok", [marked("result")]]);
    expect(r).toMatchObject({ inputTokens: 4325, cacheReadTokens: 4000, cacheWriteTokens: 300 });
    expect(kit.first("model.completed")).toMatchObject({ cacheReadTokens: 4000, cacheWriteTokens: 300 });
  });
  test("anthropicWithoutTheCacheSendsPlainStrings", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK), sse(S.ANTHROPIC_OK));
    await claude({ promptCache: false }).stream(REQ, nothing);
    expect(sent()).toMatchObject({ system: "You write JS.", messages: [{ content: "read a" }] });
    expect(kit.first("model.completed")).not.toHaveProperty("cacheReadTokens");
    // A one-off request isn't cached.
    await claude().stream(chat("S", [user("x")], 10, false), nothing);
    expect(sent(1)).toMatchObject({ system: "S", messages: [{ content: "x" }], max_tokens: 10 });
  });
  test("openAiReportsCachedPromptTokens", async () => {
    stub.enqueue(sse(S.OPENAI_OK.replace('"total_tokens":21}', '"total_tokens":21,"prompt_tokens_details":{"cached_tokens":8}}')));
    expect(await openAi().stream(REQ, nothing)).toMatchObject({ inputTokens: 12, cacheReadTokens: 8, cacheWriteTokens: 0 });
    expect(stub.requests[0]!.body).not.toContain("cache_control");
  });
  test("keyFromTheSecretsFileIsSentButNeverLogged", async () => {
    const home = mkdtempSync(join(tmpdir(), "jh-llm-")), f = Secrets.fileFor(home);
    try {
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, "TEST_KEY=sk-from-file-123\n");
      chmodSync(f, 0o600);
      stub.enqueue(sse(S.ANTHROPIC_OK));
      await claude({}, Secrets.load(home, () => null).get("TEST_KEY")).stream(REQ, nothing);
      expect(stub.requests[0]!.headers.get("x-api-key")).toBe("sk-from-file-123");
      expect(kit.events.map(toLine).join("\n")).not.toContain("sk-from-file-123");
    } finally { rmSync(home, { recursive: true }); }
  });
  test("anthropicErrors", async () => {
    const p = claude();
    stub.enqueue(json(401, S.ANTHROPIC_401));
    expect(await fails(p)).toMatch(/HTTP 401.*authentication_error/);
    // An overloaded stream before any text is sent again.
    stub.enqueue(sse(S.ANTHROPIC_STREAM_ERROR), sse(S.ANTHROPIC_OK));
    expect((await p.stream(REQ, nothing)).text).not.toBe("");
    expect(kit.waited).toHaveLength(1);
    stub.enqueue(sse(S.ANTHROPIC_CUT));
    expect(await fails(p)).toContain("message_stop");
  });
  test("a request that the provider's safety filter refuses is an error, once, and its cost is known", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK.replace('"stop_reason":"end_turn"', '"stop_reason":"refusal"')), sse(S.OPENAI_OK.replace('"finish_reason":"stop"', '"finish_reason":"content_filter"')));
    expect(await fails(claude())).toBe("the model declined to answer (stop reason: refusal)");
    expect(await fails(openAi())).toBe("the model declined to answer (stop reason: content_filter)");
    expect(stub.requests).toHaveLength(2);
    expect(kit.of("model.completed")).toMatchObject([{ stopReason: "refusal", inputTokens: 25, outputTokens: 4 }, { stopReason: "content_filter" }]);
    expect(kit.of("model.error").map(b => b["reason"])).toEqual(["declined: refusal", "declined: content_filter"]);
  });
  test("missingKeyAndUnreachableServer", async () => {
    expect(await fails(claude({}, null))).toBe("set the environment variable TEST_KEY for model profile p");
    expect(stub.requests).toEqual([]);
    // Every connection goes through the egress proxy, which says why it couldn't connect.
    expect(await fails(kit.provider(OPENAI, "http://127.0.0.1:1"))).toMatch(/cannot reach 127\.0\.0\.1:1: Connection refused.*gave up after 5 attempts/s);
    expect(kit.waited).toHaveLength(4);
    expect(kit.first("model.retry")["reason"]).toBe("unreachable: Connection refused");
  });
  test("a key that can't be sent is refused without being shown", async () => {
    expect(await fails(claude({}, "sk-secret\nx: y"))).toStartWith("the key in TEST_KEY for model profile p has a character that can't be sent");
    expect(kit.says("sk-secret")).toBe(false);
    expect(stub.requests).toEqual([]);
  });
  test("openAiReasoningFieldsAreThinking", async () => {
    stub.enqueue(sse(S.OPENAI_REASONING));
    const seen: string[] = [], r = await openAi().stream(REQ, t => seen.push(t));
    expect(r).toMatchObject({ text: "Hi!", thinking: "The user says hi. Greet back." });
    expect(seen).toEqual(["Hi!"]);
    expect(kit.of("model.thinking_delta").map(b => b["text"])).toEqual(["The user says hi.", " Greet back."]);
    expect(kit.first("model.completed")).toMatchObject({ text: "Hi!", thinking: "The user says hi. Greet back." });
  });
  test("openAiInlineThinkTagsAreThinking", async () => {
    stub.enqueue(sse(S.OPENAI_THINK_TAGS));
    const r = await openAi().stream(REQ, nothing);
    expect(r.text).toBe("No code needed.");
    expect(r.thinking).toContain("api.writeFile('x', 'y')");
    expect(kit.deltas.join("")).not.toContain("think");
  });
  test("a reply that starts in a list of parts is whole, and the list's thinking is thinking", async () => {
    stub.enqueue(sse(S.OPENAI_PARTS));
    expect(await openAi().stream(REQ, nothing)).toMatchObject({ text: "```js\napi.readFile('a.txt')\n```", thinking: "Read a." });
    expect(kit.deltas).toEqual(["```", "js\napi.readFile('a", ".txt')\n```"]);
    expect(kit.of("model.thinking_delta").map(b => b["text"])).toEqual(["Read ", "a."]);
  });
  test("each shape of a list of parts", async () => {
    const t = (text: unknown): Fields => ({ type: "text", text }), th = (thinking: unknown): Fields => ({ type: "thinking", thinking });
    let deep: unknown = "x";
    for (let i = 0; i < 400; i++) deep = [th(deep)];
    for (const [what, content, text, thinking] of [
      ["thinking as a string", [th("Hm."), t("Hi")], "Hi", "Hm."],
      ["an empty list", [], "", ""],
      ["other parts", [t("a"), { type: "reference", reference_ids: [1], text: "no" }, { type: "image_url", image_url: "no" }, t("b")], "ab", ""],
      ["other parts of a thought", [th([t("a"), { type: "tool_reference", title: "no" }, t("b")])], "", "ab"],
      ["text in two parts", [t("one "), t("two")], "one two", ""],
      ["think tags over two parts", [t("<thi"), t("nk>Hm.</think>Hi")], "Hi", "Hm."],
      ["no parts at all", [null, 1, "x", true, [t("no")], {}, { type: 1 }], "", ""],
      ["parts without text", [t(1), t(null), t([t("no")]), t({}), { type: "text" }, th(1), th(null), th({ type: "text", text: "no" }), th([1, null, "x", [], t(2)])], "", ""],
      ["deep nesting", [th(deep), t(deep), t("Hi")], "Hi", ""],
    ] as const) {
      stub.enqueue(sse(S.contents(content, "!")));
      expect(await openAi().stream(REQ, nothing), what).toMatchObject({ text: text + "!", thinking });
    }
  });
  test("anthropicThinkingBlocks", async () => {
    stub.enqueue(sse(S.ANTHROPIC_THINKING));
    expect(await claude().stream(REQ, nothing)).toMatchObject({ text: "Done.", thinking: "Check the file." });
    expect(kit.of("model.thinking_delta")).toEqual([{ text: "Check the file." }]);
    expect(kit.first("model.completed")["thinking"]).toBe("Check the file.");
  });
  test("completedCarriesTheReplyWithoutThinkingWhenThereIsNone", async () => {
    stub.enqueue(sse(S.OPENAI_OK));
    await openAi().stream(REQ, nothing);
    const done = kit.first("model.completed");
    expect(done["text"]).toBe("```js\napi.readFile('a')\n```");
    expect(done).not.toHaveProperty("thinking");
    expect(done).not.toHaveProperty("textCut");
  });
});

describe("PromptBlocksRequestTest", () => {
  const BLOCKS = ["You write JS.\n", "\n# Tools\n\nnpm\n", "\n# Workspace\n\nhere\n", "\n# Your functions\n\nNone\n"], TALK = [user("read a"), assistant("ok"), user("result")];
  const marks = (body: string): number => body.split('"cache_control"').length - 1;
  const text = (text: string, mark?: object): object => ({ type: "text", text, ...mark && { cache_control: mark } });
  test("theFirstThreeBlocksAndTheLastMessageAreMarked", async () => {
    for (const [profile, mark] of [[{}, { type: "ephemeral" }], [{ promptCacheTtl: "5m" }, { type: "ephemeral" }], [{ promptCacheTtl: "1h" }, { type: "ephemeral", ttl: "1h" }]] as const)
      for (const n of [1, 2, 3, 4]) {
        stub.requests.length = 0;
        stub.enqueue(sse(S.ANTHROPIC_OK));
        await claude(profile).stream(chat(BLOCKS.slice(0, n), TALK), nothing);
        expect(sent().system).toEqual(BLOCKS.slice(0, n).map((b, i) => text(b, i < 3 ? mark : undefined)));
        expect(sent().messages.map((m: any) => m.content)).toEqual(["read a", "ok", [text("result", mark)]]);
        expect(marks(stub.requests[0]!.body), "Anthropic takes 4").toBe(Math.min(n, 3) + 1);
      }
  });
  test("marksOnOtherMessagesTakeTheirPlaceFromTheSystemPrompt", async () => {
    const mark = { type: "ephemeral" }, long = Array(5).fill(TALK).flat();
    // The project's block first, then the host's, then the tools'.
    for (const [on, system] of [[[], [0, 1, 2]], [[4], [0, 2]], [[2, 4], [2]], [[14], [0, 1, 2]], [[4, 14], [0, 2]]] as const) for (const n of [1, 2, 3, 4]) {
      stub.requests.length = 0;
      stub.enqueue(sse(S.ANTHROPIC_OK));
      await claude().stream(chat(BLOCKS.slice(0, n), long, 0, true, on), nothing);
      const at = new Set([...on, 14]), left = [2, 0, 1].filter(i => i < n).slice(0, 4 - at.size);
      expect(sent().system).toEqual(BLOCKS.slice(0, n).map((b, i) => text(b, left.includes(i) ? mark : undefined)));
      if (n === 4) expect(left.toSorted()).toEqual([...system]);
      expect(sent().messages.map((m: any) => m.content)).toEqual(long.map((m, i) => at.has(i) ? [text(m.content, mark)] : m.content));
    }
    stub.enqueue(sse(S.OPENAI_OK), sse(S.ANTHROPIC_OK));
    await openAi().stream(chat(BLOCKS, long, 0, true, [2, 4]), nothing);
    await claude({ promptCache: false }).stream(chat(BLOCKS, long, 0, true, [2, 4]), nothing);
    for (const r of stub.requests.slice(-2)) expect(marks(r.body)).toBe(0);
  });
  test("aFailureSaysWhetherAnAnswerHadBegun", async () => {
    const event = (o: object & { type: string }): string => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`, start = event({ type: "message_start", message: { usage: { input_tokens: 5 } } } as never);
    const thinks = event({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Hm" } } as never), once = { retries: 0 };
    const streamed = async (...replies: Parameters<StubModel["enqueue"]>): Promise<boolean> => {
      stub.enqueue(...replies);
      try { await claude(replies.length > 1 ? { retries: replies.length - 1 } : once).stream(REQ, nothing); } catch (e) { return (e as ModelException).streamed; }
      throw new Error("it didn't fail");
    };
    expect(await streamed(sse(start + thinks))).toBeTrue();
    expect(await streamed(sse(start))).toBeTrue();
    expect(await streamed(json(500, "{}"))).toBeFalse();
    expect(await streamed(sse(start), json(500, "{}")), "an earlier attempt counts").toBeTrue();
  });
  test("neverMoreThanFourMarksHoweverManyBlocksAndMessages", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK));
    await claude({ promptCacheTtl: "1h", price: { input: 4, output: 20 } }).stream(chat([...BLOCKS, ...BLOCKS], Array(30).fill(TALK).flat()), nothing);
    expect(marks(stub.requests[0]!.body)).toBe(4);
  });
  test("withoutTheCacheTheSystemPromptIsOneTextAsItWas", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK));
    await claude({ promptCache: false }).stream(chat(BLOCKS, TALK), nothing);
    expect(marks(stub.requests[0]!.body)).toBe(0);
    expect(sent()).toMatchObject({ system: BLOCKS.join(""), messages: TALK });
  });
  test("aOneOffRequestIsByteForByteWhatItWas", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK), sse(S.OPENAI_OK));
    const once = chat("You write summaries.", [user("the talk")], 10, false);
    await claude().stream(once, nothing);
    await openAi().stream(once, nothing);
    expect(stub.requests.map(r => r.body)).toEqual([
      '{"model":"m-1","max_tokens":10,"stream":true,"system":"You write summaries.","messages":[{"role":"user","content":"the talk"}]}',
      '{"model":"m-1","stream":true,"max_tokens":10,"stream_options":{"include_usage":true},"messages":[{"role":"system","content":"You write summaries."},{"role":"user","content":"the talk"}]}']);
  });
  test("openAiGetsOneSystemMessageWithTheSameText", async () => {
    stub.enqueue(sse(S.OPENAI_OK), sse(S.OPENAI_OK), sse(S.ANTHROPIC_OK));
    await openAi().stream(chat(BLOCKS, TALK), nothing);
    await openAi().stream(chat(BLOCKS.join(""), TALK), nothing);
    await claude().stream(chat(BLOCKS, TALK), nothing);
    expect(stub.requests[0]!.body, "as if it were one text").toBe(stub.requests[1]!.body);
    expect(sent().messages).toEqual([{ role: "system", content: sent(2).system.map((b: any) => b.text).join("") }, ...TALK]);
  });
});

describe("PromptCacheTtlTest", () => {
  /** What a 5-minute profile sent before spec 205, byte for byte, so that caches written by an older JHarness keep hitting. */
  const STORED = '{"model":"claude-opus-5-5","max_tokens":100,"stream":true,"system":[{"type":"text","text":"You write JS.","cache_control":{"type":"ephemeral"}}],'
    + '"messages":[{"role":"user","content":"read a"},{"role":"assistant","content":"ok"},{"role":"user","content":[{"type":"text","text":"result","cache_control":{"type":"ephemeral"}}]}]}';
  const opus = (profile: Fields = {}): ModelProvider => claude({ model: "claude-opus-5-5", ...profile }), HOUR = { promptCacheTtl: "1h" }, PRICE = { price: { input: 4, output: 20 } };
  test("fiveMinutesSendsTheStoredBodyUnchanged", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK), sse(S.ANTHROPIC_OK));
    await opus().stream(THREE, nothing);
    await opus({ promptCacheTtl: "5m" }).stream(THREE, nothing);
    expect(stub.requests.map(r => r.body)).toEqual([STORED, STORED]);
    expect(kit.first("model.request")["cacheTtl"]).toBe("5m");
    expect(kit.first("model.completed")["cacheTtl"]).toBe("5m");
  });
  test("oneHourMarksBothBreakpoints", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK));
    const p = opus(HOUR);
    expect(p.cacheTtl).toBe("1h");
    await p.stream(THREE, nothing);
    expect(stub.requests[0]!.body).toBe(STORED.replaceAll('{"type":"ephemeral"}', '{"type":"ephemeral","ttl":"1h"}'));
    expect(kit.first("model.request")["cacheTtl"]).toBe("1h");
  });
  test("noTtlWhenNothingIsMarked", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK), sse(S.ANTHROPIC_OK));
    const off = opus({ promptCache: false, ...HOUR });
    expect(off.cacheTtl).toBeNull();
    await off.stream(THREE, nothing);
    await opus(HOUR).stream(chat("S", [user("x")], 10, false), nothing);
    expect(stub.requests.filter(r => /cache_control|ttl/.test(r.body))).toEqual([]);
    for (const b of [...kit.of("model.request"), ...kit.of("model.completed")]) expect(b).not.toHaveProperty("cacheTtl");
  });
  test("perTtlCountsArePricedAtTheirOwnWritePrice", async () => {
    // A setting changed to 1h while a 5-minute entry was still being written: the reply splits the writes.
    stub.enqueue(sse(usage('"input_tokens":100,"cache_read_input_tokens":5000,"cache_creation_input_tokens":1000,"cache_creation":{"ephemeral_5m_input_tokens":300,"ephemeral_1h_input_tokens":700},"output_tokens":1')));
    expect(await opus({ ...HOUR, ...PRICE }).stream(THREE, nothing)).toMatchObject({ cacheWriteTokens: 1000, cacheWrite1hTokens: 700 });
    const done = kit.first("model.completed");
    expect(done["cacheWrite1hTokens"]).toBe(700);
    expect(done["costUsd"]).toBeCloseTo((100 * 4 + 5000 * 0.2 + 300 * 5 + 700 * 8 + 4 * 20) / 1e6, 9);
  });
  test("writesWithoutASplitGoToTheRequestsTtl", async () => {
    const unsplit = sse(usage('"input_tokens":100,"cache_creation_input_tokens":1000,"output_tokens":1'));
    stub.enqueue(unsplit, unsplit);
    expect((await opus({ ...HOUR, ...PRICE }).stream(THREE, nothing)).cacheWrite1hTokens).toBe(1000);
    expect((await opus(PRICE).stream(THREE, nothing)).cacheWrite1hTokens).toBe(0);
    const [hour, five] = kit.of("model.completed");
    expect(hour!["costUsd"]).toBeCloseTo((100 * 4 + 1000 * 8 + 4 * 20) / 1e6, 9);
    expect(five!["costUsd"]).toBeCloseTo((100 * 4 + 1000 * 5 + 4 * 20) / 1e6, 9);
    expect(five).not.toHaveProperty("cacheWrite1hTokens");
  });
});

describe("ModelRetryTest", () => {
  const LIMITED = (headers: Record<string, string>) => json(429, S.ANTHROPIC_RATE_LIMIT, headers), REAL = { waiter: null };
  test("rateLimitWaitsForRetryAfterThenSucceeds", async () => {
    stub.enqueue(LIMITED({ "retry-after": "7" }), sse(S.ANTHROPIC_OK));
    expect((await claude().stream(REQ, nothing)).text).not.toBe("");
    expect(kit.waited).toEqual([7000]);
    expect(stub.requests).toHaveLength(2);
    expect(kit.first("model.retry")).toMatchObject({ attempt: 2, attempts: 5, waitMs: 7000, reason: "HTTP 429", message: expect.stringContaining("rate_limit_error") });
    expect(kit.of("model.request").map(b => b["attempt"])).toEqual([1, 2]);
    expect(kit.of("model.error")).toEqual([]);
  });
  test("retryAfterMsWinsAndServerErrorsBackOff", async () => {
    stub.enqueue(json(529, S.ANTHROPIC_OVERLOADED, { "retry-after-ms": "250" }), json(503, "{}"), json(500, "{}"), sse(S.ANTHROPIC_OK));
    await claude().stream(REQ, nothing);
    const [a, b, c] = kit.waited as [number, number, number];
    expect(a).toBe(250);
    // After the second and the third failure 2 s and 4 s, each cut to 50–100%.
    expect(b >= 1000 && b <= 2000 && c >= 2000 && c <= 4000).toBe(true);
  });
  test("clientErrorsAreNotRetried", async () => {
    for (const code of [400, 401, 403, 404, 413, 422]) {
      stub.enqueue(json(code, '{"error":{"message":"no"}}'));
      expect(await fails(openAi())).toBe(`openai-compatible returned HTTP ${code}: no`);
    }
    expect(kit.waited).toEqual([]);
    expect(kit.of("model.retry")).toEqual([]);
  });
  test("theServersShouldRetryHeaderDecides", async () => {
    stub.enqueue(json(500, "{}", { "x-should-retry": "false" }));
    await fails(claude());
    expect(kit.waited).toEqual([]);
    stub.enqueue(json(400, "{}", { "x-should-retry": "true" }), sse(S.ANTHROPIC_OK));
    await claude().stream(REQ, nothing);
    expect(kit.waited).toHaveLength(1);
  });
  test("aRetryAfterLongerThanTheMaximumFailsAtOnce", async () => {
    stub.enqueue(LIMITED({ "retry-after": "600" }));
    expect(await fails(claude({ retryMaxWait: "30s" }))).toContain("; the server asks to wait 600 s, longer than retryMaxWait (30 s)");
    expect(kit.waited).toEqual([]);
    expect(kit.of("model.error")).toHaveLength(1);
    // For ever, in Java's spelling and as a number too large for one: named as the longest time there is, and never waited for.
    for (const [name, wait] of [["retry-after-ms", "Infinity"], ["retry-after-ms", "1e999"], ["retry-after", "9".repeat(400)]] as const) {
      stub.enqueue(LIMITED({ [name]: wait }));
      expect(await fails(claude())).toContain("; the server asks to wait 9223372036854776 s, longer than retryMaxWait (60 s)");
    }
    expect(kit.waited).toEqual([]);
  });
  test("givesUpAfterTheProfilesRetries", async () => {
    stub.enqueue(json(503, "{}"), json(503, "{}"), json(503, "{}"));
    expect(await fails(claude({ retries: 2 }))).toMatch(/HTTP 503.*gave up after 3 attempts/);
    expect(stub.requests).toHaveLength(3);
    expect(kit.of("model.retry")).toHaveLength(2);
    expect(kit.of("model.error")).toHaveLength(1);
    stub.enqueue(json(503, "{}"));
    expect(await fails(claude({ retries: 0 }))).not.toContain("gave up");
    expect(stub.requests).toHaveLength(4);
  });
  test("nothingTheUserSawIsSentAgain", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OVERLOADED_AFTER_TEXT), sse(S.ANTHROPIC_CUT), sse(S.OPENAI_CUT));
    expect(await fails(claude())).toContain("Overloaded");
    await fails(claude());
    await fails(openAi());
    expect(stub.requests).toHaveLength(3);
    expect(kit.waited).toEqual([]);
  });
  test("escEndsTheWait", async () => {
    stub.enqueue(LIMITED({ "retry-after": "30" }));
    const p = claude({}, "key", REAL), t0 = performance.now(), ended = fails(p);
    await until("the wait", () => p.retrying);
    p.cancel();
    expect(await ended).toBe("interrupted");
    expect(performance.now() - t0).toBeLessThan(10_000);
    expect(stub.requests).toHaveLength(1);
  });
  test("eachResponseIsLoggedWithAllowListedHeaders", async () => {
    stub.enqueue(LIMITED({ "retry-after": "1", "request-id": "req_1", "anthropic-ratelimit-requests-remaining": "0", "set-cookie": "s=secret", "x-api-key-echo": "sk-x" }),
      sse(S.ANTHROPIC_OK, { "x-request-id": "req_2" }));
    await claude().stream(REQ, nothing);
    const [first, second] = kit.of("model.response");
    expect(first).toEqual({ provider: ANTHROPIC, model: "m-1", attempt: 1, status: 429, durationMs: expect.any(Number), requestId: "req_1",
      headers: { "anthropic-ratelimit-requests-remaining": "0", "content-type": "application/json", "retry-after": "1" } });
    expect(second).toMatchObject({ status: 200, requestId: "req_2", attempt: 2 });
  });
  test("theEventsNameTheServerAndTheLastFailure", async () => {
    stub.enqueue(json(502, "{}"), json(502, "{}", { "retry-after": "1" }), json(502, "{}"));
    await fails(openAi({ retries: 2 }));
    const named = { server: stub.baseUrl.slice("http://".length), profile: "p" }, [ours, theirs] = kit.of("model.retry");
    expect(ours).toMatchObject(named);
    expect(ours).not.toHaveProperty("fromServer");
    expect(theirs!["fromServer"]).toBe(true);
    expect(kit.first("model.error")).toMatchObject({ reason: "HTTP 502", attempts: 3, ...named });
  });
  test("abandonRetryEndsOnlyTheWait", async () => {
    stub.enqueue(json(503, "{}"), sse(S.ANTHROPIC_OK));
    const p = claude({}, "key", REAL);
    expect([p.retrying, p.abandonRetry()]).toEqual([false, false]);
    const t0 = performance.now(), ended = fails(p);
    await until("the wait", () => p.retrying);
    expect(p.abandonRetry()).toBe(true);
    expect(await ended).toContain("switched to another model");
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(stub.requests).toHaveLength(1);
    expect(p.retrying).toBe(false);
    // A switch isn't the server's failure.
    expect(kit.first("model.error")).not.toHaveProperty("reason");
  });
});

describe("ModelChaosTest", () => {
  let server: ChaosServer;
  beforeEach(async () => { server = await ChaosServer.start(); });
  afterEach(() => server.close());
  const at = (kind: string, retries: number, responseTimeout = 10_000, url = server.url): ModelProvider =>
    kit.provider(kind, url, { retries, retryMaxWait: "30s" }, "key", {}, { responseTimeout });
  /** No fault may hang a turn, and each publishes one model.error, at the end. */
  async function failing(p: ModelProvider): Promise<string> {
    const t0 = performance.now(), message = await fails(p);
    expect(performance.now() - t0).toBeLessThan(20_000);
    expect(kit.of("model.error").map(b => b["message"])).toEqual([message]);
    return message;
  }
  test("aRefusedConnectionIsRetriedWithBackoffThenNamed", async () => {
    expect(await failing(at(ANTHROPIC, 2, 10_000, await refusedUrl()))).toMatch(/cannot reach 127\.0\.0\.1:\d+: Connection refused.*gave up after 3 attempts/s);
    const [a, b] = kit.waited as [number, number];
    expect(kit.waited).toHaveLength(2);
    expect(a >= 500 && a <= 1000 && b >= 1000 && b <= 2000).toBe(true);
    expect(kit.first("model.retry")["reason"]).toBe("unreachable: Connection refused");
  });
  test("aResetBeforeAnyResponseIsRetriedAndTheNextAttemptSucceeds", async () => {
    server.enqueue({ kind: "reset" }, stream(S.ANTHROPIC_OK));
    expect((await at(ANTHROPIC, 2).stream(REQ, nothing)).text).toBe("Hello, world");
    expect(kit.waited).toHaveLength(1);
    expect(kit.of("model.error")).toEqual([]);
    expect(server.requests).toHaveLength(2);
  });
  test("aStreamDroppedBeforeAnyTextIsRetried", async () => {
    server.enqueue({ kind: "drop", type: "text/event-stream", prefix: 'event: ping\ndata: {"type":"ping"}\n\n' }, stream(S.ANTHROPIC_OK));
    expect((await at(ANTHROPIC, 2).stream(REQ, nothing)).text).toBe("Hello, world");
    expect(kit.waited).toHaveLength(1);
    expect(kit.first("model.retry")["reason"]).toStartWith("stream");
  });
  test("aStreamDroppedMidReplyIsNotSentAgain", async () => {
    server.enqueue({ kind: "drop", type: "text/event-stream", prefix: S.chunk("half a rep") });
    const seen: string[] = [], message = await at(OPENAI, 3).stream(REQ, t => seen.push(t)).then(() => "", (e: Error) => { expect(e).toBeInstanceOf(ModelException); return e.message; });
    expect(seen).toEqual(["half a rep"]);
    expect(message).toMatch(/broke|ended before/);
    expect(kit.waited).toEqual([]);
    expect(server.requests).toHaveLength(1);
  });
  test("aStreamThatEndsCleanlyBeforeAnyTextIsRetried", async () => {
    server.enqueue(stream(""), stream(S.OPENAI_OK));
    expect((await at(OPENAI, 2).stream(REQ, nothing)).text).toContain("api.readFile");
    expect(kit.waited).toHaveLength(1);
  });
  test("aMalformedEventEndsTheCallWithoutARetry", async () => {
    server.enqueue(stream('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delt\n\n'));
    expect(await failing(at(ANTHROPIC, 3))).toStartWith("bad stream event from Anthropic");
    expect(kit.waited).toEqual([]);
  });
  test("aTruncatedJsonErrorBodyIsShownCutDown", async () => {
    server.enqueue(answer(400, '{"error":{"message":"bad req'));
    expect(await failing(at(OPENAI, 3))).toMatch(/HTTP 400.*bad req/);
  });
  test("garbageInsteadOfHttpIsAConnectionFailure", async () => {
    server.enqueue({ kind: "garbage", bytes: "SSH-2.0-OpenSSH_9.6\r\n\0\xff" });
    expect(await failing(at(OPENAI, 0))).toMatch(/cannot reach /);
  });
  test("aServerThatAcceptsAndNeverAnswersTimesOut", async () => {
    server.enqueue({ kind: "silent", ms: 60_000 });
    expect(await failing(at(OPENAI, 3, 1000))).toEndWith(": HttpTimeoutException request timed out");
    // As the user guide says, a request that timed out isn't sent again.
    expect(kit.waited).toEqual([]);
  });
  test("aStreamThatStallsMidReplyTimesOut", async () => {
    server.enqueue({ kind: "stall", type: "text/event-stream", prefix: S.chunk("thinking"), ms: 60_000 });
    expect(await failing(at(OPENAI, 3, 1000))).toMatch(/^no data from openai-compatible at .* for 1 s \(responseTimeout\); the stream stalled$/);
    expect(kit.waited).toEqual([]);
  });
  test("aStreamThatStallsBeforeAnyTextTimesOutToo", async () => {
    server.enqueue({ kind: "stall", type: "text/event-stream", prefix: ": keep-alive\n\n", ms: 60_000 });
    expect(await failing(at(ANTHROPIC, 3, 1000))).toContain("no data");
  });
  test("an error whose body stalls is still the server's answer", async () => {
    server.enqueue({ kind: "garbage", bytes: "HTTP/1.1 400 Bad\r\nContent-Length: 100\r\n\r\n{" });
    expect(await failing(at(OPENAI, 3, 1000))).toStartWith("openai-compatible returned HTTP 400: ");
  });
  test("aLineWithoutAnEndIsCutOffNotBuffered", async () => {
    server.enqueue({ kind: "flood", type: "text/event-stream", bytes: 64 * 1024 * 1024, fill: "x" });
    expect(await failing(at(OPENAI, 3))).toContain("longer than");
    expect(kit.waited).toEqual([]);
  });
  test("esc while the answer hasn't started, and in the middle of the reply", async () => {
    server.enqueue({ kind: "silent", ms: 60_000 }, { kind: "stall", type: "text/event-stream", prefix: S.chunk("half"), ms: 60_000 });
    const p = at(OPENAI, 3);
    const waiting = fails(p);
    await until("the request", () => server.requests.length === 1);
    p.cancel();
    expect(await waiting).toBe("interrupted");
    const reading = fails(p);
    await until("some text", () => kit.deltas.length === 1);
    p.cancel();
    expect(await reading).toBe("interrupted");
    await until("the connections to end", () => server.open === 0);
  });
});

describe("what ends a call, and what doesn't", () => {
  const REAL = { waiter: null }, OFFLINE = { offline: true };
  const on = (type: string, f: () => void): void => kit.bus.subscribe(e => { if (e.type === type) f(); });
  const errors = (): unknown[] => kit.of("model.error").map(b => b["message"]);
  test("esc before the request is sent", async () => {
    const p = claude();
    on("model.request", () => p.cancel());
    expect(await fails(p)).toBe("interrupted");
    expect(stub.requests).toEqual([]);
    expect(errors()).toEqual(["interrupted"]);
  });
  test("esc when the answer's head came with the whole reply, one without text", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK.replaceAll("content_block_delta", "future_event")));
    const p = claude();
    on("model.response", () => p.cancel());
    expect(await fails(p)).toBe("interrupted");
    expect(kit.types).toEqual(["model.request", "model.response", "model.error"]);
  });
  test("esc in the middle of what came at once", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK));
    const p = claude();
    on("model.delta", () => p.cancel());
    expect(await fails(p)).toBe("interrupted");
    expect(kit.deltas).toEqual(["Hello"]);
  });
  test("esc during an error's body isn't the server's failure", async () => {
    stub.enqueue({ ...json(503, "{"), holdMs: 10_000 }, sse(S.ANTHROPIC_OK));
    const p = claude(), ended = fails(p);
    await until("the answer", () => kit.of("model.response").length > 0);
    p.cancel();
    expect(await ended).toBe("interrupted");
    expect(kit.of("model.retry")).toEqual([]);
  });
  test("a wait that was given up says nothing about the next call", async () => {
    stub.enqueue(json(503, "{}"), json(503, "{}"), sse(S.ANTHROPIC_OK));
    const p = claude({}, "key", REAL), first = fails(p);
    await until("the wait", () => p.retrying);
    p.abandonRetry();
    await first;
    const next = p.stream(REQ, nothing);
    await until("the next wait", () => p.retrying);
    expect((await next).text).toBe("Hello, world");
  });
  test("a closed provider sends nothing more", async () => {
    const server = await ChaosServer.start();
    try {
      server.enqueue({ kind: "silent", ms: 60_000 }, stream(S.ANTHROPIC_OK));
      const p = kit.provider(ANTHROPIC, server.url), ended = fails(p);
      await until("the request", () => server.requests.length === 1);
      p.close();
      expect(await ended).toEndWith("IOException closed");
      expect(await fails(p)).toEndWith("IOException closed");
      expect(server.requests).toHaveLength(1);
      expect(errors()).toHaveLength(2);
      expect(kit.waited).toEqual([]);
    } finally { await server.close(); }
    stub.enqueue(json(503, "{}", { "retry-after": "30" }), sse(S.ANTHROPIC_OK));
    const p = claude({}, "key", REAL), waiting = fails(p);
    await until("the wait", () => p.retrying);
    p.close();
    expect(await waiting).toContain("HTTP 503");
    expect(stub.requests).toHaveLength(1);
  });
  test("asking for the context doesn't get in a call's way, nor a call in its", async () => {
    const server = await ChaosServer.start();
    try {
      server.enqueue({ kind: "stall", type: "text/event-stream", prefix: S.chunk("half"), ms: 60_000 });
      const p = kit.provider(OPENAI, server.url), reading = fails(p);
      await until("some text", () => kit.deltas.length === 1);
      await p.discoverContext();
      p.cancel();
      expect(await reading).toBe("interrupted");
    } finally { await server.close(); }
    // Esc and at once the question: the call still ends as one that was interrupted.
    stub.enqueue(hanging(S.chunk("half"), 10_000));
    const p = openAi(), reading = fails(p);
    await until("more text", () => kit.deltas.length === 2);
    p.cancel();
    const asked = p.discoverContext();
    expect(await reading).toBe("interrupted");
    await asked;
    // A question that Esc cut off says nothing of the server, also when a call follows at once.
    forgetReported();
    stub.enqueue(sse(S.OPENAI_OK));
    const cut = p.discoverContext();
    p.cancel();
    await p.stream(REQ, nothing);
    await cut;
    expect(reported(p.profile)).toBeUndefined();
  });
  test("offline, a model that the rules refuse is named as such, and not asked again", async () => {
    // An address of no network (RFC 5737): a name would be looked up, and one late answer takes the whole time limit.
    for (const url of ["https://203.0.113.5", "http://203.0.113.5"]) {
      const at = url + "/v1", p = kit.provider(OPENAI, url, {}, "key", OFFLINE);
      expect(await fails(p)).toBe(`offline mode doesn't allow openai-compatible at ${at}`);
      expect(kit.first("model.error")["reason"]).toBe("offline");
      expect(await fails(kit.provider(OPENAI, url))).not.toContain("offline");
    }
    expect(kit.waited).toEqual([]);
  });
});

describe("ModelBodyLogTest", () => {
  const KEY = "sk-ant-api03-TESTKEY-0123456789abcdef", SECRET = chat("You write JS.", [user("my key is " + KEY)]);
  let tmp: string, log: BodyLog;
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "jh-bodies-")); log = new BodyLog(join(tmp, "home/.jharness/sessions/p/s.bodies.jsonl")); });
  afterEach(async () => { await log.close(); rmSync(tmp, { recursive: true }); });
  const logged = (kind: string, profile: Fields = {}, url = stub.baseUrl): ModelProvider =>
    kit.provider(kind, url, { apiKeyEnv: "TEST_KEY", logBodies: true, retries: 0, ...profile }, KEY, { bodies: log });
  const lines = (): any[] => existsSync(log.path) ? readFileSync(log.path, "utf8").split("\n").slice(0, -1).map(l => parse(l)) : [];
  function noKeyAnywhere(): void {
    expect(readFileSync(log.path, "utf8")).not.toContain("TESTKEY");
    expect(kit.says(KEY)).toBe(false);
  }
  test("everyBlockOfThePromptIsLogged", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK));
    await logged(ANTHROPIC).stream(chat(["one\n", "\ntwo\n", "\nthree\n"], [user("hi")]), nothing);
    const { body } = lines()[0];
    expect(typeof body === "string" ? parse(body) : body).toEqual(sent());
    expect(sent().system.map((b: any) => b.text)).toEqual(["one\n", "\ntwo\n", "\nthree\n"]);
  });
  test("aReplyThatWeEndedSaysClosed", async () => {
    stub.enqueue(hanging(S.chunk("```js\n1\n```\n\nAnd:\n\n```js\n2"), 60_000), sse(S.OPENAI_OK));
    for (let i = 0; i < 2; i++) await logged(OPENAI).stream({ ...SECRET, oneBlock: true }, nothing);
    expect(lines().filter(l => l.kind === "response").map(l => l.end)).toEqual(["closed", "complete"]);
    noKeyAnywhere();
  });
  test("anAnthropicExchangeIsLoggedAsSentAndReceived", async () => {
    const all = `event: ping\ndata: {"type":"ping","echo":"${KEY}"}\n\n` + S.ANTHROPIC_OK;
    stub.enqueue(sse(all, { "x-echo": "key " + KEY, "request-id": "req_9" }));
    expect((await logged(ANTHROPIC).stream(SECRET, nothing)).text).toBe("Hello, world");
    const [rq, rs, ...more] = lines();
    expect(more).toEqual([]);
    expect(rq).toMatchObject({ kind: "request", agent: "main", profile: "p", attempt: 1, method: "POST", url: stub.baseUrl + "/v1/messages",
      headers: { "x-api-key": REDACTED, "anthropic-version": "2023-06-01" }, body: parse(stub.requests[0]!.body.replace(KEY, REDACTED)) as object });
    // The raw stream, with its lines as they came.
    expect(rs).toMatchObject({ kind: "response", id: rq.id, status: 200, end: "complete", stream: all.replace(KEY, REDACTED), headers: { "x-echo": "key [redacted]", "request-id": "req_9" } });
    expect(rs.durationMs).toBeGreaterThanOrEqual(0);
    expect([kit.first("model.request")["bodyId"], kit.first("model.response")["bodyId"]]).toEqual([rq.id, rq.id]);
    noKeyAnywhere();
  });
  test("anOpenAiCompatibleExchangeIsLoggedAsSentAndReceived", async () => {
    const all = S.OPENAI_OK.replace('"role":"assistant"', `"role":"assistant","echo":"${KEY}"`);
    stub.enqueue(sse(all));
    await logged(OPENAI).stream(SECRET, nothing);
    const [rq, rs] = lines();
    expect(rq).toMatchObject({ url: stub.baseUrl + "/v1/chat/completions", headers: { authorization: REDACTED }, body: parse(stub.requests[0]!.body.replace(KEY, REDACTED)) as object });
    expect(rs.stream).toBe(all.replace(KEY, REDACTED));
    expect(stub.requests[0]!.headers.get("authorization")).toBe("Bearer " + KEY);
    noKeyAnywhere();
  });
  test("aRetryIsLoggedAsTwoAttempts", async () => {
    stub.enqueue(json(529, S.ANTHROPIC_OVERLOADED), sse(S.ANTHROPIC_OK));
    await logged(ANTHROPIC, { retries: 2 }).stream(SECRET, nothing);
    const l = lines();
    expect(l.map(x => x.kind)).toEqual(["request", "response", "request", "response"]);
    expect([l[0].attempt, l[2].attempt]).toEqual([1, 2]);
    expect(l[1]).toMatchObject({ status: 529, end: "error", reason: expect.stringContaining("HTTP 529"), stream: S.ANTHROPIC_OVERLOADED });
    expect(l[3].end).toBe("complete");
    expect(kit.of("model.request").map(b => b["bodyId"])).toEqual([l[0].id, l[2].id]);
    expect(l[0].id).not.toBe(l[2].id);
  });
  test("aFailedStreamEndsInError", async () => {
    stub.enqueue(sse(S.ANTHROPIC_CUT));
    await fails(logged(ANTHROPIC), SECRET);
    expect(lines()[1]).toMatchObject({ end: "error", reason: expect.stringContaining("ended before message_stop"), stream: S.ANTHROPIC_CUT });
  });
  test("aCancelledStreamEndsCancelled", async () => {
    stub.enqueue(hanging(S.ANTHROPIC_OK.slice(0, S.ANTHROPIC_OK.indexOf("event: content_block_stop")), 10_000));
    const p = logged(ANTHROPIC), ended = fails(p, SECRET);
    await until("some text", () => kit.deltas.length > 0);
    p.cancel();
    expect(await ended).toBe("interrupted");
    expect(lines()[1]).toMatchObject({ end: "cancelled", stream: expect.stringContaining("Hello") });
  });
  // The proxy answers for a server that can't be reached, so here the proxy itself refuses the tunnel: to an address (RFC 5737), as a name would be looked up.
  test("aConnectionThatFailsGetsAResponseLineWithNoStatus", async () => {
    await fails(logged(ANTHROPIC, {}, "https://203.0.113.5"), SECRET);
    const [, rs, ...more] = lines();
    expect(more).toEqual([]);
    expect(rs).toMatchObject({ status: null, end: "error", reason: expect.stringMatching(/^cannot reach .*Tunnel failed, got: 403$/) });
    expect(kit.of("model.response")).toEqual([]);
  });
  test("theProvidersLookupsAreLoggedToo", async () => {
    await logged(OPENAI).discoverContext();
    await until("all six", () => lines().filter(l => l.kind === "response").length === 6);
    const asked = lines().filter(l => l.kind === "request");
    expect(asked.map(l => l.url.slice(stub.baseUrl.length)).sort()).toEqual(["/api/ps", "/api/show", "/api/v0/models", "/api/v1/models", "/props", "/v1/models"]);
    expect(asked.every(l => l.headers.authorization === REDACTED)).toBe(true);
    expect(lines().filter(l => l.kind === "response").every(l => l.status === 404)).toBe(true);
    noKeyAnywhere();
  });
  test("offByDefault", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK));
    const p = logged(ANTHROPIC, { logBodies: false });
    await p.stream(SECRET, nothing);
    await p.discoverContext();
    expect(existsSync(log.path)).toBe(false);
    for (const type of ["model.request", "model.response"]) expect(kit.first(type)).not.toHaveProperty("bodyId");
  });
});
