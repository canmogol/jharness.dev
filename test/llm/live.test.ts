import { describe, expect, test } from "bun:test";
import { parse as settings } from "../../src/config/settings.ts";
import { EventBus, main } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import { chat, user, type ChatReply } from "../../src/llm/modelprovider.ts";
import { create } from "../../src/llm/modelproviders.ts";
import { EgressProxy } from "../../src/net/egressproxy.ts";
import { stopProxy, useProxy } from "../../src/net/httpclient.ts";
import { empty, parse as rules } from "../../src/net/networkrules.ts";

/**
 * Against real servers; skipped unless JHARNESS_TEST_OLLAMA_URL (such as http://127.0.0.1:11434/v1; the model is OLLAMA_MODEL) or
 * JHARNESS_TEST_ANTHROPIC_KEY (the model is ANTHROPIC_MODEL) is set. They cost money or need a local server.
 */
describe("LiveProvidersTest", () => {
  const { JHARNESS_TEST_OLLAMA_URL: ollama, JHARNESS_TEST_ANTHROPIC_KEY: key, OLLAMA_MODEL = "qwen2.5-coder:7b", ANTHROPIC_MODEL = "claude-haiku-5-5" } = process.env;
  async function ask(profile: Fields, host: string): Promise<ChatReply> {
    const bus = new EventBus("live"), proxy = await EgressProxy.start({
      rules: () => ({ general: rules("default deny\nallow " + host, "test"), project: empty("none"), trusted: true }),
      prompter: null, bus, origin: () => main(1), projectRules: "/nonexistent/network.rules",
    });
    useProxy(proxy.address, proxy.credentials);
    try { return await create(settings(write({ models: { p: profile } }), "live").models.resolve("p"), bus, () => main(1), () => key).stream(chat("Reply with one word.", [user("Say: ready")], 20), () => {}); }
    finally { stopProxy(proxy.address); await proxy.close(); }
  }
  test.skipIf(!ollama)("ollama", async () => expect((await ask({ provider: "openai-compatible", baseUrl: ollama, model: OLLAMA_MODEL }, new URL(ollama!).hostname)).text).not.toBe(""), 120_000);
  test.skipIf(!key)("claude", async () => {
    const r = await ask({ provider: "anthropic", model: ANTHROPIC_MODEL }, "api.anthropic.com");
    expect(r.text).not.toBe("");
    expect(r.outputTokens).toBeGreaterThan(0);
  }, 120_000);
});
