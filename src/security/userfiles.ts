// The one check every user extension file gets before it loads (spec 177 for agents, skills and functions; spec 179, D-215, for
// hooks, commands, plugins, tool definitions and the status line script): a file or folder that others can write, or that
// someone other than the user or root owns, could have been changed by another user, so it is refused with the reason. Group
// write is allowed: shared-group setups and user private groups make it common.
import { lstatSync } from "node:fs";
import { basename } from "node:path";
import * as F from "../events/files.ts";

/** The refusal for a file or folder others can write, the same for every kind. */
export const OTHERS_CAN_WRITE = "others can write it or its folder; run chmod o-w on them";

/** Throws with the reason when another user than `me` could have changed `paths`: files and the folders they are in. */
export function check(paths: readonly string[], me: number = process.getuid!()): void {
  for (const given of paths) {
    // A link's own mode means nothing: what it leads to is checked (the loaders that refuse links say so themselves). Missing
    // paths are skipped.
    if (!F.exists(given)) continue;
    const p = F.isLink(given) ? F.toRealPath(given) : given, s = lstatSync(p);
    if (s.mode & 0o002) throw new Error(OTHERS_CAN_WRITE);
    if (s.uid !== me && s.uid !== 0)
      throw new Error(`${basename(p)} belongs to ${F.userName(s.uid)}, not you; only files you or root own load: run chown on it`);
  }
}
/** What a folder of user files looks like for change detection: its mode, as rwxr-xr-x, so a chmod reloads it. */
export function mode(p: string): string {
  try {
    const m = lstatSync(p).mode;
    return [..."rwxrwxrwx"].map((c, i) => m >> (8 - i) & 1 ? c : "-").join("");
  } catch { return "?"; }
}
