// jharness -p: options, what goes to stdout and stderr, exit codes, and what a signal or a crash leaves.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { find } from "../../src/agent/sessionstate.ts";
import { Opening } from "../../src/agent/opening.ts";
import * as Crash from "../../src/cli/crashreport.ts";
import { CLOSE, Ending, FINISH } from "../../src/cli/ending.ts";
import { HeadlessResult } from "../../src/cli/headless.ts";
import { help, parse } from "../../src/cli/options.ts";
import { Kept, Lines, output } from "../../src/cli/output.ts";
import { dollars } from "../../src/cli/usage.ts";
import * as Safe from "../../src/cli/terminalsafe.ts";
import { beside } from "../../src/events/bodylog.ts";
import { EventBus, main } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import { ignored } from "../../src/events/libc.ts";
import { pathFor } from "../../src/events/sessionlog.ts";
import { VERSION } from "../../src/events/version.ts";
import { bubblewrapForTests } from "../../src/process/childsandbox.ts";
import { descendants, stillRuns } from "../../src/process/runner.ts";
import { seed } from "../../src/process/tooldefinitions.ts";
import { ProjectRules } from "../../src/security/projectrules.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { js, TEST_ENGINE } from "../agent/opened.ts";
import { runsUntil } from "../support/agentwaits.ts";
import { bubblewrap } from "../support/bubblewraps.ts";
import { cleanUp, file, MAC, mode } from "../support/help.ts";
import { Gen } from "../support/gen.ts";
import * as S from "../support/streams.ts";
import { fair, longestWait } from "../support/holds.ts";
import { until } from "../support/until.ts";
import { Cli } from "./help.ts";

afterEach(cleanUp);
const CHANGE = js("api.writeFile('a.txt', 'changed')"), text = (c: Cli, f = "a.txt"): string => readFileSync(join(c.ws, f), "utf8");
const types = (events: readonly Fields[]): unknown[] => events.map(e => e["type"]);

describe("MainTest", () => {
  test("versionAndHelp", async () => {
    const c = new Cli();
    expect(await c.bare(["--version"])).toBe(0);
    expect(c.out).toBe(`jharness ${VERSION}\n`);
    expect(await c.bare(["--help"])).toBe(0);
    expect(c.out).toContain("--model");
    expect(c.out, "test options are hidden").not.toContain("--replay");
  });
  test("old results that went are said once, beside the reply", async () => {
    const c = new Cli(), steps = Array.from({ length: 7 }, (_, i) => js(`'${i} '.repeat(3000)`));
    c.settings('{"agent": {"letGoAt": 3000}}');
    expect(await c.run("--replay", c.replay(...steps, "Done."), "-p", "go")).toBe(0);
    expect(c.err).toMatch(/^jharness: let go of 2 old results: about [\d,]+ → [\d,]+ tokens$/m);
    expect(c.out).not.toContain("let go of");
    expect(await c.run("--replay", c.replay(...steps, "Done."), "--output", "stream-json", "-p", "go")).toBe(0);
    expect(c.err).not.toContain("let go of");
    expect(c.out.split("\n").filter(l => l.includes('"type":"context.let_go"'))).toHaveLength(1);
  });
  test("resumeAndForkHeadless", async () => {
    const c = new Cli();
    expect(await c.run("--resume", "-p", "go on")).toBe(2);
    expect(c.err).toContain("no session to resume");
    expect(await c.run("--replay", c.replay("The number is 7."), "-p", "remember 7")).toBe(0);
    const { session: id } = await find(c.home, c.ws, null), again = c.replay("You said 7.");
    expect(await c.run("--replay", again, "--resume", "-p", "what number?")).toBe(0);
    expect(c.out).toContain("You said 7.");
    const st = await find(c.home, c.ws, id);
    expect(st.turn).toBe(2);
    expect(st.conversation.map(m => m.content)).toEqual(["remember 7", "The number is 7.", "what number?", "You said 7."]);
    expect(await c.run("--replay", again, "--fork", id, "-p", "again")).toBe(0);
    const f = await find(c.home, c.ws, "last");
    expect(f.session).not.toBe(id);
    expect(f.forkedFrom).toBe(id);
    expect((await find(c.home, c.ws, id)).turn, "the original is unchanged").toBe(2);
    expect(await c.run("--resume", "--fork", "-p", "x")).toBe(2);
    expect(c.err).toContain("not both");
    expect(await c.run("--resume", "s-nope", "-p", "x")).toBe(2);
    expect(c.err).toContain("no session s-nope");
  });
  test("headlessRunsOneTurn", async () => {
    const c = new Cli();
    expect(await c.run("--replay", c.replay(js("api.readFile('a.txt')"), "The file says hello."), "-p", "read a.txt")).toBe(0);
    expect(c.out).toBe(js("api.readFile('a.txt')") + "\nThe file says hello.\n");
    expect(c.err).toBe("");
  });
  test("headlessDeniesChanges", async () => {
    const c = new Cli();
    expect(await c.run("--replay", c.replay(CHANGE, "Could not write."), "-p", "change it")).toBe(0);
    expect(text(c)).toBe("hello file");
  });
  test("turnErrorExitsOne", async () => {
    const c = new Cli();
    expect(await c.run("--replay", c.replay(js("1")), "-p", "x")).toBe(1);
    expect(c.err).toContain("no more replies");
  });
  test("untrustedProjectSettingsCantLoosenRules", async () => {
    const c = new Cli();
    file(join(c.ws, ".jharness/settings.json"), '{"permissions":{"mode":"auto"}}');
    expect(await c.run("--replay", c.replay(CHANGE, "done"), "-p", "change it")).toBe(0);
    expect(text(c), "auto from an untrusted project is ignored").toBe("hello file");
    expect(c.logged("settings.ignored")).toMatchObject([{ keys: ["permissions.mode"] }]);
    expect(c.logged("session.started")).toMatchObject([{ trusted: false }]);
  });
  test("trustedProjectSettingsApply", async () => {
    const c = new Cli();
    file(join(c.ws, ".jharness/settings.json"), '{"permissions":{"mode":"auto"}}');
    await TrustStore.load(c.home).record(c.ws, true);
    expect(await c.run("--replay", c.replay(CHANGE, "done"), "-p", "change it")).toBe(0);
    expect(text(c)).toBe("changed");
    expect(c.logged("session.started")).toMatchObject([{ trusted: true }]);
  });
  test("trustedProjectSettingsBehindALinkCantLoosenRules", async () => {
    const c = new Cli();
    file(join(c.ws, "shared.json"), '{"permissions":{"mode":"auto"}}');
    mkdirSync(join(c.ws, ".jharness"));
    symlinkSync("../shared.json", join(c.ws, ".jharness/settings.json"));
    await TrustStore.load(c.home).record(c.ws, true);
    expect(await c.run("--replay", c.replay(CHANGE, "done"), "-p", "change it")).toBe(0);
    expect(text(c)).toBe("hello file");
    expect(c.logged("settings.ignored")).toMatchObject([{ keys: ["permissions.mode"], reason: ".jharness/settings.json is a link" }]);
    expect(c.err).toContain(".jharness/settings.json is a link");
    expect(c.err).toContain("the real file or folder");
  });
  test("a trusted project's changed tools are left out and named", async () => {
    const c = new Cli();
    file(join(c.ws, ".jharness/tools/mine.json"), '{"description": "d", "executable": "sleep", "proxy": "none", "operations": {"x": {"args": ["1"]}}}');
    await TrustStore.load(c.home).record(c.ws, true);
    expect(await c.run("--replay", c.replay("Hi."), "-p", "hi")).toBe(0);
    expect(c.err).toContain("the project's tools mine are new or changed since you confirmed them; they are left out");
    expect(c.logged("tools.project_ignored")).toMatchObject([{ tools: ["mine"] }]);
    expect(c.logged("tools.loaded")).toMatchObject([{ projectTools: false }]);
  });
  test("settingsErrorsExitTwo", async () => {
    const c = new Cli();
    expect(await c.run("-p", "x")).toBe(2);
    expect(c.err).toContain("no model selected");
    c.settings({ models: { a: { provider: "anthropic", model: "m" } } });
    expect(await c.run("--model", "b", "-p", "x")).toBe(2);
    expect(c.err).toContain('"b"');
    c.settings({ bogus: 1 });
    expect(await c.run("-p", "x")).toBe(2);
    expect(await c.bare(["--no-such-option"])).toBe(2);
  });
  test("debugWritesEventsToStderr", async () => {
    const c = new Cli();
    expect(await c.run("--debug", "--replay", c.replay(js("api.readFile('a.txt')"), "The file says hello."), "-p", "read a.txt")).toBe(0);
    const seen = types(c.err.split("\n").filter(l => l.startsWith("{")).map(l => JSON.parse(l) as Fields));
    for (const t of ["turn.started", "loop.result", "turn.completed"]) expect(seen).toContain(t);
    expect(seen, "live chunks stay off").not.toContain("model.delta");
    expect(c.out).toContain("The file says hello.");
  });
  test("helpKeepsItsColors", async () => {
    const c = new Cli();
    expect(await c.bare(["--help"], { color: true })).toBe(0);
    expect(c.out).toContain("\x1b[33m--debug\x1b[39m");
    expect(c.out).not.toContain("\\e[");
    expect(c.out.replace(/\x1b\[\d+m/g, ""), "the same words").toBe(help(false));
  });
  test("helpHasNoColorsWithNoColorOrWithoutATerminal", async () => {
    const c = new Cli();
    expect(await c.bare(["--help"], { color: false })).toBe(0);
    expect(c.out).not.toContain("\x1b");
    for (const env of [{ NO_COLOR: "1" }, {}]) {
      const p = Bun.spawnSync([PROGRAM, "--home", c.home, "--help"], { env: { ...env, TERM: "xterm" } });
      expect(p.stdout.toString()).toContain("--debug");
      expect(p.stdout.toString()).not.toContain("\x1b");
    }
  });
  test("usageErrorsEscapeWhatWasTyped", async () => {
    const c = new Cli();
    expect(await c.bare(["--bad\x1b]0;pwned\x07"], { color: true })).toBe(2);
    expect(c.err).toContain("--bad\\e]0;pwned\\x07");
    expect(c.err).not.toMatch(/\x1b\]0|\x07/);
    expect(await c.bare(["--modl", "x"])).toBe(2);
    expect(c.err).toBe("Unknown options: '--modl', 'x'\nPossible solutions: --model, --mode\n");
  });
  test("repliesStayEscapedWithHelpColorsOn", async () => {
    const c = new Cli();
    expect(await c.bare(["--home", c.home, "--cwd", c.ws, "--replay", c.replay("Hi \x1b[31mred\x1b[0m."), "-p", "x"], { color: true })).toBe(0);
    expect(c.out).toBe("Hi \\e[31mred\\e[0m.\n");
  });
  test("jsonOutputIsOneResultObject", async () => {
    const c = new Cli();
    expect(await c.run("--replay", c.replay(CHANGE, "Tried to write.\x1b[31m"), "--output", "json", "-p", "change a.txt")).toBe(0);
    expect(c.out.trim().split("\n"), "one line").toHaveLength(1);
    expect(c.out, "no raw ESC on stdout").not.toContain("\x1b");
    expect(c.result).toMatchObject({ type: "result", stopReason: "done", reply: "Tried to write.\x1b[31m", steps: 1, exitCode: 0, session: expect.stringMatching(/^s-/), usage: { requests: 2 },
      denied: [{ api: "writeFile", agent: "main" }], filesChanged: [] });
    expect(text(c)).toBe("hello file");
  });
  test("headlessNamesMissingShippedTools", async () => {
    const c = new Cli();
    seed(c.home);
    Bun.spawnSync(["/bin/rm", join(c.home, ".jharness/tools/gofmt.json")]);
    expect(await c.run("--replay", c.replay("Hi."), "-p", "hi")).toBe(0);
    expect(c.err).toContain("jharness: This JHarness ships a tool you don't have in ~/.jharness/tools/: gofmt. Add it with: jharness tools reset gofmt");
    expect(await c.run("--replay", c.replay("Hi."), "-p", "hi")).toBe(0);
    expect(c.err, "once").not.toContain("ships a tool");
  });
  test("headlessDeletes", async () => {
    const c = new Cli();
    file(join(c.ws, "build/x/b.txt"), "b");
    const both = js("const r = []; for (const f of [() => api.deleteFile('a.txt'), () => api.deleteFolder('build')]) { try { r.push(f()); } catch (e) { r.push('ERR ' + e.message); } } r.join(' | ')");
    expect(await c.run("--replay", c.replay(both, "Tried."), "--output", "json", "--mode", "accept-edits", "-p", "clean up")).toBe(0);
    expect(c.result).toMatchObject({ filesChanged: ["a.txt"], denied: [{ api: "deleteFolder" }] });
    expect(existsSync(join(c.ws, "build/x/b.txt"))).toBeTrue();
    expect(await c.run("--replay", c.replay(js("api.deleteFolder('build')"), "Gone."), "--output", "json", "--mode", "auto", "-p", "clean up")).toBe(0);
    expect(c.result.filesChanged).toEqual(["build/"]);
    expect(existsSync(join(c.ws, "build"))).toBeFalse();
  });
  test("streamJsonAndModeFlag", async () => {
    const c = new Cli();
    expect(await c.run("--replay", c.replay(CHANGE, "Wrote it."), "--output", "stream-json", "--mode", "accept-edits", "-p", "change a.txt")).toBe(0);
    const lines = c.out.trim().split("\n").map(l => JSON.parse(l) as Fields), seen = types(lines);
    expect(seen[0]).toBe("session.started");
    for (const t of ["model.delta", "turn.started", "file.changed"]) expect(seen).toContain(t);
    expect(seen.at(-1)).toBe("result");
    expect(c.result).toMatchObject({ reply: "Wrote it.", filesChanged: ["a.txt"], denied: [] });
    expect(text(c)).toBe("changed");
    expect(new Set(lines.map(l => l["session"])).size, "events carry the session").toBe(1);
    expect(new Set(lines.map(l => l["id"])).size, "each once").toBe(lines.length);
    const live = ["model.delta", "model.thinking_delta", "result"];
    expect(c.logged().map(e => e["id"]), "all that the log has, in its order").toEqual(lines.filter(l => !live.includes(l["type"] as string)).map(l => l["id"]));
  });
  test("codeThatNeverRanExitsWithOne", async () => {
    const miss = "```\napi.readFile('a.txt')\n```", why = "the last reply's code didn't run: a code block with no js label";
    for (const format of ["text", "json", "stream-json"]) {
      const c = new Cli();
      expect(await c.run("--replay", c.replay(miss, miss, miss), "--output", format, "-p", "read it"), format).toBe(1);
      if (format === "text") expect(c.err).toContain(`jharness: stopped: no_action (${why})`);
      else expect(JSON.parse(c.out.trim().split("\n").at(-1)!), format).toMatchObject({ stopReason: "no_action", error: why, exitCode: 1 });
    }
  });
  test("exitCodesAndBadFlags", async () => {
    const c = new Cli(), loop = c.replay(js("1"), js("2"), js("3"));
    c.settings({ agent: { maxSteps: 1 } });
    expect(await c.run("--replay", loop, "--output", "json", "-p", "loop")).toBe(1);
    expect(c.result).toMatchObject({ stopReason: "max_steps", exitCode: 1 });
    expect(await c.run("--replay", loop, "-p", "loop")).toBe(1);
    expect(c.err).toContain("stopped: max_steps");
    for (const [args, says] of [[["--output", "xml", "-p", "x"], "--output must be text, json or stream-json"], [["--output", "json"], "--output works with -p"],
      [["--mode", "yolo", "-p", "x"], "--mode must be"], [["-p", ""], "the prompt after -p is empty"], [["-p", " \n"], "the prompt after -p is empty"], [["--cwd", join(c.tmp, "nowhere"), "-p", "x"], "is not a folder"]] as const) {
      expect(await c.bare(["--home", c.home, ...args[0] === "--cwd" ? [] : ["--cwd", c.ws], ...args])).toBe(2);
      expect(c.err).toContain(says);
    }
    c.settings({ agent: { maxSteps: 0 } });
    expect(await c.run("--output", "json", "-p", "x")).toBe(2);
    expect(c.result, "it failed before a session opened").toMatchObject({ stopReason: "error", exitCode: 2, session: null });
  });
  test("a broken trusted.json or permissions.json ends the start with its name", async () => {
    for (const f of [(c: Cli): string => join(c.home, ".jharness/trusted.json"), (c: Cli): string => ProjectRules.fileFor(c.home, c.ws)]) {
      const c = new Cli(), broken = file(f(c), "{");
      expect(await c.run("--replay", c.replay("done"), "-p", "x")).toBe(2);
      expect(c.err).toContain(`jharness: ${broken}: invalid JSON: `);
      expect(c.err).not.toContain("internal error");
    }
  });
  test("headlessOutputIsEscaped", async () => {
    const c = new Cli();
    await c.run("--replay", c.replay("Hi \x1b]0;pwned\x07\x9b2J\u202e."), "-p", "x");
    expect(c.out).toBe("Hi \\e]0;pwned\\x07\\x9b2J\\u202e.\n");
  });
  test("agentOption", async () => {
    const c = new Cli(), agent = (json: string): string => file(join(c.home, ".jharness/agents/reader/agent.json"), json), r = c.replay(CHANGE, "Could not write.");
    agent('{"description":"only reads","tools":["readFile"]}');
    expect(await c.run("--replay", r, "--agent", "reader", "-p", "x")).toBe(0);
    expect(c.logged("session.started")).toMatchObject([{ customAgent: "reader" }]);
    expect(write(c.logged())).toContain("can't use api.writeFile");
    expect(await c.run("--replay", r, "--agent", "nope", "-p", "x")).toBe(2);
    expect(c.err).toContain('unknown agent "nope" (agents: reader)');
    agent('{"description":"x","model":"missing"}');
    expect(await c.run("--agent", "reader", "-p", "x")).toBe(2);
    expect(c.err).toContain('"model" names "missing"');
  });
  test("bypassIsNoMode", async () => {
    const c = new Cli();
    expect(await c.run("--mode", "bypass", "-p", "hi")).toBe(2);
    expect(c.err).toContain("--mode must be ask, accept-edits, plan or auto, not bypass");
  });
  test("aBadReplayFileIsAUsageError", async () => {
    const c = new Cli(), missing = join(c.ws, "nope.jsonl"), bad = join(c.ws, "bad.jsonl");
    expect(await c.run("--replay", missing, "-p", "hi")).toBe(2);
    expect(c.err).toContain(`--replay ${missing}: no such file`);
    for (const line of ["Hello\n", '["Hello"]\n']) {
      writeFileSync(bad, line);
      expect(await c.run("--replay", bad, "-p", "hi"), line).toBe(2);
      expect(c.err).toContain(`--replay ${bad}: `);
      expect(c.err).toContain('"reply" or "error"');
      expect(c.err).not.toContain("internal error");
    }
  });
  test("headlessSkill", async () => {
    const c = new Cli();
    file(join(c.home, ".jharness/skills/greet/SKILL.md"), "---\ndescription: greet someone\n---\nSay hello.\n");
    expect(await c.run("--replay", c.replay("Hello!"), "-p", "/s-greet Bob")).toBe(0);
    expect(c.logged("turn.started")).toMatchObject([{ prompt: 'Use the skill "greet": call api.skill("greet") and follow it.\n\nBob' }]);
  });
  test("headlessSlashCommand", async () => {
    const c = new Cli(), commands = join(c.home, ".jharness/commands"), r = c.replay("Hello!");
    file(join(commands, "greet.md"), "Say hello to $ARGUMENTS.");
    file(join(commands, "bad.js"), "function run() { throw new Error('broken'); }");
    file(join(commands, "say.js"), "function run(a) { return {print: 'said ' + a}; }");
    expect(await c.run("--replay", r, "-p", "/c-greet Bob")).toBe(0);
    expect(c.logged("turn.started")).toMatchObject([{ prompt: "Say hello to Bob." }]);
    expect(await c.run("--replay", r, "-p", "/c-bad")).toBe(1);
    expect(c.err).toContain("broken");
    expect(await c.run("--replay", r, "--output", "json", "-p", " /c-say  hi there ")).toBe(0);
    expect(c.result["reply"], "a blank before it: no command").not.toBe("said hi there");
    expect(await c.run("--replay", r, "--output", "json", "-p", "/c-say  hi there ")).toBe(0);
    expect(c.result).toMatchObject({ reply: "said hi there", steps: 0, usage: { requests: 0 } });
  });
  const model = (baseUrl: string, more: Fields = {}): Fields => ({ model: "m", models: { m: { provider: "openai-compatible", baseUrl, model: "q", contextWindow: 32768, retries: 1, retryMaxWait: "1s", ...more } } });
  test("printModeSaysRetriesAndTheFailureInWords", async () => {
    const c = new Cli(), server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: r => new Response(null, { status: r.url.endsWith("/chat/completions") ? 503 : 404 }) }), host = `127.0.0.1:${server.port}`;
    try {
      c.settings(model(`http://${host}/v1`));
      expect(await c.run("-p", "hi")).toBe(1);
      expect(c.err).toContain(`jharness: m at ${host} isn't answering properly (HTTP 503); trying again in 1 s (attempt 2 of 2)`);
      expect(c.err).toContain(`jharness: m at ${host} isn't answering properly (HTTP 503), after 2 attempts. Check the server, or run again with --model NAME.`);
      expect(c.err, "-p has no /model, and the raw message stays in the log").not.toMatch(/\/model|returned HTTP/);
    } finally { await server.stop(true); }
  });
  test("code whose opening fence came in a list of parts has its fence", async () => {
    const c = new Cli(), replies = [S.OPENAI_PARTS, S.openAiReply("Read.")], server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: r =>
      r.url.endsWith("/chat/completions") ? new Response(replies.shift(), { headers: { "content-type": "text/event-stream" } }) : new Response(null, { status: 404 }) });
    try {
      c.settings(model(`http://127.0.0.1:${server.port}/v1`));
      expect(await c.run("--output", "json", "-p", "read a"), c.err).toBe(0);
      expect(c.result).toMatchObject({ reply: "Read.", steps: 1 });
      expect(c.logged("loop.code")).toHaveLength(1);
      expect(c.logged("loop.code")[0]).not.toHaveProperty("fence");
    } finally { await server.stop(true); }
  });
  describe("a reply that the provider's safety filter cuts off", () => {
    const CUT = "content_filter", says = (text: string, stop = "stop"): string => (text === "" ? "" : S.chunk(text)) + S.chunk(null, stop) + "data: [DONE]\n\n";
    type Said = readonly { readonly role: string; readonly content: string }[];
    /** A run with a model that answers by what it is sent; gives the messages of each request, without the system prompt. */
    const against = async (answer: (m: Said) => string, body: (c: Cli, sent: Said[]) => Promise<void>): Promise<void> => {
      const c = new Cli(), sent: Said[] = [], server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async r => {
        if (!r.url.endsWith("/chat/completions")) return new Response(null, { status: 404 });
        const m = ((await r.json()) as { messages: Said }).messages.filter(x => x.role !== "system");
        sent.push(m);
        return new Response(answer(m), { headers: { "content-type": "text/event-stream" } });
      } });
      try {
        c.settings(model(`http://127.0.0.1:${server.port}/v1`));
        await body(c, sent);
      } finally { await server.stop(true); }
    };
    const last = (m: Said): string => m.at(-1)!.content;
    test("is in the result, with the error, and the request isn't sent again", () => against(m => last(m) === "bad words" ? says("Half a rep", CUT) : says("Fine."), async (c, sent) => {
      expect(await c.run("--output", "json", "-p", "bad words")).toBe(1);
      expect(c.result).toMatchObject({ stopReason: "error", reply: "Half a rep", error: "the model declined to answer (stop reason: content_filter)" });
      expect(c.err).toContain("Say it in other words, or run again with --model NAME.");
      expect(await c.run("--resume", "--output", "json", "-p", "good words")).toBe(0);
      expect(sent.at(-1)).toEqual([{ role: "user", content: "good words" }]);
    }));
    test("after a step says that the request stays", () => against(m => last(m) === "bad words" ? says(js("api.readFile('a.txt')")) : says(m.length < 4 ? "Half" : "Fine.", m.length < 4 ? CUT : "stop"), async (c, sent) => {
      expect(await c.run("--output", "json", "-p", "bad words")).toBe(1);
      expect(c.result).toMatchObject({ stopReason: "error", reply: "Half", steps: 1 });
      expect(c.err).toContain("The request stays in the conversation, so --resume sends it again: say it in other words in a new session, or run again with --model NAME.");
      expect(await c.run("--resume", "-p", "good words")).toBe(0);
      expect(sent.at(-1)!.map(m => m.content)).toContain("bad words");
    }));
    test("of a background subagent reaches the main agent", () => against(m => last(m).includes("the task") && !last(m).includes("sub-1") ? says("Half a rep", CUT)
      : last(m) === "go" ? says(js("api.spawnAgent({task: 'the task', background: true})")) : says("Ok."), async (c, sent) => {
      expect(await c.run("-p", "go")).toBe(0);
      expect(sent.map(last).join("\n")).toContain("sub-1 (error after 0 steps): Half a rep [error: the model declined to answer (stop reason: content_filter)]");
    }));
  });
  test("offlineWithACloudModelSaysOfflineModeRefusedIt", async () => {
    // An address of no network (RFC 5737): a name would be looked up, and one lost answer of a name server takes the whole time limit.
    const c = new Cli();
    for (const scheme of ["https", "http"]) {
      c.settings(model(scheme + "://203.0.113.5/v1"));
      expect(await c.run("--offline", "-p", "hi")).toBe(1);
      expect(c.err).toContain("jharness: m at 203.0.113.5 isn't allowed in offline mode, which reaches only models on this machine or a private IP address, and hosts an allow rule names. " +
        "Run again with --model NAME, or without offline mode.");
      expect(c.err).not.toMatch(/Check the server|trying again/);
    }
  });
  test("aRefusedKeyIsSaidAtOnce", async () => {
    for (const provider of ["anthropic", "openai-compatible"]) for (const status of [401, 403]) for (const challenge of [false, true]) {
      let asked = 0;
      const c = new Cli(), what = `${provider} ${status} ${challenge}`, server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: r => {
        // The model's requests, not the context probe's.
        if (/\/(messages|chat\/completions)$/.test(new URL(r.url).pathname)) asked++;
        return new Response(null, { status, headers: challenge ? { "www-authenticate": "Bearer" } : {} });
      } });
      try {
        // PATH stands for a key: any variable that is set.
        c.settings(model(`http://127.0.0.1:${server.port}`, { provider, apiKeyEnv: "PATH" }));
        expect(await c.run("-p", "hi"), what).toBe(1);
        expect(c.err, what).toContain(`jharness: m at 127.0.0.1:${server.port} refused the API key (HTTP ${status})`);
        expect(c.err, what).not.toMatch(/trying again|attempts/);
        expect(asked, what).toBe(1);
      } finally { await server.stop(true); }
    }
  }, 30_000);
  test.skipIf(MAC)("anOldBubblewrapIsSaidOnStderr", async () => {
    const c = new Cli();
    bubblewrapForTests(bubblewrap("0.6.1", ["--clearenv"]));
    try {
      expect(await c.run("--replay", c.replay("Hi."), "-p", "hi")).toBe(0);
      expect(c.err.split("jharness: The OS sandbox can't bind paths by descriptor")).toHaveLength(2);
      expect(c.err).not.toContain("can't run any code");
    } finally { bubblewrapForTests(); }
  });
  // RHEL 9's. Processes run in its sandbox, but the engine doesn't start: without this line each step would fail for no reason that is told.
  test.skipIf(MAC)("a bubblewrap that agent code can't start with is said, with what to do", async () => {
    const c = new Cli();
    bubblewrapForTests(bubblewrap("0.4.1", []));
    try {
      expect(await c.run("--replay", c.replay("Hi."), "-p", "hi")).toBe(2);
      expect(c.err).toContain("jharness: The agent can't run any code here, so it can't do its work: bubblewrap 0.4 has no --clearenv, which agent code's sandbox needs; "
        + "install bubblewrap 0.5 or later");
    } finally { bubblewrapForTests(); }
  });
  // Spec 247, Q-2: a reply that can't be acted on isn't worth its price, and a job's exit code tells a wrong setup from a failed task.
  test("where no agent code can run, no model is asked and the run ends with 2", async () => {
    const asked: string[] = [], server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: r => {
      // The model's requests, not the context probe's, which costs nothing.
      const { pathname } = new URL(r.url);
      if (/\/(messages|chat\/completions)$/.test(pathname)) asked.push(pathname);
      return new Response(null, { status: 500 });
    } });
    const WHY = "The agent can't run any code here, so it can't do its work: a reason \x1b[31mmade up", session = { engine: { ...TEST_ENGINE, without: "a reason \x1b[31mmade up" } };
    try {
      const c = new Cli();
      c.settings(model(`http://127.0.0.1:${server.port}`, { provider: "anthropic", apiKeyEnv: "PATH" }));
      file(join(c.ws, ".jharness/commands/x.js"), "'never run'");
      for (const prompt of ["hi", "/c-x", "/s-none"]) for (const format of ["text", "json", "stream-json"]) {
        expect(await c.bare(["--home", c.home, "--cwd", c.ws, "--output", format, "-p", prompt], { session }), format).toBe(2);
        expect(c.err.split("The agent can't run any code here"), "said once").toHaveLength(2);
        expect(c.err).toContain("a reason ");
        expect(c.err).not.toContain("\x1b");
        if (format === "text") expect(c.out).toBe("");
        else expect(c.result).toEqual({ type: "result", session: expect.stringMatching(/^s-/), stopReason: "error", error: WHY, exitCode: 2 } as never);
        const lines = c.out.split("\n").filter(Boolean).map(l => (JSON.parse(l) as Fields)["type"]);
        if (format === "json") expect(lines).toEqual(["result"]);
        if (format === "stream-json") expect(lines).toEqual(expect.arrayContaining(["session.started", "sandbox.os", "result"]));
      }
      expect(asked).toEqual([]);
      expect([...c.logged("model.request"), ...c.logged("turn.started")]).toEqual([]);
      expect(c.logged("session.started")).toHaveLength(9);
    } finally { await server.stop(true); }
  });
  test("a session that is resumed where no agent code can run ends with 2 too, and is there to go on with", async () => {
    const c = new Cli(), session = { engine: { ...TEST_ENGINE, without: "a reason" } }, at = ["--home", c.home, "--cwd", c.ws];
    expect(await c.run("--replay", c.replay("The number is 7."), "-p", "remember 7")).toBe(0);
    const { session: id } = await find(c.home, c.ws, null);
    for (const how of [["--resume"], ["--resume", id]]) {
      expect(await c.bare([...at, "--replay", c.replay("never sent"), ...how, "--output", "json", "-p", "what number?"], { session })).toBe(2);
      expect(c.result).toEqual({ type: "result", session: id, stopReason: "error", error: "The agent can't run any code here, so it can't do its work: a reason", exitCode: 2 } as never);
    }
    expect(await c.bare([...at, "--replay", c.replay("never sent"), "--fork", id, "--output", "json", "-p", "x"], { session })).toBe(2);
    expect(c.result["session"], "a fork is a session of its own").not.toBe(id);
    expect(await c.run("--replay", c.replay("You said 7."), "--resume", id, "-p", "what number?")).toBe(0);
    expect((await find(c.home, c.ws, id)).conversation.map(m => m.content)).toEqual(["remember 7", "The number is 7.", "what number?", "You said 7."]);
  });
  test.skipIf(!MAC)("aFolderByAReservedNameEndsWithAPlainMessage", async () => {
    const c = new Cli(), r = c.replay("hi");
    for (const [home, ws] of [["/.nofollow" + c.home, c.ws], [c.home, "/.nofollow" + c.ws], ["/.resolve/0" + c.home, c.ws]] as const) {
      expect(await c.bare(["--home", home, "--cwd", ws, "--replay", r, "-p", "x"]), home + ws).toBe(2);
      expect(c.err).toContain("use the plain path");
    }
  });
  test("no plugin runs without the terminal's interface", async () => {
    const c = new Cli();
    file(join(c.home, ".jharness/plugins/p/plugin.json"), '{"description": "p", "events": ["*"]}');
    file(join(c.home, ".jharness/plugins/p/plugin.js"), "function onEvents() { return {display: {rows: ['ran']}}; }");
    expect(await c.run("--replay", c.replay("Hi."), "-p", "hi")).toBe(0);
    expect(types(c.logged()).filter(t => (t as string).startsWith("plugins."))).toEqual([]);
  });
  test("headlessDeliversBackgroundReplies", async () => {
    const c = new Cli(), r = c.replay(js(`api.spawnAgent({task: 'read a.txt', background: true});\n${runsUntil("JSON.parse(api.agents())[0].status !== 'running'")}\n'started'`),
      "a.txt says hello file.", "Started it.", "The subagent says the file says hello file.");
    expect(await c.run("--replay", r, "--output", "json", "-p", "read it")).toBe(0);
    expect(c.result, "every turn's steps").toMatchObject({ reply: "The subagent says the file says hello file.", stopReason: "done", steps: 1, subagents: ["sub-1"] });
    c.settings({ agent: { autoTurns: 0 } });
    expect(await c.run("--replay", r, "--output", "json", "-p", "read it")).toBe(0);
    expect(c.result).toMatchObject({ reply: "Started it." });
  });
  test("options and values that the original takes for each other", () => {
    for (const v of ["-V", "-h", "--offline", "-p", "-pq", "--model=x"]) expect(parse(["-p" + v]), v).toMatchObject({ error: `Expected parameter for option '--print' but found '${v}'` });
    for (const v of ["-x", "-", "--nope", "V"]) expect(parse(["-p" + v]), v).toMatchObject({ run: { prompt: v } });
    for (const a of ["--print=-V", "-p=-V"]) expect(parse([a]), a).toMatchObject({ error: "Expected parameter for option '--print' but found '-V'" });
    expect(parse(["--resume=-V"]), "a value may be left out, so this is --resume and -V").toEqual({ show: "version", of: "" });
    expect(parse(["--fork=-p", "x"])).toMatchObject({ run: { fork: "last", prompt: "x" } });
    expect(parse(["--resume=-x", "-p", "x"])).toMatchObject({ run: { resume: "-x" } });
    expect(parse(["--offline=", "--debug=", "-p", "x"])).toMatchObject({ run: { offline: true, debug: true, prompt: "x" } });
    expect(parse(["--help="])).toEqual({ show: "help", of: "" });
  });
  test("what a command prints can't reach the terminal's controls", async () => {
    const c = new Cli();
    file(join(c.home, ".jharness/commands/say.js"), "function run() { return {print: 'a\\x1b]0;pwned\\x07\\u202eb'}; }");
    expect(await c.run("--replay", c.replay("never"), "-p", "/c-say")).toBe(0);
    expect(c.out).toContain("a\\e]0;pwned\\x07\\u202eb");
    expect(c.out).not.toMatch(/[\x1b\x07\u202e]/);
  });
  test("a failed automatic turn is said in words too", async () => {
    const c = new Cli(), r = c.replay(js("api.spawnAgent({task: 'read', background: true}); 1"), "Read it.", "Started it.");
    expect(await c.run("--replay", r, "-p", "go")).toBe(1);
    expect(c.err).toContain("jharness: Replay recording has no more replies (3 used). Check the server, or run again with --model NAME.");
  });
  test("a prompt may look like a subcommand, an option of others, or a file", () => {
    for (const p of ["tools", "-x", "@README.md", "", "--nothing"]) expect(parse(["-p", p])).toMatchObject({ run: { prompt: p } });
    expect(parse(["-pfix it"])).toMatchObject({ run: { prompt: "fix it" } });
    expect(parse(["--print=a=b", "--resume", "--debug"])).toMatchObject({ run: { prompt: "a=b", resume: "last", debug: true } });
  });
});

const PROGRAM = join(import.meta.dir, "../../bin/here/jharness");
/** $2 and $10 per million tokens: 10,000 input and 1,000 output tokens cost $0.03 a request. */
const priced = (price?: Fields): Fields => ({ model: "c", models: { c: { provider: "anthropic", model: "claude-sonnet-5-5", ...price && { price } } } }), PRICED = priced({ input: 2, output: 10 });
const step = (reply = js('"step"'), inputTokens = 10_000, more: Fields = { outputTokens: 1000 }): Fields => ({ reply, inputTokens, ...more });
// Spec 234: the result of a headless run names what git restored, and says when it may have changed more.
describe("HeadlessResultTest", () => {
  test("whatGitChangedCounts", () => {
    const bus = new EventBus("s"), r = new HeadlessResult("s"), call = (git: Fields): void => { bus.publish(main(1), "api.call", { api: "git", status: "ok", git }); };
    bus.subscribe(r.onEvent);
    call({ op: "restore", stopped: false, files: false, restored: ["a.txt"] });
    const o = r.result({ reply: "ok", stopReason: "done", steps: 1, error: null }, "ok", 0);
    expect(o["filesChanged"]).toEqual(["a.txt"]);
    for (const k of ["gitMayHaveChangedFiles", "notice"]) expect(o).not.toHaveProperty(k);
    call({ op: "switch", stopped: true, files: true });
    expect(r.result({ reply: "", stopReason: "interrupted", steps: 1, error: null, notice: "Stopped step 1.", after: "HEAD is on main.", unsent: false }, "", 1))
      .toMatchObject({ gitMayHaveChangedFiles: true, notice: "Stopped step 1. HEAD is on main." });
  });
});

describe("MaxCostTest", () => {
  const capped = async (cap: string, replies: readonly Fields[], settings = PRICED): Promise<[Cli, number]> => {
    const c = new Cli();
    c.settings(settings);
    return [c, await c.run("--replay", c.replay(...replies), "--output", "json", "--max-cost", cap, "-p", "go")];
  };
  test("theRunStopsOnceItsRequestsReachTheLimit", async () => {
    const [c, code] = await capped("0.08", [...Array.from({ length: 10 }, () => step()), step("Done.")]);
    expect(code).toBe(1);
    // Three requests: $0.03, $0.06, $0.09; the third passed the limit and no fourth was sent.
    expect(c.result).toMatchObject({ stopReason: "max_cost", exitCode: 1, error: expect.stringContaining("of --max-cost $0.0800"), usage: { requests: 3, costUsd: 0.09 } });
    expect(c.logged("cost.limit_reached")).toMatchObject([{ reason: "limit", limitUsd: 0.08, costUsd: 0.09 }]);
  });
  test("aRunBelowTheLimitEndsAsUsual", async () => {
    const [c, code] = await capped("5", [step(), step("Done.")]);
    expect(code).toBe(0);
    expect(c.result).toMatchObject({ stopReason: "done", usage: { requests: 2 } });
    expect(c.logged("cost.limit_reached")).toEqual([]);
  });
  test("aProfileWithoutAPriceIsRefused", async () => {
    const [c, code] = await capped("1", [step()], priced());
    expect(code).toBe(2);
    expect(c.result, "no session opened").toMatchObject({ exitCode: 2, session: null, error: expect.stringContaining('--max-cost needs a "price"') });
  });
  test("theFlagNeedsPrintModeAndAPositiveAmount", async () => {
    const c = new Cli();
    c.settings(PRICED);
    expect(await c.run("--max-cost", "1")).toBe(2);
    expect(c.err).toContain("--max-cost works with -p");
    for (const bad of ["0", "NaN", "-1", "Infinity"]) {
      expect(await c.run("--max-cost", bad, "-p", "x")).toBe(2);
      expect(c.err).toContain("positive number");
    }
  });
  test("anUnpricedReplyStopsTheRun", async () => {
    const [c, code] = await capped("5", [step(js('"one"'), 1000), step(js('"two"'), 1000, { unpriced: true }), step(js('"three"'), 1000), step("Done.")]);
    expect(code).toBe(1);
    expect(c.result).toMatchObject({ stopReason: "max_cost", usage: { requests: 2 } });
    expect(c.logged("cost.limit_reached")).toMatchObject([{ reason: "unpriced" }]);
  });
  test("noRequestFollowsACompactionThatReachedTheLimit", async () => {
    // 30,000 tokens fill the replay's window, so the next step compacts first: that request costs $0.06 too.
    const [c, code] = await capped("0.1", [step(js('"big"'), 30_000, {}), step("The user asked to go; one step ran.", 30_000, {}), step(js('"after"'), 1000, {}), step("Done.")]);
    expect(code).toBe(1);
    expect(c.result).toMatchObject({ stopReason: "max_cost", usage: { requests: 2 } });
  });
  test("amounts are rounded half up, on the digits that are shown", () => {
    for (const [n, says] of [[0.00015, "$0.0002"], [0.00005, "$0.0001"], [0.00004999, "$0.0000"], [1.00005, "$1.0001"], [0.09, "$0.0900"], [0, "$0.0000"], [9.99995, "$10.0000"], [1e-9, "$0.0000"], [1e22, "$10000000000000000000000.0000"],
      [123.45675, "$123.4568"], [2.00025, "$2.0003"], [100000, "$100000.0000"]] as const) expect(dollars(n), String(n)).toBe(says);
  });
  test("subagentsCountAndStopToo", async () => {
    // The subagent's replies take the run past the limit; then main sends nothing more either.
    const [c, code] = await capped("0.08", [step(js('api.spawnAgent({task: "loop"})')), ...Array.from({ length: 6 }, () => step(js('"sub step"')))]);
    expect(code).toBe(1);
    expect(c.result).toMatchObject({ stopReason: "max_cost", usage: { requests: 3 }, subagents: ["sub-1"] });
    expect(c.logged("cost.limit_reached")).toHaveLength(1);
  });
  test("aCompactionRetryWaitsForTheGate", async () => {
    const [c] = await capped("0.1", [step(js('"big"'), 30_000, {}), step("", 30_000, { stopReason: "max_tokens" }), step("The retried summary.", 30_000, {}), step("Done.")]);
    expect(c.result).toMatchObject({ stopReason: "max_cost", usage: { requests: 2 } });
  });
});

describe("LogBodiesTest", () => {
  const KEY = "sk-local-0123456789abcdefXYZ";
  const said = async (...flags: string[]): Promise<{ c: Cli; bodies: string }> => {
    const c = new Cli(), server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: r => !r.url.endsWith("/chat/completions") ? new Response(null, { status: 404 })
      : new Response(`data: {"id":"c-1","object":"chat.completion.chunk","created":1700000000,"model":"q","choices":[{"index":0,"delta":{"content":"Done."}}],"echo":"${r.headers.get("authorization")}"}\n\n` +
        'data: {"id":"c-1","object":"chat.completion.chunk","created":1700000000,"model":"q","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } }) });
    try {
      c.settings({ model: "local", models: { local: { provider: "openai-compatible", baseUrl: `http://127.0.0.1:${server.port}/v1`, model: "q", apiKeyEnv: "LOCAL_KEY", contextWindow: 32768 } } });
      chmodSync(file(join(c.home, ".jharness/secrets"), `LOCAL_KEY=${KEY}\n`), 0o600);
      expect(await c.run(...flags, "-p", "say done"), c.err).toBe(0);
    } finally { await server.stop(true); }
    return { c, bodies: beside(pathFor(c.home, c.ws, c.logged("session.started")[0]!["session"] as string)) };
  };
  test("theFlagLogsAPrintRunsBodiesAndLogShowsThem", async () => {
    const { c, bodies } = await said("--log-model-bodies");
    expect(mode(bodies)).toBe("600");
    const logged = readFileSync(bodies, "utf8");
    expect(logged).toContain("Bearer [redacted]");
    expect(logged + write(c.logged())).not.toContain(KEY);
    expect(c.logged("session.started")).toMatchObject([{ bodyLog: bodies }]);
    expect(c.logged("model.request")[0]).toHaveProperty("bodyId");
  });
  test("withoutTheFlagNothingIsLogged", async () => {
    const { c, bodies } = await said();
    expect(existsSync(bodies)).toBeFalse();
    expect(write(c.logged())).not.toMatch(/bodyLog|bodyId/);
  });
});

/** The built program: signals, processes and what other processes see are its own. */
describe("MainEndingTest", () => {
  const SPIN = js("const t = Date.now(); while (Date.now() - t < 60000) {} 'end'");
  class Running implements AsyncDisposable {
    readonly c = new Cli();
    readonly temps = new Set<string>();
    readonly #before = new Set(sessionFolders());
    #p!: Bun.Subprocess<"ignore", "pipe", "pipe">;
    said = "";
    #reading!: Promise<void>;
    start(prompt = "loop", before: readonly string[] = [], format = "stream-json", replies = [SPIN, "Done."]): this {
      this.#p = Bun.spawn([...before, PROGRAM, "--home", this.c.home, "--cwd", this.c.ws, "--replay", this.c.replay(...replies), "--output", format, "-p", prompt],
        { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env["PATH"]!, ...Object.fromEntries(["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "TMPDIR"].flatMap(k => process.env[k] ? [[k, process.env[k]]] : [])) } });
      const read = async (s: ReadableStream<Uint8Array>): Promise<void> => { const d = new TextDecoder(); for await (const b of s) this.said += d.decode(b, { stream: true }); };
      this.#reading = Promise.all([read(this.#p.stdout), read(this.#p.stderr)]).then(() => {});
      return this;
    }
    get pid(): number { return this.#p.pid; }
    get exited(): boolean { return this.#p.exitCode !== null; }
    event(type: string, n = 1): Promise<void> { return until(`${n} ${type}`, () => this.said.split(`"type":"${type}"`).length > n || this.exited); }
    /** The session's own temp folder: the one its log names. */
    get temp(): string { return /"tmp":"([^"]*)\/tmp"/.exec(this.said)?.[1] ?? sessionFolders().find(f => !this.#before.has(f) && heldBy(f, this.pid)) ?? ""; }
    signal(name: "SIGHUP" | "SIGTERM" | "SIGINT"): void { process.kill(this.pid, name); }
    /** Its exit code, once it ended by itself. */
    async code(ms = 30_000): Promise<number> {
      await until("the end of the program: " + this.said.slice(-500), () => this.exited, ms);
      await this.#reading;
      return this.#p.exitCode!;
    }
    async [Symbol.asyncDispose](): Promise<void> { this.#p.kill("SIGKILL"); await this.#p.exited; }
  }
  const TEMP = MAC ? process.env["TMPDIR"] ?? "/tmp" : "/tmp", SOON = FINISH - 2000;
  /** Every session's temp folder, also of other programs than these tests'. */
  const sessionFolders = (): string[] => readdirSync(TEMP).filter(f => /^jharness-\w{6}$/.test(f)).map(f => join(TEMP, f));
  /** Whether a process has the proxy's socket in this folder; with no pid, whether any has. macOS doesn't say, and there nobody else runs sessions beside the tests. */
  function heldBy(folder: string, pid?: number): boolean {
    if (MAC) return pid !== undefined;
    const socket = readFileSync("/proc/net/unix", "utf8").split("\n").find(l => l.includes(folder + "/"))?.trim().split(/\s+/)[6];
    return socket !== undefined && (pid === undefined || readdirSync(`/proc/${pid}/fd`).some(fd => { try { return readlinkSync(`/proc/${pid}/fd/${fd}`) === `socket:[${socket}]`; } catch { return false; } }));
  }
  const signals = [["SIGHUP", 129, 1], ["SIGHUP", 129, 3], ["SIGTERM", 143, 1], ["SIGINT", 130, 1]] as const;
  test("aSignalEndsTheSessionInOrder", async () => {
    for (const [name, code, times] of signals) {
      await using r = new Running().start();
      await r.event("sandbox.run_started", 2);
      const { temp } = r, engines = descendants(r.pid);
      expect(existsSync(temp), "the session's temp folder is there").toBeTrue();
      for (let i = 0; i < times; i++) r.signal(name);
      expect(await r.code(SOON), name).toBe(code);
      expect(r.said, "the turn ended").toContain('"type":"turn.completed"');
      expect(r.said.trim().split("\n").at(-1), "and the result says how").toContain(`"exitCode":${code}`);
      expect(existsSync(temp), "its temp folder is gone").toBeFalse();
      await until("the engine's end", () => !engines.some(stillRuns));
    }
  }, 60_000);
  /** The program with a stdout that nobody reads, though it stays open: it takes 64 KB and no more. */
  test("a signal ends a run whose reader stalls", async () => {
    const BIG = "word ".repeat(100_000) + "\n";
    await Promise.all(([["SIGTERM", 143], ["SIGHUP", 129], ["SIGINT", 130]] as const).flatMap(([name, code]) => [SPIN, ""].flatMap(rest => ["text", "json"].map(async format => {
      const c = new Cli(), pipe = join(c.tmp, "pipe"), what = `${name} ${format} ${rest === "" ? "after" : "in"} the turn`;
      Bun.spawnSync(["mkfifo", pipe]);
      const fd = openSync(pipe, "r+"), p = Bun.spawn([PROGRAM, "--home", c.home, "--cwd", c.ws, "--replay", c.replay(BIG + rest, "Done."), "--output", format, "-p", "x"],
        { stdio: ["ignore", fd, "ignore"], env: { PATH: process.env["PATH"]! } });
      try {
        const type = rest === "" ? "turn.completed" : "loop.code";
        await until(what, () => existsSync(join(c.home, ".jharness/sessions")) && c.logged(type).length > 0);
        await Bun.sleep(1500);
        expect(p.exitCode, what + ": it waits for its reader").toBeNull();
        const t0 = performance.now();
        process.kill(p.pid, name);
        await until("the end: " + what, () => p.exitCode !== null, FINISH + CLOSE + 4000);
        expect(p.exitCode, what).toBe(code);
        expect(performance.now() - t0).toBeLessThan(FINISH + CLOSE + 4000);
      } finally { p.kill("SIGKILL"); await p.exited; closeSync(fd); }
    }))));
  }, 60_000);
  test("a signal while the commands load is no internal error", async () => {
    for (const [name, code, format] of [["SIGTERM", 143, "text"], ["SIGINT", 130, "json"], ["SIGINT", 130, "text"]] as const) {
      const r0 = new Running();
      file(join(r0.c.home, ".jharness/commands/x.js"), "// x\nwhile (true) {}\nfunction run() {}\n");
      await using r = r0.start("/c-x", [], format);
      // The first run looks at the workspace, and the second loads the file.
      await until("the load", () => existsSync(join(r.c.home, ".jharness/sessions")) && r.c.logged("sandbox.run_started").length > 1);
      r.signal(name);
      expect(await r.code(SOON), r.said).toBe(code);
      expect(existsSync(Crash.dir(r.c.home)), "no crash report").toBeFalse();
      expect(r.said).not.toContain("internal error");
      if (format === "text") expect(r.said).toContain("jharness: stopped: interrupted\njharness: Your message is kept to send again.\n");
      else expect(JSON.parse(r.said.trim()) as Fields).toMatchObject({ type: "result", stopReason: "interrupted", exitCode: code,
        notice: "Stopped before the model was asked. Your message is kept to send again." });
    }
  }, 30_000);
  test("a signal while the session closes gives its exit code", async () => {
    let goes = (): void => {};
    using server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: async q => {
      if (q.method === "DELETE") { goes(); await new Promise(() => {}); }
      if (q.method !== "POST") return new Response(null, { status: 405 });
      const m = await q.json() as { id?: number; method: string }, headers = { "mcp-session-id": "one" };
      if (m.id === undefined) return new Response(null, { status: 202, headers });
      return Response.json({ jsonrpc: "2.0", id: m.id, result: m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "s", version: "1" } } : { tools: [] } }, { headers });
    } });
    for (const [name, code] of [["SIGTERM", 143], ["SIGINT", 130]] as const) {
      const r0 = new Running();
      r0.c.settings({ mcp: { servers: { slow: { url: `http://127.0.0.1:${server.port}/mcp` } } } });
      const asked = new Promise<void>(f => { goes = f; });
      await using r = r0.start("x", [], "text", ["Hi."]);
      await asked;
      r.signal(name);
      expect(await r.code(), r.said).toBe(code);
      expect(r.said).toContain("Hi.");
    }
  }, 40_000);
  test("aSignalBreaksASlowOpeningOff", async () => {
    using silent = Bun.listen({ port: 0, hostname: "127.0.0.1", socket: { data() {} } });
    for (const [name, code, process] of [["SIGHUP", 129, true], ["SIGTERM", 143, true], ["SIGINT", 130, true], ["SIGTERM", 143, false]] as const) {
      const r0 = new Running();
      r0.c.settings({ mcp: { servers: { slow: process ? { command: "sleep", args: ["600"] } : { url: `http://127.0.0.1:${silent.port}/mcp` } } } });
      await using r = r0.start();
      if (process) await until("the server's start", () => descendants(r.pid).length >= (MAC ? 2 : 3)); else await Bun.sleep(1500);
      await until("its temp folder", () => r.temp !== "");
      const children = descendants(r.pid), { temp } = r;
      expect(existsSync(temp)).toBeTrue();
      r.signal(name);
      expect(await r.code(SOON), name).toBe(code);
      expect(existsSync(temp), "its temp folder is gone").toBeFalse();
      await until("the server's end", () => !children.some(stillRuns));
    }
  }, 60_000);
  test("anOpeningThatFailsLeavesNoFolder", async () => {
    const r0 = new Running();
    // The saved rules are read when the temp folder is there.
    file(ProjectRules.fileFor(r0.c.home, r0.c.ws), "not JSON");
    const before = sessionFolders();
    await using r = r0.start();
    expect(await r.code()).not.toBe(0);
    expect(r.said).toContain("permissions.json");
    // Another program's session that opens just now has its socket in a moment.
    await until("only folders of sessions that are open", () => sessionFolders().every(f => before.includes(f) || heldBy(f)));
  });
  test("aSignalStopsARunningCommand", async () => {
    const r0 = new Running();
    chmodSync(file(join(r0.c.home, ".jharness/commands/spin.js"), "// spins\nfunction run(args) { while (true) {} }\n"), 0o600);
    await using r = r0.start("/c-spin");
    // The first run looks at the workspace, the second loads the command, and the third is the command.
    await r.event("sandbox.run_started", 3);
    r.signal("SIGTERM");
    expect(await r.code(SOON)).toBe(143);
  });
  test("anIgnoredHangupStaysIgnored", async () => {
    await using r = new Running().start("loop", ["/bin/sh", "-c", "trap '' HUP; exec \"$@\"", "sh"]);
    await r.event("sandbox.run_started", 2);
    r.signal("SIGHUP");
    await Bun.sleep(1000);
    expect(r.exited, "it goes on").toBeFalse();
    r.signal("SIGTERM");
    expect(await r.code(SOON)).toBe(143);
    expect(ignored(15)).toBeFalse();
  });
  test("theEndIsBounded", async () => {
    const exits: number[] = [], ending = (ms: number): Ending => new Ending(() => null, new Opening(), () => {}, c => { exits.push(c); }, ms, ms);
    ending(200).end(143);
    await until("the exit", () => exits.length > 0);
    expect(exits.splice(0)).toEqual([143]);
    const slow = ending(300_000);
    slow.end(143);
    slow.end(129);
    await Bun.sleep(100);
    expect(exits, "a closing window's hangups come more than once").toEqual([]);
    slow.end(130);
    expect(exits).toEqual([130]);
    slow.finished();
  });
  test("a reader that goes away doesn't stop the run", async () => {
    const c = new Cli(), p = Bun.spawn(["/bin/bash", "-c", '"$@" | head -c 10 > /dev/null; exit ${PIPESTATUS[0]}', "bash", PROGRAM, "--home", c.home, "--cwd", c.ws, "--mode", "accept-edits",
      "--replay", c.replay("word ".repeat(100_000) + "\n" + CHANGE, "A summary, as so long a reply fills the window.", "Done."), "-p", "x"], { env: { PATH: process.env["PATH"]! }, stdio: ["ignore", "ignore", "ignore"] });
    expect(await p.exited).toBe(0);
    expect(text(c)).toBe("changed");
  });
  test("all of a long reply reaches a slow reader", async () => {
    const c = new Cli(), long = "x".repeat(3_000_000), p = Bun.spawn([PROGRAM, "--home", c.home, "--cwd", c.ws, "--replay", c.replay(long), "-p", "x"], { env: { PATH: process.env["PATH"]! }, stdio: ["ignore", "pipe", "ignore"] });
    await Bun.sleep(500);
    expect((await new Response(p.stdout).text()).length).toBe(long.length + 1);
    expect(await p.exited).toBe(0);
  });
});
describe("MainProcessBlockTest", () => {
  test.skipIf(!MAC)("aRunningSessionShowsNeitherItsEnvironmentNorItsArguments", async () => {
    const c = new Cli(), CANARY = "MADE-UP-CANARY-228", p = Bun.spawn([PROGRAM, "--home", c.home, "--cwd", c.ws, "--replay", c.replay(js("const t = Date.now(); while (Date.now() - t < 60000) {}"), "Done."),
      "--output", "stream-json", "-p", "a made-up question"], { env: { PATH: process.env["PATH"]!, ANTHROPIC_API_KEY: CANARY }, stdio: ["ignore", "pipe", "ignore"] });
    try {
      const { value } = await p.stdout.getReader().read();
      expect(new TextDecoder().decode(value)).toContain("session.started");
      const block = Bun.spawnSync(["/bin/ps", "-Eww", "-o", "command=", "-p", String(p.pid)]).stdout.toString();
      expect(block).toContain("jharness");
      expect(block).not.toMatch(/MADE-UP-CANARY|a made-up question/);
    } finally { p.kill("SIGKILL"); await p.exited; }
  });
});

describe("CrashReportTest", () => {
  const reports = (c: Cli): string[] => existsSync(Crash.dir(c.home)) ? readdirSync(Crash.dir(c.home)).sort().map(f => join(Crash.dir(c.home), f)) : [];
  test("reportHoldsTheTraceAndEnvelopesOnly", () => {
    const c = new Cli(), log = file(join(c.home, ".jharness/sessions/abc/s-1.jsonl"), Array.from({ length: Crash.RECENT + 5 }, (_, i) =>
      write({ id: "e" + i, ts: "2026-11-23T10:00:00Z", session: "s-1", agent: "main", turn: 2, source: "host", type: "custom.n" + i, secret: "BODY-CANARY" }) + "\n").join("") + "{torn");
    const f = Crash.write(c.home, new TypeError("outer", { cause: new Error("inner at " + join(c.home, "x")) }), "main", { session: "s-1", log }, new Date("2026-11-23T10:00:00Z")), t = readFileSync(f, "utf8");
    expect(f).toEndWith("/crash-20261123T100000Z-s-1.txt");
    expect(t).toStartWith("JHarness crash report\n" + Crash.NOTE);
    for (const says of ["version: " + VERSION, "session: s-1", "session log: ~/.jharness/sessions/abc/s-1.jsonl", "TypeError: outer", "Caused by: Error: inner at ~/x", "headless.test.ts",
      "custom.n34", "2026-11-23T10:00:00Z  t2  custom.n34"]) expect(t).toContain(says);
    expect(t, "the last ones").not.toContain("custom.n4\n");
    expect(t).not.toContain("BODY-CANARY");
    expect(t, "home shows as ~").not.toContain(c.home);
    expect([mode(f), mode(Crash.dir(c.home))]).toEqual(["600", "700"]);
  });
  test("keepsTheNewestTwenty", () => {
    const c = new Cli(), t0 = Date.parse("2026-11-01T00:00:00Z");
    for (let i = 0; i < Crash.KEEP + 5; i++) Crash.write(c.home, new Error("n" + i), "main", Crash.NOWHERE, new Date(t0 + i * 1000));
    Crash.write(c.home, new Error("same second"), "main", Crash.NOWHERE, new Date(t0 + (Crash.KEEP + 4) * 1000));
    expect(reports(c)).toHaveLength(Crash.KEEP);
    expect(reports(c).some(f => readFileSync(f, "utf8").includes("Error: n0\n"))).toBeFalse();
    expect(reports(c).some(f => f.endsWith("-1.txt")), "a second report in the same second").toBeTrue();
  });
  test("anInternalErrorExitsThreeWithAReportAndAnEvent", async () => {
    const c = new Cli();
    expect(await c.bare(["--home", c.home, "--cwd", c.ws, "--replay", c.replay("Hi."), "-p", "x"], { afterOpen: () => { throw new TypeError("boom"); } })).toBe(3);
    expect(c.err).toContain("jharness: internal error (TypeError: boom); crash report: " + Crash.dir(c.home));
    expect(c.err).toContain("--debug prints the stack trace");
    const [report, ...others] = reports(c), t = readFileSync(report!, "utf8");
    expect(others).toEqual([]);
    for (const says of ["TypeError: boom", "session: s-", "session.started"]) expect(t).toContain(says);
    expect(c.logged("session.crashed")).toMatchObject([{ exception: "TypeError", report }]);
  });
  test("anErrorBeforeASessionAlsoGetsAReport", async () => {
    const c = new Cli();
    expect(await c.bare(["--debug", "--home", c.home, "--cwd", c.ws, "--replay", c.replay("Hi."), "-p", "x"], { session: { listener: () => { throw new RangeError("deep"); } } })).toBe(3);
    expect(c.err).toContain("internal error (RangeError: deep)");
    expect(c.err, "--debug prints the trace").toContain("headless.test.ts");
    expect(reports(c)).toHaveLength(1);
  });
  test("anotherThreadsExceptionWritesAReportAndGoesOn", async () => {
    const c = new Cli();
    expect(await c.bare(["--home", c.home, "--cwd", c.ws, "--replay", c.replay("Hi."), "-p", "x"], { afterOpen: (_, crashed) => crashed(new TypeError("in a worker"), "proxy-worker") })).toBe(0);
    expect(c.err).toContain("internal error in thread proxy-worker (TypeError: in a worker); crash report: ");
    expect(c.out, "the turn still ran").toContain("Hi.");
    expect(readFileSync(reports(c)[0]!, "utf8")).toContain("thread: proxy-worker");
  });
  test("settingsAndIoErrorsStayExitTwo", async () => {
    const c = new Cli();
    expect(await c.run("-p", "x")).toBe(2);
    expect(reports(c)).toEqual([]);
  });
});

describe("a reply of megabytes", () => {
  test("leaves the thread to others, whatever the format, and comes out whole", async () => {
    for (const reply of ["word \x1b[31m ".repeat(300_000), js("/*" + "y\n".repeat(300_000) + "*/ 1"), "```js\n".repeat(200_000)]) for (const format of ["text", "json", "stream-json"]) {
      const c = new Cli(), r = c.replay(reply, "A summary.", "Done.", "Done."), { longest, took } = await longestWait(() => c.run("--replay", r, "--output", format, "--debug", "-p", "x"));
      expect(longest, `${format} of ${reply.slice(0, 12)}`).toBeLessThan(fair(took));
      if (format === "text") expect(c.out.length).toBeGreaterThan(reply.length);
      else for (const l of c.out.trim().split("\n")) JSON.parse(l);
    }
  }, 60_000);
  test("lines keep their order around a large one", async () => {
    const kept = new Kept(), lines = new Lines(kept), all = [{ n: 1 }, { n: 2, big: "\x9b".repeat(1_000_000) }, { n: 3 }, { n: 4, big: "x".repeat(200_000) }, { n: 5 }];
    for (const v of all) lines.add(v);
    await lines.done();
    lines.add({ n: 6 });
    expect(kept.text.trim().split("\n").map(l => JSON.parse(l) as Fields)).toEqual([...all, { n: 6 }]);
    expect(kept.text).not.toContain("\x9b");
  });
});

describe("TerminalSafeTest", () => {
  const all = "a\tb\nc\rd\x1b[31m\x07\x7f\x9b\u202e\u2066é😀";
  test("escapesControlsAndBidi", () => {
    expect(Safe.escape(all)).toBe("a\\tb\\nc\\rd\\e[31m\\x07\\x7f\\x9b\\u202e\\u2066é😀");
    expect(JSON.parse(Safe.escapeJson(JSON.stringify({ all })))).toEqual({ all });
    expect(Safe.escapeJson(JSON.stringify({ all }))).not.toMatch(/[\0-\x1f\x7f-\x9f\u202e\u2066]/);
  });
  test("liveTextKeepsLinesAndDropsCarriageReturns", () => { expect(Safe.text(all)).toBe("a\tb\ncd\\e[31m\\x07\\x7f\\x9b\\u202e\\u2066é😀"); });
  test("streamCatchesCharactersSplitAcrossWrites", async () => {
    const to = new PassThrough(), out = output(to), said: Buffer[] = [];
    to.on("data", (b: Buffer) => { said.push(b); });
    for (const part of ["a\ud83d", "\ude00b", "\ud83d", "", "\ude00", "é"]) out.write(part);
    await out.flushed();
    expect(Buffer.concat(said).toString()).toBe("a😀b😀é");
  });
});
describe("TerminalSafePropertiesTest", () => {
  const g = new Gen(11), any = (): string => Array.from({ length: g.below(30) }, () => String.fromCharCode(g.of([g.below(0x100), g.below(0x10000), 0x2000 + g.below(0x70)]))).join("");
  const each = (check: (s: string) => void): void => { for (let i = 0; i < 5000; i++) check(any()); };
  test("escapeLeavesNoControlOrBidi", () => each(s => { expect(Safe.escape(s)).not.toMatch(/[\p{Cc}\p{Bidi_Control}]/u); }));
  test("textLeavesOnlyNewlinesAndTabs", () => each(s => { expect(Safe.text(s).replace(/[\n\t]/g, "")).not.toMatch(/[\p{Cc}\p{Bidi_Control}]/u); }));
  test("escapeJsonKeepsTheValue", () => each(s => { expect(JSON.parse(Safe.escapeJson(write(s)))).toBe(s.toWellFormed() === s ? s : JSON.parse(write(s))); }));
});
