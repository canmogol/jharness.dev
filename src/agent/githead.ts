// Spec 137 (D-172): the workspace's git branch, read from HEAD by the host without starting a process. Finds the nearest .git at or above the workspace: a
// folder, or a file with `gitdir: PATH` (a worktree or a submodule), whose HEAD is read instead. Only regular files are read, never through a link, at most
// MAX_BYTES each; anything else means "no branch". The name comes back as written: callers escape it.
import { closeSync, constants as c, fstatSync, lstatSync, openSync, type Stats } from "node:fs";
import * as P from "../events/paths.ts";
import { bytes } from "../events/safefs.ts";
import { lenient } from "../host/charsets.ts";

/** The largest .git or HEAD file read; a real one is under 300 bytes. */
export const MAX_BYTES = 4096;
/** How many folders up from the workspace are looked at for .git. */
const MAX_UP = 64;

/** What HEAD names: a branch, or for a detached HEAD the first 7 hex digits of the commit. */
export interface Head { readonly name: string; readonly detached: boolean }

/** The workspace's HEAD, or null outside a git working tree or when it can't be read safely. */
export function read(workspace: string): Head | null {
  let dir: string | null = P.absolute(workspace);
  for (let up = 0; dir !== null && up <= MAX_UP; up++, dir = P.parent(dir)) {
    const git = P.resolve(dir, ".git"), s = look(git);
    // Most folders have no .git.
    if (s === null) continue;
    if (s.isDirectory()) return head(git);
    // A link or anything else is not followed.
    const text = small(git);
    if (text === null || !text.startsWith("gitdir:")) return null;
    const target = P.strip(line(text.slice("gitdir:".length)));
    if (target === "") return null;
    try {
      const folder = P.normalize(P.resolve(dir, target));
      return look(folder)?.isDirectory() ? head(folder) : null;
    } catch { return null; } // not a path
  }
  return null;
}
/** Parses a HEAD file: `ref: refs/heads/NAME`, another `ref:`, or a commit id. */
export function parse(text: string): Head | null {
  const s = P.strip(line(text));
  if (!s.startsWith("ref:")) return /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(s) ? { name: s.slice(0, 7), detached: true } : null;
  const ref = P.strip(s.slice("ref:".length)), heads = "refs/heads/";
  return ref === "" ? null : { name: ref.startsWith(heads) ? ref.slice(heads.length) : ref, detached: false };
}
function head(gitDir: string): Head | null {
  const text = small(P.resolve(gitDir, "HEAD"));
  return text === null ? null : parse(text);
}
function look(p: string): Stats | null {
  try { return lstatSync(p); }
  catch { return null; }
}
/**
 * A regular file's text, or null when it is anything else, larger than MAX_BYTES or can't be read. What isn't one is never opened, as opening some devices does
 * something.
 */
function small(p: string): string | null {
  if (!look(p)?.isFile()) return null;
  let fd: number;
  try { fd = openSync(p, c.O_RDONLY | c.O_NOFOLLOW | c.O_NONBLOCK | c.O_NOCTTY); }
  catch { return null; }
  try {
    const b = fstatSync(fd).isFile() ? bytes(fd, 0, MAX_BYTES + 1) : null;
    return b === null || b.length > MAX_BYTES ? null : lenient(b);
  } catch { return null; }
  finally { closeSync(fd); }
}
const line = (s: string): string => s.split("\n", 1)[0]!;
