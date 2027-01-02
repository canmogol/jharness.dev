// The bubblewrap arguments of one child on Linux. A later mount sits on an earlier one, so the order of the binds is part of the
// rules.
import { chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { foldersAbove, hidden, inWritable, jharnessFolder, makeableJharnessFolder, replaceableLinks, type Hidden } from "./hiding.ts";
import { entry, isGone, isSocket, realOrAbsolute, REPLACED, sorted, TMP, underAny, underReplaced, userHome } from "./hostpaths.ts";
import { HostSockets } from "./hostsockets.ts";
import { OperationException } from "./operationexception.ts";
import { NO_GRANTS, ownFolder, type Grants, type Policy, type ProxyRoute } from "./policy.ts";
import type { ReadsDescriptors } from "./readsdescriptors.ts";
import { RootAllowlist } from "./rootallowlist.ts";
import { procArgs, type Proc } from "./sharedproc.ts";

export const BWRAP = "/usr/bin/bwrap";

/**
 * Daemons' socket folders inside the system folders a child's root holds, which the host's listing alone would cover: the Nix
 * daemon's, through which a child could have builds run outside the sandbox.
 */
export const SOCKET_FOLDERS = ["/nix/var/nix/daemon-socket"];
/** The `candidates` that are folders in `root`, which a child gets empty; not one the user's processes.readable names, or holds. */
export const socketFolderCovers = (root: RootAllowlist, readable: readonly string[], candidates: readonly string[]): string[] =>
  candidates.filter(c => F.isRealDirectory(c) && root.shows(c) && !underAny(c, readable));

/** An empty regular file, not a link, with no write bit and no other name. */
export function sound(f: string): boolean {
  const s = entry(f);
  return s !== null && s.isFile() && s.size === 0n && s.nlink === 1n && (s.mode & 0o222n) === 0n;
}
let fallback: string | null = null;
/**
 * Spec 186 (D-222): the empty, read-only regular file bound over each hidden file on Linux. A session's lives in JHarness's own
 * folder (~/.jharness/sandbox/empty), which every child sees as an empty folder and none gets writable, so no child can ever
 * change it or watch for a new one; when it is gone, filled, made writable or linked elsewhere it is made again there, in one
 * rename.
 *
 * The fallback, for a policy that isn't a session's: made once, in a folder only this user can open under the host's temp folder,
 * before any child of this process runs. It is never made again there, where a running child with that folder writable could find
 * the new one and fill it before a later run binds it: when it is gone or changed (a temp cleaner removed it), runs are refused.
 */
export function emptyFile(state: string | null = null): string {
  if (state !== null) {
    const dir = P.resolve(state, "sandbox"), f = P.resolve(dir, "empty");
    try {
      mkdirSync(dir, { recursive: true });
      chmodSync(dir, 0o700);
      if (!sound(f)) {
        const made = P.resolve(dir, `empty-${crypto.randomUUID()}.new`);
        closeSync(openSync(made, "wx", 0o400));
        renameSync(made, f);
      }
      return f;
    } catch (e) { throw new Error("cannot make the empty file that stands in for hidden files in " + dir, { cause: e }); }
  }
  if (fallback === null) {
    try {
      const dir = mkdtempSync(join(F.tempFolder(), "jharness-empty-"));
      closeSync(openSync(fallback = join(dir, "empty"), "wx", 0o400));
      process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
    } catch (e) { throw new Error("cannot make the empty file that stands in for hidden files", { cause: e }); }
  }
  if (!sound(fallback)) throw new Error(`the empty file that stands in for hidden files (${fallback}) is gone or changed; no process runs`);
  return fallback;
}

/**
 * What the private /tmp would hide from a run that the host itself named (spec 101): the folder of the program it starts, and
 * existing paths its arguments name, such as a folder rg searches; and the same under the runtime folders every child sees empty
 * (`emptied`, spec 194). They are bound read-only; writes there stay refused. A socket named there is not: binding one back would
 * make it connectable. Nor is an entry in `confined`: a value a project's tool file or the model chose can't bring
 * /tmp/krb5cc_UID or a file in /run/user/UID into a run of project code.
 */
export function namedUnder(argv: readonly string[], emptied: readonly string[] = [], confined: readonly string[] = []): string[] {
  const roots = [TMP, ...emptied], out: string[] = [];
  argv.forEach((a, i) => {
    if (!a.startsWith("/") || confined.includes(a) || a.includes("\0") || !a.isWellFormed() || !F.exists(a) || isSocket(P.of(a))) return;
    // Both the path as given, which may pass through a link under /tmp, and where it really is.
    for (const q of [P.absolute(a), realOrAbsolute(a)]) {
      const named = i === 0 ? P.parent(q) : q;
      if (named !== null && roots.some(r => named !== r && P.startsWith(named, r))) out.push(named);
    }
  });
  return sorted(out);
}
/** A writable folder given through a link under /tmp is also bound where it was given, or that path leads nowhere. */
export const writableAsGiven = (writable: readonly string[]): string[] => writable.flatMap(w => {
  const given = P.absolute(w), real = realOrAbsolute(w);
  return given !== real && P.startsWith(given, TMP) && F.isDirectory(w) ? [real, given] : [real];
});

/** Fails closed on a JHarness folder that the run could replace or make, with settings the next start would read as the user's. */
function refuseReplaceable(p: Policy, writable: readonly string[]): void {
  const l = replaceableLinks(p, writable)[0];
  if (l !== undefined)
    throw new OperationException(`${l} is a link (to ${realOrAbsolute(l)}) in a folder processes may write, so a process could replace it with a`
      + " folder of its own that JHarness would read as your settings; JHarness runs no processes here. Make it a real folder (move what it"
      + " leads to into its place), or start JHarness in a folder that doesn't hold it");
  const missing = makeableJharnessFolder(p, writable);
  if (missing !== null)
    throw new OperationException(`${missing} doesn't exist and would be made in a folder processes may write, so a process could make it with`
      + " settings JHarness would read as yours; JHarness runs no processes here. Start JHarness once without --home (it makes the folder), or"
      + " start it in a folder that doesn't hold it");
}

export interface ArgsOptions {
  /** What `namedUnder` found. */
  readonly named?: readonly string[];
  readonly hideWorkspace?: boolean;
  readonly sockets?: HostSockets;
  /** Tests give one that exists. */
  readonly socketFolders?: readonly string[];
  readonly root?: RootAllowlist;
  /** When given (spec 201), the paths read back are bound by descriptors opened into it; else by path. */
  readonly fds?: ReadsDescriptors | null;
  /** Whether bubblewrap can bind by descriptor here. */
  readonly byDescriptor?: boolean;
  /** What `hidden` gives for this run. */
  readonly hidden?: Hidden;
  /** Spec 247: which /proc it sees. */
  readonly proc?: Proc;
}
/** --unshare-all keeps a private network namespace even with network: only the bridge's socket leads out. */
export function bubblewrapArgs(p: Policy, cwd: string, g: Grants = NO_GRANTS, route: ProxyRoute | null = null, o: ArgsOptions = {}): string[] {
  const { named = [], hideWorkspace = false, sockets = HostSockets.ofThisHost(), fds = null, byDescriptor = false, socketFolders = SOCKET_FOLDERS } = o;
  const root = o.root ?? RootAllowlist.of({
    home: userHome(), sessionTmp: p.tmp, runtime: sockets.folders, readable: p.readable, toolReads: g.reads.home.map(P.absolute),
    commands: [], workspace: p.workspace, confined: g.confined,
  });
  const hid = o.hidden ?? hidden(p, g, hideWorkspace);
  const ws = p.workspace, serveDir = g.serves === 0 ? [] : [P.parent(g.serveSocket!)!];
  const writable = [...g.writable, p.tmp, ...!hideWorkspace && !g.noWorkspace ? [ws] : [], ...serveDir];
  refuseReplaceable(p, writable);

  const a = [BWRAP, "--die-with-parent", "--new-session", "--unshare-all"];
  const bind = (path: string): number => a.push("--bind", path, path);
  const readOnly = (path: string): number => a.push("--ro-bind", path, path);
  const empty = (path: string): number => a.push("--tmpfs", path);
  const readBack = (path: string): number => fds === null ? readOnly(path) : a.push(...fds.bind(path));

  // Spec 197, D-227: bubblewrap's own empty root, holding only the allowlist, in place of a read-only view of /. Where bubblewrap
  // can't take descriptors, processes.readable alone is bound by path; a tool's reads never is.
  a.push(...root.args(userHome(), f =>
    fds !== null && root.readable.includes(f) && (root.reads.includes(f) || byDescriptor) ? fds.bind(f) : ["--ro-bind", f, f]));
  // Spec 101, D-134: a private, empty /tmp before every other bind, so tools that ignore TMPDIR (native-image) can write there and
  // no child sees the host's /tmp; the binds after it put the workspace and the session's folders back in place.
  a.push("--dev", "/dev", ...procArgs(o.proc ?? "new"), "--tmpfs", TMP);
  // Spec 194, D-226: the folders where services keep their sockets are empty too (a read-only bind doesn't stop a connect), with
  // the few things builds read there put back; before the binds below, which may lie inside them.
  a.push(...sockets.emptyFolders());
  socketFolderCovers(root, p.readable, socketFolders).forEach(empty);
  // Before the workspace's bind, so a path inside the workspace leaves it writable.
  named.forEach(readOnly);
  // Spec 153: an empty folder in its place, so the child (the model helper) can't read the project either.
  if (hideWorkspace) a.push("--tmpfs", ws, "--remount-ro", ws);
  // Something it needs is inside: read-only, bound again because a workspace under /tmp would be gone.
  else if (g.noWorkspace) readOnly(ws);
  else {
    bind(ws);
    readOnly(P.resolve(ws, ".jharness"));
  }
  bind(p.tmp);
  g.writable.forEach(bind);
  if (g.network) {
    // The socket's folder, read-only, and the socket itself connectable. Each caller's Maven proxy settings (D-049) hold its own
    // credentials: the callers' folder is replaced by an empty one, and only this caller's put back.
    readOnly(P.parent(route!.socket)!);
    bind(route!.socket);
    mkdirSync(route!.callersDir, { recursive: true });
    empty(route!.callersDir);
    if (F.isDirectory(route!.callerDir)) readOnly(route!.callerDir);
  }
  // Spec 093: the folder where the bridge listens for the host's connections, private to this run.
  serveDir.forEach(bind);
  // Spec 186: a folder bound writable above may hold the stand-in's (a workspace or a grant at the host's /tmp, a grant of
  // ~/.jharness); it is then an empty folder here, whether or not this run hides a file itself, so the run can't change the file
  // other runs bind over their hidden files. The binds below still take the host's file: bubblewrap reads a bind's source outside
  // the sandbox.
  const standIn = emptyFile(p.state), standInDir = realOrAbsolute(P.parent(standIn)!);
  if (writable.some(w => P.startsWith(standInDir, realOrAbsolute(w)))) empty(standInDir);

  /** What is bound again inside the emptied folders. */
  const boundBack = [...named, ...hideWorkspace ? [] : [ws], p.tmp, ...g.writable, ...g.network ? [P.parent(route!.socket)!] : [], ...serveDir,
    ...sockets.kept(), ...hid.back, ...hid.readOnly];
  const inRoot = [...root.folders, ...boundBack];
  // Spec 210 (D-247, F-15): each folder on the way to a hidden path is a mount point in this child, which the kernel won't let it
  // rename or remove, so it can't move a hidden file out of sight or plant a link where another run's hide mount is about to land.
  // Writable as before; parents first.
  hid.pins.filter(F.isRealDirectory).forEach(bind);
  // Spec 177: what a tool reads back of the workspace is bound again read-only over it. A folder that holds a hidden path comes
  // before the hidden ones, so those stay hidden. The rest comes after them: when one is swapped for a link to a hidden file, some
  // bubblewrap versions bind it where the link leads, and the child then sees the file that was checked.
  const before = foldersAbove(hid.paths);
  hid.readOnly.filter(r => before.has(r)).forEach(readBack);
  /** JHarness's own folders hidden here, made read-only once every bind inside them is made. */
  const own: string[] = [];
  for (const h of hid.paths) {
    // Spec 197: a hidden path the root doesn't hold, nor anything inside it, is out of sight already.
    if (!underAny(h, inRoot) && !inRoot.some(b => P.startsWith(b, h))) continue;
    // Spec 186: bubblewrap's own /dev, /proc and /sys have no such path to bind over, and the child doesn't see the host's there.
    if (underReplaced(h) || underReplaced(realOrAbsolute(h))) continue;
    if (F.isDirectory(h)) {
      empty(h);
      if (jharnessFolder(p, h)) own.push(h);
    // Spec 186 (D-222): an empty regular file, so the file reads as empty. /dev/null on a bind mount, which bubblewrap makes nodev,
    // refused every read (EACCES), and tools that read the file at start failed.
    } else if (F.exists(h)) a.push("--ro-bind", standIn, h);
    // Gone: nothing to hide. No child can move it away (D-247), so it isn't elsewhere under another name.
    else if (isGone(h)) continue;
    // Spec 210: it can't be looked at now, because a child made its folder unreadable since the walk: the folder is hidden whole.
    else if (hid.pins.includes(P.parent(h)!)) empty(P.parent(h)!);
    // Directly in a folder the run may write, whose mode a child can flip; it must not go unhidden, so the run is refused.
    else if (inWritable(hid, h))
      throw new OperationException(`cannot hide ${h} from this run: it can't be looked at now (its folder was made unreadable), so nothing runs.`
        + " A running process may be changing the folder's permissions: check your background processes (/processes) and stop it, or make the"
        + " folder readable again");
  }
  hid.readOnly.filter(r => !before.has(r)).forEach(readBack);
  // Spec 177: a path inside a hidden folder that the user's own tool file gives back, read-only.
  hid.back.filter(F.exists).forEach(readBack);
  // Spec 194, D-226: every socket bound outside the sandbox that this child would still see, the workspace included, becomes
  // /dev/null; only the session's proxy socket stays connectable. Last, so no bind above puts one back.
  const emptied = [...REPLACED, TMP, ...sockets.folders, ...hid.paths.filter(F.isDirectory), ...hideWorkspace ? [ws] : []];
  for (const c of sockets.covered(emptied, boundBack, route === null ? [] : [route.socket], root.folders)) a.push("--ro-bind", "/dev/null", c);
  // Spec 271: over the cover of ~/.jharness, which shows nothing else of it.
  const alone = ownFolder(p, g);
  if (alone !== null) bind(alone);
  // Spec 212 (D-248): no child writes there, not even into its own empty copy, as with the workspace's .jharness when the workspace
  // is the home; the start-up probe's write there must fail.
  for (const f of own) a.push("--remount-ro", f);
  // Spec 197: the root itself read-only, last, once every folder above has its place in it.
  a.push("--remount-ro", "/", "--chdir", cwd);
  return a;
}
