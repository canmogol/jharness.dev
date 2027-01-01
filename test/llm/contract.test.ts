// Spec 168: each provider against its contract in contracts/models/: the request it sends, the docs' example streams and error
// bodies it reads, and the fakes the other tests use, which may only answer in shapes the contract allows.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse, write, type Fields } from "../../src/events/json.ts";
import { assistant, chat, user, type ModelProvider } from "../../src/llm/modelprovider.ts";
import * as Contracts from "../support/contracts.ts";
import { cleanUp, temp } from "../support/help.ts";
import { JsonSchema } from "../support/jsonschema.ts";
import { proxied } from "../support/proxied.ts";
import { broken, CHAT, contract, MESSAGES } from "../support/shapes.ts";
import * as S from "../support/streams.ts";
import { json, sse, StubModel } from "../support/stubmodel.ts";
import { until } from "../support/until.ts";
import { ANTHROPIC, fails, Kit, OPENAI } from "./help.ts";

afterEach(cleanUp);
describe("ModelContractTest", () => {
  let stop: () => Promise<void>, stub: StubModel;
  beforeAll(async () => { stop = await proxied(); });
  afterAll(() => stop());
  beforeEach(() => { stub = new StubModel(); });
  afterEach(() => stub[Symbol.dispose]());
  const BOTH = [MESSAGES, CHAT], OK = (c: string): string => c === MESSAGES ? S.ANTHROPIC_OK : S.OPENAI_OK;
  const provider = (c: string, profile: Fields = {}): ModelProvider => new Kit().provider(c === MESSAGES ? ANTHROPIC : OPENAI, stub.baseUrl,
    { retries: 0, apiKeyEnv: "TEST_KEY", ...profile }, "sk-test");
  const TALK = chat("You write JS.", [user("read a"), assistant("```js\napi.readFile('a')\n```"), user("result: ok")]);

  test("theRequestsFitTheContracts", async () => {
    for (const c of BOTH) for (const cache of [true, false]) for (const req of [TALK, { ...TALK, oneBlock: true }, chat(null, [user("hi")], 7, cache)]) {
      const doc = contract(c) as any, what = `${c} request (cache ${cache})`;
      stub.requests.length = 0;
      stub.enqueue(sse(OK(c)));
      await provider(c, c === MESSAGES ? { promptCache: cache } : {}).stream(req, () => {});
      const [{ method, path, headers, body }] = stub.requests as [typeof stub.requests[0]];
      new JsonSchema(doc).require("/definitions/request", parse(body), what);
      for (const [name, value] of Object.entries(doc.headers.equal ?? {})) expect(headers.get(name)).toBe(value as string);
      for (const name of doc.headers.present ?? []) expect(headers.has(name)).toBe(true);
      if (doc.headers.bearerWhenKey) expect(headers.get(doc.headers.bearerWhenKey)).toBe("Bearer sk-test");
      expect(method).toBe("POST");
      expect(doc.contract.endpoint).toEndWith(path.replace(/^\/v1/, ""));
    }
  });
  test("theDocsStreamsReadAsTheContractSays", async () => {
    for (const c of BOTH) for (const { file, expect: want } of (contract(c) as any).fixtures) {
      const stream = readFileSync(Contracts.path("models", c, file), "utf8");
      expect(broken(c, stream, want.error ? "events" : "whole")).toEqual([]);
      if (want.error) {
        if (want.retryable) {
          stub.requests.length = 0;
          stub.enqueue(sse(stream), sse(OK(c)));
          await provider(c, { retries: 1 }).stream(TALK, () => {});
          expect(stub.requests).toHaveLength(2);
        }
        stub.enqueue(sse(stream));
        expect(await fails(provider(c), TALK)).toContain(want.error);
        continue;
      }
      stub.enqueue(sse(stream));
      let seen = "";
      const { text, thinking, stopReason, inputTokens, outputTokens } = want;
      expect(await provider(c).stream(TALK, t => { seen += t; })).toMatchObject({ text, thinking, stopReason, inputTokens, outputTokens });
      expect(seen).toBe(text);
    }
  });
  test("theDocsErrorBodiesReadAsTheContractSays", async () => {
    for (const c of BOTH) for (const e of (contract(c) as any).errorBodies) {
      new JsonSchema(contract(c)).require("/definitions/errorBody", e.body, `${c} ${e.source}`);
      stub.enqueue(json(e.status, write(e.body)));
      const message = await fails(provider(c), TALK);
      expect(message).toContain("HTTP " + e.status);
      expect(message).toContain(e.expect);
    }
  });
  // As the versioning policy asks: a new type may appear.
  test("anUnknownAnthropicEventIsSkipped", async () => {
    stub.enqueue(sse(S.ANTHROPIC_OK.replace('event: ping\ndata: {"type":"ping"}', 'event: future_event\ndata: {"type":"future_event","x":1}')));
    expect((await provider(MESSAGES).stream(TALK, () => {})).text).toBe("Hello, world");
  });
  test("theStubRepliesFitTheContracts", () => {
    const all = Object.entries(S).filter((e): e is [string, string] => typeof e[1] === "string");
    expect(all.length).toBeGreaterThanOrEqual(12);
    for (const [name, value] of all) {
      const c = name.startsWith("ANTHROPIC") ? MESSAGES : CHAT;
      expect([name, value.startsWith("{") ? new JsonSchema(contract(c)).errors("/definitions/errorBody", parse(value))
        : broken(c, value, /_CUT$|ERROR|OVERLOADED/.test(name) ? "cut" : "whole")]).toEqual([name, []]);
    }
    expect(broken(CHAT, S.openAiReply("hi"), "whole")).toEqual([]);
  });
  test("aFakeOutsideTheContractFails", () => {
    const bad = broken(CHAT, 'data: {"choices":[{"index":0,"delta":{"content":"x"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', "whole").join();
    expect(bad).toContain('no "id"');
    expect(bad).toContain('no "model"');
    const delta = 'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"x"}}\n\n';
    expect(broken(MESSAGES, delta, "cut")).not.toEqual([]);
    expect(broken(MESSAGES, 'event: ping\ndata: {"type":"message_stop"}\n\n', "cut")).not.toEqual([]);
    expect(broken(CHAT, S.chunk("x"), "whole")).not.toEqual([]);
  });
  /** The stand-in servers of the checks in tmux (scripts/tui-tmux-check.py). */
  test("thePythonModelServersFitTheContract", async () => {
    for (const [script, args, path] of [["slow_model_server.py", ["0"], "/v1/chat/completions"],
      ["failing_model_server.py", [], "/good/v1/chat/completions"]] as const) {
      const port = join(temp(), "port"),
        p = Bun.spawn(["python3", "-I", join(import.meta.dir, "servers", script), port, ...args],
          { env: { PATH: process.env["PATH"]! }, stdout: "ignore", stderr: "ignore" });
      try {
        await until(script + " to listen", () => existsSync(port) && readFileSync(port, "utf8").trim() !== "");
        const r = await fetch(`http://127.0.0.1:${readFileSync(port, "utf8").trim()}${path}`, { method: "POST", headers: { "content-type": "application/json" },
          body: '{"model":"m","stream":true,"messages":[]}' });
        expect(r.status).toBe(200);
        expect(broken(CHAT, await r.text(), "whole"), script).toEqual([]);
      } finally { p.kill(); await p.exited; }
    }
    // The first start of Apple's python3 on a machine takes seconds.
  }, 60_000);
  /** Each `data: {…}` written out in a test or a script that is JSON and a model's event; the others are mistakes on purpose, or other streams. */
  test("everyChunkInATestSourceFitsTheContract", () => {
    const root = join(import.meta.dir, "../.."), bad: string[] = [];
    let checked = 0;
    for (const f of ["test", "scripts"].flatMap(d => (readdirSync(join(root, d), { recursive: true }) as string[]).filter(n => /\.(ts|py|mjs)$/.test(n) &&
      n !== "llm/contract.test.ts").map(n => join(d, n))))
      for (const [i, line] of readFileSync(join(root, f), "utf8").split("\n").entries()) for (const [,
        text] of line.matchAll(/data: (\{.*?\})(?=\\n|["'`]|$)/g)) {
        let v: unknown;
        try { v = JSON.parse(text!.replaceAll('\\"', '"')); } catch { continue; }
        const o = v as { choices?: unknown; type?: string }, name = o.choices !== undefined ? CHAT : /^(message_|content_block_)/.test(o.type ?? "") ? MESSAGES
          : null;
        if (name === null) continue;
        checked++;
        bad.push(...broken(name, `${name === MESSAGES ? `event: ${o.type}\n` : ""}data: ${JSON.stringify(v)}\n\n`, "events").map(b => `${f}:${i + 1} ${b}`));
      }
    expect(checked, "most are made by streams.ts, which the tests above check").toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });
});
