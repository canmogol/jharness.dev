// The order of a system prompt's sections differs from 0.0.6's since they go in blocks that the prompt cache keeps apart (D-312); their texts don't.
const WORKSPACE = "\n# Workspace\n\nThe workspace at the session's start:\n",
  PROJECT = ["\n# Project instructions (", "\n# Your user's instructions (~/.jharness/JHARNESS.md)\n", WORKSPACE],
  AGENT = "\n# You are the agent \"", NOTE = "\n# You are a subagent\n\nAnother agent gave you the task";
/** The blocks as the one text of 0.0.6: JHarness's part, workspace, instruction files, custom agent, tools, what is saved, a subagent's note. */
export function asOneText([host = "", ...more]: readonly string[]): string {
  const at = more.findIndex(b => PROJECT.some(p => b.startsWith(p)));
  if (at < 0) throw new Error("no block holds the workspace section");
  const tools = more.slice(0, at).join(""), project = more[at]!, workspace = project.lastIndexOf(WORKSPACE), last = more.slice(at + 1).join("");
  const or = (i: number): number => i < 0 ? last.length : i, note = or(last.lastIndexOf(NOTE)), agent = Math.min(or(last.indexOf(AGENT)), note);
  return host + project.slice(workspace) + project.slice(0, workspace) + last.slice(agent, note) + tools + last.slice(0, agent) + last.slice(note);
}
