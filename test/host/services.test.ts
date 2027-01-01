import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { DEFAULTS as HTTP } from "../../src/config/httpsettings.ts";
import * as Timeouts from "../../src/config/timeouts.ts";
import { Clock } from "../../src/engine/engine.ts";
import type { Fields } from "../../src/events/json.ts";
import type { ApiServices, Hooks, OldResults, Subagents } from "../../src/host/apiservices.ts";
import { hostApi, METHODS } from "../../src/host/hostapi.ts";
import type { Planning } from "../../src/host/planning.ts";
import { LanguageServers } from "../../src/lsp/languageservers.ts";
import { McpServers, type Server } from "../../src/mcp/mcpservers.ts";
import type { ForgeClient } from "../../src/net/forgeclient.ts";
import { stopProxy, useProxy } from "../../src/net/httpclient.ts";
import { HttpOperations } from "../../src/net/httpoperations.ts";
import { BuildOperations } from "../../src/process/buildoperations.ts";
import { ProjectRules } from "../../src/security/projectrules.ts";
import { allowAll, Caller, PermissionEngine, type Answer, type Mode } from "../../src/security/permissions.ts";
import { TICKER } from "../support/buildfixtures.ts";
import { text } from "../support/files.ts";
import { Asked, Fixture } from "../support/fixture.ts";
import { sh } from "../support/git.ts";
import { exists } from "../support/help.ts";
import { PYTHON, processesWith, until } from "../support/sandbox.ts";
import { TestProxy } from "../support/testproxy.ts";
import { defined, definitions, found } from "../support/tools.ts";
import { answer as mcpAnswer, stdio } from "../mcp/help.ts";
import { FakeForge } from "../net/forgehelp.ts";
import { closeAll, freePort, later, listen, requestOf, start as proxy } from "../net/help.ts";
import { settings } from "../lsp/help.ts";

setDefaultTimeout(60_000);
let fx: Fixture;
beforeEach(async () => { fx = await Fixture.create(); });
afterEach(async () => { fx.close(); await closeAll(); });
const say = (f: string): string => `(() => { try { return ${f}; } catch (e) { return e.message; } })()`;

/** The session's own engine for permissions, whose questions get this answer. */
function engine(mode: Mode, answer: Answer): PermissionEngine {
  return new PermissionEngine(mode, ProjectRules.load(fx.home, fx.root), async () => ({ answer }), fx.bus, fx.origin);
}
const http = (): HttpOperations => new HttpOperations(fx.bus, fx.origin, HTTP, Timeouts.DEFAULTS);
interface Tool { readonly ops: BuildOperations; readonly port: number }
/** The tool `ticker`, which runs a Python program in the background, and `version`. */
async function ticker(): Promise<Tool> {
  const port = await freePort(), run = (...a: string[]): object => ({ args: ["-I", "-c", TICKER, ...a] });
  const net = await TestProxy.open(fx.runner.sandbox, fx.tmp, fx.bus);
  later(() => net.close());
  const { ProcessRunner } = await import("../../src/process/runner.ts");
  const ops = new BuildOperations({
    runner: new ProcessRunner(fx.bus, fx.origin, 30_000, net.sandbox), workspace: fx.ws, timeouts: Timeouts.DEFAULTS, trusted: true, home: fx.home,
    tools: definitions(defined({ description: "A ticker for tests", executable: "python3", proxy: "env",
      fields: { port: { type: "integer", min: 1024, max: 65535, default: port } },
      operations: { version: { args: ["--version"] }, serve: run("serve", fx.tmp), fail: run("fail"), listen: { ...run("listen", String(port)), serves: port },
        choose: { ...run("listen", "{port}"), serves: "port" } } }, "ticker")),
    onPath: found({ ticker: PYTHON }),
  });
  later(() => ops.close());
  return { ops, port };
}
const mcpOf = (server: Partial<Server> = {}): McpServers => McpServers.of(new Map([["fs", {
  name: "fs", kind: "stdio", client: null, tools: [new Map([["name", "read"]])], error: null, timeout: 5000, process: null, ...server,
}]]), fx.bus, fx.origin);

/**
 * Spec 193 (D-225): every method, called with arguments that pass its own checks against a gate that denies everything. Each one asks the gate, gets an error,
 * and runs nothing: no service's body, no file change, no api.call that succeeded. Even the reads ask it, which allows them in every mode (D-010).
 */
describe("DenyAllSweepTest", () => {
  /** Every call's arguments; a method can have several, one for each way to its gate. */
  const CALLS: Record<string, (string | null)[][]> = {
    readContext: [[]], readFile: [["src/App.java", null]], readBytes: [["src/App.java", null]], writeFile: [["new.txt", "x"], ["src/App.java", "overwritten"]],
    editFile: [["src/App.java", "41", "42"]], help: [["readFile"]], stat: [["src/App.java"]], moveFile: [["src/App.java", "src/B.java"]],
      deleteFile: [["src/App.java"]],
    deleteFolder: [["src"]], listFiles: [["{}"]], grep: [['{"pattern":"TODO"}']],
    git: [['{"op":"status"}'], ['{"op":"add","paths":["src/App.java"]}'], ['{"op":"commit","message":"m"}'],
      ['{"op":"pr","title":"T","base":"main","head":"work"}'], ['{"op":"prList"}']],
    tool: [["ticker", '{"op":"version"}'], ["ticker", '{"op":"version","background":true}']], processes: [[]], processOutput: [['{"id":"p1"}']],
      stopProcess: [["p1"]], tools: [[]],
    http: [['{"url":"https://example.com/"}'], ['{"method":"POST","url":"https://example.com/","body":"x"}']], fetch: [['{"url":"https://example.com/"}']],
    spawnAgent: [['{"task":"do it"}'], ['{"task":"do it","background":true}']], models: [[]], agents: [[]], stopAgent: [["sub-1"]],
    messageAgent: [['{"agent":"sub-1","message":"hi"}']], mcp: [['{"list":true}'], ['{"server":"fs","tool":"read","input":{}}']],
    code: [['{"op":"actions","path":"src/App.java","line":1}']], todos: [[null], ['[{"text":"a","status":"pending"}]']], mode: [[]], oldResult: [["1"]], commands: [[]],
      saveCommand: [["{}"]],
    deleteCommand: [["{}"]], requestMount: [["{}"]], customAgents: [[]], saveAgent: [["{}"]], deleteAgent: [["{}"]], functions: [[]], saveFunction: [["{}"]],
    deleteFunction: [["{}"]], skills: [[]], skill: [["notes", null], ["notes", '{"file":"a.md"}']], saveSkill: [["{}"]], savePlugin: [["{}"]], proposePlan: [["the plan"]],
    emit: [['{"type":"note","text":"x"}']],
  };
  test("everyExportedMethodIsRefusedByADenyAllGateAndRunsNothing", async () => {
    const ran: string[] = [], record = (what: string) => async (): Promise<string> => { ran.push(what); return '"ran"'; }, change = async (): Promise<Fields> =>
      ({ summary: "change it", user: true });
    const planning: Planning = {
      todos: record("todos"), proposePlan: record("proposePlan"), guide: () => null, mode: () => { ran.push("mode"); return ""; }, commands: record("commands"),
      commandChange: change, applyCommandChange: record("applyCommandChange"), mountRequest: change, applyMount: record("applyMount"),
        customAgents: record("customAgents"),
      agentChange: change, applyAgentChange: record("applyAgentChange"), functions: record("functions"), functionChange: change,
        applyFunctionChange: record("applyFunctionChange"),
      skills: record("skills"), skill: record("skill"), skillChange: change, applySkillChange: record("applySkillChange"),
      pluginChange: change, applyPluginChange: record("applyPluginChange"),
    };
    const subagents: Subagents = { spawn: record("spawn"), models: record("models"), agents: record("agents"), stopAgent: record("stopAgent"),
      message: record("message") };
    // Language servers that never start, since every call is refused before a server is asked.
    const lsp = new LanguageServers({ settings: settings({}), runner: fx.runner, workspace: fx.root, home: fx.home, trusted: true, bus: fx.bus,
      origin: fx.origin, readable: () => true });
    sh(fx.root, "remote", "add", "origin", "https://github.com/acme/menu.git");
    const { GitOperations } = await import("../../src/process/gitoperations.ts"), { GIT } = await import("../support/git.ts"),
      { forges } = await import("../../src/net/forges.ts");
    const oldResults: OldResults = { get: () => { ran.push("oldResult"); return ""; } };
    const no = new Asked(), api = hostApi(fx.services(no, {
      builds: (await ticker()).ops, http: http(), subagents, planning, oldResults, mcp: mcpOf(), code: lsp.code,
      git: new GitOperations(fx.runner, GIT, fx.ws, { timeoutMs: 30_000, forges: forges(), tokens: { "github.com": "tok-made-up-1" } }),
    }));
    expect(Object.keys(CALLS).sort()).toEqual([...METHODS.keys()].sort());
    const snapshot = (): string[] => (readdirSync(fx.root, { recursive: true, withFileTypes: true })).filter(e => e.isFile()).map(e =>
      join(e.parentPath, e.name))
      .filter(p => !p.includes("/.git/")).sort().map(p => `${p}=${text(p)}`);
    const before = snapshot();
    for (const [name, all] of Object.entries(CALLS)) for (const args of all) {
      no.ops.length = 0;
      const from = fx.events.length, r = JSON.parse(await api(name, args, new Clock(), new AbortController().signal)) as { error?: string },
        after = fx.events.slice(from), where = `${name} ${args}`;
      expect(no.ops.map(o => o.api), where).toEqual([name]);
      expect(r.error, where).toBe("permission denied: test");
      expect(after.filter(e => e.type === "file.changed" || e.type === "api.call" && e.body["status"] === "ok"), where).toEqual([]);
      expect(after.some(e => e.type === "permission.decided" && e.body["api"] === name && e.body["allowed"] === false), where).toBe(true);
    }
    expect(ran).toEqual([]);
    expect(snapshot()).toEqual(before);
    await lsp.close();
  });
  test("a name that is no method, and too few arguments, are errors", async () => {
    const call = async (name: string, ...args: (string | null)[]): Promise<Fields> =>
      JSON.parse(await hostApi(fx.services())(name, args, new Clock(), new AbortController().signal));
    for (const name of ["constructor", "__proto__", "toString", "waitAgent", ""]) expect(await call(name)).toEqual({ error: "there is no such api method" });
    expect(await call("readFile")).toEqual({ error: "path is empty" });
    expect(await call("writeFile", "a.txt")).toEqual({ error: "content is missing" });
    expect(await call("emit")).toEqual({ error: "event is null" });
  });
});

/** api.http and api.fetch from agent code (spec 016, AC-04, AC-07). */
describe("HttpApiTest", () => {
  let base: string, hits: number;
  beforeEach(async () => {
    hits = 0;
    const { port } = await listen(async c => {
      const [method, path] = (await requestOf(c)).head.split(" ");
      hits++;
      if (path === "/slow") await Bun.sleep(1800);
      const body = `<title>T</title><h1>Hi ${method}</h1>`;
      c.send(`HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
      c.socket.end();
    });
    const p = (await proxy("default deny\nallow site.test\n")).proxy;
    useProxy(p.address, p.credentials);
    later(() => stopProxy(p.address));
    base = "http://site.test:" + port;
  });
  const run = (js: string, gate: PermissionEngine | typeof allowAll = allowAll) => fx.run(js, fx.services(gate, { http: http() }));
  test("getAndFetchFromJs", async () => {
    const r = await run(`const a = JSON.parse(api.http({url: '${base}/a'})), b = JSON.parse(api.http('${base}/b')), p = JSON.parse(api.fetch('${base}/page'));
      ({a: a.status, body: a.body, b: b.status, title: p.title, text: p.text})`, engine("ask", "deny"));
    expect(r.error).toBeNull();
    expect(JSON.parse(r.value!)).toEqual({ a: 200, body: expect.stringContaining("<h1>Hi GET</h1>"), b: 200, title: "T", text: "# Hi GET" });
    expect(fx.types()).toContain("http.request");
    expect(fx.types()).toContain("http.response");
  });
  test("writesAskAndPlanModeDenies", async () => {
    const post = `api.http({method: 'POST', url: '${base}/x', body: '{}'})`;
    expect((await run(post, engine("ask", "deny"))).error).toContain("permission denied");
    expect((await run(post, engine("plan", "once"))).error).toContain("plan mode");
    expect(hits).toBe(0);
    expect(fx.of("permission.decided").some(e => e["kind"] === "http-write" && e["allowed"] === false)).toBe(true);
    expect((await run(`JSON.parse(${post}).body`, engine("ask", "once"))).value).toContain("Hi POST");
    expect(hits).toBe(1);
  });
  test("badRequestsFailBeforeTheGate", async () => {
    expect((await run("api.http({url: 'file:///etc/passwd'})")).error).toContain("http:// or https://");
    expect((await run(`api.http({url: '${base}/', headers: {Host: 'evil'}})`)).error).toContain("Host");
    expect((await run("api.fetch('http://denied.test/')")).error).toContain("blocked by the network rules: denied.test");
    expect(fx.of("permission.decided").some(e => String(e["summary"]).includes("file:"))).toBe(false);
  });
  test("waitingDoesNotCountAgainstTheWallClock", async () => {
    fx.engine({ wallClock: "1s" });
    expect(await run(`JSON.parse(api.http('${base}/slow')).status`)).toMatchObject({ status: "ok", value: "200" });
  });
});

describe("ToolApiTest", () => {
  test("toolRunsAndRefusesBadCalls", async () => {
    const { ops: builds } = await ticker(), s = fx.services(undefined, { builds });
    const r = await fx.ok(`const out = [];
      for (const f of [() => api.tool('ticker', 'version'), () => api.tool('ticker', {op: 'version'}), () => api.tool('', {op: 'x'}), () =>
        api.tool('nope', {op: 'x'}), () => api.maven]) {
        try { const v = f(); out.push(v === undefined ? 'undefined' : JSON.parse(v).exitCode); } catch (e) { out.push(e.message); }
      }
      out.join('\\n')`, s);
    expect(r).toStartWith("0\n0\napi.tool needs a tool name first");
    expect(r).toContain('no tool "nope" (tools: ticker');
    expect(r).toEndWith("\nundefined");
    expect(fx.of("permission.decided")[0]).toMatchObject({ api: "tool", kind: "build", summary: "ticker version" });
  });
  test("a definition that changes while the question waits runs nothing", async () => {
    const { ops: builds } = await ticker(), asked = new Asked(() => {
      builds.useTools(definitions(defined({ description: "Another", executable: "python3", proxy: "env",
        operations: { version: { args: ["-c", "print(1)"] } } }, "ticker", "user", "other")));
      return true;
    });
    expect(await fx.fails("api.tool('ticker', 'version')", fx.services(asked,
      { builds }))).toContain("changed while its question waited, or while its run was set up; nothing was run");
    expect(fx.types()).not.toContain("process.started");
  });
});

/** Spec 092: background processes through the agent's api. */
describe("BackgroundProcessApiTest", () => {
  test("theAgentStartsReadsAndStopsAProcessAndIsToldWhenOneEnds", async () => {
    const { ops: builds } = await ticker(), s = fx.services(undefined, { builds }), ended: string[] = [];
    // Who tells the agent is the loop; this is what it is told by.
    builds.onProcessExit = p => { ended.push(`${p.id} ${p.agent} ${p.process.exitCode}`); };
    expect(await fx.ok("const p = JSON.parse(api.tool('ticker', {op: 'serve', background: true, waitFor: 'ready', timeoutMs: 60000})); [p.id, p.status, p.matched, p.output.trim()].join(' ')", s))
      // Apple's python3, which finds the real one, complains first where it may not write.
      .toMatch(/^p1 running true (python3: error: couldn't create cache file .*\n)*starting\nready/);
    expect(await fx.ok(`const l = JSON.parse(api.processes()), o = JSON.parse(api.processOutput({id: 'p1', from: 0}));
      [l.length, l[0].op, o.output.includes('ready'), o.next === o.outputChars,
        JSON.parse(api.stopProcess('p1')).status].join(' ')`, s)).toBe("1 serve true true stopped");
    const bad = await fx.each(["api.tool('ticker', {op: 'serve', waitFor: 'x'})", "api.processOutput({id: 'p1', lines: 3})", "api.processOutput('p9')",
      "api.tool('ticker', {op: 'serve', background: 'yes'})"], s);
    expect(bad.map(r => r.error)).toEqual(['"waitFor" goes with background: true', 'unknown field "lines"; expected id, from',
      "no background process p9 (known: p1)",
      '"background" must be true or false']);
    await fx.ok("api.tool('ticker', {op: 'fail', background: true})", s);
    await until("p2 to end", () => ended.length > 0);
    expect(ended).toEqual(["p2 main 3"]);
    expect(fx.of("permission.decided").some(e => String(e["summary"]).includes("in the background"))).toBe(true);
  });
  /** Spec 103, AC-10: Esc stops a process that the block is waiting on, with its children, and the log says it was stopped before it says the run ended. */
  test("escStopsTheProcessTheBlockWaitsOn", async () => {
    const { ops: builds } = await ticker(), e = fx.engine(), run = fx.run("api.tool('ticker', {op: 'serve', timeoutMs: 60000})",
      fx.services(undefined, { builds }));
    await until("the process to start", () => fx.types().includes("process.started"));
    const t0 = performance.now();
    e.cancel();
    expect((await run).status).toBe("cancelled");
    expect(performance.now() - t0).toBeLessThan(5000);
    await until("the ticker to be gone", async () => (await processesWith(fx.tmp)).length === 0);
    expect(fx.of("process.completed")).toMatchObject([{ cancelled: true }]);
    const types = fx.types();
    expect(types.indexOf("process.completed")).toBeLessThan(types.indexOf("sandbox.run_completed"));
    expect(fx.of("api.call")).toMatchObject([{ api: "tool", status: "error" }]);
    expect(types.indexOf("api.call")).toBeLessThan(types.indexOf("sandbox.run_completed"));
  });
  /** AC-10: background processes outlive Esc by design; the session's end stops them. */
  test("closingTheSessionStopsBackgroundProcesses", async () => {
    const { ops: builds } = await ticker(), e = fx.engine(), s = fx.services(undefined, { builds });
    const run = fx.run("api.tool('ticker', {op: 'serve', background: true, waitFor: 'ready', timeoutMs: 60000}); for (;;);", s);
    await until("the process to be ready", () => fx.of("api.call").length > 0);
    e.cancel();
    expect((await run).status).toBe("cancelled");
    const [p] = builds.started();
    expect(p!.process.alive).toBe(true);
    await builds.close();
    expect(p!.process.alive).toBe(false);
  });
  const reached = (port: number): Promise<string> => new Promise((ok, no) => {
    let got = "";
    connect({ host: "127.0.0.1", port }).on("data", d => { got += d.toString(); }).on("end", () => ok(got)).on("error", no);
  });
  /** Spec 093 AC-02: the question names the URL, and the server answers there. Spec 096 AC-03: also on a port that the agent picks within the field's range. */
  test("aServerTheUserCanOpen", async () => {
    const { ops: builds, port } = await ticker(), all = new Asked(() => true);
    expect(await fx.ok("const p = JSON.parse(api.tool('ticker', {op: 'listen', background: true, waitFor: 'listening', timeoutMs: 60000})); [p.status, p.matched, p.serves, p.url].join(' ')",
      fx.services(all, { builds }))).toBe(`running true ${port} http://localhost:${port}`);
    expect(await reached(port)).toBe("hello from the sandbox\n");
    expect(all.summaries[0]).toContain(`in the background, serving http://localhost:${port}`);
    expect(all.ops[0]!.detail).toMatchObject({ background: true, serving: expect.stringContaining(`http://localhost:${port}`) });
  });
  test("aServerOnThePortTheAgentChose", async () => {
    const { ops: builds } = await ticker(), port = await freePort();
    expect(await fx.ok(`const p = JSON.parse(api.tool('ticker', {op: 'choose', port: ${port}, background: true, waitFor: 'listening', timeoutMs: 60000})); [p.status, p.serves, p.url].join(' ')`,
      fx.services(undefined, { builds }))).toBe(`running ${port} http://localhost:${port}`);
    expect(await reached(port)).toBe("hello from the sandbox\n");
  });
});

describe("McpSessionTest", () => {
  const server = () => stdio((m, { say }) => {
    if (m["method"] === "tools/call") say(mcpAnswer(m, { content: [{ type: "text", text: JSON.stringify((m["params"] as Fields)["arguments"]) }],
      isError: false }));
  });
  test("listAndCallToolsUnderTheGate", async () => {
    const { client, sent } = server(), all = new Asked(() => true), s = fx.services(all, { mcp: mcpOf({ client }) });
    expect(JSON.parse(await fx.ok("api.mcp({list: true})", s))).toEqual([{ server: "fs", transport: "stdio", available: true, tools: [{ name: "read" }] }]);
    expect(JSON.parse(await fx.ok("api.mcp({server: 'fs', tool: 'read', input: {path: 'a.txt', n: 1}})", s)).content[0].text).toBe('{"path":"a.txt","n":1}');
    expect(all.kinds).toEqual(["read", "mcp"]);
    expect(all.ops[1]).toMatchObject({ summary: 'mcp fs/read {"path":"a.txt","n":1}',
      detail: { server: "fs", tool: "read", op: "fs/read", input: { path: "a.txt", n: 1 } } });
    expect(sent.length).toBe(1);
    const bad = await fx.each(["api.mcp({})", "api.mcp({server: 'fs', tool: 'nope'})", "api.mcp({server: 'x', list: true})", "api.mcp({tool: 'read'})",
      "api.mcp({server: 'fs', tool: 'read', input: [1]})",
      "api.mcp({server: 'fs', tool: 'read', timeoutMs: 0})", "api.mcp({server: 'fs', tool: 'read', extra: 1})", "api.mcp({server: 5, tool: 'read'})"], s);
    expect(bad.map(r => r.error)).toEqual(['api.mcp needs a "tool", or {list: true} to see the tools', 'fs has no tool "nope" (tools: read)',
      'no MCP server "x" (servers: fs)',
      'api.mcp needs a "server"', '"input" must be an object of the tool\'s arguments', '"timeoutMs" must be a whole number from 1 to 600000',
      'api.mcp does not take "extra" (takes: input, list, server, timeoutMs, tool)', '"server" must be a string']);
    expect(all.ops.length).toBe(2);
  });
  test("aDeniedCallNeverReachesTheServer", async () => {
    const { client, sent } = server();
    expect(await fx.fails("api.mcp({server: 'fs', tool: 'read'})", fx.services(new Asked(), { mcp: mcpOf({ client }) }))).toBe(
      "Error: permission denied: test");
    expect(sent).toEqual([]);
  });
});

/** Spec 200: pull requests are read and opened through the git host's API with the user's token, which nobody sees. */
describe("GitPullReadsSessionTest", () => {
  const TOKEN = "tok-gh-200-secret", CODE = `[${["{op: 'prList'}", "{op: 'prView', number: 3}"].map(r => say(`api.git(${r})`)).join()}].join('\\n')`;
  const setUp = async (git: Fields = {}): Promise<{ forge: FakeForge; services: (gate: ApiServices["gate"]) => ApiServices }> => {
    fx.close();
    fx = await Fixture.create({ git: { tokens: { "github.com/acme": TOKEN }, secretNames: { "github.com/acme": "GH_200" }, ...git } });
    sh(fx.root, "remote", "add", "origin", "https://github.com/acme/menu.git");
    const forge = await FakeForge.start(), h = http();
    h.forges = (): ForgeClient => forge.client({ path: false });
    return { forge, services: gate => fx.services(gate, { http: h }) };
  };
  const LISTED = JSON.stringify([{ number: 5, title: "Add the menu", html_url: "https://github.com/acme/menu/pull/5", state: "open", draft: false,
    head: { ref: "work", sha: "6dcb09b5b57875f334f61aebed695e2e4193db5e" }, base: { ref: "main" }, user: { login: "octo" },
      updated_at: "2026-12-18T10:00:00Z" }]);
  test("readsDontAskAndTheTokenStaysOutOfTheLog", async () => {
    const { forge, services } = await setUp();
    forge.status = 404;
    forge.answer = '{"message":"Not Found"}';
    const v = await fx.ok(CODE, services(engine("ask", "deny")));
    expect(v).toContain("(HTTP 404)");
    expect(fx.types()).not.toContain("permission.asked");
    expect(JSON.stringify([v, fx.events])).not.toContain(TOKEN);
  });
  /** An API that refuses the token and echoes it: it reaches neither the agent nor the log. */
  test("anEchoedTokenStaysOutOfTheResultAndTheLog", async () => {
    const { forge, services } = await setUp();
    forge.status = 401;
    forge.answer = `{"message": "Bad credentials: Bearer ${TOKEN}"}`;
    const v = await fx.ok(CODE, services(engine("ask", "deny")));
    expect(v).toContain("GitHub refused reading the pull requests on acme/menu (HTTP 401): Bad credentials: Bearer ***");
    expect(JSON.stringify([v, fx.events])).not.toContain(TOKEN);
    expect(fx.of("git.credentials_needed")[0]).toEqual({ op: "prList", refused: true, target: "github.com/acme/menu",
      notice: "GitHub refused reading pull requests on acme/menu (HTTP 401)"
      + ' with the token in GH_200 (git.credentials key "github.com/acme"): check it hasn\'t expired and can read the repository; after changing it, restart JHarness' });
  });
  /** Plan mode allows the reads, as they change nothing. */
  test("planModeReadsAndTheEventIsHostStamped", async () => {
    const { forge, services } = await setUp();
    forge.status = 200;
    forge.answer = LISTED;
    expect(JSON.parse(await fx.ok("api.git({op: 'prList'})", services(engine("plan", "deny")))).output).toContain("#5 work → main: Add the menu");
    expect(fx.events.find(e => e.type === "git.pr_listed")).toMatchObject({ source: "host",
      body: { provider: "github", host: "github.com", repository: "acme/menu", count: 1, truncated: false } });
    expect(JSON.stringify(fx.events)).not.toContain(TOKEN);
  });
  test("offlineModeRefusesBoth", async () => {
    const { services } = await setUp({ offline: true }), v = await fx.ok(CODE, services(allowAll));
    expect(v).toContain("offline mode: git prList needs the network");
    expect(v).toContain("offline mode: git prView needs the network");
  });
  test("a pull request that is opened is the one that was asked about", async () => {
    const { forge, services } = await setUp();
    forge.status = 201;
    forge.answer = JSON.stringify({ number: 7, html_url: "https://github.com/acme/menu/pull/7", draft: false });
    // The remote leads elsewhere by the time of the yes: the request still goes where the question said.
    const all = new Asked(() => { sh(fx.root, "remote", "set-url", "origin", "https://github.com/acme/other.git"); return true; });
    expect(JSON.parse(await fx.ok("api.git({op: 'pr', title: 'T', base: 'main', head: 'work'})", services(all)))).toMatchObject({ number: 7,
      repository: "acme/menu" });
    expect(all.summaries).toEqual(["GitHub pull request on acme/menu: work → main: T"]);
    expect(forge.routed.length).toBe(1);
    expect(fx.of("github.pr_created")).toEqual([{ repository: "acme/menu", number: 7, url: "https://github.com/acme/menu/pull/7", base: "main",
      head: "work" }]);
  });
});
/** Spec 134, 172: a pull request without a token for its repository says how the user sets one up, before anyone is asked. */
async function saysHow(url: string, product: string, noun: string, target: string, secret: string): Promise<void> {
  fx.close();
  fx = await Fixture.create({ git: { tokens: { "github.com/acme/other": "tok-acme-other-secret" } } });
  sh(fx.root, "remote", "add", "origin", url);
  const asked = new Asked(() => true), error = await fx.fails("api.git({op: 'pr', title: 'T', base: 'main', head: 'work'})",
    fx.services(asked, { http: http() }));
  for (const part of [`needs a ${product} token, and none is mapped for ${target}`, secret, "~/.jharness/secrets (mode 0600)",
    "restart JHarness"]) expect(error).toContain(part);
  const [needed] = fx.of("git.credentials_needed");
  expect(needed).toMatchObject({ op: "pr", refused: false, target });
  expect(needed!["notice"]).toStartWith(`opening a ${noun} on ${target} needs a ${product} token: add`);
  expect(asked.ops).toEqual([]);
  expect(JSON.stringify(fx.events)).not.toContain("tok-acme-other-secret");
}
describe("GitTokensTest", () => {
  test("aPullRequestWithoutItsTokenSaysHow", () =>
    saysHow("https://github.com/acme/menu.stream.git", "GitHub", "pull request", "github.com/acme/menu.stream", "GITHUB_TOKEN"));
});
describe("GitHostsSessionTest", () => {
  test("aBitbucketPullRequestWithoutItsTokenSaysHow", () =>
    saysHow("https://bitbucket.org/acme/menu.git", "Bitbucket Cloud", "pull request", "bitbucket.org/acme/menu", "BITBUCKET_TOKEN"));
  test("aMergeRequestWithoutItsTokenSaysHow", () => saysHow("https://gitlab.com/acme/menu.git", "GitLab", "merge request", "gitlab.com/acme/menu",
    "GITLAB_TOKEN"));
});

describe("one call", () => {
  const seen: string[] = [];
  const hooks = (block: string | null = null, more: Partial<Hooks> = {}): Hooks => ({
    preTool: async (agent, api, kind, summary, detail) => { seen.push(`pre ${agent} ${api} ${kind} ${summary} ${JSON.stringify(detail)}`); return block; },
    postTool: async (_, api, kind, summary, status, result, error) => { seen.push(`post ${api} ${kind} ${summary} ${status} ${result} ${error}`); }, ...more,
  });
  beforeEach(() => { seen.length = 0; });
  test("hooks come before the gate and after the end, whatever it was", async () => {
    const no = new Asked();
    await fx.ok("api.stat('nope')", fx.services(allowAll, { hooks: hooks() }));
    await fx.fails("api.deleteFile('src/App.java')", fx.services(no, { hooks: hooks() }));
    await fx.fails("api.readFile('nope')", fx.services(allowAll, { hooks: hooks() }));
    expect(await fx.fails("api.deleteFile('src/App.java')", fx.services(no, { hooks: hooks("careful: no") }))).toBe("Error: blocked by hook careful: no");
    expect(no.ops.length).toBe(1);
    expect(seen.map(s => s.slice(0, 60))).toEqual(['pre main stat read stat nope {"path":"nope"}',
      'post stat read stat nope ok {"path":"nope","exists":false,"t',
      'pre main deleteFile write delete src/App.java (66 bytes) {"p', "post deleteFile write delete src/App.java (66 bytes) denied ",
        'pre main readFile read read nope {"path":"nope"}',
      "post readFile read read nope error null no such file: nope", 'pre main deleteFile write delete src/App.java (66 bytes) {"p',
        "post deleteFile write delete src/App.java (66 bytes) blocked"]);
    expect(fx.of("api.call").at(-1)).toEqual({ api: "deleteFile", status: "blocked", summary: "delete src/App.java (66 bytes)", error: "careful: no" });
  });
  test("the clock stands still for hooks and questions, not for the work", async () => {
    fx.engine({ wallClock: "1s" });
    const slow = async (): Promise<null> => { await Bun.sleep(600); return null; };
    const s = fx.services(new Asked(async () => { await Bun.sleep(600); return true; }),
      { hooks: hooks(null, { preTool: slow, postTool: async () => { await slow(); } }) });
    expect((await fx.run("api.stat('a'); 'done'", s)).value).toBe("done");
    const planning = { mode: () => "" } as unknown as Planning;
    planning.commands = async () => { await Bun.sleep(3000); return "[]"; };
    expect(await fx.run("api.commands()", fx.services(allowAll, { planning }))).toMatchObject({ status: "cancelled", limit: "wallClock" });
  });
  test("a body runs as its caller, and what it starts ends with its run", async () => {
    const callers: string[] = [], planning = { commands: () => { callers.push(Caller.current()); return "[]"; } } as unknown as Planning;
    await fx.ok("api.commands()", { ...fx.services(allowAll, { planning }), origin: () => ({ agent: "sub-7", turn: 3 }) });
    expect(callers).toEqual(["sub-7"]);
    expect(fx.events.find(e => e.type === "api.call")).toMatchObject({ agent: "sub-7", turn: 3 });
  });
  test("nothing happens after Esc in a question, though the answer is yes", async () => {
    const yes = Promise.withResolvers<boolean>(), e = fx.engine(), asked = new Asked(() => yes.promise),
      run = fx.run("api.writeFile('a.txt', 'x')", fx.services(asked, { checkpoints: fx.checkpoints() }));
    await until("the question", () => asked.ops.length > 0);
    const t0 = performance.now();
    e.cancel();
    expect(await run).toMatchObject({ status: "cancelled", error: "interrupted" });
    expect(performance.now() - t0).toBeLessThan(1500);
    const count = fx.events.length;
    expect(fx.types().slice(-2)).toEqual(["api.call", "sandbox.run_completed"]);
    yes.resolve(true);
    await Bun.sleep(100);
    expect(fx.events.length).toBe(count);
    expect(exists(fx.path("a.txt"))).toBe(false);
    // And the next run is as good as new.
    await fx.ok("api.writeFile('a.txt', 'y')");
    expect(text(fx.path("a.txt"))).toBe("y");
  });
  test("a folder's deletion stops at the next file after Esc, and what went can come back", async () => {
    for (let i = 0; i < 300; i++) fx.write("d/f" + i, "x".repeat(100_000));
    const checkpoints = fx.checkpoints(), e = fx.engine(), run = fx.run("api.deleteFolder('d')", fx.services(allowAll, { checkpoints }));
    await until("a few to go", () => fx.of("checkpoint.saved").length > 5);
    e.cancel();
    expect((await run).status).toBe("cancelled");
    const left = readdirSync(fx.path("d")).length;
    expect(left).toBeGreaterThan(0);
    await Bun.sleep(100);
    expect(readdirSync(fx.path("d")).length).toBe(left);
    expect(fx.types()).not.toContain("folder.deleted");
    expect((await checkpoints.restore(0, false)).done).toBe(true);
    expect(readdirSync(fx.path("d")).length).toBe(300);
  });
  test("a result that is too large is an error", async () => {
    const planning = { commands: () => "x".repeat((16 << 20) + 1) } as unknown as Planning;
    expect(await fx.fails("api.commands()",
      fx.services(allowAll, { planning }))).toBe("Error: the result has 16777217 characters; a call returns up to 16777216");
  });
  test("a long text of the agent's is cut in events", async () => {
    await fx.fails("api.readFile('x'.repeat(5000000))");
    await fx.ok("api.grep({pattern: 'y'.repeat(200000)})").catch(() => {});
    for (const b of fx.of("api.call")) expect(JSON.stringify(b).length).toBeLessThan(200_000);
  });
  test("the refusals that need no question come before submitted code is loaded", async () => {
    let checked = 0;
    const change = async (): Promise<Fields> => { checked++; return { summary: "save it", path: "p", user: false }; };
    const planning = { commandChange: change, functionChange: change, agentChange: change, skillChange: change, pluginChange: change, applyFunctionChange: async () =>
      "{}" } as unknown as Planning;
    const gate = { ...allowAll, precheck: () => ({ allowed: false, reason: "plugin x can't use it", by: null }) },
      calls = ["saveCommand", "deleteCommand", "saveFunction", "deleteFunction",
      "saveAgent", "deleteAgent", "saveSkill", "savePlugin"].map(m => `api.${m}({})`);
    for (const r of await fx.each(calls, fx.services(gate, { planning }))) expect(r.error).toBe("permission denied: plugin x can't use it");
    expect(checked).toBe(0);
    // A plugin's check and its first run take their time outside the block's.
    const paused: boolean[] = [], clock = new Clock(), look = async (): Promise<Fields> => { paused.push(clock.isPaused); return { summary: "save it", fingerprint: "f" }; };
    await hostApi(fx.services(new Asked(() => true), { planning: { pluginChange: look, applyPluginChange: async () => { await look(); return "{}"; } } as unknown as Planning }))("savePlugin", ["{}"], clock, new AbortController().signal);
    expect(paused).toEqual([true, true]);
    const all = new Asked(() => true);
    await fx.ok("api.saveFunction({})", fx.services(all, { planning }));
    // A project's function is decided like a write, and the question shows neither the summary twice nor what decides that.
    expect(all.ops).toEqual([{ api: "saveFunction", kind: "write", summary: "save it", detail: { path: "p" } }]);
  });
});
