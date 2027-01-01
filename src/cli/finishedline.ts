// The line that says whose replies the main agent got, and how each of them ended (spec 269), such as `▸ sub-2 (done, 14 steps) and jack (failed) finished; the
// main agent goes on with their replies (Esc stops it)`. In pieces, so that who prints it makes each safe; assets/web/app.js has the same words for the page.
import type { Line, Piece } from "../events/pieces.ts";
import { count } from "./tui.ts";

export interface Finished {
  readonly label: string;
  /** How its turn ended; "" when that isn't known. */
  readonly status: string;
  readonly steps: number;
  /** Whether a line of its own said so already. */
  readonly told?: boolean;
}
const MOST = 4;
/** As the browser's cards word them. */
const FAILED: ReadonlyMap<string, string> = new Map([["error", "failed"], ["max_steps", "out of steps"], ["no_action", "no result"]]);

/** @param auto whether the turn started by itself, and not with a message of the user's */
export function finishedLine(all: readonly Finished[], auto: boolean): Line {
  const failed = (f: Finished): boolean => FAILED.has(f.status), cut = all.length > MOST;
  // None that failed is left out while one that didn't is named.
  const named = cut ? [...all.filter(failed), ...all.filter(f => !failed(f))].slice(0, MOST) : all;
  const parts = named.map((f): Piece => {
    const how = f.told || f.status === "" ? "" : ` (${FAILED.get(f.status) ?? f.status.replaceAll("_", " ")}${f.steps > 0 ? `, ${count(f.steps, "step")}` : ""})`;
    return [failed(f) ? "error" : "step", f.label + how];
  });
  if (cut) parts.push(["step", `${all.length - MOST} more (/agents)`]);
  const replies = all.length === 1 ? "its reply" : "their replies";
  return [["step", "▸ "], ...parts.flatMap((p, i): Piece[] => i === 0 ? [p] : [["step", i === parts.length - 1 ? " and " : ", "], p]),
    ["step", ` finished; the main agent ${auto ? `goes on with ${replies} (Esc stops it)` : `reads ${replies} with your message`}`]];
}
