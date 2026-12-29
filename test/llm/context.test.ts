import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { serve } from "bun";
import { ANTHROPIC, ANTHROPIC_CONTEXT_WINDOW, DEFAULT_CONTEXT_WINDOW, OPENAI_COMPATIBLE, profileOf, type ModelProfile } from "../../src/config/modelprofiles.ts";
import { EventBus, main, type Event } from "../../src/events/bus.ts";
import { client } from "../../src/net/httpclient.ts";
import * as Probe from "../../src/llm/contextprobe.ts";
import { create } from "../../src/llm/modelproviders.ts";
import type { HttpProvider } from "../../src/llm/httpprovider.ts";
import { proxied } from "../support/proxied.ts";

let stop: () => Promise<void>, server: ReturnType<typeof serve> | null = null, asked: string[], bus: EventBus;
beforeAll(async () => { stop = await proxied(); });
afterAll(() => stop());
beforeEach(() => { asked = []; bus = new EventBus("s-test"); Probe.forgetReported(); });
afterEach(async () => { await server?.stop(true); server = null; });
/** A server that answers these paths with JSON, any other with a 404; or none at all. */
function serving(answers: Record<string, string> | "nothing", missing = "not found"): string {
  void server?.stop(true);
  server = serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, async fetch(r) {
    const { pathname } = new URL(r.url), h = r.headers;
    asked.push(`${r.method} ${pathname}` + (h.has("x-api-key") ? ` key=${h.get("x-api-key")} version=${h.get("anthropic-version")}` : ""));
    if (answers === "nothing") await Bun.sleep(10_000);
    const body = (answers as Record<string, string>)[pathname];
    return new Response(body ?? missing, { status: body === undefined ? 404 : 200 });
  } });
  return `http://127.0.0.1:${server.port}`;
}
const take = async (f: Promise<unknown>): Promise<number> => { const t = performance.now(); expect(await f).toBeNull(); return performance.now() - t; };

describe("ContextProbeTest", () => {
  const profile = (base: string, model: string, window?: number): ModelProfile =>
    profileOf({ name: "local", provider: OPENAI_COMPATIBLE, baseUrl: base + "/v1", model, ...window !== undefined && { contextWindow: window } });
  const probe = (base: string, model: string, more: Partial<Probe.Asking> = {}): Promise<Probe.Found | null> =>
    Probe.probe({ http: client(), profile: profile(base, model), key: null, ...more });
  const provider = (p: ModelProfile): HttpProvider => create(p, bus, () => main(0), () => null);

  test("theServerRootDropsV1", () => {
    expect(Probe.root("http://h:1/v1")).toBe("http://h:1");
    expect(Probe.root("http://h:1/v1/")).toBe("http://h:1");
    expect(Probe.root("http://h:1/api")).toBe("http://h:1/api");
  });
  test("vllm", async () =>
    expect(await probe(serving({ "/v1/models": '{"data":[{"id":"other","max_model_len":4096},{"id":"q","max_model_len":131072}]}' }), "q")).toEqual({ server: "vLLM", tokens: 131072 }));
  test("llamaCpp", async () =>
    expect(await probe(serving({ "/props": '{"default_generation_settings":{"n_ctx":65536},"total_slots":1}' }), "q")).toEqual({ server: "llama.cpp", tokens: 65536 }));
  test("lmStudioUsesTheLoadedContext", async () =>
    expect(await probe(serving({ "/api/v0/models": '{"data":[{"id":"qwen/qwen3.6-27b","state":"loaded","max_context_length":262144,"loaded_context_length":144000}]}' }), "qwen/qwen3.6-27b"))
      .toEqual({ server: "LM Studio", tokens: 144000 }));
  test("lmStudioV1UsesTheLoadedInstance", async () =>
    expect(await probe(serving({ "/api/v1/models": '{"models":[{"key":"other","loaded_instances":[]},{"key":"qwen/qwen3.6-27b","max_context_length":262144,"loaded_instances":[{"id":"qwen/qwen3.6-27b","config":{"context_length":144000}}]}]}' }), "qwen/qwen3.6-27b"))
      .toEqual({ server: "LM Studio", tokens: 144000 }));
  // The model's maximum isn't what the server would load.
  test("lmStudioNotLoadedReportsNothing", async () =>
    expect(await probe(serving({ "/api/v1/models": '{"models":[{"key":"q","max_context_length":262144,"loaded_instances":[]}]}' }), "q")).toBeNull());
  test("ollamaRunningModelThenItsParameters", async () => {
    expect(await probe(serving({ "/api/ps": '{"models":[{"name":"qwen2.5-coder:7b","context_length":16384}]}' }), "qwen2.5-coder:7b")).toEqual({ server: "Ollama", tokens: 16384 });
    const base = serving({ "/api/ps": '{"models":[]}', "/api/show": '{"parameters":"stop \\"<|im_end|>\\"\\nnum_ctx 24576"}' });
    expect(await probe(base, "qwen2.5-coder:7b")).toEqual({ server: "Ollama", tokens: 24576 });
    expect(asked).toContain("POST /api/show");
  });
  test("noAnswerIsNull", async () => expect(await probe(serving({ "/v1/models": '{"data":[{"id":"q"}]}', "/props": "not json" }), "q")).toBeNull());
  test("aServerThatHangsIsGivenUpOnAtTheDeadline", async () => {
    const base = serving("nothing");
    expect(await take(probe(base, "q", { deadline: 500 }))).toBeLessThan(3000);
    expect(asked).toHaveLength(6);
  });
  test("anInterruptStopsTheWaitAndIsKept", async () => {
    const base = serving("nothing"), esc = new AbortController();
    setTimeout(() => esc.abort(), 100);
    expect(await take(probe(base, "q", { deadline: 30_000, signal: esc.signal }))).toBeLessThan(5000);
    // Esc before it starts, and through the provider; nothing is remembered of a lookup that was cut off.
    expect(await take(probe(base, "q", { deadline: 30_000, signal: esc.signal })), "not until the deadline").toBeLessThan(5000);
    const p = provider(profile(base, "q"));
    setTimeout(() => p.cancel(), 100);
    await p.discoverContext();
    expect(Probe.reported(p.profile)).toBeUndefined();
  });
  test("theWindowRules", async () => {
    const base = serving({ "/props": '{"default_generation_settings":{"n_ctx":65536}}' });
    const own = provider(profile(base, "q")), bigger = provider(profile(base, "q", 144_000)), smaller = provider(profile(base, "q", 32_000));
    expect(await own.discoverContext()).toBe("Context window: 65,536 tokens, as llama.cpp reports for q.");
    expect(own.contextWindow).toBe(65536);
    expect(await bigger.discoverContext()).toStartWith("llama.cpp loaded q with 65,536 tokens of context, less than profile local's contextWindow (144,000)");
    expect(bigger.contextWindow).toBe(65536);
    expect(await smaller.discoverContext()).toBeNull();
    expect(smaller.contextWindow).toBe(32_000);
    expect(asked.filter(a => a.endsWith("/props"))).toHaveLength(1);
  });
  test("nothingReportedMeansTheDefaultAndSaysSo", async () => {
    const base = serving({}), p = provider(profile(base, "q")), set = provider(profile(base, "q", 100_000));
    expect(await p.discoverContext()).toContain('so JHarness assumes 32,768 tokens; set "contextWindow" in profile local');
    expect(p.contextWindow).toBe(DEFAULT_CONTEXT_WINDOW);
    expect(await set.discoverContext()).toBeNull();
    expect(set.contextWindow).toBe(100_000);
  });
});

describe("AnthropicContextTest", () => {
  const MODEL = "/v1/models/claude-x", MILLION = { [MODEL]: '{"id":"claude-x","max_input_tokens":1000000,"max_tokens":128000}' };
  const profile = (baseUrl: string, window?: number): ModelProfile =>
    profileOf({ name: "opus", provider: ANTHROPIC, baseUrl, model: "claude-x", apiKeyEnv: "TEST_KEY", ...window !== undefined && { contextWindow: window } });
  const provider = (p: ModelProfile, key: string | null = "k"): HttpProvider => create(p, bus, () => main(0), n => n === "TEST_KEY" ? key : null);
  const ask = (base: string, key: string, more: Partial<Probe.Asking> = {}): Promise<Probe.Found | null> => Probe.anthropic({ http: client(), profile: profile(base), key, ...more });

  test("theModelsApiIsAskedWithTheKeyAndVersion", async () => {
    expect(await ask(serving(MILLION), "k-1")).toEqual({ server: "Anthropic", tokens: 1_000_000 });
    expect(asked).toEqual([`GET ${MODEL} key=k-1 version=2023-06-01`]);
  });
  test("theWindowRules", async () => {
    const base = serving(MILLION), own = provider(profile(base)), smaller = provider(profile(base, 300_000)), bigger = provider(profile(base, 2_000_000));
    expect(own.contextWindow).toBe(ANTHROPIC_CONTEXT_WINDOW);
    expect(await own.discoverContext()).toBe("Context window: 1,000,000 tokens, as Anthropic reports for claude-x.");
    expect(own.contextWindow).toBe(1_000_000);
    // A profile under Anthropic's window wins, as it caps the cost; over it longer requests would fail.
    expect(await smaller.discoverContext()).toBeNull();
    expect(smaller.contextWindow).toBe(300_000);
    expect(await bigger.discoverContext()).toBe("Anthropic reports 1,000,000 tokens of context for claude-x, less than profile opus's contextWindow (2,000,000); using 1,000,000.");
    expect(bigger.contextWindow).toBe(1_000_000);
    expect(asked).toHaveLength(1);
  });
  test("noAnswerMeansTheDefaultAndSaysSo", async () => {
    const base = serving({}, '{"type":"error"}'), p = provider(profile(base)), set = provider(profile(base, 500_000));
    expect(await p.discoverContext()).toContain('so JHarness assumes 200,000 tokens; set "contextWindow" in profile opus');
    expect(p.contextWindow).toBe(ANTHROPIC_CONTEXT_WINDOW);
    Probe.forgetReported();
    expect(await set.discoverContext()).toBeNull();
    expect(set.contextWindow).toBe(500_000);
  });
  test("numbersOutOfRangeAreIgnored", async () => expect(await ask(serving({ [MODEL]: '{"max_input_tokens":12}' }), "k")).toBeNull());
  test("withoutAKeyNothingIsAskedOrSaid", async () => {
    const p = provider(profile(serving(MILLION)), null);
    expect(await p.discoverContext()).toBeNull();
    expect(p.contextWindow).toBe(ANTHROPIC_CONTEXT_WINDOW);
    expect(asked).toEqual([]);
  });
  test("anApiThatHangsIsGivenUpOnAtTheDeadline", async () => expect(await take(ask(serving("nothing"), "k", { deadline: 300 }))).toBeLessThan(3000));
  test("theEventSaysWhereTheWindowCameFrom", async () => {
    const events: Event[] = [];
    bus.subscribe(e => events.push(e));
    await provider(profile(serving(MILLION))).discoverContext();
    expect(events.map(e => e.type)).toEqual(["model.context_window"]);
    expect(events[0]!.body).toMatchObject({ window: 1_000_000, from: "server", server: "Anthropic" });
  });
});
