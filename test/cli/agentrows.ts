// Rows of /agents for tests: one for each status that a subagent can have, and one with what comes from outside.
import type { SubagentInfo } from "../../src/agent/sessionparts.ts";

const row = (n: number, status: string, more: Partial<SubagentInfo> = {}): SubagentInfo => ({ name: `sub-${n}`, task: `task ${n}`, customAgent: "default",
  model: "opus", modelId: "m", background: true, status, steps: n, durationMs: n * 1000, open: true, mode: "ask", current: "", replyLine: "", ...more });
/** What could pass for a state or a color of ours. */
export const HOSTILE = "\x1b[31m\u202e error";
export const LONG = "Read each file of the project, say what it does in one line, and list the ones that nobody uses any more. ".repeat(4).trim();
export const AGENTS: readonly SubagentInfo[] = [
  row(1, "running", { task: "count\n  the files", open: true }), row(2, "waiting", { mode: "accept-edits" }), row(3, "done"), row(4, "done", { background: false, open: false }),
  row(5, "stopped", { task: LONG }), row(6, "interrupted"), row(7, "error", { background: false }), row(8, "no_action"), row(9, "max_steps", { background: false, open: false }),
  row(10, "done", { task: HOSTILE + " running", customAgent: "a-very-long-agent-name", model: "a-very-long-model-name", steps: 1_234_567 }),
];
