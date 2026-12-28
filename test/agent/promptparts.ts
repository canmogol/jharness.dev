// A project with every kind of prompt section, and the sections as the checked-in reference has them (spec 245).
import { join } from "node:path";
import * as Prompt from "../../src/agent/systemprompt.ts";
import { file } from "../support/help.ts";
import { put } from "./help.ts";
import { js, type Places } from "./opened.ts";
import { openSubs, type OpenedSubs } from "./subs.ts";

/** Each block's sections in their order, with the text each starts with: headings alone also stand inside the project's instruction files. */
export const BLOCKS: readonly (readonly (readonly [name: string, start: string])[])[] = [
  [
    ["Opening line", "You are JHarness, a coding agent"],
    ["How you act", "\n# How you act\n\nYou act only by"],
    ["The api", "\n# The api\n\n```ts\n"],
    ["Examples", "\n# Examples\n\n"],
    ["JHarness itself", "\n# JHarness itself\n\nWhen the user asks"],
    ["The project", "\n# The project\n\nRead README.md"],
  ], [
    ["Tools", "\n# Tools\n\nRun these with"],
    ["MCP servers", "\n# MCP servers\n\nCall these with"],
  ], [
    ["Project instructions (AGENTS.md)", "\n# Project instructions (AGENTS.md)\n\nUse tabs."],
    ["Project instructions (JHARNESS.md)", "\n# Project instructions (JHARNESS.md)\n\nBuild with make."],
    ["Your user's instructions", "\n# Your user's instructions (~/.jharness/JHARNESS.md)\n\n"],
    ["Workspace", "\n# Workspace\n\nThe workspace at the session's start"],
  ], [
    ["Your functions", "\n# Your functions\n\nFunctions you or the user"],
    ["Your skills", "\n# Your skills\n\nInstructions the user"],
    ["The custom agent", '\n# You are the agent "reviewer"\n\nReviews changes.'],
    ["The note for subagents", "\n# You are a subagent\n\nAnother agent gave you"],
  ],
];
/** Cuts a text at the sections' starts, which are there once each and in this order. */
export function cut(text: string, sections: readonly (readonly [name: string, start: string])[]): Record<string, string> {
  const at = sections.map(([name, start]) => {
    const i = text.indexOf(start);
    if (i < 0 || text.includes(start, i + 1)) throw new Error(`the section ${name} is there ${i < 0 ? "not at all" : "twice"}`);
    return i;
  });
  if (at[0] !== 0 || at.some((x, i) => i > 0 && x <= at[i - 1]!)) throw new Error("the sections are in another order: " + at.join(", "));
  return Object.fromEntries(sections.map(([name], i) => [name, text.slice(at[i], at[i + 1])]));
}

const TOOLS = [
  { name: "npm", available: true, source: "user", description: "npm scripts.", operations: { add: ["package"], remove: ["package"], test: [] },
    fields: { package: { type: "string", required: true, description: "A package" } }, folder: true },
  { name: "go", available: false, reason: "go " + Prompt.NOT_INSTALLED },
], SERVERS = [{ server: "docs", available: true, tools: [{ name: "find", description: "Finds a page." }] }];
/** Lines that look like JHarness's own headings, as a project may have them. */
const AGENTS = "Use tabs.\n\n# Workspace\n\nOne folder for each service.\n\n```md\n# Tools\n# The project\n# You are a subagent\n```\n\n\n# Your functions\n";
export const full = (p: Places): void => {
  file(join(p.root, "AGENTS.md"), AGENTS);
  file(join(p.root, "JHARNESS.md"), "\nBuild with make.\n\n# Examples\nNone.\n");
  put(p.home, "JHARNESS.md", "Answer briefly.\n");
  put(p.home, "functions/greet.js", "// Greets someone.\nfunction greet(n) { return 'hi ' + n; }\n");
  put(p.home, "skills/polite/SKILL.md", "---\nname: polite\ndescription: greets people\n---\nSay hi.");
  put(p.home, "agents/reviewer/agent.json", '{"description":"Reviews changes.","tools":["readFile","grep"],"plan":true}');
  put(p.home, "agents/reviewer/prompt.md", "Be strict.\n\n# Tools\n\nOnly your eyes.\n");
  put(p.home, "agents/reviewer/helpers.js", "function twice(x) { return x + x; }\n");
};
export const spawn = (...requests: object[]): string => js(requests.map(r => `api.spawnAgent(${JSON.stringify({ task: "look", ...r })});`).join("\n"));
/** A session in that project, whose first turn starts a plain subagent and the custom agent. What differs between machines has fixed values. */
export async function fullSession(): Promise<OpenedSubs> {
  const s = await openSubs({ trusted: true, before: full, subs: {}, replies: [spawn({}, { agent: "reviewer" }), "done"] }), { session } = s;
  session.promptParts = { ...session.promptParts, context: '{"workspace":"/w","git":{"branch":"main"}}',
    tools: await Prompt.tools(JSON.stringify(TOOLS)) + await Prompt.mcp(JSON.stringify(SERVERS)) };
  s.loop.system = await session.systemPrompt(session.promptParts);
  await s.turn("go");
  return s;
}
