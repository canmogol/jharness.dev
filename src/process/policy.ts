// What the OS sandbox is told: a session's policy, and what one run may do beyond it.
import type { Checked } from "./checked.ts";
import { inspect } from "node:util";
import * as F from "../events/files.ts";
import { DenyList, type Current } from "../security/denylist.ts";
import * as HiddenHome from "../security/hiddenhome.ts";
import { LinkedFiles } from "../security/linkedfiles.ts";
import * as P from "../events/paths.ts";
import { realOrAbsolute, underReplaced, unnamed, userHome } from "./hostpaths.ts";

/** Spec 177: a run with more deny-listed workspace files than this is refused rather than run with some of them readable. */
export const MAX_HIDDEN_FILES = 2000;

export interface Policy {
  /** The project folder; writable except .jharness/. */
  readonly workspace: string;
  /** A private temp folder; writable, passed as TMPDIR. */
  readonly tmp: string;
  /** Folders and files children can't read. */
  readonly hidden: readonly string[];
  /** The session's deny list (spec 177, F-02), as it is now: the workspace files it matches are hidden from children too. */
  readonly deny: Current;
  /**
   * JHarness's own folder (~/.jharness), hidden from every child and never writable to one, where the Linux stand-in for
   * hidden files lives (spec 186); null for a policy that isn't a session's, whose stand-in is made once under the host's
   * temp folder and never made again there.
   */
  readonly state: string | null;
  /**
   * Folders and files every child may read besides the allowlist's own (spec 197, processes.readable); on Linux only, where a
   * child's root holds nothing else.
   */
  readonly readable: readonly string[];
  /** What deny-listed links were found to lead to (spec 254), hidden from children too; the session's file policy has the same list. */
  readonly linked: LinkedFiles;
}
export const policy = (workspace: string, tmp: string, hidden: readonly string[], more: Partial<Policy> = {}): Policy =>
  ({ workspace, tmp, hidden, deny: more.deny ?? new DenyList([]), state: more.state ?? null, readable: more.readable ?? [], linked: more.linked ?? new LinkedFiles() });

/**
 * Spec 186: whether a path the environment names can be hidden. Not when it, with its links resolved, is or holds the home or
 * the workspace (those resolved too): hiding them would refuse every run. Not when it, or what it links to, lies in what
 * bubblewrap replaces (/dev/fd/N from KUBECONFIG=<(...)): the sandbox can't make the bind target there, and the child sees its
 * own /dev and /proc anyway. A pipe or socket elsewhere stays hidden: skipping it would leave it readable.
 */
export function hideable(e: string, home: string, workspace: string): boolean {
  if (e === "/" || underReplaced(e)) return false;
  if (unnamed(e) || unnamed(home) || unnamed(workspace)) return true; // and detect() then runs nothing
  const real = realOrAbsolute(e);
  if (real === "/" || underReplaced(real)) return false;
  return ![P.absolute(home), realOrAbsolute(home), P.absolute(workspace), realOrAbsolute(workspace)]
    .some(keep => P.startsWith(keep, e) || P.startsWith(keep, real));
}

/** A session's: the home's hidden list, where `env` moves those files (this host's, as read at start), and its files.deny globs, of which only the project's file has `projectDeny`; `onSpent` as in FilePolicy. */
export function sessionPolicy(
  workspace: string, tmp: string, home: string, deny: readonly string[] = [], env?: Readonly<Record<string, string | undefined>>,
  projectDeny: readonly string[] = [], onSpent?: () => void,
): Policy {
  const hidden = HiddenHome.PATHS.map(h => P.resolve(home, h));
  // Spec 212 (D-248): the real user's JHarness folder too, when the session has another home (the test option --home).
  for (const e of [P.resolve(userHome(), ".jharness"), ...(env ? HiddenHome.envHidden(env) : HiddenHome.HOST_ENV)])
    if (!hidden.includes(e) && hideable(e, home, workspace)) hidden.push(e);
  return { workspace, tmp, hidden, deny: new DenyList(deny, { bounded: projectDeny, onSpent }), state: P.resolve(home, ".jharness"), readable: [],
    linked: new LinkedFiles() };
}

/** Spec 177 (D-213): hidden paths one run may read anyway, read-only. */
export interface Reads {
  /**
   * Home paths from the user's own tool definition ("reads"): one that is a hidden path or lies inside one, as written and
   * through no link below the home, is read back; every one is in a Linux child's root (spec 197).
   */
  readonly home: readonly string[];
  /** Deny globs of workspace files that stay readable, from the same place. */
  readonly workspace: readonly string[];
  /**
   * Every deny-listed workspace file stays readable: git alone, which runs no repository program (D-052) and would otherwise
   * see tracked files as changed.
   */
  readonly deniedFiles: boolean;
}
export const NO_READS: Reads = { home: [], workspace: [], deniedFiles: false };
export const DENIED_FILES: Reads = { ...NO_READS, deniedFiles: true };

/**
 * D-227: the values of a run that a trusted project's tool file or the model chose, not the host or the user. They bring no
 * folder into a Linux child's root; one inside the workspace, a grant or a folder already there is seen anyway.
 */
export interface Confined {
  /** argv entries, as passed. */
  readonly args: readonly string[];
  /** Names of environment variables. */
  readonly env: readonly string[];
}
export const NOT_CONFINED: Confined = { args: [], env: [] };

/** What one run may do beyond the policy. Make one with `grants`, or from another with a spread. */
export interface Grants {
  /** Extra folders the child may write; they must exist. */
  readonly writable: readonly string[];
  /** Whether the child may connect to the proxy port. */
  readonly network: boolean;
  /**
   * Whether the child may also listen on and connect to any loopback port; on macOS only Gradle gets this, for its daemon
   * (D-050, an Article V exception). Linux ignores it: loopback there is private to the sandbox anyway.
   */
  readonly loopback: boolean;
  /**
   * A port the child serves on that the user's computer may connect to (spec 093, D-126), or 0. On macOS the child may listen
   * on it; on Linux the bridge connects `serveSocket` to it inside the sandbox.
   */
  readonly serves: number;
  /** Where the bridge listens for those connections (Linux); its folder is bound into this run only. */
  readonly serveSocket: string | null;
  /**
   * Whether the child may write the user's own temp folder on macOS (/var/folders/…/T), which native-image and the C compiler
   * it runs use whatever TMPDIR says (spec 101, D-134). Linux ignores it: there every child has a private /tmp.
   */
  readonly userTemp: boolean;
  /**
   * The child gets no workspace (spec 153, D-189): it can't write it, and can't read it either unless something it runs or
   * opens lies inside it. For the model helper, which reads its requests on stdin and needs only its weights and its
   * temp folder.
   */
  readonly noWorkspace: boolean;
  /**
   * Spec 271: a folder of this run alone in `clonesIn` the policy's state folder, which no other child sees on Linux or writes anywhere; it is writable, and
   * all around it stays hidden.
   */
  readonly own: string | null;
  readonly reads: Reads;
  readonly confined: Confined;
  /** What the run was checked with and any process in the workspace could swap: compared right before the start, and on Linux in the sandbox by the bridge. */
  readonly checked: Checked | null;
}
/** Where such folders are, by its real path. */
export const clonesIn = (state: string): string => P.resolve(realOrAbsolute(state), "clones");
/** The run's own folder, once it is known to be one: a real folder right in `clonesIn`. Anything else would open more of ~/.jharness than it. */
export function ownFolder(p: Policy, g: Grants): string | null {
  if (g.own === null) return null;
  if (p.state === null || P.parent(g.own) !== clonesIn(p.state) || realOrAbsolute(g.own) !== g.own || !F.isRealDirectory(g.own))
    throw new RangeError(g.own + " is no folder of one run's own");
  return g.own;
}
/** Whether the bridge starts the program (Linux). */
export const bridged = (g: Grants): boolean => g.network || g.serves !== 0 || g.checked !== null;
/** Grants of these alone. */
export function grants(some: Partial<Grants> = {}): Grants {
  const g: Grants = {
    writable: [], network: false, loopback: false, serves: 0, serveSocket: null, userTemp: false, noWorkspace: false, own: null,
    reads: NO_READS, confined: NOT_CONFINED, checked: null, ...some,
  };
  if (g.loopback && !g.network) throw new RangeError("loopback needs network");
  if (g.serves !== 0 && !(g.serves >= 1024 && g.serves <= 65535)) throw new RangeError("serves must be a port from 1024 to 65535");
  return g;
}
export const NO_GRANTS: Grants = grants();

/**
 * How a sandboxed child reaches the egress proxy: 127.0.0.1:port inside the sandbox. On Linux the bridge forwards that port to
 * `socket`, which the proxy serves.
 */
export class ProxyRoute {
  constructor(readonly port: number, readonly socket: string, readonly user: string, readonly password: string, readonly caller = "main") {}

  /** The folder of every caller's own files, next to the socket; hidden from runs except their caller's folder. */
  get callersDir(): string { return P.resolve(P.parent(this.socket)!, "callers"); }
  /** The folder of this caller's own files; only its own runs see it. */
  get callerDir(): string { return P.resolve(this.callersDir, this.caller.replace(/[^a-z0-9-]/g, "_")); }
  /** Maven's proxy settings for this caller, holding only its own credentials. */
  get settingsFile(): string { return P.resolve(this.callerDir, "maven-settings.xml"); }
  /** Spec 185 (D-221): this caller's user:password, for the Linux bridge to add to a request that comes without credentials. */
  get authFile(): string { return P.resolve(this.callerDir, "proxy-auth"); }

  /** Without the password, whoever prints it. */
  toString(): string { return `ProxyRoute[port=${this.port}, socket=${this.socket}, caller=${this.caller}]`; }
  toJSON(): string { return this.toString(); }
  [inspect.custom](): string { return this.toString(); }
}
