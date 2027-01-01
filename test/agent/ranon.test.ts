// Spec 264: what the agents' loop makes of a reply that went on after its first block, and of one that ran to its limit without text.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { cutOff } from "../../src/agent/agentloop.ts";
import { create } from "../../src/llm/modelproviders.ts";
import { parse as settings } from "../../src/config/settings.ts";
import { RESULT_LINE, STOP_SEQUENCES } from "../../src/llm/replyend.ts";
import { ModelProvider, reply as whole, type ChatReply, type ChatRequest, type OnDelta } from "../../src/llm/modelprovider.ts";
import type { Fields } from "../../src/events/json.ts";
import { allowAll } from "../../src/security/permissions.ts";
import { cleanUp, exists, file } from "../support/help.ts";
import { anthropic, openAi } from "../support/ranon.ts";
import { chunk } from "../support/streams.ts";
import { hanging, json, sse, StubModel, type Reply } from "../support/stubmodel.ts";
import { objects } from "../support/holds.ts";
import { js, open, type Opened } from "./opened.ts";

afterEach(cleanUp);
const NEXT = "\n\nNote: your reply was ended where its second code block began, as only the first one runs. Send the next one after you have read this result. If it was an answer for the user, they saw nothing from there on: write it again, with another label than js.";
const MADE_UP = "\n\nNote: your reply was ended where you wrote \"Result of your code:\" yourself. The result is only what this message says.";
const LIMIT = "the reply reached maxTokens (8192) without text";

describe("a reply that went on after its first block", () => {
  test("the first block runs, nothing after it stays, and the model hears why", async () => {
    await using s = await open({ replies: ["```js\n'first'\n```\nand\n```js\n'second'\n```\n```js\n'third'\n```", js("'second'"), "done"] });
    expect(await s.turn("go")).toMatchObject({ stopReason: "done", steps: 2 });
    expect(s.asked(1)).toContain("first");
    expect(s.asked(1)).toEndWith(NEXT);
    expect(s.asked(2)).not.toContain("Note:");
    expect(s.loop.conversation[1]!.content).toBe("```js\n'first'\n```\nand");
    expect(JSON.stringify(s.events)).not.toContain("third");
  });
  test("a made-up result never gets into the conversation", async () => {
    await using s = await open({ replies: [js("'real'") + "\n\nResult of your code:\nmade up\n\nSo it is made up.", "It is real."] });
    await s.turn("go");
    expect(s.asked(1)).toContain("real");
    expect(s.asked(1)).toEndWith(MADE_UP);
    expect(JSON.stringify([s.loop.conversation, s.events])).not.toContain("made up");
  });
  test("the note is never cut", async () => {
    await using s = await open({ settings: '{"timeouts":{"outputChars":100}}', replies: ["```js\n'x'.repeat(1000) + 'END'\n```\n```js\n'next'\n```", "ok"] });
    await s.turn("big");
    expect(s.asked(1)).toEndWith("END" + NEXT);
  });
});
describe("a reply that a stop sequence cut off too early", () => {
  /** A README with fences in a longer fence, as far as the first of its own; it would run and write a file as it is. */
  const half = "Writing.\n\n````js\napi.writeFile('half.txt', '')\n/*\n", cut = { reply: half, stopReason: "stop_sequence", stopSequence: STOP_SEQUENCES[1]! };
  test("nothing of it runs, the model is asked for the whole, and the turn goes on without stop sequences", async () => {
    await using s = await open({ replies: [cut, "````js\n'whole'\n````", "done", "again"], gate: allowAll });
    expect(await s.turn("go")).toMatchObject({ stopReason: "done", steps: 1, reply: "done" });
    expect(s.asked(1)).toBe("Your last reply was cut off by mistake, at a place that looked like its second code block. Nothing of it ran. Send it again, whole.");
    expect(s.of("loop.nudged")).toEqual([{ reason: "the reply was cut off too early", attempt: 1 }]);
    expect(s.of("model.completed")[0]).toMatchObject({ endedAt: "sequence" });
    expect(exists(join(s.root, "half.txt"))).toBeFalse();
    await s.turn("more");
    expect(s.replay.requests.map(r => [r.oneBlock, r.noStops ?? false])).toEqual([[true, false], [true, true], [true, true], [true, false]]);
  });
  test("the model hears what was met", () => {
    expect(cutOff(STOP_SEQUENCES.at(-1)!)).toContain(`at a line "${RESULT_LINE}".`);
    for (const s of STOP_SEQUENCES.slice(0, -1)) expect(cutOff(s)).toContain("its second code block.");
  });
  test("however often a provider says so, once a turn: then the reply counts as it is", async () => {
    class Stops extends ModelProvider {
      readonly provider = "p";
      readonly model = "m";
      asked = 0;
      async stream(_: ChatRequest, onDelta: OnDelta): Promise<ChatReply> {
        const text = ++this.asked > 9 ? "Enough." : js("'ran'");
        onDelta(text);
        return whole({ text, stopReason: "stop_sequence", stopSequence: STOP_SEQUENCES[0]!, endedAt: this.asked > 9 ? null : "sequence" });
      }
    }
    const model = new Stops();
    await using s = await open({ provider: () => model, settings: '{"agent":{"maxSteps":4}}' });
    expect(await s.turn("go")).toMatchObject({ stopReason: "max_steps", steps: 4 });
    expect(model.asked).toBe(6);
    expect(s.of("loop.nudged")).toHaveLength(1);
  });
  test("a compaction is a request of another kind", async () => {
    await using s = await open({ replies: ["one", "a summary"] });
    await s.turn("go");
    await s.loop.compact();
    expect(s.replay.requests.map(r => r.oneBlock ?? false)).toEqual([true, false]);
  });
});
describe("a reply at its limit without text", () => {
  const empty = { reply: "", stopReason: "max_tokens", outputTokens: 8192 }, claims = { maxTokens: 8192 };
  test("the user is told", async () => {
    await using s = await open({ replies: [empty], claims });
    expect(await s.turn("go")).toMatchObject({ reply: "", stopReason: "no_action", error: LIMIT });
    expect(s.of("turn.completed")).toMatchObject([{ error: LIMIT }]);
    expect(s.loop.conversation.every(m => m.content !== ""), "a provider refuses an empty message").toBeTrue();
  });
  test("blank lines are no text, and words are", async () => {
    await using s = await open({ replies: [{ ...empty, reply: "\n\n  \n" }, { ...empty, reply: "Half a sen" }], claims });
    expect(await s.turn("go")).toMatchObject({ stopReason: "no_action", error: LIMIT });
    expect(await s.turn("go")).toMatchObject({ stopReason: "done", reply: "Half a sen" });
  });
  test("so is the agent that waits for it", async () => {
    await using s = await open({ replies: [js("api.spawnAgent({task: 'review'})"), empty, "It gave nothing."], claims });
    await s.turn("go");
    expect(s.asked(2)).toContain(LIMIT);
  });
});

describe("a reply cut off at its limit", () => {
  const claims = { maxTokens: 4000 }, cut = (reply: string): Fields => ({ reply, stopReason: "max_tokens", outputTokens: 4000 });
  test("a subagent's report says so, in the foreground and in the background", async () => {
    await using s = await open({ replies: [js("api.spawnAgent({task: 'review'})"), cut("First, the parser is"), "I see.", js("api.spawnAgent({task: 'review', background: true})"), cut("Second, the"), cut("Second, the"), "Too short."],
      claims, gate: allowAll });
    await s.turn("go");
    expect(s.asked(2)).toContain('"status":"done","reply":"First, the parser is"');
    expect(s.asked(2)).toContain('"error":"the reply was cut off at maxTokens (4000)"');
    await s.turn("again");
    expect(await s.session.subagents!.awaitFinished()).toBeTrue();
    expect(s.session.subagents!.drainFinished()).toContain("Second, the [error: the reply was cut off at maxTokens (4000)]");
  });
  test("a whole report says nothing of it", async () => {
    await using s = await open({ replies: [js("api.spawnAgent({task: 'review'})"), "All good.", "I see."], claims });
    await s.turn("go");
    expect(s.asked(2)).not.toContain('"error"');
  });
  test("code cut off in its block: why nothing ran, or that its start did", async () => {
    const PARTS = ". Write a long file in parts, one part in each reply.", INSIDE = "\n\nNote: your reply reached maxTokens (4000) inside its code block, so the code was cut off";
    await using s = await open({ replies: [cut("```js\napi.writeFile('a.txt', `one\ntwo"), cut("```js\nconsole.log('began');\n"), cut(js("'whole'")), "```js\n'unclosed'", "done"], claims, gate: allowAll });
    await s.turn("go");
    expect(s.asked(1)).toEndWith(INSIDE + ", which is why nothing ran" + PARTS);
    expect(exists(join(s.root, "a.txt"))).toBeFalse();
    expect(s.asked(2)).toContain("began");
    expect(s.asked(2)).toEndWith(INSIDE + "; at most what came before that ran" + PARTS);
    for (const i of [3, 4]) expect(s.asked(i)).not.toContain("Note:");
  });
  test("a SyntaxError of code that ran doesn't say that nothing ran", async () => {
    await using s = await open({ replies: ["new RegExp('(')", "BigInt('x')", "JSON.parse('{')"].map((c, i) => cut(`\`\`\`js\napi.writeFile('${i}.txt', 'x');\n${c};\n`)).concat(cut("done")), claims, gate: allowAll });
    await s.turn("go");
    for (const i of [0, 1, 2]) {
      expect(exists(join(s.root, i + ".txt"))).toBeTrue();
      expect(s.asked(i + 1)).toContain("SyntaxError");
      expect(s.asked(i + 1)).toContain("; at most what came before that ran.");
    }
  });
  test("the main agent's own answer is done, and its event says that it was cut off", async () => {
    await using s = await open({ replies: [cut("It is"), "Whole."], claims });
    expect(await s.turn("go")).toMatchObject({ stopReason: "done", error: null, cutOff: "the reply was cut off at maxTokens (4000)" });
    await s.turn("again");
    expect(s.of("turn.completed").map(e => e["cutOff"])).toEqual(["the reply was cut off at maxTokens (4000)", undefined]);
  });
});
test("a reply without text that ends as it should leaves no empty message either", async () => {
  await using s = await open({ replies: [{ reply: "", stopReason: "end_turn" }, "Hello."] });
  expect(await s.turn("go")).toMatchObject({ stopReason: "done", reply: "" });
  await s.turn("more");
  expect(s.replay.requests[1]!.messages.map(m => m.content)).toEqual(["go", "(This reply had no text.)", "more"]);
});

describe("with a provider and its server", () => {
  /** A session whose model is a real provider that asks `stub`. */
  async function serving(kind: string, stub: StubModel, replies: readonly Reply[], profile: Fields = {}): Promise<Opened> {
    // Anthropic is asked for the model's context first.
    stub.enqueue(...kind === "anthropic" ? [json(404, "{}")] : [], ...replies);
    const { models } = settings(JSON.stringify({ models: { p: { provider: kind, model: "m-1", apiKeyEnv: "K", contextWindow: 30_000, maxTokens: 1000, retries: 0,
      baseUrl: stub.baseUrl + (kind === "anthropic" ? "" : "/v1"), ...profile } } }), "test");
    return open({ gate: allowAll, before: ({ home }) => { file(join(home, ".jharness/network.rules"), "default deny\nallow 127.0.0.1\n"); }, provider: (bus, origin) => create(models.resolve("p"), bus, origin, () => "key", {}) });
  }
  const bodies = (stub: StubModel): Fields[] => stub.requests.filter(r => r.method === "POST").map(r => JSON.parse(r.body) as Fields);
  const usage = (n: number, cached = 0): string => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m-1", choices: [], usage:
    { prompt_tokens: n, completion_tokens: 10, total_tokens: n + 10, prompt_tokens_details: { cached_tokens: cached } } })}\n\ndata: [DONE]\n\n`;
  const ON = hanging(openAi(js("2") + "\n\nAnd:\n\n" + js("3")), 60_000);

  test("the request after a cut that came too early has no stop sequences, and the next turn's has them again", async () => {
    using stub = new StubModel();
    const good = "````js\n'whole'\n````";
    await using s = await serving("anthropic", stub, [anthropic("````js\n/*\n", { reason: "stop_sequence", sequence: STOP_SEQUENCES[1]! }), anthropic(good), anthropic("done"), anthropic("again")].map(t => sse(t)));
    expect(await s.turn("go")).toMatchObject({ stopReason: "done", reply: "done", steps: 1 });
    await s.turn("more");
    expect(bodies(stub).map(b => "stop_sequences" in b)).toEqual([true, false, false, true]);
  });
  test("an estimate never takes the context's count down, and it stays an estimate until the server counts again", async () => {
    using stub = new StubModel();
    await using s = await serving("openai-compatible", stub, [sse(chunk(js("1")) + chunk(null, "stop") + usage(20_000, 18_000)), ON, sse(chunk("done", "stop") + usage(20_100))]);
    const seen: [number, boolean][] = [];
    s.bus.subscribe(e => { if (e.type === "loop.result") queueMicrotask(() => { const c = s.loop.context(); seen.push([c.tokens, c.estimated]); }); });
    await s.turn("go");
    const [, estimated] = s.of("model.completed");
    expect(estimated).toMatchObject({ usageEstimated: true, inputEstimated: true, cacheReadTokens: 18_000 });
    expect(estimated!["inputTokens"]).toBeWithin(20_010, 20_200);
    expect(seen[1]![0]).toBeGreaterThan(20_000);
    expect(seen.map(([, e]) => e)).toEqual([false, true]);
    expect(s.loop.context()).toMatchObject({ tokens: 20_110, estimated: false });
    expect(s.of("turn.completed")[0]).not.toHaveProperty("contextEstimated");
  });
  test("thinking that the user saw doesn't pile up in it", async () => {
    using stub = new StubModel();
    const thought = `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m-1", choices: [{ index: 0, delta: { reasoning_content: "Let me think. ".repeat(1000) }, finish_reason: null }] })}\n\n`;
    for (const first of [[], [sse(chunk(js("1")) + chunk(null, "stop") + usage(9000))]]) {
      await using s = await serving("openai-compatible", stub, [...first, ...Array.from({ length: 5 }, () => ({ ...ON, body: thought + ON.body })), sse(chunk("done", "stop") + "data: [DONE]\n\n")], { contextWindow: 200_000 });
      await s.turn("go");
      const [one, ...more] = s.of("model.completed").filter(e => e["inputEstimated"] === true).map(e => e["inputTokens"] as number);
      expect(more).toHaveLength(4);
      // Each step adds the reply, its result and the note: some 100 tokens, where the thinking has 4,000.
      expect(more.at(-1)! - one!).toBeWithin(100, 1200);
      expect(s.of("model.completed").at(-2)!["outputTokens"], "it was paid for").toBeGreaterThan(4000);
    }
  });
  test("the cached share is forgotten with /clear, /undo and another model", async () => {
    const cached = { reply: "ok", inputTokens: 5000, outputTokens: 10, cacheReadTokens: 4000 };
    await using s = await open({ replies: Array<Fields>(8).fill(cached) });
    const next = async (): Promise<number> => { await s.turn("go"); return s.replay.requests.at(-1)!.expected!.cached; };
    expect([await next(), await next()]).toEqual([0, 4000]);
    await s.loop.clear();
    expect(await next(), "/clear").toBe(0);
    s.loop.useProvider(s.loop.provider);
    expect(await next(), "another model").toBe(0);
    await s.loop.undo();
    expect(await next(), "/undo").toBe(0);
    expect(await next()).toBe(4000);
  });
  test("so a context that fills up is compacted", async () => {
    using stub = new StubModel();
    // 80 % of 27,500 tokens: 21,500 are under it, and the 4,000 characters of the ended reply's result pass it.
    await using s = await serving("openai-compatible", stub, [sse(chunk(js("1")) + chunk(null, "stop") + usage(21_500)), hanging(openAi(js("'x'.repeat(4000)") + "\n\nAnd:\n\n" + js("3")), 60_000),
      sse(chunk("A summary.", "stop") + usage(900)), sse(chunk("done", "stop") + usage(1000))], { contextWindow: 28_500 });
    expect(await s.turn("go")).toMatchObject({ stopReason: "done", steps: 2 });
    expect(s.of("context.compacted")).toMatchObject([{ reason: "window" }]);
  });
  test("a turn that ends on an estimate says so", async () => {
    using stub = new StubModel();
    await using s = await serving("openai-compatible", stub, [sse(chunk(js("1")) + chunk(null, "stop") + usage(5000)), ON]);
    expect(await s.turn("go")).toMatchObject({ stopReason: "error" });
    expect(s.of("turn.completed")[0]).toMatchObject({ contextEstimated: true });
  });
});
test("the loop keeps no chain of a reply's parts", async () => {
  let held = 0;
  class Small extends ModelProvider {
    readonly provider = "p";
    readonly model = "m";
    async stream(_: ChatRequest, onDelta: OnDelta): Promise<ChatReply> {
      const before = objects();
      for (let i = 0; i < 100_000; i++) onDelta("w" + i);
      held = objects() - before;
      return whole({ text: "done", stopReason: "end_turn" });
    }
  }
  await using s = await open({ provider: () => new Small() });
  expect(await s.turn("go")).toMatchObject({ stopReason: "done" });
  expect(held).toBeLessThan(10_000);
});
