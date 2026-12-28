// The system prompt's blocks (spec 245): what each holds, and which agents, projects and sessions share it.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as Agents from "../../src/agent/agentdefinition.ts";
import { estimate } from "../../src/agent/agentloop.ts";
import { reloadExtensions } from "../../src/agent/extensionreload.ts";
import * as Prompt from "../../src/agent/systemprompt.ts";
import { check } from "../support/golden.ts";
import { cleanUp, file, temp } from "../support/help.ts";
import { put } from "./help.ts";
import { js, type Opened } from "./opened.ts";
import { BLOCKS, cut, full, fullSession, spawn } from "./promptparts.ts";
import { openSubs, type OpenedSubs } from "./subs.ts";

afterEach(cleanUp);
const REFERENCE = "prompt-sections.json";
/** The blocks of an agent's i-th request. */
function blocks(s: OpenedSubs, name = "main", i = 0): readonly string[] {
  const { system } = (name === "main" ? s.replay : s.subs.get(name)!).requests[i]!;
  expect(system, `${name}'s prompt is a list`).toBeArray();
  return system as readonly string[];
}

describe("PromptBlocksTest", () => {
  test("everySectionHasItsTextAndItsPlace", async () => {
    await using s = await fullSession();
    const main = blocks(s), plain = blocks(s, "sub-1"), custom = blocks(s, "sub-2");
    expect([main.length, plain.length, custom.length]).toEqual([4, 4, 4]);
    check(import.meta.dir, REFERENCE, JSON.stringify(Object.fromEntries(custom.flatMap((b, i) => Object.entries(cut(b, BLOCKS[i]!))).map(([name, text]) =>
      [name, text.split("\n")])), null, 1) + "\n");
    const sections = JSON.parse(readFileSync(join(import.meta.dir, REFERENCE), "utf8")) as Record<string, string[]>,
      of = (...names: string[]): string => names.map(n => sections[n]!.join("\n")).join(""), saved = of("Your functions", "Your skills"),
      shared = BLOCKS.slice(0, 3).map(b => of(...b.map(([name]) => name)));
    expect(main).toEqual([...shared, saved]);
    expect(plain).toEqual([...shared, saved + of("The note for subagents")]);
    expect(custom).toEqual([...shared, saved + of("The custom agent", "The note for subagents")]);
  });
  test("emptyPartsLeaveNoBlock", () => {
    const [host, project, ...more] = Prompt.build({ context: null });
    expect(more).toEqual([]);
    expect(project).toBe("\n# Workspace\n\nThe workspace at the session's start:\n\n```json\n{}\n```\n");
    expect(host).toEndWith("messages do.\n");
    expect(Prompt.build({ context: null, files: [{ name: "AGENTS.md", text: " \n" }], userMd: "\n" }), "blank files").toEqual([host!, project!]);
  });

  test("theFirstBlockIsTheSameForEveryAgentInUnlikeProjects", async () => {
    const tmp = temp(), home = join(tmp, "home"), root = join(tmp, "ws");
    full({ tmp, home, root });
    file(join(root, "docs/STYLE.md"), "Short lines.");
    put(root, "tools/gitv.json", '{"executable": "git", "proxy": "none", "description": "git\'s version", "operations": {"version": {"args": ["--version"]}}}');
    put(home, "agents/lead/agent.json", '{"description":"Leads the others."}');
    await using rich = await openSubs({ tmp, home, root, trusted: true, subs: {}, agent: await Agents.resolve(home, root, false, "lead"),
      settings: '{"instructions":["AGENTS.md","docs/STYLE.md"],"mcp":{"servers":{"gone":{"command":"no-such-mcp-server"}}}}',
      replies: [spawn({}, { agent: "reviewer" }), "done"] });
    await using bare = await openSubs({ before: p => void put(p.home, "agents/other/agent.json", '{"description":"Another."}'), subs: {},
      settings: '{"instructions":[]}', replies: [spawn({}, { agent: "other" }), "done"] });
    await rich.turn("go");
    await bare.turn("something else");
    const all = [rich, bare].flatMap(s => ["main", "sub-1", "sub-2"].map(name => blocks(s, name)));
    expect(new Set(all.map(b => b[0])).size, "block 1").toBe(1);
    expect(new Set(all.map(b => b[1])).size, "block 2 is that of each project's tools").toBe(2);
    expect(new Set(all.map(b => b[2])).size, "block 3 is each project's own").toBe(2);
    expect(all.map(b => b.length)).toEqual([4, 4, 4, 4, 4, 4]);
    for (const own of [root, "Use tabs.", "Short lines.", "Answer briefly.", "fn.greet", "- polite:", "- gitv:", "- gone (", "Leads the others."]) {
      expect(all[0]!.slice(1).join(""), own).toContain(own);
      expect(all[0]![0], own).not.toContain(own);
    }
  });
  test("aSubagentSharesTheMainAgentsFirstThreeBlocks", async () => {
    await using s = await openSubs({ trusted: true, before: full, subs: {}, replies: [spawn({}, { agent: "reviewer" }), "done",
      js("api.saveFunction({name: 'more', description: 'More.', code: 'function more() { return 1; }', scope: 'user'});"), spawn({}), "done"] });
    await s.turn("go");
    for (const name of ["sub-1", "sub-2"]) {
      expect(blocks(s, name).slice(0, 3), name).toEqual(blocks(s).slice(0, 3));
      // Anthropic doesn't find the system prompt's last block again once another follows it, so what is shared must never be the last.
      expect([blocks(s).length, blocks(s, name).length], name).toEqual([4, 4]);
    }
    expect(blocks(s, "sub-1")[3]).toBe(blocks(s)[3]! + blocks(s, "sub-1")[3]!.slice(blocks(s)[3]!.length));
    expect(blocks(s, "sub-1")[3]!.slice(blocks(s)[3]!.length)).toStartWith("\n# You are a subagent\n");
    expect(blocks(s, "sub-2")[3]!.slice(blocks(s)[3]!.length)).toMatch(/^\n# You are the agent "reviewer"\n[^]*\n# You are a subagent\n/);
    await s.turn("save one");
    expect(blocks(s, "sub-3").slice(0, 3), "a new function leaves what is shared as it is").toEqual(blocks(s).slice(0, 3));
    expect(blocks(s, "sub-3")[3]).toContain("- fn.more() — More.");
    expect(blocks(s, "main", 4), "the main agent's own prompt stays").toEqual([...blocks(s)]);
  });
});

describe("PromptBlocksReadersTest", () => {
  const whole = (s: Opened): string => (s.loop.system as readonly string[]).join("");
  test("theEstimateCountsEveryBlock", async () => {
    for (const name of [null, "reviewer"]) {
      const at = join(temp(), "a"), home = join(at, "home"), root = join(at, "ws");
      full({ tmp: at, home, root });
      await using s = await openSubs({ trusted: true, home, root, ...name !== null && { agent: await Agents.resolve(home, root, true, name) } });
      expect(whole(s)).toContain("# Your skills");
      expect(s.loop.system.at(-1)!.includes("# You are the agent"), "the custom agent's part is in the last block").toBe(name !== null);
      expect(s.loop.context()).toMatchObject({ tokens: estimate(whole(s)), estimated: true });
    }
  });
  test("aReloadSaysThatThePromptWasBuiltAgainOnlyWhenItsTextChanged", async () => {
    await using s = await openSubs({ trusted: true, before: full });
    const reload = async (): Promise<unknown> => {
      await reloadExtensions(s.session, "terminal");
      await s.session.reloaded();
      return s.of("extensions.reloaded").at(-1)!["prompt"];
    };
    expect(await reload(), "nothing changed").toBeFalse();
    const before = s.loop.context().tokens;
    file(join(s.root, "AGENTS.md"), "Use tabs, and more of them. ".repeat(50));
    expect(await reload(), "an instruction file changed").toBeTrue();
    expect(s.loop.context().tokens, "the estimate goes by the new text").toBeGreaterThan(before + 200);
    expect(await reload()).toBeFalse();
  });
});
