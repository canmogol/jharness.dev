// What one run can't read, and what it can't move: the paths both mechanisms make their rules from.
import { readlinkSync } from "node:fs";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { atOnce } from "../events/slices.ts";
import { under } from "../security/filepolicy.ts";
import { deepest, entry, linkFreeBelow, realOrAbsolute, resolvedToo, sorted, userHome } from "./hostpaths.ts";
import { OperationException } from "./operationexception.ts";
import { MAX_HIDDEN_FILES, type Grants, type Policy } from "./policy.ts";
import { atOrUnder, workspaceHides, type WorkspaceHides } from "./workspacehides.ts";

export interface Hidden {
  /** The home list without what the run reads back, and the deny-listed workspace files. */
  readonly paths: readonly string[];
  /** Paths the run reads back inside a hidden folder, bound or allowed again read-only. */
  readonly back: readonly string[];
  /** Deny-listed workspace files and folders, and hidden home paths in the workspace, that the run reads back and still can't write. */
  readonly readOnly: readonly string[];
  /**
   * Spec 210 (D-247): the folders between a folder the run may write and each of those paths, which the run can't rename,
   * remove or change, so it can't move a hidden file out of its own or another run's sight.
   */
  readonly pins: readonly string[];
  readonly writable: readonly string[];
}
/** Whether h lies in a folder the run may write, where another child can change it as the run starts. */
export function inWritable(hidden: Hidden, h: string): boolean {
  const hn = P.absolute(h);
  return hidden.writable.map(P.absolute).some(w => hn !== w && P.startsWith(hn, w));
}
/**
 * Spec 225: tells whether the run can't read a file: it is one of the paths or lies in one, as named or where its links lead,
 * and no path read back lies closer to it. The paths' own links are followed now, as they are when the run starts.
 */
export function hides(hidden: Hidden): (file: string) => boolean {
  const hide = resolvedToo(hidden.paths), shown = [...resolvedToo(hidden.back), ...resolvedToo(hidden.readOnly)];
  return file => [P.absolute(file), realOrAbsolute(file)].some(f => {
    const h = deepest(f, hide);
    return h >= 0 && h >= deepest(f, shown);
  });
}
export function foldersAbove(paths: Iterable<string>): Set<string> {
  const above = new Set<string>();
  for (const h of paths) for (let up = P.parent(h); up !== null && !above.has(up); up = P.parent(up)) above.add(up);
  return above;
}

export function* hiding(p: Policy, g: Grants, hideWorkspace: boolean): Generator<void, Hidden> {
  // An entry un-hides only as written, through no link below the home; a link a build planted (~/.npm/extra -> ~/.ssh) would
  // otherwise choose what it un-hides. Other entries only add to a Linux child's root.
  const home = p.state !== null ? P.parent(p.state)! : userHome();
  const unhiding = g.reads.home.filter(r => linkFreeBelow(r, home));
  const reads = new Set(unhiding.flatMap(r => [P.absolute(r), realOrAbsolute(r)]));
  const paths = p.hidden.filter(h => !reads.has(h));
  const back = new Set(unhiding.map(realOrAbsolute).filter(real => paths.some(h => real !== h && P.startsWith(real, h))));
  const readOnly = new Set<string>();
  if (!hideWorkspace && !g.reads.deniedFiles) {
    const w = yield* workspaceHides(p, g.reads.workspace, paths, [...back]);
    paths.push(...w.hide);
    const hidden = new Set(paths), above = foldersAbove(paths);
    // In a folder that a denied link leads to: read back inside it, as a home file in a hidden folder is.
    for (const r of w.readOnly) (atOrUnder(r, hidden) && !above.has(r) ? back : readOnly).add(r);
  }
  if (!hideWorkspace && !g.noWorkspace) {
    // Tool definitions refuse a ~/PATH in the workspace. Should one get here, with the home as the workspace, it is still not
    // writable.
    for (const real of unhiding.map(realOrAbsolute))
      if (p.hidden.includes(real) && !paths.some(h => P.startsWith(real, h)) && real !== p.workspace && P.startsWith(real, p.workspace)
        && F.exists(real) && !g.writable.some(w => P.startsWith(realOrAbsolute(w), real))) readOnly.add(real);
  }
  const writable = [...!hideWorkspace && !g.noWorkspace ? [p.workspace] : [], p.tmp, ...g.writable];
  const held = pins([...paths, ...back, ...readOnly], writable, P.resolve(p.workspace, ".jharness"));
  // Every bind counts, the paths read back inside hidden folders too.
  const all = paths.length + back.size + readOnly.size;
  if (all + held.length > MAX_HIDDEN_FILES)
    throw new OperationException(`this run would hide or read back ${all} paths and keep ${held.length} folders on the way to them in place,`
      + ` more than ${MAX_HIDDEN_FILES} in all; the OS sandbox can't hide them all safely, so nothing runs. Narrow files.deny, or move the`
      + ` files out of the workspace${p.linked.size > 0 ? ". What a deny-listed link led to counts until JHarness is started again" : ""}`);
  return { paths, back: [...back], readOnly: [...readOnly], pins: held, writable };
}
export const hidden = (p: Policy, g: Grants, hideWorkspace: boolean): Hidden => atOnce(hiding(p, g, hideWorkspace));

/** What the walk hides of the workspace from a run that reads `keep` back, and what `keep` gives back. */
export const deniedInWorkspace = (p: Policy, keep: readonly string[] = []): WorkspaceHides => atOnce(workspaceHides(p, keep, p.hidden, []));

/**
 * Spec 210 (D-247): each folder strictly between a folder in `writable` and one of `paths`, parents first, none in
 * `readOnlyDir` (the workspace's .jharness, which no child writes). A path given through a link is taken as it is; the paths
 * here are real.
 */
export function pins(paths: readonly string[], writable: readonly string[], readOnlyDir: string): string[] {
  const out = new Set<string>(), roots = writable.map(P.absolute);
  for (const h of paths.map(P.absolute)) for (const w of roots) {
    if (h === w || !P.startsWith(h, w)) continue;
    for (let d = P.parent(h); d !== null && d !== w && P.startsWith(d, w); d = P.parent(d)) if (!P.startsWith(d, readOnlyDir)) out.add(d);
  }
  return sorted(out);
}

/**
 * Spec 153: whether a child without a workspace can't even read it. It can unless nothing it needs lies inside: its working
 * folder, an absolute path among its arguments (the executable, the weights), the session's temp folder or a writable folder.
 * Otherwise the workspace stays readable, and still not writable.
 */
export const hidesWorkspace = (p: Policy, g: Grants, argv: readonly string[], cwd: string): boolean =>
  g.noWorkspace && ![cwd, p.tmp, ...g.writable, ...argv.filter(a => a.startsWith("/"))]
    .some(n => P.startsWith(P.absolute(n), p.workspace) || P.startsWith(realOrAbsolute(n), p.workspace));

/** JHarness's folders outside the workspace, as written: the session's and the real user's. */
const ownFolders = (p: Policy): string[] => [...p.state === null ? [] : [p.state], P.resolve(userHome(), ".jharness")];

/** Spec 212 (D-248): whether h is one of those, as written or where its links lead (the hidden paths are real). */
export const jharnessFolder = (p: Policy, h: string): boolean => ownFolders(p).some(j => h === j || h === realOrAbsolute(j));

/** Links followed at most this often on one path, as the kernel's 40 (ELOOP). */
const MAX_LINK_HOPS = 40;

/**
 * Spec 212 (D-248): the links on the way to JHarness's folders (the workspace's .jharness, the session's, the real user's
 * ~/.jharness, and any folder above them) that lie in one of `writable`. A child may remove or rename such a link there, make a
 * real folder in its place and plant settings that the next start reads as the user's; a mount can't be put over a link, so
 * bubblewrap can't stop it.
 */
export function replaceableLinks(p: Policy, writable: readonly string[]): string[] {
  const roots = writable.map(realOrAbsolute), out = new Set<string>();
  for (const c of [P.resolve(p.workspace, ".jharness"), ...ownFolders(p)]) {
    // Resolved as realpath(3) does, a name at a time, so every link on the way counts, those where a link leads included; each is
    // checked in the real folder that holds it.
    const rest = P.names(P.absolute(c));
    let at = "/";
    for (let hops = 0, n = rest.shift(); n !== undefined; n = rest.shift()) {
      if (n === ".") continue;
      if (n === "..") {
        at = P.parent(at) ?? at;
        continue;
      }
      const q = P.resolve(at, n);
      if (!F.isLink(q)) {
        // As the file system has it (on macOS a name written in another case is the same folder), so the folder a later link is
        // in compares with the real writable folders.
        at = F.isThere(q) ? realOrAbsolute(q) : q;
        continue;
      }
      // And ignoring case, so a folder that couldn't be resolved still counts (as FilePolicy compares).
      const folder = at;
      if (roots.some(r => under(folder, r))) out.add(asNamed(q));
      let target: string;
      try { target = P.of(readlinkSync(q)); }
      catch { break; }
      if (++hops > MAX_LINK_HOPS) break;
      rest.unshift(...P.names(target));
      if (P.isAbsolute(target)) at = "/";
    }
  }
  return [...out];
}
/** The link itself, not followed: its folder's real path, and its name in the case the file system keeps. */
function asNamed(link: string): string {
  try {
    const dir = F.toRealPath(P.parent(link)!), name = P.fileName(link)!;
    return P.resolve(dir, F.nameOnDisk(dir, name));
  } catch { return link; }
}

/**
 * The session's or the real user's JHarness folder when it doesn't exist and the folder it would be made in lies in one of
 * `writable` (the user's, with the test option --home): a child could make it there with settings of its own. Null if none.
 */
export function makeableJharnessFolder(p: Policy, writable: readonly string[]): string | null {
  const roots = writable.map(realOrAbsolute);
  return ownFolders(p).find(c => {
    if (entry(c) !== null) return false;
    const a = P.absolute(c), there = P.resolve(realOrAbsolute(P.parent(a)!), P.fileName(a)!);
    return roots.some(r => under(there, r));
  }) ?? null;
}
