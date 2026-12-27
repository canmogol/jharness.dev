// The permissions section: mode is ask (default), accept-edits, plan or auto (D-041).
import { fail, section } from "./check.ts";
import { asText, isText, type Node } from "./jsonread.ts";

/** The modes in the order the user guide and --mode list them. */
export const MODES = ["ask", "accept-edits", "plan", "auto"] as const;
export type ModeName = typeof MODES[number];
export interface PermissionSettings { readonly mode: ModeName }
export const DEFAULTS: PermissionSettings = { mode: "ask" };

const STRICTEST_FIRST: readonly string[] = ["plan", "ask", "accept-edits", "auto"];
/** Whether `mode` is one, and lets the agent do no more without a question than `than` does. */
export function noLooser(mode: string, than: ModeName): boolean {
  const at = STRICTEST_FIRST.indexOf(mode);
  return at >= 0 && at <= STRICTEST_FIRST.indexOf(than);
}
const isMode = (v: Node): v is ModeName => isText(v) && (MODES as readonly string[]).includes(v);

export function parse(n: Node | undefined, source: string): PermissionSettings {
  let mode = DEFAULTS.mode;
  for (const [key, v] of section(n, source, "permissions") ?? []) {
    if (key !== "mode") fail(`${source}: permissions.${key} is not a known setting (known: mode)`);
    mode = isMode(v) ? v : fail(`${source}: permissions.mode=${asText(v)}: expected ask, accept-edits, plan or auto`);
  }
  return { mode };
}
