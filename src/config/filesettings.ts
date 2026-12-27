// The files section (D-041).
import * as F from "../events/files.ts";
import * as Glob from "../events/glob.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { fail, section } from "./check.ts";
import { isText, isWhole, type Node, write } from "./jsonread.ts";
import { reason } from "../events/readtext.ts";

export interface FileSettings {
  /** Absolute, real paths of folders the agent may read but not change. */
  readonly mounts: readonly string[];
  /** Globs added to the built-in deny list. */
  readonly deny: readonly string[];
  /** Those of `deny` that only the project's file has. */
  readonly projectDeny: readonly string[];
  /** How many days a finished session's saved files for /undo are kept (spec 057); 0 for ever. */
  readonly checkpointDays: number;
}
/**
 * The most globs a project's deny list may have, the longest one, and their length together. Each path the session meets is matched against all of them, also in a
 * project nobody trusts yet, and a match takes the glob's length times the path's. The user's own list has no limit.
 */
const MAX_PROJECT_GLOBS = 500, MAX_PROJECT_GLOB = 500, MAX_PROJECT_CHARS = 20_000;
export function checkProjectDeny(deny: readonly string[], source: string): void {
  const has = `${source}: files.deny has `, longest = deny.find(g => g.length > MAX_PROJECT_GLOB), all = deny.reduce((n, g) => n + g.length, 0);
  if (deny.length > MAX_PROJECT_GLOBS) fail(`${has}${deny.length} globs; a project's deny list may have at most ${MAX_PROJECT_GLOBS}`);
  if (longest !== undefined) fail(`${has}a glob of ${longest.length} characters; in a project's deny list one may have at most ${MAX_PROJECT_GLOB}`);
  if (all > MAX_PROJECT_CHARS) fail(`${has}${all} characters in all; a project's deny list may have at most ${MAX_PROJECT_CHARS}`);
}
export const MAX_CHECKPOINT_DAYS = 3650;
export const DEFAULTS: FileSettings = { mounts: [], deny: [], projectDeny: [], checkpointDays: 30 };

function mount(v: string, where: string): string {
  let p: string;
  if (v.includes("\0")) fail(where + ": path contains a NUL character");
  try { p = P.of(v); }
  catch (e) { fail(`${where}: ${(e as Error).message}`); }
  if (!P.isAbsolute(p)) fail(`${where}: ${v} must be an absolute path`);
  if (!F.isDirectory(p)) fail(`${where}: ${v} is not a folder`);
  try { return RealPath.of(p); }
  catch (e) { fail(`${where}: cannot read ${v}: ${reason(e, p)}`); }
}

export function parse(n: Node | undefined, source: string): FileSettings {
  const mounts: string[] = [], deny: string[] = [];
  let checkpointDays = DEFAULTS.checkpointDays;
  for (const [key, list] of section(n, source, "files") ?? []) {
    const where = `${source}: files.${key}`;
    if (key === "checkpointDays") {
      if (!isWhole(list) || list < 0 || list > MAX_CHECKPOINT_DAYS) fail(`${where}=${write(list)}: expected a whole number of days from 0 (keep for ever) to ${MAX_CHECKPOINT_DAYS}`);
      checkpointDays = Number(list);
      continue;
    }
    if (!Array.isArray(list)) fail(where + " must be a list of strings");
    for (const v of list) {
      if (!isText(v) || P.isBlank(v)) fail(where + " entries must be non-empty strings");
      if (key === "mounts") mounts.push(mount(v, where));
      else if (key !== "deny") fail(where + " is not a known setting (known: mounts, deny, checkpointDays)");
      else if (v.includes("\0")) fail(where + ": glob contains a NUL character");
      else {
        // Refused, never left out: a list that denies less than it says would go unnoticed.
        try { Glob.check(v); }
        catch (e) { if (e instanceof Glob.GlobError) fail(`${where}: "${Glob.shown(v)}" is not a valid glob: ${e.why}`); throw e; }
        deny.push(v);
      }
    }
  }
  return { mounts, deny, projectDeny: [], checkpointDays };
}
