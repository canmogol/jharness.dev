// The agent loop: turns and steps, compaction, what a stop leaves and says.
import { afterEach, describe, expect, test } from "bun:test";
import { COMPACT_INSTRUCTIONS, COMPACT_SYSTEM, SUMMARY_ACK, SUMMARY_PREFIX, threshold, thresholdReason, UNRUN_PREFIX, windowThreshold,
  type AgentLoop, type ContextUsage } from "../../src/agent/agentloop.ts";
import { estimate, RESULT_PREFIX } from "../../src/agent/oldresults.ts";
import { find } from "../../src/agent/jsblocks.ts";
import { KEPT } from "../../src/agent/turnstop.ts";
import { WRITE_1H, type ModelPrice } from "../../src/config/modelprice.ts";
import type { EventBus, Origin } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { strip } from "../../src/events/paths.ts";
import { ModelException, ModelProvider, reply, systemText, type ChatReply, type ChatRequest, type OnDelta } from "../../src/llm/modelprovider.ts";
import { ReplayProvider } from "../../src/llm/replay.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { allowAll, Caller, Unattended, type Prompter } from "../../src/security/permissions.ts";
import { cleanUp, exists } from "../support/help.ts";
import { refusal } from "./help.ts";
import { js, open, type Opened, type Setup } from "./opened.ts";

afterEach(cleanUp);
const yes: Prompter = async () => ({ answer: "once" });
const roles = (r: ChatRequest): string[] => r.messages.map(m => m.role);

describe("AgentLoopTest", () => {
  test("runsTheBlockAndSendsTheResultBack", async () => {
    await using s = await open({ replies: ["Let me read it.\n```js\napi.readFile('src/App.java')\n```", "The answer method returns 41."] });
    const from = s.events.length, r = await s.turn("What does answer return?");
    expect(r).toMatchObject({ stopReason: "done", steps: 1, reply: "The answer method returns 41." });
    expect(s.asked(1)).toStartWith(RESULT_PREFIX);
    expect(s.asked(1)).toContain("return 41");
    expect(systemText(s.replay.requests[0]!.system)).toContain("declare const api");
    const own = s.events.slice(from);
    expect(own.map(e => e.type).filter(t => /^(turn|loop)\./.test(t))).toEqual(["turn.started", "loop.code", "loop.result", "turn.completed"]);
    expect(own.every(e => e.turn === 1)).toBeTrue();
  });
  test("errorsGoBackWithLineNumbersAndTheNextStepIsFresh", async () => {
    await using s = await open({ replies: ["```js\nglobalThis.left = 1;\nconst a = 1;\nnull.x;\n```", js("typeof left"), "ok"] });
    expect((await s.turn("go")).steps).toBe(2);
    expect(s.asked(1)).toContain("Error at line 3");
    expect(s.asked(2)).toContain("Result: undefined");
    const [first, second] = s.of("loop.result");
    expect(first).toMatchObject({ status: "error", line: 3, error: expect.stringMatching(/\S/) });
    expect(second).not.toHaveProperty("error");
    expect(second).not.toHaveProperty("line");
  });
  test("limitsGoBackWithTheLimitName", async () => {
    await using s = await open({ settings: '{"sandbox":{"main":{"sandbox.MaxCPUTime":"1s"}}}', replies: [js("while (true) {}"), "stopping"] });
    await s.turn("spin");
    expect(s.asked(1)).toContain("sandbox.MaxCPUTime");
    expect(s.of("loop.result")).toMatchObject([{ status: "limit", error: expect.any(String) }]);
  });
  test("codeThatDidntRunGetsTwoReminders", async () => {
    const miss = "const r = api.readFile('src/App.java');\nr.length\n```\n```";
    await using s = await open({ replies: [miss, "```ts\napi.readFile('src/App.java').length\n```", js("api.readFile('src/App.java').length"),
      "It has 47 characters.", "api.readFile('src/App.java')", miss, miss, "spare"] });
    const r = await s.turn("How long is App.java?");
    expect(r, "a reminder isn't a step").toMatchObject({ stopReason: "done", steps: 1, reply: "It has 47 characters.", error: null });
    expect(s.asked(1)).toStartWith(UNRUN_PREFIX + "code outside a code block)");
    expect(s.asked(2)).toStartWith(UNRUN_PREFIX + "a code block marked ts, not js)");
    expect(s.of("loop.nudged")).toEqual([{ reason: "code outside a code block", attempt: 1 }, { reason: "a code block marked ts, not js", attempt: 2 }]);
    expect(s.of("loop.code")[0], "a js block of its own").not.toHaveProperty("fence");
    const why = "the last reply's code didn't run: code outside a code block";
    expect(await s.turn("And now?")).toMatchObject({ stopReason: "no_action", error: why, steps: 0 });
    expect(s.of("loop.nudged"), "two a turn").toHaveLength(4);
    expect(s.of("turn.completed").at(-1)).toMatchObject({ stopReason: "no_action", error: why });
    expect(s.replay.remaining).toBe(1);
  });
  test("remindersCountAgainAfterARun", async () => {
    const miss = "```\napi.readFile('src/App.java')\n```";
    await using s = await open({ replies: [miss, miss, js("1"), miss, miss, js("2"), miss, miss, miss, "spare"] });
    expect(await s.turn("go"), "after steps too, when the last reply's code never ran").toMatchObject({ stopReason: "no_action", steps: 2 });
    expect(s.of("loop.nudged").map(e => e["attempt"])).toEqual([1, 2, 1, 2, 1, 2]);
  });
  test("anAnswerAfterAReminderIsDone", async () => {
    await using s = await open({ replies: ["```\napi.readFile('src/App.java')\n```", "That was only an example."] });
    expect(await s.turn("How do I read a file?")).toMatchObject({ stopReason: "done", steps: 0 });
    expect(s.of("loop.nudged")).toHaveLength(1);
  });
  test("anAnswerAboutTheUsersOwnApiIsDone", async () => {
    await using s = await open({ replies: ["Your client is called like this:\n```ts\nconst users = await api.get('/users');\n```", "spare"] });
    expect((await s.turn("How do I call our client?")).stopReason).toBe("done");
    expect(s.of("loop.nudged")).toEqual([]);
    expect(s.replay.remaining).toBe(1);
  });
  test("codeWithoutItsOpeningLineRuns", async () => {
    await using s = await open({ replies: ["I'll read it.\nconst t = api.readFile('src/App.java');\nt.split('\\n')[0]\n```", "const t = = api.readFile('src/App.java');\n```",
      "It starts with class App."] });
    expect(await s.turn("How does it start?")).toMatchObject({ stopReason: "done", steps: 2 });
    expect(s.asked(1)).toStartWith(RESULT_PREFIX);
    expect(s.asked(1)).toContain("class App {");
    expect(s.asked(2), "code that doesn't parse fails as in any block").toContain("SyntaxError");
    expect(s.of("loop.nudged")).toEqual([]);
    expect(s.of("loop.code").map(e => e["fence"])).toEqual(["missing", "missing"]);
    expect(s.of("loop.code")[0]!["lines"], "without the prose").toBe(2);
  });
  test("proseAboutCodeEndsTheTurn", async () => {
    await using s = await open({ replies: ["I read it with api.readFile and it returns 41."] });
    expect((await s.turn("go")).stopReason).toBe("done");
    expect(s.of("loop.nudged")).toEqual([]);
  });
  test("stopsAtMaxSteps", async () => {
    await using s = await open({ settings: '{"agent":{"maxSteps":2}}', replies: [js("1"), js("2"), js("3")] });
    expect(await s.turn("loop")).toMatchObject({ stopReason: "max_steps", steps: 2, error: "the turn reached agent.maxSteps (2)" });
    expect(s.replay.remaining).toBe(0);
  });
  test("modelErrorsEndTheTurn", async () => {
    await using s = await open({ replies: [js("1")] });
    expect(await s.turn("go")).toMatchObject({ stopReason: "error", error: expect.stringContaining("no more replies") });
    expect(s.of("turn.completed")).toMatchObject([{ stopReason: "error" }]);
  });
  test("resultsAreCapped", async () => {
    await using s = await open({ settings: '{"timeouts":{"outputChars":100}}', replies: [js("'x'.repeat(1000) + 'END'"), "ok"] });
    await s.turn("big");
    expect(s.asked(1)).toContain("characters cut");
    expect(s.asked(1)).toEndWith("END");
    expect(s.asked(1).length).toBeLessThan(200);
  });
  test("laterBlocksDontRunAndTheModelIsTold", async () => {
    await using s = await open({ replies: ["```js\n'first'\n```\nand\n```js\n'second'\n```\n```javascript\n'third'\n```", js("'second'"), "done"] });
    expect(await s.turn("go")).toMatchObject({ stopReason: "done", steps: 2 });
    expect(s.asked(1)).toContain("first");
    expect(s.asked(1)).not.toContain("third");
    expect(s.asked(1)).toEndWith("\n\nNote: your reply had 2 more js block(s) after the first; they did not run. Send the next one in your next reply.");
    expect(s.asked(2)).not.toContain("Note:");
    const [first, second] = s.of("loop.code");
    expect(first).toMatchObject({ ignoredBlocks: 2 });
    expect(second).not.toHaveProperty("ignoredBlocks");
  });
  test("theNoteIsNeverCut", async () => {
    await using s = await open({ settings: '{"timeouts":{"outputChars":100}}', replies: ["```js\n'x'.repeat(1000) + 'END'\n```\n```js\n'next'\n```", "ok"] });
    await s.turn("big");
    expect(s.asked(1)).toContain("characters cut");
    expect(s.asked(1)).toContain("END\n\nNote: your reply had 1 more js block(s)");
    expect(s.asked(1)).toEndWith("Send the next one in your next reply.");
  });
  test("conversationAndTurnNumbersCarryAcrossTurns", async () => {
    await using s = await open({ replies: ["first answer", "second answer"] });
    await s.turn("one");
    const deltas: string[] = [];
    await s.turn("two", { onDelta: d => deltas.push(d) });
    expect(deltas).toEqual(["second answer"]);
    expect(s.loop.conversation).toHaveLength(4);
    expect(s.replay.requests[1]!.messages).toHaveLength(3);
    expect(s.events.filter(e => e.type === "turn.started").map(e => e.turn)).toEqual([1, 2]);
  });
  test("codeInThinkingNeverRuns", async () => {
    await using s = await open({ replies: [{ thinking: "Plan:\n```js\napi.writeFile('src/App.java', 'gone')\n```\n", reply: "Nothing to change." }] });
    expect(await s.turn("anything?")).toMatchObject({ stopReason: "done", steps: 0 });
    expect(s.of("loop.code")).toEqual([]);
    expect(s.of("model.thinking_delta")).not.toBeEmpty();
    expect(s.of("model.completed")).toMatchObject([{ thinking: expect.stringContaining("api.writeFile") }]);
    expect(JSON.stringify(s.loop.conversation), "thinking is not sent back to the model").not.toContain("api.writeFile");
  });
});

const full = (text: string): Fields => ({ reply: text, inputTokens: 80_000, outputTokens: 100 });
const counted = (text: string, inputTokens: number): Fields => ({ reply: text, inputTokens, outputTokens: 100 });
const compacting = (o: Setup): Promise<Opened> => open({ prompter: yes, claims: { contextWindow: 100_000 }, ...o });

/** Spec 039: the replay claims a window of 100,000 tokens, so a reply that says the request held 80,000 makes the next call compact first. */
describe("CompactionTest", () => {
  test("aFullContextIsSummarizedBeforeTheNextCall", async () => {
    await using s = await compacting({ replies: [full(js("'step one done'")), "The user asked to go; step one ran.", "done"] });
    const before = s.loop.context();
    expect(before).toMatchObject({ estimated: true, window: 100_000 });
    expect(threshold(before)).toBe(80_000);
    expect((await s.turn("go")).stopReason).toBe("done");
    const [, summary, next, ...others] = s.replay.requests;
    expect(others, "the step, the summary, the next step").toEqual([]);
    expect(summary, "spec 066: summaryTokens, with no maxTokens from the replay").toMatchObject({ system: COMPACT_SYSTEM, maxTokens: 4096, cache: false });
    expect(summary!.messages).toHaveLength(1);
    const text = summary!.messages[0]!.content;
    expect(text).toStartWith(strip(COMPACT_INSTRUCTIONS));
    for (const says of ["Keep the summary under about 3,072 words.", "### User or tool result\ngo", "step one done"]) expect(text).toContain(says);
    expect(roles(next!), "the first turn's messages are all in the summary").toEqual(["user", "assistant", "user"]);
    expect(next!.messages[0]!.content).toBe(SUMMARY_PREFIX + "The user asked to go; step one ran.");
    expect(next!.messages[1]!.content).toBe(SUMMARY_ACK);
    expect(next!.messages[2]!.content).toStartWith("go\n\n(Your earlier steps in this turn are in the summary above");
    expect(s.loop.context().tokens, "the context is small again").toBeLessThan(20_000);
    const [c] = s.of("context.compacted");
    expect(c).toMatchObject({ by: "auto", summary: "The user asked to go; step one ran." });
    expect(c!["tokensBefore"]).toBeGreaterThanOrEqual(80_000);
    expect(c!["tokensAfter"]).toBeLessThan(20_000);
    expect(s.of("turn.completed").at(-1)).toMatchObject({ contextWindow: 100_000, contextTokens: expect.any(Number) });
  });
  test("aLaterTurnKeepsItsOwnMessagesAndUndoKeepsTheSummary", async () => {
    await using s = await compacting({ replies: ["hello", full(js("'checked'")), "Summary: said hello, then checked.", "done"] });
    await s.turn("say hello");
    await s.turn("check it");
    const next = s.replay.requests[3]!, summarized = s.replay.requests[2]!.messages[0]!.content;
    expect(roles(next)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(next.messages[2]!.content).toEndWith("check it");
    expect(next.messages[4]!.content).toContain("checked");
    expect(summarized, "only the older turn is summarized").toContain("say hello");
    expect(summarized).not.toContain("check it");
    expect(s.loop.turns).toEqual([2]);
    expect(await refusal(s.loop.rewind(0))).toContain("turns up to 1 were compacted");
    await s.loop.undo();
    expect(s.loop.conversation.map(m => m.role), "undoing the turn keeps the summary of the turns before it").toEqual(["user", "assistant"]);
  });
  test("compactBetweenTurns", async () => {
    await using s = await compacting({ replies: ["hi", "They said hi.", "still here"] });
    expect(await s.loop.compact()).toBe("Nothing to compact yet.");
    await s.turn("hi");
    expect(await s.loop.compact()).toStartWith("Compacted the conversation: about ");
    expect(s.loop.conversation.map(m => m.role)).toEqual(["user", "assistant"]);
    await s.turn("are you there?");
    expect(roles(s.replay.requests[2]!)).toEqual(["user", "assistant", "user"]);
    expect(s.loop.turns).toEqual([2]);
    expect(s.of("context.compacted")).toMatchObject([{ by: "user" }]);
  });
  test("aFailedSummaryLeavesTheConversationAndIsNotRetriedEveryStep", async () => {
    await using s = await compacting({ replies: [full(js("1")), { error: "model overloaded" }, full(js("2")), "done"] });
    expect((await s.turn("go")).stopReason).toBe("done");
    expect(s.replay.requests, "one try, then the turn goes on without a summary").toHaveLength(4);
    expect(s.replay.requests[2]!.messages, "the conversation is unchanged").toHaveLength(3);
    expect(s.of("context.compact_failed")).toMatchObject([{ error: "model overloaded" }]);
    expect(s.of("context.compacted")).toEqual([]);
  });
  test("autoCompactCanBeTurnedOff", async () => {
    await using s = await compacting({ settings: '{"agent": {"autoCompact": false}}', replies: [full(js("1")), "done"] });
    expect((await s.turn("go")).stopReason).toBe("done");
    expect(s.replay.requests).toHaveLength(2);
    expect(s.loop.context().estimated, "the model's own count is used").toBeFalse();
    expect(s.loop.context().tokens).toBeGreaterThanOrEqual(80_100);
  });
  const thoughtOnly = { reply: "", thinking: "Let me think about what matters here...", stopReason: "length", outputTokens: 4096 };
  test("aThinkingModelThatRunsOutGetsOneRetryWithMoreRoom", async () => {
    await using s = await compacting({ replies: [full(js("'step one done'")), thoughtOnly, "Step one ran.", "done"] });
    await s.turn("go");
    expect(s.replay.requests.map(r => r.maxTokens), "twice the room").toEqual([0, 4096, 8192, 0]);
    expect(s.replay.requests[3]!.messages[0]!.content).toBe(SUMMARY_PREFIX + "Step one ran.");
    expect(s.of("context.compacted")).toHaveLength(1);
    expect(s.of("context.compact_failed")).toEqual([]);
  });
  test("aSummaryThatNeverComesSaysWhy", async () => {
    await using s = await compacting({ replies: [full(js("'step one done'")), thoughtOnly, thoughtOnly, "done"] });
    await s.turn("go");
    expect(s.of("context.compact_failed")).toEqual([{ by: "auto", attempts: 2, maxTokens: 8192, stopReason: "length", outputTokens: 4096, thinkingChars: 39,
      error: 'the model used all 8,192 tokens thinking and wrote no summary; raise "summaryTokens" or "maxTokens" in the profile, or turn the model\'s ' +
        "thinking off" }]);
  });
  test("anEmptySummaryThatDidNotRunOutIsNotRetried", async () => {
    await using s = await compacting({ replies: [full(js("'step one done'")), "", "done"] });
    await s.turn("go");
    expect(s.replay.requests).toHaveLength(3);
    expect(s.of("context.compact_failed")).toMatchObject([{ error: "the summary was empty (stop reason: replay)", attempts: 1 }]);
  });
  test("summaryTokensSetsTheRequest", async () => {
    await using s = await compacting({ claims: { contextWindow: 100_000, summaryTokens: 6000 }, replies: [full(js("'step one done'")), "Ran.", "done"] });
    await s.turn("go");
    expect(s.replay.requests[1]!.maxTokens).toBe(6000);
    expect(s.replay.requests[1]!.messages[0]!.content).toContain("about 4,500 words");
  });
});

const priced = (input: number, output: number, cacheRead: number, cacheWrite: number): Omit<ModelPrice, "tiers"> =>
  ({ input, output, cacheRead, cacheWrite, cacheWrite1h: input * WRITE_1H });
const HAIKU: ModelPrice = { ...priced(0.1, 0.5, 0.01, 0.125), tiers: [{ above: 100_000, ...priced(0.5, 2.5, 0.05, 0.625) }] };
const usage = (window: number, priceTier: number): ContextUsage =>
  ({ tokens: 0, window, reserve: 0, compactAt: 0.8, autoCompact: true, estimated: true, compactedThrough: 0, priceTier, belowTier: true, letGo: null });
const isSummary = (s: Opened, i: number): boolean => s.replay.requests[i]!.system === COMPACT_SYSTEM;
const summaries = (s: Opened): number => s.replay.requests.filter((_, i) => isSummary(s, i)).length;

/** Spec 204 (D-233): a window of 1,000,000 tokens and a price tier past 100,000, so compaction starts at 95,000 rather than 800,000. */
describe("PriceTierCompactionTest", () => {
  const tiered = (replies: NonNullable<Setup["replies"]>, claims: Setup["claims"] = {}, settings = "{}"): Promise<Opened> =>
    open({ prompter: yes, settings, claims: { contextWindow: 1_000_000, price: HAIKU, ...claims }, replies });
  test("compactsBeforeTheRequestThatWouldPassTheTier", async () => {
    await using s = await tiered([counted(js("'step one done'"), 96_000), "Summary: step one ran.", "done"]);
    const c = s.loop.context();
    expect([windowThreshold(c), threshold(c), thresholdReason(c), c.priceTier]).toEqual([800_000, 95_000, "priceTier", 100_000]);
    expect((await s.turn("go")).stopReason).toBe("done");
    expect(s.replay.requests, "the step, the summary, the next step").toHaveLength(3);
    expect(isSummary(s, 1)).toBeTrue();
    expect(s.of("context.compacted")).toMatchObject([{ by: "auto", reason: "priceTier" }]);
    const [first] = s.of("model.completed");
    expect(first, "96,000 is under the tier").toMatchObject({ priceTier: 0 });
    expect(first).not.toHaveProperty("priceTierAbove");
    expect(first!["costUsd"]).toBeCloseTo((96_000 * 0.1 + 100 * 0.5) / 1e6, 9);
  });
  test("underTheTierNothingCompactsAndALowerWindowThresholdWins", async () => {
    await using s = await tiered([counted(js("'one'"), 90_000), "done"]);
    await s.turn("go");
    expect(s.replay.requests).toHaveLength(2);
    expect(s.of("context.compacted")).toEqual([]);
    expect([threshold(usage(100_000, 100_000)), thresholdReason(usage(100_000, 100_000)), threshold(usage(100_000, 0))]).toEqual([80_000, "window", 80_000]);
  });
  test("anOptedOutProfileKeepsItsContextAndPaysTheTier", async () => {
    await using s = await tiered([counted(js("'one'"), 96_000), counted(js("'two'"), 120_000), "done"], { compactBelowTier: false });
    expect([threshold(s.loop.context()), thresholdReason(s.loop.context())]).toEqual([800_000, "window"]);
    await s.turn("go");
    expect(s.replay.requests, "no summary request").toHaveLength(3);
    expect(s.of("context.compacted")).toEqual([]);
    const passed = s.of("model.completed")[1]!;
    expect(passed).toMatchObject({ priceTier: 1, priceTierAbove: 100_000 });
    expect(passed["costUsd"]).toBeCloseTo((120_000 * 0.5 + 100 * 2.5) / 1e6, 9);
  });
  test("autoCompactOffStillTurnsItOff", async () => {
    await using s = await tiered([counted(js("'one'"), 96_000), "done", "Summary.", "again"], {}, '{"agent": {"autoCompact": false}}');
    await s.turn("go");
    expect(s.replay.requests).toHaveLength(2);
    expect(await s.loop.compact()).toStartWith("Compacted the conversation");
    const [c] = s.of("context.compacted");
    expect(c).toMatchObject({ by: "user" });
    expect(c, "it says what started an automatic one").not.toHaveProperty("reason");
  });
  test("theCompactionRequestStaysUnderTheTier", async () => {
    const price = { ...priced(1, 1, 1, 1), tiers: [{ above: 20_000, ...priced(2, 2, 2, 2) }] };
    for (const compactBelowTier of [true, false]) {
      await using s = await tiered([...Array.from({ length: 15 }, (_, i) => "ok " + i), "Summary."], { price, compactBelowTier },
        '{"agent": {"autoCompact": false}}');
      for (let i = 0; i < 15; i++) await s.turn(`turn ${i} ${"word ".repeat(1400)}`);
      await s.loop.compact();
      const { system, messages } = s.replay.requests.at(-1)!, text = messages[0]!.content, prompt = estimate(systemText(system)) + estimate(text);
      expect(system).toBe(COMPACT_SYSTEM);
      if (compactBelowTier) {
        expect(prompt, "under 20,000 less 5%").toBeLessThan(19_000);
        expect(text).toContain("older messages left out");
      } else {
        expect(prompt, "the window is the only bound").toBeGreaterThan(20_000);
        expect(text).not.toContain("older messages left out");
      }
    }
  });
  test("aTurnIsKeptOnlyWhenItFitsBesideTheSystemPrompt", async () => {
    // Of the 19,000 tokens the summary may take 4,096 and the system prompt about 8,400: a turn of 3,000 fits beside them, one of 9,000 doesn't.
    const price = { ...priced(1, 1, 1, 1), tiers: [{ above: 20_000, ...priced(2, 2, 2, 2) }] };
    for (const [tokens, kept] of [[3_000, true], [9_000, false]] as const) {
      await using s = await tiered(["hello", counted(js("'one'"), 19_500), "Summary: said hello.", "done"], { price });
      await s.turn("hi");
      const prompt = "x".repeat(tokens * 7 / 2);
      await s.turn(prompt);
      const texts = s.replay.requests.at(-1)!.messages.map(m => m.content);
      expect(summaries(s)).toBe(1);
      expect(texts.includes(prompt), `a turn of ${tokens} tokens`).toBe(kept);
      expect(texts.some(t => t.includes("Your earlier steps in this turn are in the summary above"))).toBe(!kept);
    }
  });
  test("aProfilesOwnCompactAtWins", async () => {
    const late = '{"agent": {"compactAt": 0.9}}';
    await using s = await tiered([counted(js("'one'"), 650_000), "Summary.", "done"], { price: null, compactAt: 0.6 }, late);
    expect(s.loop.context().compactAt).toBe(0.6);
    expect([threshold(s.loop.context()), thresholdReason(s.loop.context())]).toEqual([600_000, "window"]);
    await s.turn("go");
    expect(s.replay.requests, "compacted at 60%").toHaveLength(3);
    expect(s.of("context.compacted")).toMatchObject([{ reason: "window" }]);
    await using t = await tiered([counted(js("'one'"), 650_000), "done"], { price: null }, late);
    expect(threshold(t.loop.context()), "without its own, agent.compactAt").toBe(900_000);
    await t.turn("go");
    expect(t.replay.requests).toHaveLength(2);
  });
  const overloaded = { error: "overloaded" };
  test("aFailedCompactionUnderTheTierWaitsForTheNextTurn", async () => {
    await using s = await tiered([counted("hello", 96_000), overloaded, counted(js("'a'"), 97_000), counted(js("'b'"), 103_000), "done", "Summary.", "done again"]);
    await s.turn("hi");
    expect((await s.turn("go")).reply).toBe("done");
    expect(s.replay.requests, "no second try in the same turn").toHaveLength(5);
    expect((await s.turn("more")).reply).toBe("done again");
    expect(isSummary(s, 5), "the next turn tries again").toBeTrue();
    expect(s.of("context.compact_failed")).toHaveLength(1);
    expect(s.of("context.compacted")).toMatchObject([{ by: "auto" }]);
  });
  test("aCompactionThatKeepsFailingIsTriedOnceATurn", async () => {
    await using s = await tiered([counted("hello", 96_000), overloaded, counted(js("'a'"), 108_000), counted(js("'b'"), 120_000), counted(js("'c'"), 132_000), "done",
      overloaded, counted(js("'d'"), 144_000), "done again"]);
    await s.turn("hi");
    await s.turn("go");
    expect(summaries(s), "one try in a turn of four steps").toBe(1);
    await s.turn("more");
    expect(summaries(s), "and one more in the next turn").toBe(2);
    expect(s.of("context.compact_failed")).toHaveLength(2);
  });
  test("underTheTierANewTurnTriesAgain", async () => {
    await using s = await tiered([counted("hello", 96_000), overloaded, counted("ok", 97_000), "Summary.", "done"]);
    for (const p of ["hi", "go"]) await s.turn(p);
    expect((await s.turn("more")).reply).toBe("done");
    expect(isSummary(s, 3)).toBeTrue();
    expect(s.of("context.compacted")).toMatchObject([{ by: "auto" }]);
  });
  test("d077sWaitStays", async () => {
    await using s = await tiered([counted("hello", 810_000), overloaded, counted("ok", 811_000), "Summary.", "done"], { price: null });
    for (const p of ["hi", "go", "more"]) await s.turn(p);
    expect(isSummary(s, 3), "it waits for a tenth of the window").toBeFalse();
  });
  test("aModelSwitchClearsTheTiersTry", async () => {
    // eslint-disable-next-line prefer-const -- the class below uses it before it is there
    let loop: AgentLoop;
    class Switching extends ReplayProvider {
      override async stream(r: ChatRequest, onDelta: OnDelta): Promise<ChatReply> {
        const x = await super.stream(r, onDelta);
        // The user switches models while the turn's first step runs.
        if (this.requests.length === 3) loop.useProvider(this);
        return x;
      }
    }
    let model!: Switching;
    await using s = await open({ provider: (bus, origin) => model = new Switching([counted("hello", 96_000), overloaded, counted(js("'a'"), 97_000),
      { reply: "Summary." }, { reply: "done" }], bus, origin, { contextWindow: 1_000_000, price: HAIKU }) });
    loop = s.loop;
    await s.turn("hi");
    expect((await s.turn("go")).reply).toBe("done");
    expect(model.requests.map(r => r.system === COMPACT_SYSTEM), "the turn's try, which failed, and after the switch another").toEqual([false, true, false, true, false]);
    expect(s.of("context.compacted")).toMatchObject([{ by: "auto" }]);
  });
  test("aLargeCurrentTurnIsSummarizedUnderTheTier", async () => {
    await using s = await tiered([counted("hello", 5000), "Summary.", "done"]);
    await s.turn("hi");
    await s.turn("word ".repeat(68_600));
    expect(isSummary(s, 1)).toBeTrue();
    expect(s.asked(2).length, "the turn's prompt is cut, not kept whole").toBeLessThan(10_000);
    const [c] = s.of("context.compacted");
    expect(c!["tokensBefore"]).toBeGreaterThanOrEqual(95_000);
    expect(c!["tokensAfter"]).toBeLessThan(95_000);
  });
  test("aCurrentTurnThatFitsUnderTheTierIsKeptWhole", async () => {
    const log = "line ".repeat(21_000);
    await using s = await tiered([counted("hello", 70_000), "Summary.", "done"]);
    await s.turn("hi");
    await s.turn(log);
    expect(isSummary(s, 1)).toBeTrue();
    expect(s.asked(2) === log, "the log is kept whole").toBeTrue();
    expect(s.of("context.compacted")[0]!["tokensAfter"]).toBeLessThan(95_000);
  });
  test("aFailedTierTryLeavesTheWindowThresholdOn", async () => {
    await using s = await tiered([counted("hello", 96_000), overloaded, counted(js("'a'"), 100_000), counted(js("'b'"), 106_000), "Summary.", "done"],
      { contextWindow: 130_000 });
    expect([windowThreshold(s.loop.context()), threshold(s.loop.context())]).toEqual([104_000, 95_000]);
    await s.turn("hi");
    expect((await s.turn("go")).reply).toBe("done");
    expect(s.replay.requests.map((_, i) => isSummary(s, i)), "the tier's try; at 100,000 it is used up; at 106,000 the window's threshold")
      .toEqual([false, true, false, false, true, false]);
    expect(s.of("context.compact_failed")).toHaveLength(1);
    expect(s.of("context.compacted")).toMatchObject([{ reason: "window" }]);
  });
  test("aWorkingTierCompactionCanRunAgainInTheSameTurn", async () => {
    await using s = await tiered([counted(js("'a'"), 96_000), "Summary.", counted(js("'b'"), 97_000), "Summary again.", counted("done", 20_000)]);
    expect((await s.turn("go")).reply).toBe("done");
    expect(summaries(s)).toBe(2);
    expect(s.of("context.compacted")).toHaveLength(2);
    expect(s.of("model.completed").every(e => e["priceTier"] === 0), "no request at the tier").toBeTrue();
  });
});

/** A model whose calls wait for the test; `cancel` ends the one that waits. */
class Held extends ModelProvider {
  readonly provider = "held";
  readonly model = "held";
  readonly calls: { answer: (text: string) => void; open: boolean }[] = [];
  #cut = (): void => {};
  #came = Promise.withResolvers<void>();
  override stream(_: ChatRequest, _delta: OnDelta): Promise<ChatReply> {
    return new Promise((resolve, reject) => {
      const call = { open: true, answer: (text: string): void => { call.open = false; resolve(reply({ text, stopReason: "stop" })); } };
      this.#cut = () => { if (call.open) { call.open = false; reject(new ModelException("cancelled")); } };
      this.calls.push(call);
      this.#came.resolve();
      this.#came = Promise.withResolvers();
    });
  }
  override cancel(): void { this.#cut(); }
  async call(n: number): Promise<Held["calls"][number]> { while (this.calls.length <= n) await this.#came.promise; return this.calls[n]!; }
}

/** Spec 181: Esc stops the turn it was meant for, never the next one. */
describe("InterruptRaceTest", () => {
  test("escNeverReachesTheNextTurn", async () => {
    const model = new Held();
    await using s = await open({ provider: () => model, gate: allowAll });
    const first = s.turn("first"), next = s.turn("queued");
    await model.call(0);
    s.loop.interrupt();
    (await model.call(1)).answer("Done.");
    expect((await first).stopReason, "Esc stopped the first turn").toBe("interrupted");
    expect(await next, "the queued turn ran to its end").toMatchObject({ stopReason: "done", reply: "Done." });
  });
  test("aLateEscNeitherCancelsNorMarksTheNextTurn", async () => {
    const model = new Held();
    await using s = await open({ provider: () => model, gate: allowAll });
    const first = s.turn("first"), next = s.turn("queued"), call = await model.call(0), generation = s.loop.turnGeneration;
    call.answer("First.");
    const second = await model.call(1);
    s.loop.interrupt(generation);
    expect(second.open, "the late Esc didn't cancel the next turn's model call").toBeTrue();
    second.answer("Done.");
    expect((await first).stopReason).toBe("done");
    expect(await next).toMatchObject({ stopReason: "done", reply: "Done." });
  });
  test("Esc is for the provider whose request is under way, also when another was chosen since", async () => {
    const [a, b] = [new Held(), new Held()];
    await using s = await open({ provider: () => a, gate: allowAll });
    const turn = s.turn("go");
    await a.call(0);
    s.loop.useProvider(b);
    s.loop.interrupt();
    expect((await turn).stopReason).toBe("interrupted");
    expect(b.calls).toEqual([]);
  });
  test("Esc at every event ends the turn and starts nothing after it", async () => {
    const replies = [js("api.writeFile('a.txt', 'x'); api.readFile('a.txt')"), counted(js("api.listFiles({})"), 90_000), "Summary.", "done"];
    let seen = 1;
    for (let at = 0; at < seen; at++) {
      await using s = await open({ replies, gate: allowAll, claims: { contextWindow: 100_000 } });
      const from = s.events.length;
      let n = 0, stopped = "";
      s.bus.subscribe(e => { if (n++ === at) { stopped = e.type; s.loop.interrupt(); } });
      const r = await s.turn("go");
      seen = Math.max(seen, n);
      const own = s.events.slice(from).map(e => e.type), after = own.slice(at + 1);
      if (stopped === "turn.completed") expect(r.stopReason).toBe("done");
      else expect(r, `Esc at ${stopped} (${at})`).toMatchObject({ stopReason: "interrupted" });
      expect(own.at(-1)).toBe("turn.completed");
      expect(after.filter(t => t === "model.request" || t === "loop.code" || t === "sandbox.run_started"), `after Esc at ${stopped} (${at})`).toEqual([]);
      expect(own.filter(t => t === "turn.completed")).toHaveLength(1);
    }
    expect(seen).toBeGreaterThan(20);
  }, 60_000);
  test("Esc as a summary ends at its token limit asks for no longer one", async () => {
    await using s = await compacting({ replies: [full(js("1")), { reply: "", stopReason: "max_tokens", inputTokens: 10, outputTokens: 10 }, "A summary.", "done"] });
    let answers = 0;
    s.bus.subscribe(e => { if (e.type === "model.completed" && ++answers === 2) s.loop.interrupt(); });
    expect((await s.turn("go")).stopReason).toBe("interrupted");
    expect(s.replay.requests).toHaveLength(2);
    expect(s.of("context.compacted")).toEqual([]);
  });
  test("a note that went with a message stays when Esc comes before the model answers", async () => {
    const model = new Held();
    await using s = await open({ provider: () => model, gate: allowAll });
    for (const note of ["A note for the model.", ""]) {
      s.loop.notes = () => note;
      const asked = model.calls.length, turn = s.turn("go");
      await model.call(asked);
      s.loop.interrupt();
      expect((await turn).stopReason).toBe("interrupted");
      expect(s.loop.conversation.map(m => m.content), "a message without one is taken back").toEqual(["A note for the model.\n\ngo"]);
      expect(s.of("turn.completed").at(-1)!["unsent"] ?? false).toBe(note === "");
    }
  });
  test("Esc while a long reply is searched for code runs none of it", async () => {
    await using s = await open({ replies: ["```text\n\n```\n".repeat(150_000) + js("1"), "done"], gate: allowAll, claims: { contextWindow: 10_000_000 } });
    // The search pauses at least once in so long a reply, and Esc comes in its first pause.
    s.bus.subscribe(e => { if (e.type === "model.completed") setImmediate(() => s.loop.interrupt()); });
    expect((await s.turn("go")).stopReason).toBe("interrupted");
    expect(s.of("loop.code")).toEqual([]);
  });
  test("Esc while a long reply is searched for code that has no js block asks for no other reply", async () => {
    const text = "```text\n\n```\n".repeat(150_000) + "```\napi.readFile('a.txt')\n```", t0 = performance.now();
    expect(await find(text)).toBeNull();
    // The search for js blocks takes this long, and the one for other code follows it.
    const took = performance.now() - t0;
    await using s = await open({ replies: [text, "again"], gate: allowAll, claims: { contextWindow: 10_000_000 } });
    s.bus.subscribe(e => { if (e.type === "model.completed") setTimeout(() => s.loop.interrupt(), took * 1.4); });
    expect((await s.turn("go")).stopReason).toBe("interrupted");
    expect(s.of("loop.nudged")).toEqual([]);
  });
  test("Esc while a stop hook runs ends the turn without the hook's message", async () => {
    await using s = await open({ replies: ["Finished.", "never"], gate: allowAll });
    s.loop.stopHook = { onStop: async () => { s.loop.interrupt(); return "go on"; }, messages: () => "" };
    expect(await s.turn("go"), "it had finished").toMatchObject({ stopReason: "done", reply: "Finished." });
    expect(s.loop.conversation.at(-1)!.content).toBe("Finished.");
    expect(s.replay.requests).toHaveLength(1);
  });
  test("Esc while a block waits for a reload is an interrupted turn", async () => {
    await using s = await open({ replies: [js("api.writeFile('a.txt', 'x')"), "again"], gate: allowAll });
    const reload = Promise.withResolvers<void>();
    s.session.reloadWhenIdle(() => reload.promise);
    s.bus.subscribe(e => { if (e.type === "loop.code") setTimeout(() => s.loop.interrupt(), 50); });
    const r = await s.turn("go");
    expect(r).toMatchObject({ stopReason: "interrupted", error: null });
    expect(s.of("loop.result")).toMatchObject([{ status: "cancelled" }]);
    expect(s.loop.conversation.at(-1)!.content).toContain("The user stopped this code with Esc.");
    expect(exists(s.root + "/a.txt")).toBeFalse();
    reload.resolve();
    expect(await s.turn("again")).toMatchObject({ stopReason: "done" });
  });
  test("a cancelled loop ends each turn before the model is asked, until it is resumed", async () => {
    await using s = await open({ replies: ["one"] });
    s.loop.cancel();
    expect(await s.turn("a")).toMatchObject({ stopReason: "interrupted", steps: 0, unsent: true });
    s.loop.resume();
    expect(await s.turn("b")).toMatchObject({ stopReason: "done", reply: "one" });
  });
  test("a turn ends with neither the call nor the caller it was started from, and keeps the unattended mark", async () => {
    const cut = new AbortController();
    let seen: unknown;
    class Looks extends Held {
      override async stream(): Promise<ChatReply> {
        seen = [Cancel.cancelled(), Caller.current(), Unattended.active()];
        return reply({ text: "ok", stopReason: "stop" });
      }
    }
    await using s = await open({ provider: () => new Looks() });
    const turn = Cancel.by(cut.signal, () => Caller.as("sub-1", () => Unattended.run("sub-1", () => s.turn("go"))));
    cut.abort();
    expect((await turn).stopReason).toBe("done");
    expect(seen).toEqual([false, "main", true]);
  });
});

/** A provider that fails as an HTTP one does: it waits to retry until it is cancelled or abandoned, gives up, or streams "Hel" and waits. */
class Failing extends ModelProvider {
  readonly provider = "openai-compatible";
  readonly model = "m";
  readonly waiting = Promise.withResolvers<void>();
  requests = 0;
  #end: ((why: string) => void) | null = null;
  constructor(private readonly bus: EventBus, private readonly origin: () => Origin, private readonly how: "wait" | "error" | "stream") { super(); }
  override async stream(_: ChatRequest, onDelta: OnDelta): Promise<ChatReply> {
    this.requests++;
    const its = { provider: this.provider, profile: "qwen" }, publish = (type: Parameters<EventBus["publish"]>[1], body: Fields): void =>
      void this.bus.publish(this.origin(), type, body);
    publish("model.request", { ...its, model: "m", attempt: 1 });
    if (this.how === "error") {
      publish("model.error", { ...its, message: "gave up", server: "localhost:1234", reason: "HTTP 502", attempts: 3 });
      throw new ModelException("openai-compatible returned HTTP 502: bad (gave up after 3 attempts)");
    }
    if (this.how === "stream") {
      onDelta("Hel");
      publish("model.delta", { text: "Hel" });
    } else publish("model.retry", { ...its, model: "m", server: "localhost:1234", attempt: 2, attempts: 3, waitMs: 60_000, reason: "HTTP 502" });
    const ended = Promise.withResolvers<string>();
    this.#end = ended.resolve;
    this.waiting.resolve();
    const why = await ended.promise;
    this.#end = null;
    throw new ModelException(why);
  }
  override get retrying(): boolean { return this.#end !== null && this.how === "wait"; }
  override abandonRetry(): boolean {
    if (!this.retrying) return false;
    this.#end!("stopped waiting to retry: switched to another model");
    return true;
  }
  override cancel(): void { this.#end?.("interrupted"); }
}

describe("TurnStopTest", () => {
  const failing = async (how: "wait" | "error" | "stream"): Promise<[Opened, Failing]> => {
    let f!: Failing;
    const s = await open({ gate: allowAll, provider: (bus, origin) => f = new Failing(bus, origin, how) });
    return [s, f];
  };
  test("retriesRanOutSaysWhatFailedAndTakesTheMessageBack", async () => {
    const [opened] = await failing("error");
    await using s = opened;
    expect(await s.turn("What is the status?")).toMatchObject({ stopReason: "error", unsent: true, after: KEPT,
      notice: "qwen at localhost:1234 isn't answering properly (HTTP 502), after 3 attempts. Check the server, or switch with /model NAME." });
    expect(s.loop.conversation, "the message left the conversation").toEqual([]);
    expect(s.loop.turns, "nothing to undo").toEqual([]);
    expect(s.of("turn.completed")).toMatchObject([{ unsent: true, stoppedAt: "model", notice: expect.stringMatching(/Your message is kept to send again\.$/) }]);
  });
  test("escWhileWaitingToRetry", async () => {
    const [opened, f] = await failing("wait");
    await using s = opened;
    const turn = s.turn("hi");
    await f.waiting.promise;
    expect(s.loop.retrying).toBeTrue();
    s.loop.interrupt();
    expect(await turn).toMatchObject({ stopReason: "interrupted", notice: "Stopped while waiting to retry qwen (attempt 2 of 3).", unsent: true });
    expect(s.loop.conversation).toEqual([]);
  });
  test("escWhileStreamingKeepsThePartialReply", async () => {
    const [opened, f] = await failing("stream");
    await using s = opened;
    const turn = s.turn("hi");
    await f.waiting.promise;
    s.loop.interrupt();
    const r = await turn;
    expect(r).toMatchObject({ notice: "Stopped while qwen was answering; the partial reply is kept.", after: "" });
    expect(r.unsent).toBeFalsy();
    expect(s.loop.conversation).toMatchObject([{ role: "user" }, { content: "Hel" }]);
  });
  test("aSwitchDuringARetryWaitSendsTheRequestToTheNewModel", async () => {
    const [opened, f] = await failing("wait");
    await using s = opened;
    const next = ReplayProvider.ofReplies(["From the other model."], s.bus, () => ({ agent: "main", turn: 1 })), turn = s.turn("hi");
    await f.waiting.promise;
    expect(s.loop.useProviderNow(next)).toBeTrue();
    expect(await turn).toMatchObject({ stopReason: "done", reply: "From the other model." });
    expect(f.requests).toBe(1);
    expect(s.loop.conversation, "one question, one answer").toHaveLength(2);
    expect(s.loop.useProviderNow(next), "nothing waits now").toBeFalse();
  });
  test("a switch while a compaction waits doesn't make a later request that failed go out twice", async () => {
    const origin = (): Origin => ({ agent: "main", turn: 1 });
    await using s = await open({ replies: ["hello"], gate: allowAll });
    await s.turn("hi");
    const f = new Failing(s.bus, origin, "wait"), last = new Failing(s.bus, origin, "error");
    s.loop.useProvider(f);
    const compacting = s.loop.compact();
    await f.waiting.promise;
    expect(s.loop.useProviderNow(last)).toBeTrue();
    expect(await compacting).toBe("Not compacted; see the session log.");
    expect((await s.turn("again")).stopReason).toBe("error");
    expect(last.requests).toBe(1);
  });
  test("escDuringAStepKeepsItsFileChangesAndSaysUndo", async () => {
    await using s = await open({ gate: allowAll,
      replies: [js("api.writeFile('a.txt', 'x');\nconst t = Date.now(); while (Date.now() - t < 20000) {}"), "unused"] });
    s.bus.subscribe(e => { if (e.type === "file.changed") setTimeout(() => s.loop.interrupt(), 20); });
    const r = await s.turn("write it");
    expect(r).toMatchObject({ notice: "Stopped step 1 while its code ran.", after: "The file change from this turn is kept; /undo reverts it." });
    expect(r.unsent).toBeFalsy();
    expect(s.of("turn.completed")).toMatchObject([{ filesChanged: 1 }]);
    expect(s.loop.conversation.at(-1)!.content).toBe(RESULT_PREFIX + "The user stopped this code with Esc.");
  });
  test("escAtAQuestionSaysAQuestionWaited", async () => {
    const asked = Promise.withResolvers<void>();
    await using s = await open({ prompter: () => { asked.resolve(); return new Promise(() => {}); }, replies: [js("api.writeFile('g.txt', 'new\\n');"), "unused"] });
    const turn = s.turn("write it");
    await asked.promise;
    s.loop.interrupt();
    expect(await turn).toMatchObject({ after: "No files changed.",
      notice: "Stopped while a question waited for you (Allow writeFile: write g.txt (4 bytes)); it was denied." });
    expect(exists(s.root + "/g.txt")).toBeFalse();
  });
});
