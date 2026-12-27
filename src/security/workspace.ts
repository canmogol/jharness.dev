// Confines api paths to the workspace (AC-07). A path is accepted only if, after normalising '..' and following every symlink
// in the part that exists, it is inside the workspace's real path. Paths that don't exist yet are checked through their
// nearest existing parent, so a write can't go through a symlinked folder that leads outside. Of the two paths macOS shows a
// folder at, the root and what is in it have the one RealPath gives.
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";

/** A path the agent gave was refused. */
export class PathError extends Error {}
/** The longest path that a system takes, in bytes; the original's answers for a longer one come from the system. */
const MAX_PATH = 4096;
/** Refuses a path that names nothing on any system before anything is worked out of it: agent code can make it megabytes long. */
export function checkLength(path: string): void {
  const bytes = Buffer.byteLength(path);
  if (bytes > MAX_PATH) throw new PathError(`the path has ${bytes} bytes; the longest path there is has ${MAX_PATH}`);
}

export class Workspace {
  readonly root: string;

  constructor(root: string) {
    try { this.root = RealPath.of(P.resolve(process.cwd(), root)); }
    catch (e) {
      throw new Error(e instanceof RealPath.Reserved ? e.message : `workspace ${root} does not exist`, { cause: e });
    }
    if (!F.isDirectory(this.root)) throw new Error(`workspace ${root} is not a folder`);
  }

  /** Resolves a guest path (src/App.java, ./x, or an absolute path inside the workspace) to a real path inside it. */
  resolve(path: string): string {
    checkLength(path);
    if (P.isBlank(path)) throw new PathError("path is empty");
    if (path.includes("\0")) throw new PathError("path contains a NUL character");
    let p: string;
    try { p = P.normalize(P.resolve(this.root, path)); }
    catch { throw new PathError("invalid path " + path); }
    if (RealPath.reserved(p)) throw new PathError(path + " starts with a name macOS keeps for itself; use the plain path");
    if (!P.startsWith(p, this.root)) p = RealPath.shorter(p);
    if (!P.startsWith(p, this.root)) throw new PathError(path + " is outside the workspace");
    const existing = F.existing(p);
    let real: string;
    try { real = RealPath.within(this.root, existing); }
    catch (e) {
      // A dangling symlink: refuse rather than guess where it points.
      throw new PathError(e instanceof RealPath.Reserved ? `${path} leads through a link to ${e.message}` : path + " goes through a broken symlink");
    }
    if (!P.startsWith(real, this.root)) throw new PathError(path + " leads outside the workspace through a symlink");
    return P.resolve(real, P.relativize(existing, p));
  }

  /** The path relative to the workspace, for results and events. */
  relative(p: string): string { return P.relativize(this.root, p) || "."; }
}
