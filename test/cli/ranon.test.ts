// Spec 264: what a run of -p counts and says when its model's reply was ended early, or ran to its limit without text.
import { afterEach, describe, expect, test } from "bun:test";
import type { Fields } from "../../src/events/json.ts";
import { cleanUp } from "../support/help.ts";
import { openAi } from "../support/ranon.ts";
import { chunk, openAiReply } from "../support/streams.ts";
import { hanging, sse, StubModel, type Reply } from "../support/stubmodel.ts";
import { js } from "../agent/opened.ts";
import { Cli } from "./help.ts";

afterEach(cleanUp);
async function run(replies: readonly Reply[], ...args: string[]): Promise<[c: Cli, code: number]> {
  using stub = new StubModel();
  stub.enqueue(...replies);
  const c = new Cli(), price: Fields = { input: 1, output: 10_000 };
  c.settings({ model: "m", models: { m: { provider: "openai-compatible", baseUrl: stub.baseUrl + "/v1", model: "q", contextWindow: 32768, maxTokens: 4000, price } } });
  return [c, await c.run("--output", "json", ...args, "-p", "go")];
}
/** One that goes on, which only a closed stream ends in time. */
const ON = hanging(openAi(`${js("1")}\n\nAnd then:\n\n${js("2")}`), 60_000);

describe("a run whose model went on after its first block", () => {
  test("counts what was estimated, which isn't unfinished", async () => {
    const [c, code] = await run([ON, sse(openAiReply("Done."))]);
    expect(code, c.err).toBe(0);
    expect(c.result).toMatchObject({ stopReason: "done", reply: "Done.", usage: { requests: 2, estimatedRequests: 1 } });
    expect(c.result.usage).not.toHaveProperty("unfinishedRequests");
    expect(c.result.usage["costUsd"]).toBeGreaterThan(0.05);
    expect(await c.run("usage", c.result["session"] as string)).toBe(0);
    expect(c.out).toMatch(/\$0\.\d{4}\+/);
    expect(c.out).toContain("1 reply was ended where a second code block began, before the provider said what it took: OUTPUT and COST have at least that.");
  });
  test("one that wasn't has no such number", async () => {
    const [c] = await run([sse(openAiReply(js("1"))), sse(openAiReply("Done."))]);
    expect(c.result.usage).not.toHaveProperty("estimatedRequests");
  });
  test("the estimate counts for --max-cost", async () => {
    const [c, code] = await run([ON, sse(openAiReply("Done."))], "--max-cost", "0.05");
    expect(code).toBe(1);
    expect(c.result).toMatchObject({ stopReason: "max_cost", usage: { requests: 1, estimatedRequests: 1 } });
  });
});
test("a reply without text at its limit ends with 1 and says so", async () => {
  const [c, code] = await run([sse(chunk(null, "length") + "data: [DONE]\n\n")]);
  expect(code).toBe(1);
  expect(c.result).toMatchObject({ stopReason: "no_action", reply: "", exitCode: 1, error: "the reply reached maxTokens (4000) without text" });
});
