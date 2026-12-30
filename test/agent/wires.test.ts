// What a session hands to its parts, where a line left out would go unnoticed: each of these fails without it.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentDefinition } from "../../src/agent/agentdefinition.ts";
import { BranchWatch } from "../../src/agent/branchwatch.ts";
import { thresholds } from "../../src/agent/sessionreviewer.ts";
import { EventBus } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import { twoPlaces } from "../../src/net/decisionreviewer.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { descendants, stillRuns } from "../../src/process/runner.ts";
import { find, save } from "../../src/agent/sessionstate.ts";
import { load, loadProject, MAX_PROJECT_CHARS } from "../../src/net/networkrules.ts";
import { projectHashes } from "../../src/process/tooldefinitions.ts";
import { fair, longestWait } from "../support/holds.ts";
import { cleanUp, chmod, dir, file, temp } from "../support/help.ts";
import { repository, sh } from "../support/git.ts";
import * as Streams from "../support/streams.ts";
import { sse, StubModel } from "../support/stubmodel.ts";
import { until } from "../support/until.ts";
import { Asking, jh, js, open, tries } from "./opened.ts";

afterEach(cleanUp);
const agent = (o: Partial<AgentDefinition>): AgentDefinition =>
  ({ name: "x", source: "user", dir: "/", description: "d", model: null, tools: null, maxSteps: null, mode: null, prompt: null, helpers: null, ...o });
const tool = (executable: string, args: string[], more: Fields = {}): string => write({ description: "d", executable, proxy: "none", operations: { x: { args } }, ...more });
const once = new Asking().prompter;

describe("the limits of a session", () => {
  test("files.deny hides files from the programs that tools start", async () => {
    await using s = await open({ trusted: true, settings: '{"files": {"deny": ["private/**"]}}', prompter: once, replies: [js("JSON.parse(api.tool('show', {op: 'x'})).output"), "done"], before: p => {
      file(join(p.root, "private/k.txt"), "CANARY-77\n");
      file(join(p.root, "open.txt"), "PLAIN-78\n");
      file(jh(p.home, "tools/show.json"), tool("cat", ["open.txt", "private/k.txt"]));
    } });
    await s.turn("go");
    expect(s.asked(1)).toContain("PLAIN-78");
    expect(s.asked(1)).not.toContain("CANARY-77");
  });
  test("files.deny holds for the folders that tools run in", async () => {
    await using s = await open({ trusted: true, settings: '{"files": {"deny": ["private/**", "private"]}}', prompter: once, replies: [js("try { api.tool('here', {op: 'x', folder: 'private'}) } catch (e) { e.message }"), "done"], before: p => {
      file(join(p.root, "private/k.txt"));
      file(jh(p.home, "tools/here.json"), tool("pwd", ["-P"], { folder: { description: "where" } }));
    } });
    await s.turn("go");
    expect(s.asked(1)).toContain('"folder" is on the deny list (files.deny): private');
  });
  test("a custom agent's mode makes a session stricter, never looser", async () => {
    for (const [settings, own, is] of [["ask", "auto", "ask"], ["plan", "accept-edits", "plan"], ["auto", "plan", "plan"], ["auto", "ask", "ask"]] as const) {
      await using s = await open({ settings: write({ permissions: { mode: settings } }), prompter: new Asking("deny").prompter, agent: agent({ mode: own }) });
      expect(s.session.mode, `${settings} and ${own}`).toBe(is);
    }
  });
  test("a custom agent's tools bind its hooks", async () => {
    await using s = await open({ settings: '{"permissions": {"mode": "auto"}}', prompter: once, agent: agent({ tools: new Set(["readFile"]) }), replies: [js("api.readFile('src/App.java')"), "done"],
      before: p => { file(jh(p.home, "hooks/w.js"), "function postTool() { let said; try { api.writeFile('by-hook.txt', 'x'); said = 'wrote'; } catch (e) { said = e.message; } return {message: said}; }"); } });
    await s.turn("go");
    expect(existsSync(join(s.root, "by-hook.txt"))).toBeFalse();
    expect(s.asked(1)).toContain("can't use api.writeFile");
  });
  test("processes.max and processes.outputChars hold for background processes", async () => {
    await using s = await open({ trusted: true, settings: '{"processes": {"max": 1}, "permissions": {"mode": "auto"}}', prompter: once, before: p => { file(jh(p.home, "tools/nap.json"), tool("sleep", ["20"])); },
      replies: [tries("api.tool('nap', {op: 'x', background: true})", "api.tool('nap', {op: 'x', background: true})"), "done"] });
    await s.turn("go");
    expect(s.asked(1)).toContain("ok\n1 background processes are running, the most allowed (processes.max)");
  });
  test("git tokens and the reviewer's key are left out of the body log", async () => {
    const TOKEN = "made-up-git-token-1234567", KEY = "made-up-reviewer-key-7654321";
    using stub = new StubModel().enqueue(sse(Streams.openAiReply("Seen.")));
    await using s = await open({ provider: null, prompter: once, settings: write({ model: "m", models: { m: { provider: "openai-compatible", baseUrl: stub.baseUrl + "/v1", model: "q", logBodies: true } },
      git: { credentials: { "git.example": "GIT_TOKEN" } }, reviewer: { enabled: true, url: "http://127.0.0.1:9/v1/systemone", apiKeyEnv: "REVIEW_KEY" } }),
    before: p => { chmod(file(jh(p.home, "secrets"), `GIT_TOKEN=${TOKEN}\nREVIEW_KEY=${KEY}\n`), 0o600); } });
    await s.turn(`pasted: ${TOKEN} and ${KEY}`);
    const bodies = readFileSync(s.session.bodyLogPath!, "utf8");
    expect(bodies).toContain("pasted: ");
    expect(bodies).not.toContain(TOKEN);
    expect(bodies).not.toContain(KEY);
  });
  test("so is the key of a reviewer that /reviewer on starts later (spec 257)", async () => {
    const KEY = "made-up-reviewer-key-2571234";
    using stub = new StubModel().enqueue(sse(Streams.openAiReply("Seen.")));
    await using s = await open({ provider: null, prompter: once, settings: write({ model: "m", models: { m: { provider: "openai-compatible", baseUrl: stub.baseUrl + "/v1", model: "q", logBodies: true } },
      reviewer: { enabled: false, url: "http://127.0.0.1:9/v1/systemone", apiKeyEnv: "REVIEW_KEY" } }),
    before: p => { chmod(file(jh(p.home, "secrets"), `REVIEW_KEY=${KEY}\n`), 0o600); } });
    expect(s.session.switchReviewer(true)).toBe("started");
    await s.turn("pasted: " + KEY);
    const bodies = readFileSync(s.session.bodyLogPath!, "utf8");
    expect(bodies).toContain("pasted: ");
    expect(bodies).not.toContain(KEY);
  });
});

describe("the end of a session, and what it cuts off", () => {
  test("a command that starts as the session closes starts no process", async () => {
    const s = await open({ before: p => { file(jh(p.home, "commands/hi.js"), "function run() { return {print: 'x'}; }"); } }), commands = await s.session.commands();
    const before = new Set(descendants(process.pid).map(p => p.pid)), closing = s.close(), said = await commands.run("hi", "").then(() => "ran", (e: Error) => e.message);
    await closing;
    expect(said).toBe("the session is closed");
    await until("no process", () => descendants(process.pid).filter(p => !before.has(p.pid) && stillRuns(p)).length === 0, 1000);
  });
  test("commands that load as the session closes say so before the log goes, and none load after", async () => {
    const s = await open({ before: p => { for (const n of ["a", "b", "c"]) file(jh(p.home, `commands/${n}.js`), "function run() { return {print: 'x'}; }"); } });
    // The second waits for the first, so it would begin after the close.
    const loads = [s.session.commands(), s.session.commands()].map(l => l.then(() => "loaded", (e: Error) => e.message));
    await s.close();
    const events = s.events.length;
    expect((await Promise.all(loads)).at(-1)).toBe("the session is closed");
    await Bun.sleep(300);
    expect(s.events.slice(events).map(e => e.type)).toEqual([]);
  });
  test("a reload that a stopped call asked for still runs", async () => {
    await using s = await open();
    const block = Promise.withResolvers<void>(), stop = new AbortController();
    let ran = false;
    const running = s.session.around(async () => { await block.promise; return { status: "ok", value: null, error: null, line: 0, limit: null, output: "", durationMs: 0 }; });
    Cancel.by(stop.signal, () => { s.session.reloadWhenIdle(async () => { ran = !Cancel.cancelled(); }); });
    stop.abort();
    await Bun.sleep(20);
    block.resolve();
    await running;
    await until("the reload", () => ran, 2000);
  });
  test("a close that a stopped call asked for ends servers in order", async () => {
    const seen: string[] = [];
    using server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async q => {
      seen.push(q.method);
      if (q.method !== "POST") return new Response(null, { status: q.method === "DELETE" ? 200 : 405 });
      const m = await q.json() as { id?: number; method: string }, headers = { "mcp-session-id": "one" };
      return m.id === undefined ? new Response(null, { status: 202, headers }) : Response.json({ jsonrpc: "2.0", id: m.id,
        result: m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "s", version: "1" } } : { tools: [] } }, { headers });
    } });
    const s = await open({ settings: write({ mcp: { servers: { one: { url: `http://127.0.0.1:${server.port}/mcp` } } } }) });
    await Cancel.by(AbortSignal.abort(), () => s.close());
    expect(seen).toContain("DELETE");
  });
  test("a model switch that the end overtakes changes nothing", async () => {
    let asked = false;
    using server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: async () => { asked = true; await Bun.sleep(300); return new Response(null, { status: 404 }); } });
    const profile = { provider: "openai-compatible", baseUrl: `http://127.0.0.1:${server.port}/v1`, model: "q" };
    const s = await open({ settings: write({ models: { b: profile } }) }), switching = s.session.switchModel("b").then(() => "switched", (e: Error) => e.message);
    await until("the question about the window", () => asked);
    await s.close();
    expect(await switching).toBe("the session is closed");
    expect(s.of("session.model_changed")).toEqual([]);
  });
  test("a branch isn't looked at after the end, and no timer stays", async () => {
    const ws = repository(join(temp(), "ws")), bus = new EventBus("s-b"), seen: string[] = [], who = { agent: "main", turn: 0 }, watch = new BranchWatch(ws, bus, () => who);
    bus.subscribe(e => { if (e.type === "git.branch") seen.push(String(e.body["branch"])); });
    watch.watch(3_600_000);
    sh(ws, "symbolic-ref", "HEAD", "refs/heads/other");
    bus.publish(who, "api.call", { api: "git", status: "ok" });
    watch.close();
    await Bun.sleep(30);
    expect(seen).toEqual([]);
    // A program with nothing else to wait for ends.
    const own = join(temp(), "own.ts"), at = (p: string): string => write(join(import.meta.dir, "../../src", p));
    writeFileSync(own, `import { BranchWatch } from ${at("agent/branchwatch.ts")}; import { EventBus } from ${at("events/bus.ts")};
      const w = new BranchWatch(${write(ws)}, new EventBus("s-c"), () => ({ agent: "main", turn: 0 })); w.watch(3_600_000); w.close();`);
    const p = Bun.spawn([process.execPath, own], { env: {}, stdio: ["ignore", "ignore", "ignore"] });
    try { await until("its end", () => p.exitCode !== null, 5000); expect(p.exitCode).toBe(0); }
    finally { p.kill("SIGKILL"); await p.exited; }
  });
});

describe("projects with thousands of files", () => {
  test("leave the thread to others, and huge rules are refused", async () => {
    const tmp = temp(), home = join(tmp, "home"), root = join(tmp, "ws");
    for (let i = 0; i < 4000; i++) file(jh(root, `tools/t${i}.json`), tool("sleep", ["1"]));
    const { longest, took } = await longestWait(async () => { expect((await projectHashes(home, root)).size).toBe(4000); });
    expect(longest).toBeLessThan(fair(took));
    const rules = jh(root, "network.rules"), line = "allow a.example.com\n";
    file(rules, line.repeat(Math.floor(MAX_PROJECT_CHARS / line.length)));
    expect(loadProject(rules).rules.length).toBeGreaterThan(6000);
    file(rules, line.repeat(Math.ceil(MAX_PROJECT_CHARS / line.length)));
    expect(() => loadProject(rules)).toThrow(rules + ": is larger than 128 KB");
    await expect(open({ tmp, trusted: true })).rejects.toThrow("is larger than 128 KB");
    expect(load(rules).rules.length, "the user's own has no limit").toBeGreaterThan(6000);
  });
  test("a resumed conversation of 200,000 messages goes on", async () => {
    const tmp = temp(), home = join(tmp, "home"), root = join(tmp, "ws"), conversation = Array.from({ length: 200_000 }, (_, i) => ({ role: i % 2 ? "assistant" as const : "user" as const, content: "x" }));
    await save({ session: "s-long", workspace: dir(root), profile: null, model: "m", turn: 5, conversation, compactedThrough: 0, forkedFrom: null, updated: "x", firstPrompt: null }, home, root);
    // It is over the model's window, so the first reply is the summary.
    await using s = await open({ tmp, resume: { state: await find(home, root, "s-long"), fork: false }, replies: ["A summary.", "Going on."] });
    expect(await s.turn("go")).toMatchObject({ stopReason: "done", reply: "Going on." });
    expect(s.of("context.compacted")).toHaveLength(1);
  });
});

describe("shares", () => {
  test("are rounded half up on the digits they are written with", () => {
    expect(thresholds({ askBelow: 0.145, denyBelow: 0.005, askBelowByKind: new Map([["build", 0.285], ["edit", 1.005]]) } as never)).toBe("asks below 0.15 (0.29 for build; 1.01 for edit), denies below 0.01");
    for (const [n, says] of [[0, "0.00"], [1, "1.00"], [0.6, "0.60"], [0.995, "1.00"], [1e-7, "0.00"], [0.004999, "0.00"], [0.145, "0.15"]] as const) expect(twoPlaces(n)).toBe(says);
  });
});
