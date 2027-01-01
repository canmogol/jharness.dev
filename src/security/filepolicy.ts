// The file policy (D-041): the workspace is read-write, mounted folders are read-only, deny-list files can't be read or
// written, and no .jharness folder, at any depth, can be written. It applies in every permission mode. Since spec 212 (D-248)
// no path call reaches JHarness's own folder (~/.jharness), whatever the workspace or mounts hold. Since spec 216 (D-250) the
// credential files and folders other tools keep in the home (hiddenhome.ts) are hidden like the deny list wherever the
// workspace or a mount reaches them. Since spec 217 (D-251) a deny-listed file in a real node_modules or target folder of the
// workspace is an ordinary file to the agent, as it is to children (D-249); JHarness's folder and the credential files stay
// hidden there too. Since spec 254 (D-257) what a deny-listed link leads to (linkedfiles.ts) is hidden as the link is.
import { userInfo } from "node:os";
import { DenyList, isBuildFolder, type Current, type Why } from "./denylist.ts";
import * as F from "../events/files.ts";
import * as HiddenHome from "./hiddenhome.ts";
import { LinkedFiles } from "./linkedfiles.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import * as Spelling from "./spelling.ts";
import { checkLength, PathError, Workspace } from "./workspace.ts";

export interface Target {
  readonly path: string;
  /** Workspace-relative for workspace files, absolute for mounted ones. */
  readonly display: string;
  readonly relative: string;
  readonly mounted: boolean;
}
/** A hidden credential file or folder: as shown in messages, and its spelling key for matching. */
interface Credential { readonly shown: string; readonly key: string }
/**
 * What the disk says, asked again after a second: the places, and for `hidden`, which is asked for every result of a search,
 * each folder of the results. A result lies in the folder a listing went through, so its folder says where it is.
 */
interface Asked { readonly until: number; readonly places: RealPath.Places; readonly folders: Map<string, string | null> }

const DENIED = " is on the deny list (secrets, keys and .git internals are off limits)", CAN_BE_OPENED = "; only the user can open it, and JHarness tells them how";
/** The most linked files that a search is told to pass over; its results are asked about one by one anyway. */
const PASSED_OVER = 100;
/** The path to compare by: any spelling of it gives the same one. */
const key = (p: string): string => P.of(Spelling.key(p));
/** Whether p is dir or lies below it, by name, in any spelling. */
export const under = (p: string, dir: string): boolean => P.startsWith(key(p), key(dir));

/** p absolute and normalized, and with its links resolved when that differs. */
function spelled(p: string): string[] {
  const a = P.absolute(p);
  try {
    const r = RealPath.ofExisting(a);
    return r === a ? [a] : [a, r];
  } catch (e) {
    if (e instanceof RealPath.Reserved) throw new PathError(e.message);
    return [a];
  }
}
/**
 * Spec 082: an absolute path with its longest existing part made real, or null when that changes nothing (or the path isn't
 * absolute). The mount's own checks still apply to the result.
 */
function realForm(path: string): string | null {
  try {
    const p = P.normalize(P.of(path));
    if (!P.isAbsolute(p)) return null;
    const real = RealPath.ofExisting(p);
    return real === p ? null : real;
  } catch { return null; }
}
const withKnown = (forms: string[], known: string | null): string[] => known === null || forms.includes(known) ? forms : [...forms, known];

/**
 * Spec 216: the credential places, skipping one the environment names that is or holds the workspace or a home (as the OS
 * sandbox skips it): hiding it would hide everything.
 */
function credentialsOf(workspace: Workspace, homes: readonly string[], env: readonly string[]): Credential[] {
  const places = new Set(homes.flatMap(h => HiddenHome.PATHS.filter(e => e !== ".jharness").map(e => P.resolve(h, e))));
  const keep = [...homes.flatMap(spelled), workspace.root].flatMap(RealPath.bothNames);
  for (const e of env) {
    const n = P.absolute(e), r = realForm(n);
    if (n !== "/" && !keep.some(k => under(k, n) || r !== null && under(k, r))) places.add(n);
  }
  const all = new Set<string>();
  for (const p of places)
    // A reserved one is known by what it leads to.
    for (const f of RealPath.reserved(p) ? [p] : spelled(p).flatMap(RealPath.bothNames)) all.add(f);
  return [...all].map(p => ({ shown: p, key: key(p) }));
}

export interface PolicyOptions {
  readonly mounts?: readonly string[];
  readonly deny?: readonly string[];
  /** Those of `deny` that only the project's file has. */
  readonly projectDeny?: readonly string[];
  /** Called when a first path takes too long to match against `projectDeny`, and so counts as denied. */
  readonly onSpent?: () => void;
  /** The session's deny list, which may be replaced while it runs; without it one of `deny` and the shipped lines. */
  readonly list?: Current;
  /** The session's home, another than the user's only with the hidden test option --home. The real one is guarded either way. */
  readonly home?: string | null;
  /** For tests: the places the environment names. */
  readonly envHidden?: readonly string[];
  /** The session's list of what deny-listed links lead to, which its sandbox fills; by default an empty one. */
  readonly linked?: LinkedFiles;
}

export class FilePolicy {
  readonly workspace: Workspace;
  readonly #list: Current;
  readonly linked: LinkedFiles;
  /** Told what the deny list refuses a call for, which may have a line of the user's files in it: for the user, not the agent. */
  onRefuse: (why: Why) => void = () => {};
  /** Spec 082: replaced whole when the user adds or removes a mount during the session. */
  #mounts: readonly Workspace[];
  /** Spec 212 (D-248): the homes whose .jharness no path call reaches: the session's and the real user's. */
  readonly #homes: readonly string[];
  /**
   * Spec 216 (D-250): HiddenHome.PATHS in each home (not .jharness, which #guard keeps) and where the host's environment moves
   * them, each as written and with its links resolved as they were when the policy was made.
   */
  readonly #credentials: readonly Credential[];
  #asked: Asked | null = null;

  constructor(workspace: Workspace, { mounts = [], deny = [], projectDeny = [], onSpent, home = null, envHidden = HiddenHome.HOST_ENV,
    linked = new LinkedFiles(), list = new DenyList(deny, { bounded: projectDeny, onSpent }) }: PolicyOptions = {}) {
    this.workspace = workspace;
    this.linked = linked;
    // The home from the user database, as in Java: os.homedir() follows $HOME, which could lead away from the real one.
    this.#homes = [...home === null ? [] : [home], userInfo().homedir].filter(h => !P.isBlank(h)).map(P.absolute);
    for (const h of this.#homes)
      if (RealPath.reserved(h)) throw new Error(`the home folder ${h} starts with a name macOS keeps for itself; use the plain path`);
    this.#credentials = credentialsOf(workspace, this.#homes, envHidden);
    this.#mounts = mounts.map(m => new Workspace(m));
    this.#list = list;
  }
  get denyList(): DenyList { return this.#list.now; }

  get mounts(): string[] { return this.#mounts.map(m => m.root); }
  /** Spec 082: adds a read-only mount (a real, absolute folder) for the rest of the session; false if it is one already. */
  addMount(real: string): boolean {
    if (this.mounts.includes(real)) return false;
    this.#mounts = [...this.#mounts, new Workspace(real)];
    return true;
  }
  /** Spec 082: removes a mount for the rest of the session; false if it isn't one. */
  removeMount(real: string): boolean {
    const left = this.#mounts.filter(m => m.root !== real), removed = left.length < this.#mounts.length;
    this.#mounts = left;
    return removed;
  }
  #mountFor(path: string): Workspace | undefined {
    let n: string;
    try { n = P.of(path); }
    catch { return undefined; }
    if (!P.isAbsolute(n)) return undefined;
    n = P.normalize(n);
    return P.startsWith(n, this.workspace.root) ? undefined : this.#mounts.find(m => P.startsWith(n, m.root));
  }

  /** Whether the agent may read this absolute workspace path and it is a real one, through no link. */
  readsPlain(p: string): boolean {
    try {
      const t = this.read(p);
      return !t.mounted && t.path === P.of(p);
    } catch { return false; }
  }

  /** A path the agent may read: in the workspace or a mount, and not denied. */
  read(path: string): Target {
    checkLength(path);
    // What a refusal names: never where a link leads.
    const asGiven = path;
    let mount = this.#mountFor(path);
    if (!mount) {
      // Spec 082: mounts are kept as real paths; a path through a link (macOS's /var is /private/var) still finds its mount.
      const r = realForm(path);
      mount = r === null ? undefined : this.#mountFor(r);
      if (mount) {
        // A deny-listed link in the workspace is refused for its own name, wherever it leads.
        const given = this.#givenRelative(asGiven);
        if (given !== null && this.denyList.deniedInWorkspace(given, this.buildFolder)) throw this.#refusal(asGiven, given);
        path = r!;
      }
    }
    if (mount) {
      const real = mount.resolve(path), rel = mount.relative(real);
      if (this.denyList.denied(rel)) throw this.#refusal(asGiven, rel);
      this.#guard(real, asGiven, false);
      return { path: real, display: real, relative: rel, mounted: true };
    }
    let real: string;
    try { real = this.workspace.resolve(path); }
    catch (e) {
      // Spec 082: a read of an absolute path outside says how to get the folder mounted.
      if (e instanceof PathError && P.isAbsolute(path) && e.message.endsWith("is outside the workspace"))
        throw new PathError(e.message + " and every mount; if the task needs that folder, api.requestMount({path, reason}) asks the user to mount it read-only");
      throw e;
    }
    const rel = this.workspace.relative(real);
    this.#checkWorkspace(rel, path);
    this.#guard(real, path, false);
    return { path: real, display: rel, relative: rel, mounted: false };
  }

  /**
   * Spec 212 (D-248): JHarness's own folders, .jharness in each home, as written and with their links resolved (the home's, and
   * ~/.jharness's own when it is a link), by each of its names. Worked out at each call, so a folder made or linked since
   * still counts.
   */
  jharnessFolders(): string[] {
    return [...new Set(this.#homes.flatMap(h => spelled(P.resolve(h, ".jharness"))).flatMap(RealPath.bothNames))];
  }
  /**
   * Spec 212 (D-248): the JHarness folder that p (absolute) lies in, or with `holding` also one it holds, compared as written
   * and with its links resolved, in any spelling; null if none.
   */
  jharnessFolder(p: string, holding: boolean): string | null { return this.#jharnessFolder(this.#forms(p), holding); }
  #jharnessFolder(forms: readonly string[], holding: boolean): string | null {
    return this.jharnessFolders().find(j => forms.some(x => under(x, j) || holding && under(j, x))) ?? null;
  }
  /**
   * Spec 216 (D-250): the hidden credential file or folder that p (absolute) lies in, or with `holding` also one it holds,
   * compared as written and with its links resolved, in any spelling; null if none.
   */
  credential(p: string, holding: boolean): string | null { return this.#credential(this.#forms(p), holding); }
  #credential(forms: readonly string[], holding: boolean): string | null {
    for (const x of forms) {
      const k = key(x), c = this.#credentials.find(c => P.startsWith(k, c.key) || holding && P.startsWith(c.key, k));
      if (c) return c.shown;
    }
    return null;
  }

  /** `spelled`, and the path by the home or hidden place that the disk says it is in, when that is another. */
  #forms(p: string): string[] {
    const s = spelled(p);
    return withKnown(s, this.#askDisk().places.by(s.at(-1)!));
  }
  #formsOfResult(p: string): string[] {
    const s = spelled(p), real = s.at(-1)!, folder = P.parent(real);
    if (folder === null) return s;
    const { places, folders } = this.#askDisk();
    let known = folders.get(folder);
    if (known === undefined) folders.set(folder, known = places.by(folder));
    return withKnown(s, known === null ? null : P.resolve(known, P.fileName(real)!));
  }
  /**
   * The homes, the folders above them and the hidden places that are folders, as they are on the disk now. Not files: a hard
   * link gives one a second name that is an ordinary file, as it was.
   */
  #askDisk(): Asked {
    const now = performance.now();
    if (this.#asked && now <= this.#asked.until) return this.#asked;
    const known = new Set<string>();
    for (const h of this.#homes)
      for (let at: string | null = spelled(h).at(-1)!; at !== null && at !== "/"; at = P.parent(at)) known.add(at);
    for (const p of [...this.jharnessFolders(), ...this.#credentials.map(c => c.shown)])
      if (F.isDirectory(p) || RealPath.reserved(p)) known.add(p);
    return this.#asked = { until: now + 1000, places: new RealPath.Places(known), folders: new Map() };
  }

  /**
   * Spec 212: refuses `real` when it is in JHarness's own folder, or with `holding` when it holds it. Spec 216: the same for
   * the home's credential files and folders. Spec 254: refuses what a deny-listed link leads to, where it really is or as
   * given, since a link on the list may lead elsewhere by now. A folder that holds such a file isn't refused, as with the deny
   * list: whoever acts on a folder asks about each file in it.
   */
  #guard(real: string, asGiven: string, holding: boolean): void {
    const forms = this.#forms(real);
    let at = this.#jharnessFolder(forms, false);
    if (at !== null) throw new PathError(`${asGiven} is in JHarness's own folder ${at} (settings, keys, logs, sessions), which the agent can't read, list or change`);
    at = holding ? this.#jharnessFolder(forms, true) : null;
    if (at !== null) throw new PathError(`${asGiven} holds JHarness's own folder ${at}, which the agent can't change; name the files or folders beside it instead`);
    at = this.#credential(forms, false);
    if (at !== null) throw new PathError(`${asGiven} is in ${at}, a credential file or folder JHarness hides from the agent and every process`);
    at = holding ? this.#credential(forms, true) : null;
    if (at !== null) throw new PathError(`${asGiven} holds ${at}, a credential file or folder JHarness hides; name the files or folders beside it instead`);
    if (this.#isLinked([...forms, RealPath.shorter(P.normalize(P.resolve(this.workspace.root, asGiven)))]))
      throw new PathError(asGiven + " is hidden from the agent and from every process, like the files on the deny list");
  }
  #isLinked(forms: readonly string[]): boolean { return forms.some(f => this.linked.hides(f)); }

  /** What `write` and `stage` share. */
  #change(path: string): Target {
    checkLength(path);
    if (this.#mountFor(path)) throw new PathError(path + " is in a read-only mounted folder");
    const real = this.workspace.resolve(path), rel = this.workspace.relative(real);
    this.#checkWorkspace(rel, path);
    this.#guard(real, path, true);
    return { path: real, display: rel, relative: rel, mounted: false };
  }
  /**
   * A path the agent may write: in the workspace, not denied, not under a .jharness/ at any depth, by its real path (a link
   * may lead into one) or as given (it may be a link itself), in any spelling, as the folder may not exist yet, so its real
   * name can't be asked for.
   */
  write(path: string): Target {
    const t = this.#change(path);
    const given = this.workspace.relative(P.normalize(P.resolve(this.workspace.root, path)));
    if (Spelling.inAnyProjectFolder(t.relative) || Spelling.inAnyProjectFolder(given))
      throw new PathError(path + " is JHarness project configuration, which the agent can't change" + saveHint(t.relative));
    return t;
  }
  /**
   * Spec 114: a path the agent may stage or unstage with git (add, restore --staged): as `write`, except that project
   * configuration (.jharness/) may be staged, since staging records a file as it is and can't change it. Denied files and
   * read-only mounts stay refused.
   */
  stage(path: string): Target { return this.#change(path); }
  /** A path the agent may delete (spec 056): as `write`, and never the workspace root or .git, nor anything under it. */
  delete(path: string): Target {
    const t = this.write(path);
    if (t.relative === ".") throw new PathError(path + " is the workspace itself, which the agent can't delete");
    if (P.names(t.relative).includes(".git")) throw new PathError(path + " is git's own data, which the agent can't delete");
    return t;
  }

  /** Whether a workspace-relative path is on the deny list. */
  denied(relative: string): boolean { return this.denyList.denied(relative); }
  /**
   * Spec 056: whether a file or folder inside a folder to delete keeps the folder from being deleted, because it is on the deny
   * list or a deny-listed link leads to it. Since spec 213 (D-249) not one below a build folder, unless that folder or one above it is: builds and package
   * managers make and remove those folders with whatever they hold, and so may the agent. A .jharness folder keeps it the
   * same way, except in a build folder.
   */
  keepsFolder(relative: string): boolean {
    if (Spelling.inAnyProjectFolder(relative) && !this.denyList.inBuildFolder(relative, this.buildFolder)) return true;
    if (this.denyList.deniedInWorkspace(relative, this.buildFolder)) return true;
    try {
      const forms = this.#forms(P.resolve(this.workspace.root, relative));
      return this.#credential(forms, false) !== null || this.#isLinked(forms);
    } catch { return true; }
  }
  /** Spec 213 (D-249): whether the workspace-relative prefix is a build folder as the OS sandbox's walk sees one. */
  readonly buildFolder = (prefix: string): boolean => isBuildFolder(this.workspace.root, prefix);

  /**
   * The places in the workspace that are hidden whatever the deny list says, for a search to pass over: JHarness's folders, the
   * home's credentials and the first of what deny-listed links lead to.
   */
  hiddenPlaces(): string[] {
    const { root } = this.workspace;
    return [...this.jharnessFolders(), ...this.#credentials.map(c => c.shown), ...this.linked.all().slice(0, PASSED_OVER).map(l => l.path)]
      .filter(p => p !== root && P.startsWith(p, root));
  }
  /** `hidden` of an absolute path, in the workspace, a mount or anywhere else. */
  hiddenAt(p: string): boolean {
    const { root } = this.workspace;
    return this.hidden(p !== root && P.startsWith(p, root) ? this.workspace.relative(p) : p);
  }

  /**
   * Whether a result path (workspace-relative, or absolute in a mount) is hidden by the deny list, or (spec 212) lies in
   * JHarness's own folder, or (spec 216) in one of the home's credential files and folders, or (spec 254) a deny-listed link
   * leads to it.
   */
  hidden(result: string): boolean {
    const root = this.workspace.root;
    let p: string;
    try {
      p = P.of(result);
      if (P.isAbsolute(p) && RealPath.shorter(p) !== p) result = p = RealPath.shorter(p);
      const forms = this.#formsOfResult(P.resolve(root, p));
      if (this.#jharnessFolder(forms, false) !== null || this.#credential(forms, false) !== null) return true;
      // Last, as the user hears of what only a link hides.
      return this.#deniedResult(result, p) || this.#isLinked(forms);
    } catch {
      // Not a path: hidden rather than shown unchecked.
      return true;
    }
  }
  /** Whether the deny list hides a result path; `p` is the same as a path. */
  #deniedResult(result: string, p: string): boolean {
    const { root } = this.workspace, mount = this.#mountFor(result), n = P.normalize(p);
    if (mount) return this.denyList.denied(P.relativize(mount.root, n));
    // A workspace path in a build folder is hidden only as the OS sandbox's walk would hide it; an absolute one gets no
    // exemption, and is also asked relative to the workspace, so the globs that count from its top apply.
    const given = P.isAbsolute(p)
      ? this.denyList.denied(result) || P.startsWith(n, root) && this.denyList.denied(P.relativize(root, n))
      : this.denyList.deniedInWorkspace(result, this.buildFolder);
    return given || this.#deniedOnDisk(result);
  }
  /**
   * Spec 216: whether the workspace path's real form on disk is denied: the deepest part of it that exists, with its links
   * resolved and its names as the file system holds them, then the rest as given. On macOS paßwords/x.txt is the file
   * passwords/x.txt. A path whose real form can't be read for another reason than that it doesn't exist is hidden. A real form
   * outside the workspace isn't checked against the deny list here.
   */
  #deniedOnDisk(relative: string): boolean {
    const root = this.workspace.root, a = P.normalize(P.resolve(root, relative));
    if (a === root || !P.startsWith(a, root)) return false;
    const existing = F.existing(a);
    if (existing === root) return false;
    let real: string, realRoot: string;
    try {
      realRoot = RealPath.of(root);
      real = P.normalize(P.resolve(RealPath.within(realRoot, existing), P.relativize(existing, a)));
    } catch (e) { return !F.isNotFound(e); }
    if (real === realRoot || !P.startsWith(real, realRoot)) return false;
    const rel = P.relativize(realRoot, real);
    return rel !== relative && this.denyList.deniedInWorkspace(rel, this.buildFolder);
  }

  /**
   * Refuses a workspace path when either of its forms is on the deny list outside a build folder: where it really is (`rel`,
   * links resolved, names as stored) or as given. A path given with '..', through a link or in another spelling counts as
   * outside, so lnk/s.key is refused though lnk leads to target. A link whose own name the deny list doesn't match (pub.txt to
   * target/s.key) opens the file, as its real form is an ordinary file.
   */
  #checkWorkspace(rel: string, asGiven: string): void {
    const given = this.#givenRelative(asGiven), denied = (p: string): boolean => this.denyList.deniedInWorkspace(p, this.buildFolder);
    if (given === null ? this.denyList.denied(rel) : denied(rel)) throw this.#refusal(asGiven, rel);
    if (given !== null && given !== rel && denied(given)) throw this.#refusal(asGiven, given);
  }
  /** @param denied the form of the path that the list denies */
  #refusal(asGiven: string, denied: string): PathError {
    const why = this.denyList.why(denied);
    if (why !== null) this.onRefuse(why);
    return new PathError(asGiven + DENIED + (why?.by === "line" ? CAN_BE_OPENED : ""));
  }
  /**
   * Whether a search's folder, as given, is a build folder or lies in one that the deny list leaves alone, by the given half of
   * #checkWorkspace's rule: '..', a link on the way or another spelling makes it none. The search checks the real folder itself.
   */
  givenInBuildFolder(asGiven: string): boolean {
    const given = this.#givenRelative(asGiven);
    return given !== null && this.denyList.inBuildFolder(given, this.buildFolder);
  }
  /**
   * A path as given, relative to the workspace, without '.' and empty parts (which change nothing), '..' kept; null when,
   * absolute, it doesn't name the workspace's root as it is.
   */
  #givenRelative(asGiven: string): string | null {
    const root = this.workspace.root;
    let s = asGiven;
    if (P.isAbsolute(s)) {
      if (s === root) return ".";
      if (!s.startsWith(root === "/" ? root : root + "/")) return null;
      s = s.slice(root.length);
    }
    return P.names(s).filter(n => n !== ".").join("/") || ".";
  }
}

/** Spec 080: for the folders the agent changes through its own calls, which call to use instead. */
export function saveHint(rel: string): string {
  if (rel.startsWith(".jharness/agents/")) return " with file calls; use api.saveAgent or api.deleteAgent, which ask the user";
  if (rel.startsWith(".jharness/commands/")) return " with file calls; use api.saveCommand or api.deleteCommand, which ask the user";
  if (rel.startsWith(".jharness/skills/")) return " with file calls; use api.saveSkill, which asks the user";
  if (rel.startsWith(".jharness/plugins/")) return " with file calls; use api.savePlugin, which asks the user";
  if (rel.startsWith(".jharness/functions/")) return " with file calls; use api.saveFunction or api.deleteFunction";
  return "";
}
