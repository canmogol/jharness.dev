// Whole sessions, as the original's test kit runs them: recorded tasks, golden event streams, Esc, a model server that fails, and the proxy between them.
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HOST_TYPES } from "../../src/events/eventtypes.ts";
import * as Environment from "../../src/events/environment.ts";
import { ENVELOPE } from "../../src/events/bus.ts";
import { projectFolder } from "../../src/events/sessionlog.ts";
import { write, type Fields } from "../../src/events/json.ts";
import * as Http from "../../src/net/httpclient.ts";
import * as Address from "../../src/net/address.ts";
import { decide, line } from "../../src/net/networkrules.ts";
import * as Chaos from "../support/chaosserver.ts";
import { events as contract } from "../support/contracts.ts";
import * as Golden from "../support/golden.ts";
import { cleanUp, file } from "../support/help.ts";
import { validLog } from "../support/logcheck.ts";
import * as Sample from "../support/samplerepo.ts";
import * as Streams from "../support/streams.ts";
import { hanging, sse, StubModel } from "../support/stubmodel.ts";
import { until } from "../support/until.ts";
import { allowAll } from "../../src/security/permissions.ts";
import { Asking, js, open, type Opened, type Setup } from "./opened.ts";

afterEach(cleanUp);
const profile = (baseUrl: string, more: Fields = {}): string => write({ model: "o", models: { o: { provider: "openai-compatible", baseUrl: baseUrl + "/v1", model: "m", ...more } } });
/** A session with its settings' own model. */
const live = (settings: string, more: Setup = {}): Promise<Opened> => open({ settings, provider: null, ...more.prompter === undefined && { gate: allowAll }, ...more });
const COPY = "Copying it.\n" + js("const t = api.readFile('a.txt');\napi.writeFile('b.txt', t + 'two\\n');\napi.todos([{text: 'copy', status: 'done'}]);\n'copied'");
const of = (events: readonly Fields[], type: string): Fields[] => events.filter(e => e["type"] === type);

describe("GateScenarioTest", () => {
  test("fixesTheSeededBugAndCommits", async () => {
    // The ask mode (the default) with a user who approves each question once.
    const user = new Asking();
    await using s = await open({ replies: Sample.GATE_REPLIES, prompter: user.prompter, before: p => { Sample.create(p.root); } });
    const r = await s.turn(Sample.TASK);
    expect(s.asked(1)).toContain(Sample.CALCULATOR);
    expect(s.asked(2)).toContain(Sample.BUGGY_LINE);
    expect(s.asked(3)).toContain("+        " + Sample.FIXED_LINE);
    expect(s.asked(4)).toContain("committed");
    expect(r).toMatchObject({ stopReason: "done", steps: 4 });
    expect(user.ops.map(o => o.summary), "edit, git add and git commit ask; reads don't").toHaveLength(3);
    expect(Sample.fixed(s.root)).toBeTrue();
    expect(Sample.log(s.root)[0]).toBe("Fix Calculator.add to add");
    await s.close();
    expect(of(validLog(s.session.logPath), "process.completed").some(e => write(e).includes("Fix Calculator.add")), "the commit is in the session log").toBeTrue();
  });
  test("editAndCommitInOneReplyGetsTheCommitSentNext", async () => {
    const message = "Fix Calculator.add to return the correct sum", commit = js(Sample.commit(message));
    await using s = await open({ prompter: new Asking().prompter, before: p => { Sample.create(p.root); }, replies: [js(`api.readFile("${Sample.CALCULATOR}")`),
      `Fixing it:\n${js(`api.editFile("${Sample.CALCULATOR}", "${Sample.BUGGY_LINE}", "${Sample.FIXED_LINE}");`)}\n\nCommit the fix:\n\n${commit}`, "The commit didn't run yet:\n" + commit, "Fixed and committed."] });
    const r = await s.turn(Sample.TASK);
    expect(s.asked(2)).toContain("Note: your reply was ended where its second code block began, as only the first one runs. Send the next one after you have read this result.");
    expect(s.asked(3)).toContain("committed");
    expect(r).toMatchObject({ stopReason: "done", steps: 3 });
    expect(Sample.fixed(s.root)).toBeTrue();
    expect(Sample.log(s.root)[0]).toBe(message);
  });
});

describe("EventStreamGoldenTest", () => {
  const RUNS = [["copy-file", "copy a.txt to b.txt", [COPY, "Done: b.txt has both lines."]], ["js-error", "read a missing file", [js("api.readFile('missing.txt')"), "It isn't there."]],
    ["answer-only", "say hello", ["Hello."]]] as const;
  test("streamMatchesItsGoldenFile", async () => {
    for (const [name, prompt, replies] of RUNS) {
      await using s = await open({ replies, gate: allowAll, before: p => { file(join(p.root, "a.txt"), "one\n"); } });
      expect(await s.turn(prompt)).toMatchObject({ stopReason: "done" });
      await s.close();
      validLog(s.session.logPath);
      // Three things differ by machine: which sandbox the system has, the estimate over a system prompt that names it, and a memory limit.
      const lines = readFileSync(s.session.logPath, "utf8").split("\n").filter(l => !/"type":"(?:sandbox\.os|memory\.limit)"/.test(l));
      Golden.check(join(import.meta.dir, "golden-events"), name + ".jsonl", Golden.events(lines, [[s.root, "<ws>"], [s.home, "<home>"], [s.tmp, "<tmp>"], [projectFolder(s.root), "<project>"]], ["contextTokens"]));
    }
  });
});

/** Presses Esc once the turn has published `type`; it must stop within a second. */
async function interruptAfter(s: Opened, prompt: string, type: string): Promise<{ stopReason: string }> {
  let seen = false;
  s.bus.subscribe(e => { seen ||= e.type === type; });
  const turn = s.turn(prompt);
  await until(type, () => seen);
  const t0 = performance.now();
  s.loop.interrupt();
  const r = await turn;
  expect(performance.now() - t0).toBeLessThan(1000);
  return r;
}
describe("InterruptTest", () => {
  test("stopsARunningBlockAndTheSessionGoesOn", async () => {
    await using s = await open({ replies: [js("while (true) {}"), "still here"] });
    expect(await interruptAfter(s, "spin", "loop.code")).toMatchObject({ stopReason: "interrupted" });
    expect(s.loop.conversation.at(-1)!.content).toContain("stopped this code with Esc");
    expect(await s.turn("again")).toMatchObject({ stopReason: "done", reply: "still here" });
  });
  test("stopsAHangingModelStream", async () => {
    using stub = new StubModel().enqueue(hanging(Streams.chunk("thinking"), 30_000));
    await using s = await live(profile(stub.baseUrl));
    expect(await interruptAfter(s, "hi", "model.delta")).toMatchObject({ stopReason: "interrupted" });
  });
});

describe("SessionChaosTest", () => {
  const OK = Streams.openAiReply("Recovered.");
  /** The fault fails the first turn with `message` in it; a second turn gets the good reply. */
  async function faultThenRecover(fault: Chaos.Fault, message: string, more: Fields = {}): Promise<void> {
    const server = await Chaos.ChaosServer.start();
    try {
      server.enqueue(fault, Chaos.sse(OK));
      await using s = await live(profile(server.url, { retries: 0, ...more }));
      expect(await s.turn("hi")).toMatchObject({ stopReason: "error", error: expect.stringContaining(message) });
      expect(await s.turn("again")).toMatchObject({ stopReason: "done", reply: "Recovered." });
      await s.close();
      const events = validLog(s.session.logPath), done = of(events, "turn.completed");
      expect(done).toHaveLength(2);
      expect(done[0]).toMatchObject({ stopReason: "error", error: expect.stringContaining(message) });
      expect(of(events, "model.error")).toHaveLength(1);
    } finally { await server.close(); }
  }
  test("serverError", () => faultThenRecover(Chaos.json(503, '{"error":{"message":"overloaded"}}'), "HTTP 503: overloaded"));
  test("streamDroppedMidReply", () => faultThenRecover({ kind: "drop", type: "text/event-stream", prefix: Streams.chunk("half") }, "the stream from"));
  test("malformedChunk", () => faultThenRecover(Chaos.sse('data: {"choices":[{"index":0,"del\n\n'), "bad stream chunk"));
  test("notHttp", () => faultThenRecover({ kind: "garbage", bytes: "220 smtp.example ESMTP\r\n" }, "HTTP 502: jharness egress proxy: cannot reach 127.0.0.1:"));
  test("streamStalledMidReply", () => faultThenRecover({ kind: "stall", type: "text/event-stream", prefix: Streams.chunk("hmm"), ms: 120_000 }, "no data from openai-compatible", { responseTimeout: "5s" }), 20_000);
  test("refusedConnection", async () => {
    await using s = await live(profile(await Chaos.refusedUrl(), { retries: 0 }));
    const r = await s.turn("hi");
    expect(r).toMatchObject({ stopReason: "error", error: expect.stringMatching(/HTTP 502: jharness egress proxy: cannot reach 127\.0\.0\.1:.*Connection refused/) });
    // Spec 171's wording: the proxy's 502 reads as the server being unreachable, not as the server's answer.
    expect(r.notice).toContain("can't be reached; is the server running? (connection refused)");
    await s.close();
    expect(of(validLog(s.session.logPath), "turn.completed")).toHaveLength(1);
  });
});

describe("ProxyWiringTest", () => {
  test("aTurnGoesThroughTheProxyWithTheModelEndpointAllowed", async () => {
    using stub = new StubModel().enqueue(sse(Streams.openAiReply("Hello through the proxy.")));
    await using s = await live(profile(stub.baseUrl), { prompter: null });
    expect(await s.turn("hi")).toMatchObject({ stopReason: "done", reply: "Hello through the proxy." });
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]!.headers.get("proxy-authorization"), "credentials stay between client and proxy").toBeNull();
    expect(s.of("network.allowed")[0]).toMatchObject({ ip: "127.0.0.1", reason: expect.stringContaining("model profile o") });
  });
  test("httpsConnectCarriesTheCredentialsAndBlocksUnlistedHosts", async () => {
    // Upstreams that accept and close: the TLS handshake fails, but only after the proxy decided.
    const listen = () => Bun.listen({ port: 0, hostname: "127.0.0.1", socket: { data(c) { c.end(); } } });
    using upstream = listen();
    using other = listen();
    await using s = await open({ before: p => { file(join(p.home, ".jharness/network.rules"), `allow 127.0.0.1:${upstream.port}\n`); } });
    const said: string[] = [];
    for (const { port } of [upstream, other]) said.push(await Http.client().send({ method: "GET", url: `https://127.0.0.1:${port}/`, headers: [] }).then(() => "answered", (e: Error) => e.message));
    // Model retries (spec 020) skip a refused tunnel by this message.
    expect(said).toEqual([expect.not.stringContaining("answered"), Http.TUNNEL_FAILED + "403"]);
    expect(s.of("network.allowed")).toMatchObject([{ port: upstream.port }]);
    expect(s.of("network.blocked")).toMatchObject([{ port: other.port, reason: expect.stringMatching(/^built-in deny/) }]);
  });
  const models = { lan: { provider: "openai-compatible", baseUrl: "http://192.168.68.140:1234/v1", model: "q" }, c: { provider: "anthropic", model: "m" },
    v6: { provider: "openai-compatible", baseUrl: "http://[::1]:11434/v1", model: "q" } };
  const automatic = (s: Opened): string[] => s.session.proxy.rules.automatic!.map(line).sort();
  test("modelEndpointsBecomeAllowRules", async () => {
    await using s = await open({ settings: write({ models }), profile: "lan", prompter: null });
    expect(automatic(s)).toEqual(["allow 192.168.68.140:1234", "allow [::1]:11434", "allow api.anthropic.com:443"]);
  });
  test("offlineSessionsKeepOnlyLocalModelEndpoints", async () => {
    await using s = await open({ settings: write({ offline: true, models }), profile: "lan", prompter: null });
    const { rules } = s.session.proxy;
    expect(automatic(s)).toEqual(["allow 192.168.68.140:1234", "allow [::1]:11434"]);
    expect(decide(rules, "api.anthropic.com", 443, Address.literal("160.79.104.10"))).toMatchObject({ action: "deny", reason: expect.stringMatching(/^offline mode/) });
    expect(readFileSync(s.session.logPath, "utf8").split("\n")[0]).toContain('"offline":true');
  });
  test("missingGitSecretStopsStartUp", async () => {
    const settings = write({ git: { credentials: { "github.com": "JH_TEST_NO_SUCH_TOKEN" } }, models: { lan: { ...models.lan, baseUrl: "http://127.0.0.1:1/v1" } } });
    const e = await live(settings, { profile: "lan", prompter: null }).then(() => null, (x: Error) => x);
    expect(e?.message).toContain("JH_TEST_NO_SUCH_TOKEN");
    expect(e?.message).toContain("git.credentials.github.com");
  });
});

/** Real models, only with a server or a key given for it. */
describe("LiveLoopTest", () => {
  const env = (name: string, or = ""): string => Environment.get(name) || or, OLLAMA = env("OLLAMA_URL"), KEY = env("ANTHROPIC_API_KEY");
  async function scenario(model: Fields): Promise<void> {
    await using s = await live(write({ model: "m", models: { m: model }, agent: { maxSteps: 15 } }), { before: p => { Sample.create(p.root); } });
    expect(await s.turn(Sample.TASK)).toMatchObject({ stopReason: "done" });
    expect(Sample.fixed(s.root)).toBeTrue();
    expect(Sample.log(s.root)[0], "a commit").not.toBe("Initial");
  }
  test.skipIf(OLLAMA === "")("ollama", () => scenario({ provider: "openai-compatible", baseUrl: OLLAMA, model: env("OLLAMA_MODEL", "qwen2.5-coder:7b") }), 600_000);
  test.skipIf(KEY === "")("claude", () => scenario({ provider: "anthropic", model: env("ANTHROPIC_MODEL", "claude-sonnet-5-5") }), 600_000);
});

/** Spec 168: contracts/events against the code that publishes. */
describe("EventStreamContractTest", () => {
  const SRC = join(import.meta.dir, "../../src");
  /** The arguments of a call from just after its parenthesis, with string contents blanked but for whole literals. */
  function argumentsAt(code: string, from: number): string {
    let depth = 0, quote = "";
    for (let i = from; i < code.length; i++) {
      const c = code[i]!;
      if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; }
      else if (c === '"' || c === "`") quote = c;
      else if ("([{".includes(c)) depth++;
      else if (")]}".includes(c) && depth-- === 0) return code.slice(from, i);
    }
    return code.slice(from);
  }
  /** The names an object literal gives its own fields, also in a spread such as `...x && { a }`; not those of values inside. */
  function names(body: string): string[] {
    const out: string[] = [], own: boolean[] = [];
    let quote = "", before = "";
    for (let i = 0; i < body.length; i++) {
      const c = body[i]!;
      if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue; }
      if (c === '"' || c === "`") { quote = c; before = c; continue; }
      if (c === "{") own.push(own.length === 0 || own.at(-1)! && /[&?]$/.test(before));
      else if (c === "(" || c === "[") own.push(false);
      else if (c === "}" || c === ")" || c === "]") own.pop();
      if (own.at(-1) && (c === "{" || c === ",")) { const m = /^\s*([A-Za-z_]\w*)\s*(?=[,:}])/.exec(body.slice(i + 1)); if (m) out.push(m[1]!); }
      if (c.trim() !== "") before = c;
    }
    return out;
  }
  const publishes = (readdirSync(SRC, { recursive: true }) as string[]).filter(f => f.endsWith(".ts")).flatMap(f => {
    const code = readFileSync(join(SRC, f), "utf8");
    return [...code.matchAll(/\bpublish\(/g)].flatMap(m => {
      const args = argumentsAt(code, m.index + m[0].length), type = /"([a-z][a-z_]*(?:\.[a-z_]+)+)"/.exec(args);
      return type === null ? [] : [{ type: type[1]!, fields: names(args.slice(type.index + type[0].length)), where: `${f}:${code.slice(0, m.index).split("\n").length}` }];
    });
  });
  test("everyTypeTheCodePublishesHasASchemaEntry", () => {
    expect(publishes.length).toBeGreaterThan(60);
    expect(publishes.filter(p => !contract.hostTypes.includes(p.type) && !contract.isGuestType(p.type)).map(p => `${p.where} publishes ${p.type}`)).toEqual([]);
  });
  test("everyFieldTheCodePutsIsInTheSchema", () => {
    expect(publishes.reduce((n, p) => n + p.fields.length, 0)).toBeGreaterThan(100);
    expect(names(', { a, b: { inner: 1 }, ...x && { c: [1, { no: 2 }] }, d: f({ no }) }'), "the reader of fields").toEqual(["a", "b", "c", "d"]);
    expect(publishes.flatMap(p => p.fields.filter(f => !(f in contract.type(p.type).properties) && !(ENVELOPE as readonly string[]).includes(f)).map(f => `${p.where}: ${p.type}.${f}`))).toEqual([]);
  });
  test("everySchemaTypeIsPublishedSomewhere", () => {
    // By name anywhere in the code, as the type may be a constant or an argument; and those of the parts still to come. The engine
    // has no memory protection that a system may lack.
    const code = (readdirSync(SRC, { recursive: true }) as string[]).filter(f => f.endsWith(".ts") && !f.endsWith("eventtypes.ts")).map(f => readFileSync(join(SRC, f), "utf8")).join("\n");
    const missing = contract.hostTypes.filter(t => !code.includes(`"${t}"`));
    expect(missing.filter(t => !/^(subagent|plugins?|dictation|view|ui|command|statusline|web)\.|^(project\.trusted|network\.rule_added|sandbox\.memory_protection)$/.test(t))).toEqual([]);
    expect(Object.keys(HOST_TYPES).sort()).toEqual(contract.hostTypes.sort());
  });
  test("aSessionsLogFitsTheContract", async () => {
    using stub = new StubModel().enqueue(sse(Streams.openAiReply(COPY)), sse(Streams.openAiReply("Done.")));
    await using s = await live(profile(stub.baseUrl, { retries: 0 }), { before: p => { file(join(p.root, "a.txt"), "one\n"); } });
    expect(await s.turn("copy a.txt to b.txt")).toMatchObject({ stopReason: "done" });
    await s.close();
    expect(validLog(s.session.logPath).map(e => e["type"])).toEqual(expect.arrayContaining(["session.started", "turn.started", "model.request", "model.completed", "loop.code", "loop.result", "file.changed",
      "turn.completed"]));
  });
});
