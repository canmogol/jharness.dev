// Spec 264: a reply that goes on after its first js block ends there, whoever streams it.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { parse, type Fields } from "../../src/events/json.ts";
import { forgetReported } from "../../src/llm/contextprobe.ts";
import { chat, user, type ChatRequest } from "../../src/llm/modelprovider.ts";
import { ReplyEnd, STOP_SEQUENCES } from "../../src/llm/replyend.ts";
import { ReplayProvider } from "../../src/llm/replay.ts";
import { broken, CHAT, MESSAGES } from "../support/shapes.ts";
import { proxied } from "../support/proxied.ts";
import { fair, longestWait, objects } from "../support/holds.ts";
import { anthropic, FIRST, openAi, SHAPES, WHOLE } from "../support/ranon.ts";
import { chunk } from "../support/streams.ts";
import { hanging, sse, StubModel } from "../support/stubmodel.ts";
import { ANTHROPIC, Kit, OPENAI, REQ } from "./help.ts";

let stop: () => Promise<void>, stub: StubModel, kit: Kit;
beforeAll(async () => { stop = await proxied(); });
afterAll(() => stop());
beforeEach(() => { stub = new StubModel(); kit = new Kit(); forgetReported(); });
afterEach(() => stub[Symbol.dispose]());
const TALK: ChatRequest = { ...chat("You write JS.", [user("compare a and b")]), oneBlock: true }, nothing = (): void => {};
/** Long enough that a test which waits for the stream's end fails. */
const HOLD = 60_000, DONE = "data: [DONE]\n\n";

describe("a reply that goes on after its first block", () => {
  for (const s of SHAPES) {
    test(`${s.name}: ends there, and the stream is closed`, async () => {
      for (const kind of [ANTHROPIC, OPENAI]) for (const size of [1, 7, 1000]) {
        const k = new Kit();
        stub.requests.length = 0;
        stub.enqueue(hanging(kind === ANTHROPIC ? anthropic(s.reply, null, size) : openAi(s.reply, size), HOLD));
        let seen = "";
        const r = await k.provider(kind, stub.baseUrl, { retries: 2 }).stream(TALK, t => { seen += t; });
        expect([r.text, seen, k.deltas.join(""), k.first("model.completed")["text"]], `${kind}, ${size}`).toEqual(Array(4).fill(s.kept));
        expect(k.first("model.completed")).toMatchObject({ endedAt: s.ended, usageEstimated: true });
        expect(stub.requests, "not sent again").toHaveLength(1);
        expect(k.of("model.error")).toEqual([]);
      }
    });
    test(`${s.name}: a recording ends there too`, async () => {
      const p = ReplayProvider.ofReplies([s.reply], kit.bus, () => ({ agent: "main", turn: 1 }));
      expect((await p.stream(TALK, nothing)).text).toBe(s.kept);
      expect(kit.deltas.join("")).toBe(s.kept);
      expect(kit.first("model.completed")).toMatchObject({ text: s.kept, endedAt: s.ended });
    });
  }
  test("one that a stop sequence ended has the provider's own usage, and its first block whole", async () => {
    stub.enqueue(sse(anthropic("", {})));
    await kit.provider(ANTHROPIC, stub.baseUrl, {}).stream(TALK, nothing);
    const { stop_sequences: sequences } = parse(stub.requests[0]!.body) as { stop_sequences: string[] };
    expect(sequences).toHaveLength(4);
    for (const s of SHAPES) {
      const met = sequences.map(q => ({ q, at: s.reply.indexOf(q) })).filter(m => m.at >= 0).sort((a, b) => a.at + a.q.length - b.at - b.q.length)[0];
      expect(met !== undefined, s.name).toBe(s.sequence);
      if (met === undefined) continue;
      const k = new Kit();
      stub.enqueue(sse(anthropic(s.reply.slice(0, met.at), { reason: "stop_sequence", sequence: met.q, output: 77, thinking: 40 })));
      const r = await k.provider(ANTHROPIC, stub.baseUrl, {}).stream(TALK, nothing), done = k.first("model.completed");
      expect([r.text, k.deltas.join("")], s.name).toEqual([s.kept, s.kept]);
      expect(done).toMatchObject({ endedAt: s.ended, stopReason: "stop_sequence", inputTokens: 1000, cacheReadTokens: 900, outputTokens: 77, thinkingTokens: 40 });
      expect(done).not.toHaveProperty("usageEstimated");
    }
  });
  test("one that is closed has the counts that came", async () => {
    stub.enqueue(hanging(anthropic(SHAPES[4]!.reply, null), HOLD));
    await kit.provider(ANTHROPIC, stub.baseUrl, {}).stream(TALK, nothing);
    const done = kit.first("model.completed");
    expect(done).toMatchObject({ inputTokens: 1000, cacheReadTokens: 900, cacheWriteTokens: 90 });
    expect(done["outputTokens"]).toBeGreaterThan(20);
    // A server that says nothing of the prompt either: an estimate of what was sent.
    const k = new Kit();
    stub.enqueue(hanging(openAi(SHAPES[4]!.reply), HOLD));
    await k.provider(OPENAI, stub.baseUrl, {}).stream({ ...TALK, messages: [user("x".repeat(7000))] }, nothing);
    expect(k.first("model.completed")["inputTokens"]).toBeWithin(2000, 2100);
  });
});
test("the streams here are such as the providers' contracts allow", () => {
  for (const s of SHAPES) {
    expect(broken(MESSAGES, anthropic(s.reply, { reason: "stop_sequence", sequence: "\nx", thinking: 4 }), "whole")).toEqual([]);
    expect(broken(MESSAGES, anthropic(s.reply, null), "events")).toEqual([]);
    expect(broken(CHAT, openAi(s.reply), "events")).toEqual([]);
  }
});
test("one whose last words come with their finish still has the provider's usage", async () => {
  const [last, usage] = [chunk("\n\n```js\n2", "stop"), `data: {"id":"c","object":"chat.completion.chunk","created":1,"model":"m-1","choices":[],"usage":{"prompt_tokens":12,"completion_tokens":34,"total_tokens":46}}\n\n`];
  stub.enqueue(sse(chunk("```js\n1\n```") + last + usage + DONE));
  expect((await kit.provider(OPENAI, stub.baseUrl, {}).stream(TALK, nothing)).text).toBe("```js\n1\n```");
  expect(kit.first("model.completed")).toMatchObject({ endedAt: "block", stopReason: "stop", inputTokens: 12, outputTokens: 34 });
  expect(kit.first("model.completed")).not.toHaveProperty("usageEstimated");
});
describe("a stop sequence that the model met", () => {
  const met = async (kind: string, stream: string, req = TALK): Promise<[Fields, Kit]> => {
    const k = new Kit();
    stub.enqueue(sse(stream));
    await k.provider(kind, stub.baseUrl, {}).stream(req, nothing);
    return [k.first("model.completed"), k];
  };
  const [SECOND, MADE_UP] = [STOP_SEQUENCES[1]!, STOP_SEQUENCES.at(-1)!], stopped = (text: string, sequence: string): string => anthropic(text, { reason: "stop_sequence", sequence });
  test("once the first block is whole the reply ends there, wherever that is", async () => {
    const MD = FIRST + "\n\n````md\n# Use\n";
    for (const [text, sequence, kept, ended] of [[FIRST + "\n\n```text", MADE_UP, FIRST, "result"], [FIRST + "\n\n```text\nIt prints:", MADE_UP, FIRST + "\n\n```text\nIt prints:", "result"],
      [MD, SECOND, MD, "block"], [FIRST + "\n\n~~~", MADE_UP, FIRST, "result"], [FIRST.slice(0, -3), SECOND, FIRST, "block"], [FIRST + "\n\n```json\n{}\n", SECOND, FIRST + "\n\n```json\n{}\n```", "block"]] as const) {
      const [done, k] = await met(ANTHROPIC, stopped(text, sequence));
      expect([done["text"], k.deltas.join(""), done["endedAt"]], text).toEqual([kept, kept, ended]);
    }
  });
  test("before that it isn't over, and what was met is part of it", async () => {
    for (const [text, sequence] of [["````js\n/*\n", SECOND], ["```json\n{}\n", SECOND], ["```js\n`\n", MADE_UP], ["Hm.", MADE_UP]] as const) {
      const [done, k] = await met(ANTHROPIC, stopped(text, sequence));
      expect([done["endedAt"], k.deltas.join("")], text).toEqual(["sequence", text + sequence]);
    }
  });
  test("one that the request didn't ask for changes nothing", async () => {
    const text = "```js\n1";
    for (const [kind, stream, req] of [[ANTHROPIC, stopped(text, SECOND), { ...TALK, noStops: true }], [ANTHROPIC, stopped(text, SECOND), REQ], [ANTHROPIC, stopped(text, "END"), TALK],
      [ANTHROPIC, anthropic(text, { reason: "stop_sequence", sequence: null }), TALK], [OPENAI, chunk(text) + chunk(null, "stop_sequence") + DONE, TALK]] as const) {
      const [done] = await met(kind, stream, req);
      expect(done).toMatchObject({ text, stopReason: "stop_sequence" });
      expect(done).not.toHaveProperty("endedAt");
    }
  });
});
test("a part of megabytes leaves the thread to others, and is seen as one", async () => {
  const text = "```js\n/*" + "y\n".repeat(1_000_000) + "*/ 1\n```";
  for (const kind of [ANTHROPIC, OPENAI]) {
    const k = new Kit(), p = k.provider(kind, stub.baseUrl, {});
    stub.enqueue(hanging(kind === ANTHROPIC ? anthropic(text + "\n\n```js\n2", null, 1e9) : openAi(text + "\n\n```js\n2", 1e9), HOLD));
    const { longest, took } = await longestWait(() => p.stream(TALK, nothing));
    expect(k.deltas.length).toBe(1);
    expect(k.deltas[0] === text).toBeTrue();
    expect(k.first("model.completed"), "and the stream is closed").toMatchObject({ endedAt: "block", usageEstimated: true });
    expect(longest, kind).toBeLessThan(fair(took));
  }
});
describe("a large part that is being read", () => {
  const LONG = "```js\n/*" + "y\n".repeat(1_200_000);
  /** How many turns of the event loop `ends` takes from `stop` on, which comes once the reader is in the part; reading it to its end takes some fifty. */
  async function turns(stop: () => void, ends: () => Promise<unknown>): Promise<{ after: number; said: string }> {
    const feed = ReplyEnd.prototype.feed;
    let reading = false, after = -1, over = false;
    ReplyEnd.prototype.feed = function (part) { reading ||= part.length > 1e6; return feed.call(this, part); };
    const turn = (): void => {
      if (over) return;
      if (after >= 0) after++;
      else if (reading) { after = 0; stop(); }
      setImmediate(turn);
    };
    setImmediate(turn);
    try { return { said: await ends().then(() => "a whole reply", (e: unknown) => (e as Error).message), after }; }
    finally { over = true; ReplyEnd.prototype.feed = feed; }
  }
  test("is left at once when the call is stopped or closed", async () => {
    for (const kind of [ANTHROPIC, OPENAI]) for (const how of ["cancel", "close"] as const) {
      const k = new Kit(), p = k.provider(kind, stub.baseUrl, { retries: 2 });
      stub.requests.length = 0;
      stub.enqueue(hanging(kind === ANTHROPIC ? anthropic(LONG, null, 1e9) : openAi(LONG, 1e9), HOLD));
      const { after, said } = await turns(() => p[how](), () => p.stream(TALK, nothing));
      expect(said, `${kind}, ${how}`).toContain(how === "cancel" ? "interrupted" : "closed");
      expect(after, `${kind}, ${how}`).toBeWithin(0, 12);
      expect([k.deltas, stub.requests.length, k.of("model.error").length]).toEqual([[], 1, 1]);
    }
  });
  test("of a recording too", async () => {
    const p = ReplayProvider.ofReplies([LONG.replaceAll("\n", "\r")], kit.bus, () => ({ agent: "main", turn: 1 }));
    const { after, said } = await turns(() => p.cancel(), () => p.stream(TALK, nothing));
    expect(said).toBe("interrupted");
    expect(after).toBeWithin(0, 12);
    expect(kit.of("model.error")).toMatchObject([{ message: "interrupted" }]);
  });
  test("is whole before the next one of a recording is read", async () => {
    const text = "```js\n/*" + "x".repeat(50) + "\n" + "z\r".repeat(400_000) + "\nshort\n*/ 1\n```";
    const r = await ReplayProvider.ofReplies([text], kit.bus, () => ({ agent: "main", turn: 1 })).stream(TALK, nothing);
    expect([r.text.length, r.text === text, kit.deltas.join("") === text]).toEqual([text.length, true, true]);
  });
});
test("a reply that is only the start of a tag is that text", async () => {
  for (const text of ["<", "<thi"]) {
    const k = new Kit();
    stub.enqueue(sse(chunk(text, "stop") + DONE));
    expect((await k.provider(OPENAI, stub.baseUrl, {}).stream(TALK, nothing)).text).toBe(text);
    expect(k.deltas).toEqual([text]);
  }
});
test("a reply in very many parts leaves no chain of them, at a provider and in the reader", async () => {
  const MANY = 100_000, all = Array.from({ length: MANY }, (_, i) => `w${i}\n`).join("").length, enc = new TextEncoder();
  for (const kind of [ANTHROPIC, OPENAI]) {
    const p = new Kit().provider(kind, stub.baseUrl, {}), end = new ReplyEnd(nothing);
    let held = 0;
    const body = async function* (): AsyncGenerator<Uint8Array> {
      const before = objects();
      for (let i = 0; i < MANY; i += 1000) {
        const some = Array.from({ length: 1000 }, (_, j) => `w${i + j}\n`);
        yield enc.encode(some.map(t => kind === ANTHROPIC ? `data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(t)}}}\n\n` : chunk(t)).join(""));
      }
      held = objects() - before;
      yield enc.encode(kind === ANTHROPIC ? 'data: {"type":"message_stop"}\n\n' : DONE);
    };
    const r = await p.parse(body(), t => end.feed(t), nothing, TALK);
    expect([r.text.length, end.text.length]).toEqual([all, all]);
    // A chain or a list of them would be 100,000 each.
    expect(held, kind).toBeLessThan(MANY / 10);
  }
}, 30_000);
describe("what a closed reply counts", () => {
  const closed = async (kind: string, stream: string, req = TALK): Promise<Fields> => {
    const k = new Kit();
    stub.enqueue(hanging(stream, HOLD));
    await k.provider(kind, stub.baseUrl, {}).stream(req, nothing);
    return k.first("model.completed");
  };
  const { reply } = SHAPES[4]!;
  test("where the prompt is the provider's, only the output is an estimate, whatever the caller knows", async () => {
    const done = await closed(ANTHROPIC, anthropic(reply, null), { ...TALK, expected: { tokens: 77_000, cached: 50_000 } });
    expect(done).toMatchObject({ inputTokens: 1000, cacheReadTokens: 900, usageEstimated: true });
    expect(done).not.toHaveProperty("inputEstimated");
  });
  test("where it isn't, what the caller knows stands, and only without that what the text gives, with the cached share that was known", async () => {
    const at = (tokens: number, cached: number, chars = 70): Promise<Fields> => closed(OPENAI, openAi(reply), { ...TALK, messages: [user("x".repeat(chars))], expected: { tokens, cached } });
    expect(await at(20_033, 19_000)).toMatchObject({ inputTokens: 20_033, cacheReadTokens: 19_000, inputEstimated: true, usageEstimated: true });
    expect(await at(500, 400, 7000), "also when the text gives more").toMatchObject({ inputTokens: 500, cacheReadTokens: 400 });
    const text = await at(0, 0, 7000);
    expect(text["inputTokens"]).toBeWithin(2000, 2100);
    expect(text).not.toHaveProperty("cacheReadTokens");
    expect(await at(10, 90_000), "never more than the prompt").toMatchObject({ inputTokens: 10, cacheReadTokens: 10 });
  });
  test("visible thinking is part of the output", async () => {
    const thought = "Let me think. ".repeat(500), line = `data: {"id":"c","object":"chat.completion.chunk","created":1,"model":"m-1","choices":[{"index":0,"delta":{"reasoning_content":"${thought}"},"finish_reason":null}]}\n\n`;
    const [without, with_] = [await closed(OPENAI, openAi(reply)), await closed(OPENAI, line + openAi(reply))].map(d => d["outputTokens"] as number);
    expect(with_! - without!).toBe(2000);
  });
});
test("OpenAI's reasoning tokens are the thinking's", async () => {
  stub.enqueue(sse(chunk("ok", "stop") + `data: {"id":"c","object":"chat.completion.chunk","created":1,"model":"m-1","choices":[],"usage":{"prompt_tokens":12,"completion_tokens":34,"total_tokens":46,"completion_tokens_details":{"reasoning_tokens":30}}}\n\n` + DONE));
  await kit.provider(OPENAI, stub.baseUrl, {}).stream(TALK, nothing);
  expect(kit.first("model.completed")).toMatchObject({ outputTokens: 34, thinkingTokens: 30 });
});
describe("what stays as it is", () => {
  test("a reply with one block, character for character", async () => {
    for (const text of WHOLE) for (const kind of [ANTHROPIC, OPENAI]) for (const size of [1, 7, 1000]) {
      const k = new Kit();
      stub.enqueue(sse(kind === ANTHROPIC ? anthropic(text, {}, size) : openAi(text, size) + DONE));
      const r = await k.provider(kind, stub.baseUrl, {}).stream(TALK, nothing);
      expect([r.text, k.deltas.join("")]).toEqual([text, text]);
      expect(k.first("model.completed")).not.toHaveProperty("endedAt");
    }
  });
  test("a request that isn't a conversation's", async () => {
    for (const kind of [ANTHROPIC, OPENAI]) {
      const { reply } = SHAPES[0]!;
      stub.requests.length = 0;
      stub.enqueue(sse(kind === ANTHROPIC ? anthropic(reply) : openAi(reply) + DONE));
      expect((await kit.provider(kind, stub.baseUrl, {}).stream(REQ, nothing)).text).toBe(reply);
      expect(parse(stub.requests[0]!.body)).not.toHaveProperty("stop_sequences");
    }
  });
  test("OpenAI-compatible servers are sent no stop", async () => {
    stub.enqueue(sse(openAi("ok") + DONE));
    await kit.provider(OPENAI, stub.baseUrl, {}).stream(TALK, nothing);
    expect(parse(stub.requests[0]!.body)).not.toHaveProperty("stop");
  });
});
