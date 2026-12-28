// What the program ships: the prompt's examples, and the example agent run as the main one.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { API, resolve } from "../../src/agent/agentdefinition.ts";
import { systemText } from "../../src/llm/modelprovider.ts";
import { commitFile, repository } from "../support/git.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { Asking, jh, js, open } from "./opened.ts";

afterEach(cleanUp);
const ROOT = join(import.meta.dir, "../.."), user = new Asking().prompter;

describe("ExamplesTest", () => {
  test("thereAreTwelveShortExamplesUsingOnlyRealApiMethods", () => {
    const blocks = [...readFileSync(join(ROOT, "assets/examples.md"), "utf8").matchAll(/```js\n([^]*?)```/g)].map(m => m[1]!);
    expect(blocks).toHaveLength(12);
    for (const b of blocks) {
      expect(b.trimEnd().split("\n").length, "short: " + b).toBeLessThanOrEqual(12);
      for (const [, name] of b.matchAll(/\bapi\.([A-Za-z]+)\(/g)) expect(API, b).toContain(name!);
    }
    expect(blocks.join("\n").split(/\W+/)).toEqual(expect.arrayContaining(["listFiles", "grep", "editFile", "deleteFile", "tools", "tool", "git", "fetch", "spawnAgent", "emit", "writeFile"]));
  });
});
describe("CustomAgentTest", () => {
  test("theReviewerExampleRuns", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = repository(join(tmp, "ws"));
    commitFile(root, "App.java", "class App { int add(int a, int b) { return a + b; } }\n");
    file(join(root, "App.java"), "class App { int add(int a, int b) { return a - b; } }\n");
    for (const f of ["agent.json", "prompt.md", "helpers.js"]) cpSync(join(ROOT, "examples/.jharness/agents/reviewer", f), jh(root, "agents/reviewer", f));
    const agent = await resolve(home, root, true, "reviewer");
    await using s = await open({ tmp, home, root, trusted: true, prompter: user, agent, replies: [js("changedFiles().join(',') + ' | ' + diffOf('App.java')"), js("api.writeFile('App.java', 'x')"), js("api.tool('npm', {op: 'test'})"),
      "App.java line 1: add subtracts."] });
    await s.turn("review my changes");
    const system = systemText(s.replay.requests[0]!.system);
    expect(system).toContain('# You are the agent "reviewer"');
    for (const part of ["Review the changes in the working tree", "You may use only these api methods: git, grep, help, listFiles, oldResult, readContext, readFile.", "plan mode", "function changedFiles()"])
      expect(system).toContain(part);
    for (const part of ["Result: App.java,", "-class App { int add(int a, int b) { return a + b; } }", "+class App { int add(int a, int b) { return a - b; } }"]) expect(s.asked(1)).toContain(part);
    expect(s.asked(2)).toContain("agent reviewer can't use api.writeFile");
    expect(s.asked(3)).toContain("can't use api.tool");
    expect(readFileSync(join(root, "App.java"), "utf8")).toContain("return a - b");
    expect(s.of("session.started")).toMatchObject([{ customAgent: "reviewer", agentSource: "project" }]);
  });
  test("planModeStepLimitAndBrokenHelpers", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws");
    file(jh(home, "agents/planner/agent.json"), '{"description":"plans","plan":true,"maxSteps":2}');
    file(jh(home, "agents/planner/helpers.js"), "function broken( {");
    await using s = await open({ tmp, home, root, prompter: user, agent: await resolve(home, root, false, "planner"), replies: [js("api.writeFile('a.txt', 'x')"), js("1"), js("2")] });
    expect(await s.turn("go")).toMatchObject({ stopReason: "max_steps" });
    expect(s.asked(1)).toContain("in the agent's helpers.js");
    expect(existsSync(join(root, "a.txt"))).toBeFalse();
  });
});
