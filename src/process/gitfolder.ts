// The places in a repository's own folder that git writes, checked before it does. git follows a link there: .git/FETCH_HEAD -> ../notes.txt makes a fetch
// overwrite the user's notes, and refs/remotes/origin -> ../heads makes it move the user's branches. Any process that may write in the workspace can put one
// there, and nobody is asked about it.
import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, type Stats } from "node:fs";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { readText } from "../events/readtext.ts";
import * as RealPath from "../events/realpath.ts";
import { SOMEWHERE_HIDDEN } from "./gitwords.ts";
import { OperationException } from "./operationexception.ts";

/** As git names them, real paths. In a linked worktree `common` has what all of them share; else it is `dir`. */
export interface GitFolders { readonly dir: string; readonly common: string }

/** Files that git replaces by a new one: a link is followed, another name of the same file isn't harmed. */
const REPLACED = ["HEAD", "ORIG_HEAD", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD", "AUTO_MERGE", "MERGE_AUTOSTASH", "index", "packed-refs",
  "config", "config.worktree",
  "shallow", "commondir", "gitdir"];
/** Files that git writes over as they are, so another name of the same file (a hard link) changes with them; everything in logs/ is too. */
const WRITTEN_OVER = ["FETCH_HEAD", "COMMIT_EDITMSG", "MERGE_MSG", "MERGE_MODE", "MERGE_RR", "SQUASH_MSG", "gc.log"];
/** New objects come in new files, so only the folders count, and the file that names other stores. */
const OBJECT_FOLDERS = ["objects", "objects/pack", "objects/info", "objects/info/commit-graphs",
  ...Array.from({ length: 256 }, (_, i) => "objects/" + i.toString(16).padStart(2, "0"))];
const OBJECT_FILES = ["objects/info/alternates", "objects/info/commit-graph"];
/** The most entries of refs/ and logs/ that are looked at. */
export const MAX_ENTRIES = 300_000;

const no = (why: string): never => { throw new OperationException(why); };
type Kind = Pick<Stats, "isFIFO" | "isSocket" | "isDirectory" | "isFile" | "isSymbolicLink">;
const kind = (s: Kind): string => s.isFIFO() ? "a FIFO" : s.isSocket() ? "a socket" : s.isDirectory() ? "a folder" : s.isFile() ? "a file" : "a device";
function look(p: string | Buffer): Stats | null {
  try { return lstatSync(p); }
  catch (e) { if (F.isNotFound(e) || (e as NodeJS.ErrnoException).code === "ENOTDIR") return null; throw e; }
}

/**
 * Refuses a repository whose folder isn't its own, or has a link or something else that isn't plain where git writes. `workspace` is where git runs. Pauses;
 * the caller bounds its time. What another process puts there after this isn't seen: the sandbox then still keeps git's writes in the repository's folder,
 * except where the operation is there to change the workspace's files.
 *
 * @param hidden whether an absolute path is hidden from the agent, so that no message names it: whoever made a link chose where it leads
 */
export function* checkGitFolder({ dir, common }: GitFolders, workspace: string, worktree: string | null, hidden: (path: string) => boolean = () => false,
  most = MAX_ENTRIES): Generator<void, void> {
  belongs(dir, common, workspace, worktree, hidden);
  const shown = (p: string): string => hidden(p) ? `${P.fileName(p)!} in ${SOMEWHERE_HIDDEN}` : P.startsWith(p, workspace) ? P.relativize(workspace, p) : p;
  const refuse = (path: string | Buffer, s: Kind): never => {
    const at = shown(path.toString());
    let what = kind(s);
    if (s.isSymbolicLink()) {
      let to = "";
      try { to = " to " + leadsTo(path.toString(), hidden); } catch { /* it is gone */ }
      what = "a link" + to;
    }
    return no(`${at} is ${what}, and git would write through it; it isn't one that git makes. The user looks at it and removes it`);
  };
  const file = (path: string, over: boolean): void => {
    const s = look(path);
    if (s === null) return;
    if (!s.isFile()) refuse(path, s);
    if (over && s.nlink > 1) no(`${shown(path)} is another name of a file elsewhere (a hard link), which git would write over; the user removes it`);
  };
  let left = most;
  for (const top of new Set([dir, common])) {
    for (const n of REPLACED) file(P.resolve(top, n), false);
    for (const n of WRITTEN_OVER) file(P.resolve(top, n), true);
    for (const n of OBJECT_FOLDERS) { const p = P.resolve(top, n), s = look(p); if (s !== null && !s.isDirectory()) refuse(p, s); }
    for (const n of OBJECT_FILES) file(P.resolve(top, n), false);
    yield;
    for (const tree of ["refs", "logs", "reftable"]) {
      const root = P.resolve(top, tree), s = look(root);
      if (s === null) continue;
      if (!s.isDirectory()) refuse(root, s);
      const open = [Buffer.from(root)];
      for (let at = open.pop(); at !== undefined; at = open.pop()) {
        yield;
        let names: Buffer[];
        try { names = readdirSync(at, { encoding: "buffer" }); }
        catch (e) { if (F.isNotFound(e)) continue;
          return no(`${shown(at.toString())} can't be read, so it can't be checked that git writes nowhere else (${F.reason(e)})`); }
        for (const n of names) {
          if (--left < 0) no(`the repository has more than ${most} files in refs/ and logs/, too many to check that git writes nowhere else; the user runs git pack-refs --all`);
          if (left % 256 === 0) yield;
          const p = Buffer.concat([at, Buffer.from("/"), n]), e = look(p);
          if (e === null) continue;
          if (e.isDirectory()) { open.push(p); continue; }
          if (!e.isFile()) refuse(p, e);
          if (tree === "logs" && e.nlink > 1) no(`${shown(p.toString())} is another name of a file elsewhere (a hard link), which git would write over; the user removes it`);
        }
      }
    }
  }
}

/** Where a link leads, as its text has it, unless the agent may not know of that place. */
function leadsTo(link: string, hidden: (path: string) => boolean): string {
  const to = readlinkSync(link), at = P.normalize(P.resolve(P.parent(link)!, to));
  return hidden(at) ? SOMEWHERE_HIDDEN : to;
}
const inside = ({ dir, common }: GitFolders, workspace: string): boolean => P.startsWith(dir, workspace) && P.startsWith(common, workspace);
/** Whether the check goes by the repository's core.worktree: .git leads out of the workspace to a folder that is no linked worktree's. */
export const asksWorktree = (f: GitFolders, workspace: string): boolean =>
  f.common === f.dir && !inside(f, workspace) && look(P.resolve(workspace, ".git")) !== null;
/**
 * What tells that these are still the files and folders they were, such as git's own folder and the .git that leads to it. Compared right before git starts: a
 * link, another folder, or another text in a .git file would lead git, or what it may write, elsewhere.
 */
export function placeOf(...paths: readonly string[]): string {
  const at = (p: string): string => {
    // Nothing is there either when a folder above it is a file by now.
    const s = look(p) === null ? undefined : lstatSync(p, { bigint: true, throwIfNoEntry: false });
    return s === undefined ? "none" : `${s.dev} ${s.ino} ${s.mode & 0o170000n}${s.isDirectory() ? "" : ` ${s.size} ${s.mtimeNs} ${s.ctimeNs}`}`;
  };
  return paths.map(p => `${at(p)} ${RealPath.orAbsolute(p)}`).join("\n");
}
/** The most of a split index's shared parts, in bytes, that is read: over half a million files. It holds the thread for some 25 ms for each 10 MB. */
const MAX_SHARED = 64 << 20;
/**
 * What the shared parts of a split index hold. git trusts a part's name to go with that, and doesn't compare. Their times say nothing, as git sets them
 * whenever it reads such an index.
 */
export class SharedIndex {
  /** Each part's sum, and its times and size when it was read: with the same ones it isn't read again. */
  readonly #sums = new Map<string, { readonly place: string; readonly sum: string }>();
  sums(dir: string): string {
    let left = MAX_SHARED;
    return readdirSync(dir).filter(n => n.startsWith("sharedindex.")).sort().map(n => {
      const p = P.resolve(dir, n), place = placeOf(p), known = this.#sums.get(p);
      if (known?.place === place) return `${n} ${known.sum}`;
      const s = look(p), sum = s?.isFile() && (left -= s.size) >= 0 ? this.#sum(p) : `${s?.ino} ${s?.size}`;
      this.#sums.set(p, { place, sum });
      return `${n} ${sum}`;
    }).join("\n");
  }
  #sum(p: string): string {
    let fd: number;
    // What stood there a moment ago may be gone by now, or a pipe.
    try { fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch { return "none"; }
    try { return fstatSync(fd).isFile() ? new Bun.CryptoHasher("sha512-256").update(readFileSync(fd)).digest("hex") : "no file"; }
    finally { closeSync(fd); }
  }
}
/**
 * Whether git still takes `dir` for a repository, and `common` for what it shares, by the files that it asks: HEAD, commondir, and that objects/ and refs/ are
 * there. Without any of them it looks on, in the workspace itself, which may have been made to look like a repository, and in the folders above it; with
 * another commondir it takes settings and branches from elsewhere. What HEAD says doesn't count, as a switch changes it.
 */
export function isStillOne({ dir, common }: GitFolders): boolean {
  const read = (name: string): string => { const p = P.resolve(dir, name); return look(p)?.isFile() ? readText(p, { limit: 8192 }) : ""; };
  try {
    const shares = P.resolve(dir, "commondir"), leads = look(shares) === null ? dir : RealPath.of(P.resolve(dir, read("commondir").replace(/[\r\n]+$/, "")));
    if (leads !== common || !/^(?:ref:\s*refs\/|[0-9a-f]{40})/.test(read("HEAD"))) return false;
    return ["objects", "refs"].every(n => {
      const p = P.resolve(common, n);
      accessSync(p, constants.X_OK);
      return look(p)!.isDirectory();
    });
  } catch { return false; }
}
/**
 * Refuses a .git that is a link, and one that names a folder outside the workspace which doesn't name this one back, as a linked worktree's and a submodule's
 * do: git would write in a repository that nobody opened here. Without a .git in the workspace itself the repository is one above it, where git found it.
 */
function belongs(dir: string, common: string, workspace: string, worktree: string | null, hidden: (path: string) => boolean): void {
  const shown = (p: string): string => hidden(p) ? SOMEWHERE_HIDDEN : p;
  const at = P.resolve(workspace, ".git"), s = look(at);
  if (s?.isSymbolicLink()) no(`.git is a link to ${leadsTo(at, hidden)}, so git would write in another place than this folder; the user replaces it with the repository's own folder`);
  const linked = common !== dir;
  if (linked && (P.fileName(P.parent(dir) ?? "/") !== "worktrees" || P.parent(P.parent(dir)!) !== common))
    no(`the repository's folder ${shown(dir)} says that it shares ${shown(common)}, which has no such worktree; the user removes the file commondir in it`);
  if (s === null || inside({ dir, common }, workspace)) return;
  let back: string | null = null;
  if (linked) try { back = P.strip(readText(P.resolve(dir, "gitdir"), { limit: 8192 })); } catch { /* it names none */ }
  else if (worktree !== null) back = P.resolve(P.resolve(dir, worktree), ".git");
  if (back === null || RealPath.orAbsolute(P.resolve(dir, back)) !== RealPath.orAbsolute(at))
    no(`.git leads to ${shown(dir)}, a repository outside the workspace that doesn't name this folder as its own; git isn't let write there`);
}
