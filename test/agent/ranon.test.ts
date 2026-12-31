// Spec 264: what the agents' loop makes of a reply that went on after its first block, and of one that ran to its limit without text.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { CUT_OFF } from "../../src/agent/agentloop.ts";
import { allowAll } from "../../src/security/permissions.ts";
import { cleanUp, exists } from "../support/help.ts";
import { js, open } from "./opened.ts";

afterEach(cleanUp);
const NEXT = "\n\nNote: your reply was ended where its second code block began, as only the first one runs. Send the next one after you have read this result.";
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
  const half = "Writing.\n\n````js\napi.writeFile('half.txt', '')\n/*\n```\n\n```js\n", cut = { reply: half, stopReason: "stop_sequence" };
  test("nothing of it runs, the model is asked for the whole, and the turn goes on without stop sequences", async () => {
    await using s = await open({ replies: [cut, "````js\n'whole'\n````", "done", "again"], gate: allowAll });
    expect(await s.turn("go")).toMatchObject({ stopReason: "done", steps: 1, reply: "done" });
    expect(s.asked(1)).toBe(CUT_OFF);
    expect(s.of("loop.nudged")).toEqual([{ reason: "the reply was cut off too early", attempt: 1 }]);
    expect(s.of("model.completed")[0]).toMatchObject({ endedAt: "sequence" });
    expect(exists(join(s.root, "half.txt"))).toBeFalse();
    await s.turn("more");
    expect(s.replay.requests.map(r => [r.oneBlock, r.noStops ?? false])).toEqual([[true, false], [true, true], [true, true], [true, false]]);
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
