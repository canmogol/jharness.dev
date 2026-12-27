// The questions before a session opens: whether to trust the project (AC-01, AC-02), and whether to use its tools, which are new or changed (D-066).
import type { Kind } from "../agent/extensionfiles.ts";
import { projectToolLine, type ProjectTool } from "../process/tooldefinitions.ts";
import type { Tui } from "./tui.ts";

/** What the project would bring: each list as its names. */
export interface Brings {
  readonly tools: readonly ProjectTool[];
  readonly hooks: readonly string[];
  readonly skills: readonly string[];
  readonly plugins: readonly string[];
  /** The kinds whose folder can't be listed: nobody can say what is in them. */
  readonly unlisted: readonly Kind[];
}
const yesNo = { y: true, yes: true, n: false, no: false };
/** Null when the input ended before an answer, as when the window was closed: nobody said no. */
export async function askTrust(tui: Tui, workspace: string, brings: Brings): Promise<boolean | null> {
  const said = await tui.prompter.choose("[y] trust  [n] don't trust: ", yesNo, "Please answer y or n.", () => show(tui, workspace, brings));
  return said ?? (tui.terminal.input.ended ? null : false);
}
function show(tui: Tui, workspace: string, { tools, hooks, skills, plugins, unlisted }: Brings): void {
  const say = (s: string): void => tui.say(tui.wrap(tui.oneLine(s)));
  say(`Do you trust ${workspace}?`);
  say("Trusting it lets its .jharness/settings.json loosen JHarness rules (permission mode, sandbox limits, mounts, models).");
  if (tools.length > 0) {
    say("It also lets JHarness run the tools the project defines in .jharness/tools/:");
    for (const t of tools) say("  " + projectToolLine(t));
  }
  if (hooks.length > 0) say("It also runs the project's hooks on every api call (.jharness/hooks/): " + hooks.join(", "));
  if (skills.length > 0) say("It also gives the agent the project's skills, instructions it may follow (.jharness/skills/): " + skills.join(", "));
  if (plugins.length > 0) say("It also runs the project's plugins on the session's events (.jharness/plugins/); their api calls follow your mode: " +
    plugins.join("; "));
  if (unlisted.length > 0) say(`Its ${unlisted.map(k => `.jharness/${k}/`).join(", ")} can't be listed, so nothing in there loads now, and JHarness asks ` +
    `again at the next start.`);
  say("Untrusted projects can only make JHarness stricter.");
}
export async function askProjectTools(tui: Tui, changed: readonly ProjectTool[]): Promise<boolean> {
  const show = (): void => {
    tui.say(tui.wrap("This project's tools are new or changed since you last confirmed them (.jharness/tools/):"));
    for (const t of changed) tui.say(tui.wrap(tui.oneLine("  " + projectToolLine(t))));
  };
  return await tui.prompter.choose("Use the project's tools this session? [y] yes  [n] no, only mine: ", yesNo, "Please answer y or n.",
    show) ?? false;
}
