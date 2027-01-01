import { describe, expect, test } from "bun:test";
import { levelOf, LEVELS, shows, stampLine } from "../../src/events/eventlevel.ts";
import type { Fields } from "../../src/events/json.ts";

const all = (level: string, types: string[], agent = "main"): void => { for (const t of types) expect(levelOf(agent, t, {}), t).toBe(level as never); };
const cases = (list: [level: string, type: string, body: Fields, agent?: string][]): void => {
  for (const [level, type, body, agent = "main"] of list) expect(levelOf(agent, type, body), `${agent} ${type} ${JSON.stringify(body)}`).toBe(level as never);
};

describe("EventLevelTest", () => {
  test("theFourLevelsInOrder", () => expect([...LEVELS]).toEqual(["none", "steps", "details", "all"]));
  test("aChoiceShowsItsLevelAndTheLowerOnes", () => {
    for (const [c, choice] of LEVELS.entries()) for (const [l, level] of LEVELS.entries()) expect(shows(choice, level), choice + " " + level).toBe(l <= c);
    expect(shows("all", "bogus"), "an unknown level counts as all").toBe(true);
    expect(shows("details", null)).toBe(false);
    expect(shows("bogus", "steps"), "an unknown choice counts as steps, the default").toBe(true);
    expect(shows("bogus", "details")).toBe(false);
  });
  test("repliesAndQuestionsAreNone", () => all("none", ["model.delta", "model.completed", "turn.started", "permission.asked", "subagent.waiting", "subagent.delivered", "file.changed", "todo.updated",
    "plan.proposed", "git.credentials_needed", "session.log_notice", "secrets.short", "reviewer.toggled", "model.error", "model.retry"]));
  test("stepsAndDetails", () => {
    all("steps", ["loop.code", "loop.result", "subagent.started", "subagent.completed", "subagent.closed", "review.skipped"], "sub-1");
    cases([
      ["details", "api.call", { api: "git", status: "ok" }], ["details", "api.call", { api: "writeFile", status: "denied" }], ["details", "permission.decided", { allowed: true }],
      ["details", "process.completed", { executable: "git", exitCode: 0 }], ["all", "model.request", {}], ["all", "http.response", {}], ["all", "agent.note", {}],
    ]);
  });
  test("conditionsOnTheBody", () => cases([
    ["all", "hook.ran", { outcome: "ok" }], ["none", "hook.ran", { outcome: "block" }],
    ["none", "process.completed", { process: "p1", exitCode: 0 }], ["steps", "process.started", { background: true }], ["all", "process.started", { background: false }],
    ["none", "subagent.wait_ended", { outcome: "timeout" }, "sub-1"], ["all", "subagent.wait_ended", { outcome: "answered" }, "sub-1"],
    ["none", "question.wait_ended", { outcome: "stopped" }], ["all", "review.skipped", { reason: "switched off" }], ["steps", "review.skipped", { reason: "saved project rule" }], ["none", "review.verdict", { outcome: "deny" }], ["all", "review.verdict", { outcome: "allow" }],
    ["none", "context.compacted", { by: "auto" }], ["steps", "context.compacted", { by: "user" }],
    ["none", "context.let_go", { results: 3 }],
    ["steps", "instructions.loaded", { folder: "web", files: ["web/AGENTS.md"] }], ["all", "instructions.loaded", { files: ["AGENTS.md"] }],
    ["steps", "lsp.diagnostics", { server: "jdtls", errors: 1 }], ["steps", "lsp.started", { server: "jdtls" }], ["steps", "hook.saved", { name: "no-force-push" }],
    ["none", "lsp.stopped", { reason: "crashed" }], ["none", "lsp.stopped", { reason: "start_failed" }], ["steps", "lsp.stopped", { reason: "idle" }], ["all", "lsp.stopped", { reason: "exit" }],
    ["steps", "turn.completed", { stopReason: "done" }], ["none", "turn.completed", { stopReason: "interrupted", notice: "stopped" }],
  ]));
  test("pluginsAndDictation", () => cases([
    ["all", "plugins.display", {}, "plugin-x"], ["none", "plugins.failed", {}, "plugin-x"],
    ["none", "plugins.toggled", { on: false, by: "host" }], ["all", "plugins.toggled", { on: false, by: "user" }],
    ["none", "subagent.waiting", {}, "plugin-x"], ["all", "loop.code", {}, "plugin-x"], ["all", "process.completed", { exitCode: 0 }, "dictation"],
  ]));
  test("oldLinesGetTheLevel", () => {
    expect(stampLine('{"id":"1","agent":"main","type":"loop.code","step":1}')).toBe('{"id":"1","agent":"main","type":"loop.code","level":"steps","step":1}');
    expect(stampLine('{"type":"loop.code","level":"all"}'), "the host's level stays").toBe('{"type":"loop.code","level":"all"}');
    expect(stampLine('{"type":"loop.code","level":"loud"}'), "an unknown level is the host's again").toBe('{"type":"loop.code","level":"steps"}');
    for (const s of ['{"a":1}', "not json", "[1]", ""]) expect(stampLine(s)).toBe(s);
  });
});
