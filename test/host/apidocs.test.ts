import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { declaration, shipped } from "../../src/host/apidocs.ts";
import { NOT_HERE } from "../../src/host/planning.ts";
import { DOC, firstSentence, paramNames, parse, prose, render } from "../support/apireference.ts";

const HELP_ONLY = [
  "ContextJson", "ReadBytesOptions", "ReadBytesRequest", "BytesJson", "DeleteFolderResultJson", "ProcessesJson", "ProcessOutputJson", "PullRequest", "PullRequestList",
  "PullRequestView", "ToolsJson", "CustomAgentsJson", "AgentRequest", "AgentRef", "AgentResultJson", "ModelsJson", "McpResultJson", "CodeRequest", "CodeResultJson",
  "CommandsJson", "CommandRef", "CommandRequest", "CommandResultJson", "FunctionsJson", "FunctionRef", "StatJson", "MoveResultJson", "FunctionRequest", "FunctionResultJson",
  "SkillsJson", "SkillJson", "SkillRequest", "SkillResultJson", "AgentEvent",
];

// Spec 086: api.d.ts without its help-only types for the prompt, and api.help for one method or type in full.
describe("ApiDocsTest", () => {
  test("thePromptFormLeavesOutHelpOnlyTypes", () => {
    const d = shipped(), p = d.prompt();
    expect(d.helpOnly()).toEqual(HELP_ONLY);
    for (const t of HELP_ONLY) expect(p.includes(`type ${t} `) || p.includes(`interface ${t} `), t).toBe(false);
    expect(p).toContain("/** Described by api.help(NAME), with the methods that use them: ContextJson, ReadBytesOptions, ");
    expect(p).not.toContain("@help");
    for (const m of d.methods()) expect(p).toContain(`  ${m}(`);
    expect(p).toContain("interface SpawnRequest");
    expect(p.length).toBeLessThan(declaration.length * 4 / 5);
    expect(d.methods().length).toBe(44);
  });
  test("helpShowsAMethodWithItsTypes", () => {
    const d = shipped(), h = d.help("saveAgent", null);
    expect(h).toStartWith("```ts\n// api.saveAgent\n/** Creates or replaces a custom agent");
    for (const s of ["saveAgent(request: AgentRequest): AgentResultJson;", "interface AgentRequest {", "maxSteps 1 to 500", "type AgentResultJson = string;"]) expect(h).toContain(s);
    expect(h).not.toContain("@help");
    expect(h).toEndWith("```");
    const r = d.help("api.readBytes()", null);
    for (const s of ["type ReadBytesRequest", "type ReadBytesOptions", "type BytesJson"]) expect(r).toContain(s);
    const t = d.help("ReadBytesRequest", null);
    expect(t).toStartWith("```ts\n/** readBytes' path and options");
    expect(t).toContain("type ReadBytesOptions");
    for (const s of ["type GitRequest", "interface Timed"]) expect(d.help("git", null)).toContain(s);
    expect(d.help("jharness", "the guide")).toBe("What the user can type in JHarness; you can't run these, the user types them.\n\nthe guide");
    expect(() => d.help("nope", null)).toThrow('api.help knows no "nope": give a method such as "saveAgent", a type such as "AgentRequest", or "jharness" for the user\'s commands');
    expect(() => d.help("jharness", null)).toThrow("isn't available in this session");
  });
});

describe("ApiReferenceTest", () => {
  test("theDocMatchesTheDeclarations", () => expect(render(declaration)).toBe(readFileSync(DOC, "utf8")));
  test("everyMethodAndTypeIsRead", () => {
    const { methods, types, overview } = parse(declaration);
    expect(methods.length).toBe(44);
    for (const m of methods) expect(m.doc, m.name).not.toBe("");
    expect(types.find(t => t.name === "GitRequest")?.text).toContain('op: "clone"');
    expect(overview).toStartWith("The JHarness api.");
  });
  test("piecesOfTheRendering", () => {
    expect(paramNames("path: string, part?: ReadPart")).toBe("path, part?");
    expect(paramNames("request: { url: string; timeoutMs?: number } | string")).toBe("request");
    expect(paramNames("")).toBe("");
    expect(firstSentence("One. Two.")).toBe("One.");
    expect(prose("/**\n * a\n *  b\n */")).toBe("a b");
  });
});

test("a session without planning says what it doesn't have", () => {
  expect(NOT_HERE.guide()).toBeNull();
  expect(() => NOT_HERE.mode("main")).toThrow("mode is not available in this session");
  expect(() => NOT_HERE.mountRequest("{}")).toThrow("requestMount is not available in this session");
  expect(() => NOT_HERE.applySkillChange("{}", {})).toThrow("skills can't be changed in this session");
});
