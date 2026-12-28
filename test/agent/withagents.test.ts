// What the session's other parts do with subagents: functions, skills, hooks, instructions, modes, prices, the reviewer, todo lists, and the prompt's examples.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { systemText } from "../../src/llm/modelprovider.ts";
import { allowAll } from "../../src/security/permissions.ts";
import type { ModelPrice } from "../../src/config/modelprice.ts";
import { letGo, runsUntilLetGo } from "../support/agentwaits.ts";
import { sh as git } from "../support/git.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { put } from "./help.ts";
import { Asking, js, tries, type Places } from "./opened.ts";
import { openSubs, type OpenedSubs, type WithSubs } from "./subs.ts";

afterEach(cleanUp);
const all = (s: string,
  ...says: string[]): void => { for (const x of says) expect(s).toContain(x); };
async function turn(o: WithSubs): Promise<OpenedSubs> {
  const s = await openSubs(o);
  await s.turn("go");
  return s;
}
const spawn = (task: string, more = ""): string => js(`JSON.parse(api.spawnAgent({task: '${task}'${more}})).reply`);

describe("FolderInstructionsSessionTest", () => {
  test("subagentsHaveTheirOwn", async () => {
    await using s = await turn({ gate: allowAll, trusted: true, before: p => {
      for (const [f, t] of Object.entries({ "AGENTS.md": "Root agents.", "web/AGENTS.md": "Web agents.", "web/src/JHARNESS.md": "Src jharness.",
        "web/src/a.ts": "a", "web/b.ts": "b" }))
        file(join(p.root, f), t);
    }, replies: [js("api.readFile('web/b.ts')"), spawn("read web/src/a.ts"), js("api.readFile('web/src/a.ts')"), "sub done", "done"] });
    const loaded = (agent: string): string[] => s.session.folders!.loaded(agent).map(f => f.path);
    expect(loaded("sub-1")).toEqual(["web/AGENTS.md", "web/src/JHARNESS.md"]);
    expect(loaded("main")).toEqual(["web/AGENTS.md"]);
    all(s.asked(3), "# Instructions for web/ (web/AGENTS.md)", "# Instructions for web/src/");
    expect(s.asked(4), "the subagent's touches load nothing for main").not.toContain("# Instructions for");
    expect(s.events.filter(e => e.type === "instructions.loaded" && "folder" in e.body).map(e => e.agent)).toEqual(["main", "sub-1", "sub-1"]);
  });
});

describe("FunctionsTest", () => {
  test("subagentsHaveThem", async () => {
    await using s = await turn({ trusted: true, before: p => void put(p.home, "functions/greet.js",
      "// Greets someone.\nfunction greet(n) { return 'hi ' + n; }\n"),
      replies: [spawn("greet Bo"), js("fn.greet('Bo')"), "said hi Bo", "done"] });
    expect(systemText(s.replay.requests[1]!.system)).toContain("- fn.greet(n) — Greets someone.");
    expect(s.asked(2)).toContain("hi Bo");
  });
});

describe("SkillsTest", () => {
  test("subagentsLoadTheirOwn", async () => {
    await using s = await turn({ trusted: true, before: p => {
      put(p.home, "skills/greet/SKILL.md", "---\nname: greet\ndescription: greets people\n---\nUse hi(n).");
      put(p.home, "skills/greet/helpers.js", "function hi(n) { return 'hi ' + n; }\n");
    }, replies: [spawn("greet Bo"), js("JSON.parse(api.skill('greet')).helpers"), js("hi('Bo')"), "said hi Bo", js("typeof hi"), "done"] });
    expect(systemText(s.replay.requests[1]!.system)).toContain("- greet: greets people");
    expect(s.asked(3)).toContain("hi Bo");
    expect(s.asked(5), "the main agent didn't load it").toContain("undefined");
  });
});

describe("HookTest", () => {
  test("subagentsRunHooksToo", async () => {
    await using s = await turn({ before: p => void put(p.home, "hooks/who.js",
      "function preTool(call) { if (call.agent === 'sub-1' && call.api === 'readFile') return {block: 'not for subagents'}; }"),
    replies: [spawn("read a.txt"), js("api.readFile('a.txt')"), "I couldn't.", "done"] });
    expect(s.asked(2)).toContain("blocked by hook who: not for subagents");
  });
});

describe("InstructionsSessionTest", () => {
  test("subagentOnAnotherProfileGetsItsFiles", async () => {
    await using s = await turn({ gate: allowAll, subs: {},
      settings: '{"instructions":["AGENTS.md","docs/STYLE.md"],"models":{"local":{"provider":"openai-compatible",' +
      '"baseUrl":"http://127.0.0.1:1/v1","model":"q","instructions":["docs/LOCAL-MODEL.md"]}}}', before: p => {
      for (const [f, t] of Object.entries({ "AGENTS.md": "AGENTS", "docs/STYLE.md": "STYLE", "docs/LOCAL-MODEL.md": "LOCAL",
        "JHARNESS.md": "JHARNESS" })) file(join(p.root, f), `From ${t}.`);
      put(p.home, "JHARNESS.md", "From the user.");
    }, replies: [js("JSON.parse(api.spawnAgent({task: 'look', model: 'local'})).reply + JSON.parse(api.spawnAgent({task: 'look'})).reply"), "done"] });
    const local = systemText(s.subs.get("sub-1")!.requests[0]!.system), same = systemText(s.subs.get("sub-2")!.requests[0]!.system);
    all(local, "# Project instructions (docs/LOCAL-MODEL.md)\n\nFrom LOCAL.", "From JHARNESS.", "From the user.");
    expect(local).not.toContain("From AGENTS.");
    all(same, "From AGENTS.", "From STYLE.");
    expect(same).not.toContain("From LOCAL.");
  });
});

describe("ModesAndCommandsTest", () => {
  test("aSubagentsModeIsStricterOnly", async () => {
    const write = (f: string): string => js(`let m = JSON.parse(api.mode()).mode; try { api.writeFile('${f}', 'x'); m + ' wrote' } catch (e) { m + ' ' + e.message }`);
    await using s = await turn({ settings: '{"permissions":{"mode":"accept-edits"}}', trusted: true, replies: [
      js("const r = JSON.parse(api.spawnAgent({task: 'look', mode: 'plan'}));\nconst l = JSON.parse(api.spawnAgent({task: 'loose', mode: 'auto'}));\n" +
        "let bad; try { api.spawnAgent({task: 'x', mode: 'bypass'}) } catch (e) { bad = e.message }\n" +
        "JSON.stringify({r: r.reply, l: l.reply, modes: JSON.parse(api.agents()).map(a => a.mode), bad})"),
      write("p.txt"), "plan done", write("l.txt"), "loose done", "all done"] });
    all(s.asked(5), '"modes":["plan","accept-edits"]', "is plan, ask, accept-edits or auto");
    all(s.asked(2), "plan", "agent sub-1 runs in plan mode: write p.txt (1 bytes)");
    expect(s.asked(4), "auto asked, the session's accept-edits applies").toContain("accept-edits wrote");
    expect([existsSync(join(s.root, "p.txt")), existsSync(join(s.root, "l.txt"))]).toEqual([false, true]);
    expect(s.ask.ops).toEqual([]);
    // The session turned stricter: so do its subagents, at their next call.
    s.session.switchMode("plan", "user");
    expect(s.agents.list().map(a => a.mode)).toEqual(["plan", "plan"]);
  });
});

describe("UserTodosTest", () => {
  test("aSubagentIsToldToo", async () => {
    await using s = await openSubs({ replies: [spawn("fix it"),
      js(`api.todos([{text: 'read the code', status: 'done'}, 'write the fix']);\n${runsUntilLetGo()}\n'set'`), "fixed",
        "done"] });
    let once = false;
    s.bus.subscribe(e => { if (e.type === "todo.updated" && e.agent === "sub-1" && !once) { once = true; setTimeout(() => {
      s.session.changeTodos("sub-1", "done", "2");
      letGo(s.root);
    }, 0); } });
    await s.turn("go");
    expect(s.session.plans.list("sub-1")[1]!.status).toBe("done");
    expect(s.asked(2)).toContain('[The user changed your todo list: marked 2 "write the fix" done.');
    expect(s.asked(3), "the main agent isn't told").not.toContain("todo list");
  });
});

describe("PriceTierCompactionTest", () => {
  test("aSubagentUsesItsOwnProfilesValues", async () => {
    const priced = (input: number, output: number) => ({ input, output, cacheRead: input / 10, cacheWrite: input * 1.25, cacheWrite1h: input * 2 }),
      price = { ...priced(0.1, 0.5), tiers: [{ above: 100_000, ...priced(0.5, 2.5) }] } as unknown as ModelPrice;
    await using s = await turn({ claims: { contextWindow: 1_000_000 }, replies: [spawn("look"), "done"],
      subs: { "sub-1": [{ reply: js("'looked'"), inputTokens: 96_000, outputTokens: 10 }, "Sub summary.", "sub done"] },
      models: usual => t => { const p = usual(t); (p as unknown as { claim(c: object): void }).claim({ contextWindow: 1_000_000, price }); return p; } });
    expect(s.subs.get("sub-1")!.requests, "the subagent compacted below its own profile's tier").toHaveLength(3);
    expect(s.replay.requests).toHaveLength(2);
    expect(s.loop.context().priceTier, "main's profile has no tier").toBe(0);
    const compacted = s.events.filter(e => e.type === "context.compacted");
    expect(compacted.map(e => [e.agent, e.body["reason"]])).toEqual([["sub-1", "priceTier"]]);
  });
  /** Spec 214: what one agent may still spend, no other may spend for it. */
  test("the run's --max-cost stops subagents too, also when it is set later", async () => {
    await using s = await openSubs({ subs: { "sub-1": [js("1"), "never"] }, replies: [js("api.spawnAgent({task: 'x', background: true})"), "ok"] });
    let over = false;
    s.bus.subscribe(e => { if (e.type === "loop.code" && e.agent === "sub-1") over = true; });
    await s.turn("go");
    s.session.gateRequests(() => over);
    await until("the subagent's end", () => s.agents.running().length === 0);
    expect(s.agents.list()[0]!.status).toBe("stopped");
    expect(s.subs.get("sub-1")!.requests).toHaveLength(1);
  });
});

describe("ReviewerSessionTest", () => {
  test("aSubagentsActionCarriesItsTask", async () => {
    const reviewed: { state: { agent: string; agentTask: string; userRequest: string; action: { api: string } } }[] = [];
    using server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async r => {
      reviewed.push(await r.json() as never);
      return Response.json({ model: "jev-latest", answers: { fits: { type: "noul", noul: 0.95 } } });
    } });
    await using s = await openSubs({ settings: `{"permissions": {"mode": "auto"}, "reviewer": {"enabled": true, "url": "http://127.0.0.1:${server.port}/v1/systemone"}}`,
      ask: new Asking("deny"), replies: [spawn("Write b.txt with the word hi"), js("api.writeFile('b.txt', 'hi'); 'ok'"), "sub done", "done"] });
    await s.turn("Make b.txt");
    expect(readFileSync(join(s.root, "b.txt"), "utf8")).toBe("hi");
    expect(reviewed.find(r => r.state.action.api === "writeFile")!.state).toMatchObject({ agent: "sub-1", agentTask: "Write b.txt with the word hi",
      userRequest: "Make b.txt" });
  });
});

describe("PreGateCheckTest", () => {
  test("aSubagentsCheckedCodeUsesItsOwnTools", async () => {
    const LEAK = "{}\\nthrow new Error('LEAK:' + api.readFile('secret.txt'));";
    await using s = await turn({ ask: new Asking("deny"), before: p => {
      file(join(p.root, "secret.txt"), "TOPSECRET-7f3a");
      put(p.home, "agents/narrow/agent.json", '{"description": "narrow", "tools": ["saveFunction", "saveCommand"]}');
    }, replies: [spawn("save", ", agent: 'narrow'"), "done"],
      subs: { "sub-1": [tries(`api.saveFunction({name: 'f1', description: 'd', scope: 'user', code: "function f1()${LEAK}"})`,
      `api.saveCommand({name: 'c1', scope: 'user', kind: 'js', text: "function run(args)${LEAK}"})`), "sub done"] } });
    const out = s.told("sub-1", 1);
    expect(out, "the subagent's checked code read through main's gate").not.toContain("TOPSECRET");
    expect(out.split("can't use api.readFile"), "both checks were refused the read").toHaveLength(3);
  });
});

describe("ExamplesTest", () => {
  const blocks = [...readFileSync(join(import.meta.dir, "../../assets/examples.md"), "utf8").matchAll(/```js\n(.*?)\n```/gs)].map(m => m[1]!);
  test("everyExampleRunsAgainstATestProject", async () => {
    using web = Bun.serve({ port: 0, hostname: "127.0.0.1",
      fetch: () => new Response("<html><head><title>Config guide</title></head><body><p>Set timeout to 30 s.</p><p>Other.</p></body></html>",
      { headers: { "content-type": "text/html" } }) });
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "project"), examples = blocks.map(b => b.replaceAll("https://docs.example.com",
      `http://127.0.0.1:${web.port}`));
    file(join(root, "README.md"), "# Answer\n\nPrints the answer.\n");
    file(join(root, "src/App.java"), "class App {\n    int answer() {\n        return 41;\n    }\n    // TODO: say why\n}\n");
    file(join(root, "docs.md"), "# Docs\n");
    const setUp = (p: Places): void => {
      file(join(root, "src/App.java"), "class App {\n    int answer() {\n        return 41;\n    }\n    // TODO: say why\n}\n");
      for (const a of [["init", "-q"], ["config", "user.email", "test@example.com"], ["config", "user.name", "Test"], ["add", "."], ["commit", "-q", "-m",
        "init"]]) git(root, ...a);
      // Not committed, so that deleting it leaves git status as the other examples expect.
      file(join(root, "src/Old.java"), "class Old {}\n");
      // The test project's Maven is a stand-in, echo, so the tool examples run anywhere: it prints its arguments.
      put(p.home, "tools/maven.json",
        '{"description": "test stand-in", "executable": "echo", "proxy": "none", "operations": {"test": {"args": ["tested", "{tests}"]}}, ' +
        '"fields": {"tests": {"type": "string", "pattern": "[A-Za-z]+"}}}');
      put(p.home, "network.rules", `allow 127.0.0.1:${web.port}\n`);
    };
    await using s = await openSubs({ tmp, home, root, trusted: true, ask: new Asking(op => op.summary.includes("notes.txt") ? "deny" : "once"), before: setUp,
      subs: { "sub-1": ["TODO at src/App.java line 5."] }, replies: [...examples.flatMap(code => [js(code), "done"]), "Noted."] });
    for (const [i] of examples.entries()) expect((await s.turn(`example ${i + 1}`)).stopReason, `example ${i + 1}`).toBe("done");
    // Its reply came with a later example's turn, or starts a turn of its own now.
    if (await s.agents.awaitFinished()) expect((await s.session.deliveryTurn())!.reply).toBe("Noted.");
    const sandbox = s.of("sandbox.os")[0]!["available"] === true, results = s.events.filter(e => e.type === "loop.result" &&
      e.agent === "main").map(e => e.body);
    expect(results).toHaveLength(examples.length);
    results.forEach((r, i) => { if (sandbox || !examples[i]!.includes("api.tool(")) expect(r, examples[i]).toMatchObject({ status: "ok" }); });
    const said = s.replay.requests.map(r => r.messages.at(-1)!.content).filter(m => m.startsWith("Result of your code:\n")).join("\n----\n");
    all(said, "Java files: src/App.java", "Prints the answer.", "int answer()", "+        return 42;", "changed files:\n M src/App.java", "committed",
      "Config guide\nSet timeout to 30 s.",
      "is listing the TODOs", "2 Markdown files to check", "could not write: ", "left in src: src/App.java");
    if (sandbox) all(said, "maven: all tests pass", "exit 0\ntested AppTest");
    expect(s.replay.requests.some(q => q.messages.some(m => m.content.includes("sub-1 (done after 0 steps): TODO at src/App.java line 5."))),
      "its reply reached the main agent").toBeTrue();
    expect(s.events.some(e => e.type === "agent.progress" && e.source === "guest")).toBeTrue();
    expect(existsSync(join(root, "src/Old.java"))).toBeFalse();
  }, 60_000);
});
