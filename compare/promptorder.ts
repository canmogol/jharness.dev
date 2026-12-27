// The order of a system prompt's sections differs from 0.0.6's since they go in blocks that the prompt cache keeps apart (D-312); their texts don't.
const FILES = ["\n# Project instructions (", "\n# Your user's instructions (~/.jharness/JHARNESS.md)\n"], WORKSPACE = "\n# Workspace\n\nThe workspace at the session's start:\n",
  SAVED = "\n# Your functions\n\nFunctions you or the user saved earlier.", NOTE = "\n# You are a subagent\n\nAnother agent gave you the task";
/** The blocks as the one text of 0.0.6: JHarness's part, the workspace, the instruction files, the custom agent, the tools, what is saved, a subagent's note. */
export function asOneText([host = "", project = "", agent = ""]: readonly string[]): string {
  const or = (i: number, otherwise: number): number => i < 0 ? otherwise : i;
  const saved = or(project.lastIndexOf(SAVED), project.length), workspace = project.lastIndexOf(WORKSPACE, saved);
  if (workspace < 0) throw new Error("the second block has no workspace section");
  const files = Math.min(...FILES.map(f => or(project.indexOf(f), workspace)), workspace), note = or(agent.lastIndexOf(NOTE), agent.length);
  return host + project.slice(workspace, saved) + project.slice(files, workspace) + agent.slice(0, note) + project.slice(0, files) + project.slice(saved) + agent.slice(note);
}
