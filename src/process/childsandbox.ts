// The OS sandbox every child process runs in (D-048, spec 012): Seatbelt on macOS, bubblewrap on Linux. Children may write only
// to the workspace (not its .jharness/) and a private temp folder, can't read credential folders, and have no network. When the
// sandbox is missing or doesn't work, it is unavailable and ProcessRunner runs nothing. Build tools (spec 013) get grants: their
// cache folders, and a network path to the egress proxy's port only (D-049).
import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { hideArguments } from "../config/processblock.ts";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { inFirstNamespace } from "../events/pidnamespace.ts";
import * as RealPath from "../events/realpath.ts";
import { atOnce, inSlices } from "../events/slices.ts";
import { Caller } from "../security/permissions.ts";
import { AUTH, CHECKED, SERVE } from "./bridge.ts";
import { BWRAP, bubblewrapArgs, namedUnder, writableAsGiven } from "./bubblewrap.ts";
import { confined, heldBack, procIsOurs } from "./confined.ts";
import { hidesWorkspace, hiding, type Hidden } from "./hiding.ts";
import { isExecutable, realOrAbsolute, underAny, userHome } from "./hostpaths.ts";
import { HostSockets, RUN, runtimeFolders } from "./hostsockets.ts";
import { OperationException } from "./operationexception.ts";
import { bridged, DENIED_FILES, grants, NO_GRANTS, ProxyRoute, type Grants, type Policy } from "./policy.ts";
import { ReadsDescriptors } from "./readsdescriptors.ts";
import { Receipt } from "./receipt.ts";
import { OWN, RootAllowlist } from "./rootallowlist.ts";
import { probe } from "./runner.ts";
import { quote, seatbeltProfile, userTemp } from "./seatbelt.ts";
import { above, CHURN, lostCover, STARTS, type Proc } from "./sharedproc.ts";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec", TRUE = "/usr/bin/true", TOUCH = "/usr/bin/touch";
const PROBE_MS = 15_000;

/** As process.started names it. */
export type Mechanism = "seatbelt" | "bubblewrap" | "none";
type Env = Readonly<Record<string, string>>;

/** A child's argv, the descriptors bubblewrap binds, and what the argv hides from the child. Close it once the child has started. */
export interface Launch extends Disposable {
  readonly argv: readonly string[];
  readonly descriptors: readonly number[];
  readonly hidden: Hidden;
  /** The numbers of the entries in the container's /proc that it covers; none with a /proc of its own. */
  readonly covers: readonly string[];
  /** With such covers, what tells whether bubblewrap got past them. Whoever starts the launch closes it, once it was asked. */
  readonly receipt: Receipt | null;
}

const clip = (s: string): string => {
  const t = s.trim();
  return t.length > 300 ? t.slice(0, 300) + "…" : t;
};
const message = (e: unknown): string => (e as Error).message;

/** What this host's bubblewrap has no option for, each with what to do about it, or null when it has it. */
interface Lacks {
  /** Spec 201: binding by descriptor. Without it processes.readable folders are bound by path (F-13's risk, said in a start-up notice) and a run with a tool's
   * reads or a read-back workspace file is refused. */
  readonly binds: string | null;
  /** The engine's empty environment; without it no agent code runs. */
  readonly engine: string | null;
}
/** Whether `bwrap --help` lists the option. */
export const offers = (help: string, option: string): boolean => help.split("\n").some(l => l.trimStart().startsWith(option + " "));
/** Asked by its help, as a version tells too little: distributions gave --ro-bind-fd, which upstream has since 0.10, to 0.6, 0.8 and 0.9 as a security update. */
async function ask(bwrap: string): Promise<Lacks> {
  const { exitCode, output } = await probe([bwrap, "--help"], "/", PROBE_MS, 64 * 1024);
  if (exitCode !== 0) return { binds: "bubblewrap --help failed: " + clip(output), engine: null };
  const binds = offers(output, "--ro-bind-fd"), clears = offers(output, "--clearenv");
  if (binds && clears) return { binds: null, engine: null };
  const version = /^bubblewrap \d+\.\d+/.exec((await probe([bwrap, "--version"], "/", PROBE_MS)).output)?.[0] ?? "this bubblewrap";
  return {
    binds: binds ? null : version + " has no --ro-bind-fd; a run that reads back paths (reads, processes.readable) needs bubblewrap 0.10 or later, or an older one with"
      + " its distribution's security update",
    engine: clears ? null : version + " has no --clearenv, which agent code's sandbox needs; install bubblewrap 0.5 or later",
  };
}
let asked = BWRAP, answer: Promise<Lacks> | undefined;
/** The host's, asked once for the whole program, at the first sandbox's detection. */
const lacks = (): Promise<Lacks> => answer ??= ask(asked);
/** For tests: another program that is asked what bubblewrap offers; none asks the host's again. Runs still start through the host's. */
export function bubblewrapForTests(program = BWRAP): void { asked = program; answer = undefined; }

/** Whether bubblewrap started but for a new /proc: its own message, not a time that ran out or a machine without room for another process. */
export const refusesProc = ({ exitCode, output }: { exitCode: number; output: string }): boolean => exitCode > 0 && output.startsWith("bwrap: Can't mount proc on ");
let newProc: { allowed: boolean; container: boolean; ours: boolean } | null = null;
/** For tests: as if a new /proc were refused, in a container or on the machine itself, where /proc is JHarness's own or not; null asks the system again. */
export function newProcForTests(allowed: boolean | null, container = true, ours = true): void { newProc = allowed === null ? null : { allowed, container, ours }; }
/** Spec 247: only a container's /proc is shared. The machine's own has the command lines of every user. */
const notHere = (output: string): string => `bubblewrap can't mount a /proc of its own (${clip(output)}), and JHarness doesn't show builds the machine's, which has every user's`
  + " command lines. What started JHarness covers parts of /proc: a systemd service with ProtectKernelTunables=yes, ProtectKernelLogs=yes or InaccessiblePaths=, or a container"
  + " with the machine's processes (--pid=host, hostPID: true). Start it without that";
/**
 * With one of another process namespace nothing runs: it has other numbers for the processes that JHarness starts, the engine's too, so that they are neither
 * found, to watch and to end them, nor covered.
 */
const NOT_OURS = "the /proc here is another process namespace's, such as the machine's, and JHarness can't find the processes in it that it starts. That comes from docker run"
  + " -v /proc:/proc, a pod that mounts the node's /proc over its own, or unshare --pid without --mount-proc. Start it without that";
const ours = (): boolean => newProc?.ours ?? procIsOurs();

interface Parts {
  readonly route: ProxyRoute | null;
  readonly bridge: readonly string[];
  /** The proxy password for a caller other than main, so its processes' questions name it. */
  readonly callers: ((caller: string) => string) | null;
  /** The user's own temp folder on macOS (spec 101, D-134). */
  readonly userTemp: string | null;
  /** The same whether or not a run may write it: other sessions have their folders there. */
  readonly hostTemp: string | null;
  /** Spec 247: whether bubblewrap mounts a new /proc, or children share the container's. "none" only while that is found out. */
  readonly proc: "new" | "shared" | "none";
}

const NOT_INSTALLED = "bubblewrap is not installed; install it (for example: sudo apt install bubblewrap)";
const NAMESPACES = "; bubblewrap needs unprivileged user namespaces. On Ubuntu 24.04 allow them for bwrap only with an AppArmor profile"
  + " (https://github.com/canmogol/jharness.dev/blob/master/docs/user-guide.md#install has it), or for every program with: sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0";
/** Why bubblewrap didn't start: in a container what holds it back, elsewhere what it said and the advice for a computer. */
function notStarted(exitCode: number, output: string): string {
  // It stumbles over the numbers there in one place or another.
  if (/\bproc\b/.test(output) && !ours()) return NOT_OURS;
  const c = confined();
  return (c !== null && exitCode > 0 ? heldBack(c, clip(output)) : null) ?? `bubblewrap did not start a process (exit ${exitCode}): ${clip(output)}` + NAMESPACES;
}
/**
 * Why no agent code can run on this Linux, or null when bubblewrap starts and has what the engine needs, as it starts through it too. Asked when the sandbox for
 * processes isn't there, which may have reasons of its own. One that takes too long says nothing: the machine is busy, and the engine may still start.
 */
export async function noEngine(bwrap = BWRAP, ms = PROBE_MS): Promise<string | null> {
  if (!isExecutable(bwrap)) return NOT_INSTALLED;
  const { exitCode, output } = await probe([bwrap, "--unshare-all", "--die-with-parent", "--ro-bind", "/", "/", TRUE], "/", ms);
  if (exitCode > 0) return notStarted(exitCode, output);
  if (!ours()) return NOT_OURS;
  return exitCode === 0 ? (await ask(bwrap)).engine : null;
}

export class ChildSandbox {
  readonly #parts: Parts;
  /** @param reason why the sandbox is unavailable and how to fix it; null when available */
  private constructor(readonly policy: Policy, readonly mechanism: Mechanism, readonly reason: string | null, parts: Partial<Parts> = {}) {
    this.#parts = { route: null, bridge: [], callers: null, userTemp: null, hostTemp: null, proc: "new", ...parts };
  }
  get available(): boolean { return this.reason === null; }
  /** Which /proc children get on Linux: one of their own, or the container's with JHarness and what is above it covered (spec 247). */
  get proc(): "new" | "shared" { return this.#parts.proc === "shared" ? "shared" : "new"; }
  /** The same sandbox with some parts changed. */
  #with(parts: Partial<Parts>): ChildSandbox { return new ChildSandbox(this.policy, this.mechanism, this.reason, { ...this.#parts, ...parts }); }

  /**
   * Picks the mechanism for this OS and probes it once: /usr/bin/true must run inside it, and /usr/bin/touch on a path outside
   * the workspace must fail, so a sandbox that allows everything is caught too.
   *
   * @param run for tests: another way to run what a check runs
   */
  static async detect(given: Policy, os: string = process.platform, run = probe): Promise<ChildSandbox> {
    const m: Mechanism = os === "darwin" ? "seatbelt" : os === "linux" ? "bubblewrap" : "none";
    let p: Policy;
    try { p = real(given); }
    catch (e) {
      if (e instanceof OperationException) return new ChildSandbox(given, m, e.message);
      throw e;
    }
    const unavailable = (why: string): ChildSandbox => new ChildSandbox(p, m, why);
    const project = P.resolve(p.workspace, ".jharness");
    if (m === "none") return unavailable(`no OS sandbox for ${os}; JHarness runs no processes here`);
    if (m === "seatbelt") {
      if (!isExecutable(SANDBOX_EXEC)) return unavailable(SANDBOX_EXEC + " is missing");
      const unseen = await notMatched(p);
      if (unseen !== null) return unavailable(`${m} doesn't keep a process out of ${unseen} by that path; use another path to it`);
    } else if (!isExecutable(BWRAP)) return unavailable(NOT_INSTALLED);
    try { if (m === "bubblewrap" || await namesDiffer(p.workspace)) mkdirSync(project, { recursive: true }); }
    catch (e) { return unavailable(`cannot create ${project}: ${message(e)}`); }
    const hostTemp = m === "seatbelt" ? await hostUserTemp() : null;
    let s = new ChildSandbox(p, m, null, { hostTemp, userTemp: hostTemp && userTemp(hostTemp, userHome(), p.workspace) });
    // The probes read nothing, so they skip the walk for deny-listed files (spec 177): too many of them refuse a run, not the
    // sandbox.
    const probing = grants({ reads: DENIED_FILES });
    // What comes before the command is the same for each check, and takes longer to put together than to run.
    const before = new Map<ChildSandbox, readonly string[]>();
    const attempt = async (argv: string[], box = s): Promise<Awaited<ReturnType<typeof probe>> & { readonly lost: boolean; readonly never: boolean }> => {
      if (box.proc !== "shared") {
        let wrapper = before.get(box);
        if (wrapper === undefined) {
          using l = atOnce(box.#launch([TRUE], p.workspace, probing, {}, null, false));
          before.set(box, wrapper = l.argv.slice(0, -1));
        }
        return { ...await run([...wrapper, ...argv], p.workspace, PROBE_MS), lost: false, never: false };
      }
      // The container's /proc is covered as it is at each start.
      for (let i = 1; ; i++) {
        using l = atOnce(box.#launch(argv, p.workspace, probing, {}, new ReadsDescriptors(), false));
        using receipt = l.receipt;
        const r = await run(l.argv, p.workspace, PROBE_MS, undefined, l.descriptors, () => receipt?.given()), lost = receipt?.state === "lost";
        if (!lost || !lostCover(l.covers, r.output)) return { ...r, lost: false, never: lost };
        if (i >= STARTS) return { ...r, lost, never: true };
      }
    };
    // Spec 101: under bubblewrap the session's folder is inside the child's private /tmp, where a write succeeds and vanishes; the
    // workspace's read-only .jharness folder is the write it must refuse there.
    // On macOS the session's own folder has a rule of its own, which would say nothing of the rest: beside it then, but for one in the workspace.
    const session = P.parent(p.tmp)!, temp = P.parent(session) ?? session;
    const outside = P.resolve(m === "bubblewrap" ? project : P.startsWith(temp, p.workspace) ? session : temp, "jharness-probe-" + crypto.randomUUID());
    /** Counts only once a process has run in the same sandbox; until then its failure is of no interest. */
    const write = (): ReturnType<typeof attempt> => {
      const w = attempt([TOUCH, outside]);
      w.catch(() => {});
      return w;
    };
    // Each only waits for its process, so they run side by side, as does the question what this bubblewrap offers.
    const started = attempt([TRUE]);
    let writing = write();
    if (m === "bubblewrap") void lacks();
    try {
      let ran = await started;
      // Spec 247: a container refuses a new /proc and nothing else. Children then share its own, never without the covers.
      if (m === "bubblewrap" && (newProc?.allowed === false || refusesProc(ran)) && (await attempt([TRUE], s.#with({ proc: "none" }))).exitCode === 0) {
        if (!(newProc?.container ?? !inFirstNamespace())) return unavailable(notHere(ran.output));
        if (!ours()) return unavailable(NOT_OURS);
        try { hideArguments(); }
        catch (e) { return unavailable(message(e)); }
        s = s.#with({ proc: "shared" });
        await writing;
        const again = attempt([TRUE]);
        writing = write();
        ran = await again;
      }
      if (ran.lost) return unavailable(CHURN);
      if (ran.exitCode !== 0) return unavailable(m === "bubblewrap" ? notStarted(ran.exitCode, ran.output)
        : `${m} did not start a process (exit ${ran.exitCode}): ${clip(ran.output)}`);
      if (m === "bubblewrap" && !ours()) return unavailable(NOT_OURS);
      const wrote = await writing;
      // It never tried.
      if (wrote.lost) return unavailable(CHURN);
      if (wrote.never) return unavailable(notStarted(wrote.exitCode, wrote.output));
      // Checked once, at start, so the session can say what it means.
      if (m === "bubblewrap") await lacks();
      if (wrote.exitCode === 0 || F.exists(outside)) return unavailable(m + " did not stop a write outside the workspace");
    } catch (e) {
      // Spec 194: the host's sockets can't be listed, or too many are in reach.
      if (e instanceof OperationException) return unavailable(e.message);
      throw e;
    } finally {
      // Whatever was found first, nothing of the checks is left.
      await writing.catch(() => {});
      if (m === "bubblewrap") await lacks();
      try { rmSync(outside, { force: true }); } catch { /* where it was written, that is reported above */ }
    }
    return s;
  }

  /**
   * The same sandbox, with a network path to the proxy for runs whose grants ask for it.
   *
   * @param bridge how to start the proxy bridge inside the sandbox (Linux); see selfBridgeCommand
   */
  withProxy(route: ProxyRoute, bridge: readonly string[]): ChildSandbox {
    return this.#with({ route, bridge });
  }
  /**
   * The same sandbox, giving a process started for a caller other than main that caller's own proxy password: the proxy then
   * knows whose connection it is, and the process never sees main's.
   */
  withCallers(passwords: (caller: string) => string): ChildSandbox {
    return this.#with({ callers: passwords });
  }
  /** Refuses to run `name` where the sandbox is unavailable, saying why. Before anything else is asked of it: without a sandbox there is no route either. */
  mustRun(name: string): void { if (!this.available) throw new OperationException(`cannot run ${name}: no OS sandbox (${this.reason})`); }
  /** The proxy route for the caller that asks, or null when runs can't have network. */
  route(): ProxyRoute | null {
    const { route, callers } = this.#parts, c = Caller.current();
    return route === null || callers === null || c === "main" ? route : new ProxyRoute(route.port, route.socket, route.user, callers(c), c);
  }

  /**
   * How many processes stand between the one that is started and the program itself. sandbox-exec becomes the program; bubblewrap stays, with a first process
   * of its own inside, and so does the bridge.
   */
  wrappers(g: Grants): number { return this.mechanism !== "bubblewrap" ? 0 : bridged(g) ? 3 : 2; }

  /** Extra environment for every child: TMPDIR is the private temp folder. */
  env(): Env { return { TMPDIR: this.policy.tmp }; }

  /** The argv that runs `argv` inside the sandbox, with `cwd` as its working folder; every bind by path. */
  wrap(argv: readonly string[], cwd: string, g: Grants = NO_GRANTS, env: Env = {}): readonly string[] {
    return atOnce(this.#launch(argv, cwd, g, env, null, false)).argv;
  }
  /**
   * Spec 201: what ProcessRunner starts. The argv as `wrap` gives it, but on Linux the paths the run reads back (reads,
   * processes.readable, deny-listed workspace files) are opened here without following links and bound by descriptor, so a link
   * swapped in after the checks can't choose what is bound (F-13).
   *
   * @param beforeOpen runs before each of those opens (a test hook)
   */
  async prepare(argv: readonly string[], cwd: string, g: Grants, env: Env, beforeOpen: () => void = () => {}): Promise<Launch> {
    if (this.mechanism !== "bubblewrap") return inSlices(this.#launch(argv, cwd, g, env, null, false));
    const { binds: why } = await lacks(), fds = new ReadsDescriptors(beforeOpen);
    try {
      const launch = await inSlices(this.#launch(argv, cwd, g, env, fds, why === null));
      if (fds.any && why !== null) {
        launch.receipt?.[Symbol.dispose]();
        throw new OperationException("cannot run a program that reads back paths here: " + why);
      }
      return launch;
    } catch (e) {
      fds.close();
      throw e;
    }
  }

  *#launch(argv: readonly string[], cwd: string, g: Grants, env: Env, fds: ReadsDescriptors | null, byDescriptor: boolean): Generator<void, Launch> {
    // The caller's route, taken once: the binds, the profile and the bridge all follow the caller, as the run's environment and
    // Maven settings do.
    const route = this.route(), p = this.policy, { bridge } = this.#parts;
    if (g.network && route === null) throw new OperationException("this run needs the network, but the session has no egress proxy");
    const writable = g.writable.map(realOrAbsolute), hideWorkspace = hidesWorkspace(p, { ...g, writable }, argv, cwd);
    let covers: readonly string[] = [], receipt: Receipt | null = null;
    const done = (wrapper: readonly string[], hidden: Hidden): Launch =>
      ({ argv: [...wrapper, "--", ...argv], descriptors: fds?.descriptors ?? [], hidden, covers, receipt, [Symbol.dispose]: () => { fds?.close(); receipt?.given(); } });
    if (this.mechanism === "none") throw new OperationException(this.reason!);
    if (this.mechanism === "seatbelt") {
      const real = { ...g, writable }, hidden = yield* hiding(p, real, hideWorkspace);
      return done([SANDBOX_EXEC, "-p", seatbeltProfile(p, real, route, { userTemp: g.userTemp ? this.#parts.userTemp : null, hostTemp: this.#parts.hostTemp, hideWorkspace, hidden })], hidden);
    }
    const throughBridge = bridged(g);
    if (throughBridge && bridge.length === 0) throw new OperationException("this run needs the network, or a check of its folder, but there is no proxy bridge");
    // Before the binds: the caller's folder is bound into the run only when it exists.
    if (g.network) writeAuthFile(route!);
    const given = { ...g, writable: writableAsGiven(g.writable) }, hidden = yield* hiding(p, given, hideWorkspace);
    // Spec 194: the host's sockets, read for each run, so a service started during the session is covered too.
    const sockets = HostSockets.ofThisHost();
    // Spec 197: the child's root, from what this run starts (the bridge included), its environment and grants.
    const root = this.#root(given, argv, env, sockets.folders);
    // Spec 247: as late as can be, since a process that ends after this stops the start.
    let proc: Proc = this.#parts.proc === "shared" ? above() : this.#parts.proc, wrapper: string[];
    try {
      if (typeof proc !== "string") {
        covers = [...proc.processes, ...proc.threads];
        if (fds !== null) proc = { ...proc, done: (receipt = new Receipt()).args(fds.first(receipt.theirs)) };
      }
      wrapper = bubblewrapArgs(p, cwd, given, route, { proc, named: namedUnder(argv, sockets.folders, g.confined.args), hideWorkspace, sockets, root, fds, byDescriptor, hidden });
    } catch (e) {
      receipt?.[Symbol.dispose]();
      throw e;
    }
    if (throughBridge) {
      wrapper.push("--", ...bridge, ...g.network ? [route!.socket, String(route!.port), AUTH, route!.authFile] : ["-", "0"]);
      if (g.serves !== 0) wrapper.push(SERVE, g.serveSocket!, String(g.serves));
      if (g.checked) wrapper.push(CHECKED, g.checked.folderKey, g.checked.programKey ?? "-");
    }
    return done(wrapper, hidden);
  }

  /**
   * Spec 197 (D-227): the folders a bubblewrap child's root holds for this run: the system's, the toolchain's from its argv and
   * environment, the home's defaults, processes.readable and the tool's own reads (one inside a hidden folder is hidden again
   * with the folder and bound back after it).
   */
  #root(g: Grants, argv: readonly string[], env: Env, runtime: readonly string[]): RootAllowlist {
    const p = this.policy;
    return RootAllowlist.of({
      home: userHome(), sessionTmp: p.tmp, runtime, readable: p.readable, toolReads: g.reads.home.map(P.absolute),
      commands: bridged(g) ? [this.#parts.bridge, argv] : [argv], env, workspace: p.workspace, confined: g.confined,
    });
  }

  /** Why no agent code can run although processes can, or null; for a sandbox that is available. */
  async engineLacks(): Promise<string | null> { return this.mechanism === "bubblewrap" ? (await lacks()).engine : null; }

  /** Spec 201: the start-up notice when this bubblewrap sandbox can't bind by descriptor, naming why and F-13's risk; else null. */
  async descriptorBindNotice(): Promise<string | null> {
    if (this.mechanism !== "bubblewrap" || !this.available) return null;
    const { binds: why } = await lacks();
    return why === null ? null
      : `The OS sandbox can't bind paths by descriptor here: ${why}. Folders in processes.readable are bound by path, so a process that swaps one`
        + " for a link just as a run starts could show that run a hidden file (threat model F-13); a tool's reads entries and deny-listed files"
        + " read back are refused. Update bubblewrap to close this: 0.10 has the option, and so have the security updates of Debian 12 and Ubuntu 22.04 and 24.04";
  }

  /**
   * Spec 197 (D-227): paths a failed run's output names that exist on this machine but outside everything its child's root holds,
   * such as a toolchain's folder the allowlist didn't find. Empty on macOS, where Seatbelt reads everything outside the hidden
   * paths. Hidden paths aren't named: their hint is spec 177's.
   */
  unlisted(argv: readonly string[], cwd: string, g: Grants, env: Env, output: string): string[] {
    if (this.mechanism !== "bubblewrap" || output === "") return [];
    const p = this.policy, runtime = runtimeFolders(), root = this.#root(g, argv, env, runtime);
    const seen = [p.workspace, p.tmp, realOrAbsolute(cwd), ...g.writable.map(realOrAbsolute)];
    // Never the home or a folder above it, nor JHarness's own folder: the setting refuses them.
    const homes = [...p.state === null ? [] : [P.parent(p.state)!], userHome()].flatMap(h => [P.absolute(h), realOrAbsolute(h)]);
    const off = [...OWN, RUN, ...runtime, ...p.hidden, ...homes.map(h => P.resolve(h, ".jharness"))];
    const out = new Set<string>();
    let scanned = 0;
    for (const m of output.matchAll(ABSOLUTE)) {
      if (scanned++ >= UNLISTED_SCANNED || out.size >= UNLISTED_SHOWN) break;
      // A loop: a pattern for the end of a text tries again at every character, and a child chooses the text.
      let end = m[1]!.length;
      while (end > 1 && ".-".includes(m[1]![end - 1]!)) end--;
      const x = P.normalize(m[1]!.slice(0, end));
      if (x === "/" || underAny(x, off) || !F.isThere(x)) continue;
      const r = realOrAbsolute(x);
      if (root.shows(r) || root.shows(x) || underAny(r, seen) || underAny(r, off) || homes.some(h => P.startsWith(h, x) || P.startsWith(h, r))) continue;
      out.add(x);
    }
    return [...out];
  }
}
/** Spec 197: at most this many paths a failed run's output names are checked, and this many reported. */
const UNLISTED_SCANNED = 200, UNLISTED_SHOWN = 5;
const ABSOLUTE = /(?<![\w.~$-])(\/[\w.@+~-]+(?:\/[\w.@+~-]+)*)/g;

/** The policy with real paths: a rule names a folder by where it is. */
function real(p: Policy): Policy {
  try { return { ...p, workspace: RealPath.of(p.workspace), tmp: RealPath.of(p.tmp), hidden: p.hidden.map(realOrAbsolute) }; }
  catch (e) {
    if (e instanceof OperationException) throw e;
    if (e instanceof RealPath.Reserved) throw new OperationException(e.message);
    throw new Error("sandbox folders must exist: " + message(e), { cause: e });
  }
}

/** Spec 185: the caller's credentials for the bridge, owner-only, written whole (D-221). */
function writeAuthFile(route: ProxyRoute): void {
  const f = route.authFile, made = `${f}-${crypto.randomUUID()}.tmp`;
  try {
    mkdirSync(route.callerDir, { recursive: true });
    const fd = openSync(made, "wx", 0o600);
    try { writeSync(fd, `${route.user}:${route.password}`); }
    finally { closeSync(fd); }
    renameSync(made, f);
  } catch (e) { throw new Error("cannot write " + f, { cause: e }); }
}

/** What a program on macOS needs to start, so what a rule can't keep it out of for a check. */
const TO_START = ["/bin/test", "/usr/lib", "/System/Library", "/System/Volumes/Preboot", "/private/var/db"];
/**
 * Spec 230: the first of the policy's folders that a Seatbelt rule doesn't match by the path the profile gives it; null when it
 * matches all of them. Seatbelt compares names, and one it doesn't know for a folder would keep nobody out, so it is asked before
 * anything runs.
 */
async function notMatched(p: Policy): Promise<string | null> {
  const all = new Set([...p.hidden, p.workspace, p.tmp, ...p.state === null ? [] : [realOrAbsolute(P.parent(p.state)!)]]);
  const asked = [...all].filter(x => F.exists(x) && !TO_START.some(n => P.startsWith(n, x)));
  // All at once first, as they nearly always match.
  if (asked.length === 0 || !await sees(asked)) return null;
  for (const x of asked) if (await sees([x])) return x;
  return null;
}
/** Whether a process that a rule keeps out of these paths finds one of them. */
async function sees(paths: readonly string[]): Promise<boolean> {
  const rule = `(version 1)(allow default)(deny file-read*${paths.map(x => ` (subpath ${quote(x)})`).join("")})`;
  const argv = [SANDBOX_EXEC, "-p", rule, TO_START[0]!, ...paths.flatMap((x, i) => [...i > 0 ? ["-o"] : [], "-e", x])];
  return (await probe(argv, "/", PROBE_MS)).exitCode !== 1;
}
/**
 * Spec 228: whether the workspace is on an HFS+ or exFAT volume (an external disk, a disk image), where the project's .jharness is
 * made when it isn't there. Both ignore some characters in a name that Seatbelt doesn't, so a child could make the folder under
 * such a name; one that exists is matched by where it is. APFS needs nothing: Seatbelt folds names as it does.
 */
async function namesDiffer(workspace: string): Promise<boolean> {
  const p = await probe(["/sbin/mount"], "/", PROBE_MS, 1 << 20);
  return ["hfs", "exfat"].includes(volumeType(p.output, workspace) ?? "hfs");
}
/** The type of the volume that holds `path`, from mount's listing (DEVICE on FOLDER (TYPE, ...)); null when it isn't in it. */
export function volumeType(listing: string, path: string): string | null {
  let at = "", type: string | null = null;
  for (const line of listing.split("\n")) {
    // The folder's name may hold " on " and brackets itself.
    const on = line.indexOf(" on /"), open = line.lastIndexOf(" (");
    if (on < 0 || open < on + 4 || !line.endsWith(")")) continue;
    const folder = line.slice(on + 4, open);
    if (P.startsWith(path, folder) && folder.length >= at.length) [at, type] = [folder, line.slice(open + 2, -1).split(",", 1)[0]!];
  }
  return type;
}
/** The user's own temp folder on macOS, which the system names whatever TMPDIR says. */
async function hostUserTemp(): Promise<string | null> {
  const p = await probe(["/usr/bin/getconf", "DARWIN_USER_TEMP_DIR"], "/", PROBE_MS), t = p.output.trim();
  return p.exitCode === 0 && t.startsWith("/") ? t : null;
}
