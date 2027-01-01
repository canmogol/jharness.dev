// Spec 264: what a run of -p counts and says when its model's reply was ended early, or ran to its limit without text.
import { afterEach, describe, expect, test } from "bun:test";
import type { Fields } from "../../src/events/json.ts";
import { cleanUp } from "../support/help.ts";
import { openAi } from "../support/ranon.ts";
import { chunk, openAiReply } from "../support/streams.ts";
import { hanging, sse, StubModel, type Reply } from "../support/stubmodel.ts";
import { js } from "../agent/opened.ts";
import { StatusState } from "../../src/cli/statusstate.ts";
import { numbers, Tally, usageNotes } from "../../src/cli/usage.ts";
import { Cli } from "./help.ts";
import { event } from "./ui.ts";

afterEach(cleanUp);
async function run(replies: readonly Reply[], ...more: (string | { how: (c: Cli) => Promise<number> })[]): Promise<[c: Cli, code: number]> {
  const args = more.filter(a => typeof a === "string"), how = more.find(a => typeof a !== "string")?.how ?? ((c: Cli) => c.run("--output", "json", ...args, "-p", "go"));
  using stub = new StubModel();
  stub.enqueue(...replies);
  const c = new Cli(), price: Fields = { input: 1, output: 10_000 };
  c.settings({ model: "m", models: { m: { provider: "openai-compatible", baseUrl: stub.baseUrl + "/v1", model: "q", contextWindow: 32768, maxTokens: 4000, price } } });
  return [c, await how(c)];
}
/** One that goes on, which only a closed stream ends in time. */
const ON = hanging(openAi(`${js("1")}\n\nAnd then:\n\n${js("2")}`), 60_000);

describe("a run whose model went on after its first block", () => {
  test("counts what was estimated, which isn't unfinished", async () => {
    const [c, code] = await run([ON, sse(openAiReply("Done."))]);
    expect(code, c.err).toBe(0);
    expect(c.result).toMatchObject({ stopReason: "done", reply: "Done.", usage: { requests: 2, estimatedRequests: 1, inputEstimatedRequests: 1 } });
    expect(c.result.usage).not.toHaveProperty("unfinishedRequests");
    expect(c.result.usage["costUsd"]).toBeGreaterThan(0.05);
    expect(await c.run("usage", c.result["session"] as string)).toBe(0);
    expect(c.out).toMatch(/ {2}~\$0\.\d{4}\n/);
    expect(c.out).toContain("1 reply was ended where a second code block or a made-up result began, before the provider said what it took: OUTPUT has at least that, INPUT and COST about that.");
  });
  test("one that wasn't has no such number", async () => {
    const [c] = await run([sse(openAiReply(js("1"))), sse(openAiReply("Done."))]);
    expect(c.result.usage).not.toHaveProperty("estimatedRequests");
  });
  test("the estimate counts for --max-cost", async () => {
    const [c, code] = await run([ON, sse(openAiReply("Done."))], "--max-cost", "0.05");
    expect(code).toBe(1);
    expect(c.result["error"]).toMatch(/^spent about \$0\.\d{4} of --max-cost \$0\.0500$/);
    expect(c.result).toMatchObject({ stopReason: "max_cost", usage: { requests: 1, estimatedRequests: 1 } });
  });
});
const text = (c: Cli): Promise<number> => c.run("-p", "go");
test("an answer cut off at its limit is done with 0, and says so", async () => {
  const cut = sse(chunk("It is", "length") + "data: [DONE]\n\n"), LINE = "the reply was cut off at maxTokens (4000)";
  const [c, code] = await run([cut]);
  expect([code, c.result["stopReason"], c.result["reply"], c.result["error"]]).toEqual([0, "done", "It is", LINE]);
  const [whole] = await run([sse(openAiReply("It is so."))]);
  expect(whole.result).not.toHaveProperty("error");
  const [t, zero] = await run([cut], { how: text });
  expect([zero, t.out.trim()]).toEqual([0, "It is"]);
  expect(t.err).toContain(`jharness: ${LINE}\n`);
});
test("the text of -p says so of each turn's answer, and of no subagent's", async () => {
  // The main agent's answer and the subagent's report are asked for at the same time, so both are cut off with the same words.
  const cut = sse(chunk("Half of it", "length") + "data: [DONE]\n\n"), spawn = sse(openAiReply(js("api.spawnAgent({task: 'look', background: true})")));
  const [t, code] = await run([spawn, cut, cut, sse(openAiReply("All of it."))], { how: text });
  expect(code, t.err).toBe(0);
  expect(t.out).toContain("Half of it");
  expect(t.out).toContain("All of it.");
  expect(t.err.split("jharness: the reply was cut off at maxTokens (4000)\n")).toHaveLength(2);
  const [json] = await run([spawn, cut, cut, sse(openAiReply("All of it."))]);
  expect(json.result, "the last turn's").not.toHaveProperty("error");
  expect(json.err).not.toContain("cut off");
});
test("the text of -p says when a reply was ended, on stderr", async () => {
  const [t] = await run([ON, sse(openAiReply("Done."))], { how: text });
  expect(t.err).toContain("jharness: the reply was ended at its second code block\n");
  expect(t.out).not.toContain("was ended");
  const [json] = await run([ON, sse(openAiReply("Done."))]);
  expect(json.err).not.toContain("was ended");
});
test("a cost is at least that, about that, or that", () => {
  const all = (...requests: Fields[]): Tally => { const t = new Tally(); for (const r of requests) t.add({ inputTokens: 1, outputTokens: 1, costUsd: 0.5, ...r }); return t; };
  const LEAST = { usageEstimated: true }, ABOUT = { ...LEAST, inputEstimated: true }, UNPRICED = { costUsd: undefined };
  for (const [t, cost, note] of [[all({}), "$0.5000", ""], [all({}, LEAST), "$1.00+", "OUTPUT and COST have at least that."], [all(LEAST, ABOUT), "~$1.00", "OUTPUT has at least that, INPUT and COST about that."],
    [all(ABOUT, UNPRICED), "~$0.5000+", "about that."], [all({}, UNPRICED), "$0.5000+", "1 request has no price"]] as const) {
    expect(numbers(t).at(-1)).toBe(cost);
    expect(usageNotes(t).join("\n")).toContain(note);
  }
  const s = new StatusState(), costs = [{}, LEAST, ABOUT].map(b => { s.apply(event("main", "model.completed", { inputTokens: 9, costUsd: 0.5, ...b })); return [s.line(["cost"]), s.contextEstimated]; });
  expect(costs).toEqual([["$0.5000", false], ["$1.00+", false], ["~$1.50", true]]);
  s.apply(event("main", "turn.completed", { contextTokens: 9, contextEstimated: true }));
  expect(s.contextEstimated).toBeTrue();
});
test("a reply without text at its limit ends with 1 and says so", async () => {
  const [c, code] = await run([sse(chunk(null, "length") + "data: [DONE]\n\n")]);
  expect(code).toBe(1);
  expect(c.result).toMatchObject({ stopReason: "no_action", reply: "", exitCode: 1, error: "the reply reached maxTokens (4000) without text" });
});
