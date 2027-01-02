import { EventBus, type Event } from "../../src/events/bus.ts";
import { forges } from "../../src/net/forges.ts";
import type { ChildSandbox } from "../../src/process/childsandbox.ts";
import { GitOperations, type GitOptions } from "../../src/process/gitoperations.ts";
import { GitRuns } from "../../src/process/gitruns.ts";
import { ProxyRoute, sessionPolicy } from "../../src/process/policy.ts";
import { FULL_OUTPUT_CHARS, ProcessRunner, type ProcessResult, type RunOptions, type Separate } from "../../src/process/runner.ts";
import { Workspace } from "../../src/security/workspace.ts";
import type { Executable } from "../../src/process/executables.ts";
import { GIT, HOST_ENV } from "./git.ts";
import { temp } from "./help.ts";
import { main } from "./sandbox.ts";

/** What a git says in place of the real one. */
export interface Said {
  readonly exitCode?: number;
  readonly output?: string | Buffer;
  readonly timedOut?: boolean;
  /** Whether there was more than the runner keeps. */
  readonly cut?: boolean;
  /** The output as it comes, piece by piece. */
  readonly pieces?: readonly Buffer[];
}
export interface Ran { readonly args: readonly string[]; readonly cwd: string; readonly env: Readonly<Record<string, string>>; readonly timeoutMs: number; /** Whether it does the call's own work. */ readonly work: boolean; readonly askFirst: boolean; /** Says that it has started, for one that then throws. */ readonly starts: () => void }
/** Looks at a git that is about to start: gives what it says, or nothing for the real one's answer. What it throws is how the run ends. */
export type Instead = (r: Ran) => Said | undefined | void;

interface Answer { readonly code: number; readonly out: Buffer; readonly err: Buffer; readonly timedOut: boolean; readonly cut: boolean; readonly pieces?: readonly Buffer[] | undefined }

const ROUTE = new ProxyRoute(3128, "/nonexistent/proxy.sock", "jharness", "secret-of-the-proxy"), FAR = "https://git.test/";
/** The port that the proxy is said to have. */
export const PORT = ROUTE.port;
/**
 * A runner that starts git by itself, in no sandbox and with no proxy: each run takes a few milliseconds, so a test can have many. It is for what JHarness makes of
 * git's answers, in a repository that the test made; what keeps git in has its tests elsewhere. https://git.test/NAME is the folder NAME in `far`.
 */
class BareRunner extends ProcessRunner {
  readonly ran: Ran[] = [];
  constructor(workspace: string, readonly instead: Instead, readonly far: string, readonly user: string | null, readonly userHome: string, home: string, session: string) {
    const bus = new EventBus("s-bare"), events: Event[] = [];
    bus.subscribe(e => { events.push(e); });
    super(bus, () => main, 30_000, { policy: sessionPolicy(workspace, session + "/tmp", home), mustRun: () => {}, route: () => ROUTE } as unknown as ChildSandbox);
    this.events = events;
  }
  readonly events: Event[];
  #git(args: readonly string[], cwd: string, timeoutMs: number, o: RunOptions): Answer {
    const r: Ran = { args, cwd, env: o.env ?? {}, timeoutMs, work: o.lookup === undefined, askFirst: o.askFirst === true, starts: () => o.onStart?.() };
    o.beforeStart?.();
    this.ran.push(r);
    const said = this.instead(r);
    o.onStart?.();
    if (said) {
      const all = Buffer.from(said.output ?? ""), none = Buffer.alloc(0), failed = (said.exitCode ?? 0) !== 0;
      return { code: said.timedOut ? -1 : said.exitCode ?? 0, out: failed ? none : all, err: failed ? all : none, timedOut: said.timedOut ?? false, cut: said.cut ?? false, pieces: said.pieces };
    }
    const near = (s: string): string => s.replaceAll(FAR, `file://${this.far}/`), net = o.grants?.network === true;
    const env = Object.fromEntries(Object.entries({ ...HOST_ENV, HOME: this.userHome, GIT_CONFIG_GLOBAL: this.user, ...o.env }).filter((e): e is [string, string] => e[1] !== null).map(([k, v]) => [k, net ? near(v) : v]));
    const p = Bun.spawnSync([GIT.path, ...net ? args.map(near) : args], { cwd, env: { ...env, ...net && { GIT_ALLOW_PROTOCOL: "file" } }, stdin: "ignore", stderr: "pipe" });
    const back = (b: Buffer): Buffer => net ? Buffer.from(b.toString().replaceAll(`file://${this.far}/`, FAR)) : b;
    return { code: p.exitCode ?? -1, out: back(p.stdout), err: back(p.stderr), timedOut: false, cut: false };
  }
  override async run(_: Executable, args: readonly string[], cwd: string, timeoutMs: number, o: RunOptions = {}): Promise<ProcessResult> {
    const { code, out, err, timedOut, cut } = this.#git(args, cwd, timeoutMs, o), all = Buffer.concat([err, out]).toString();
    return { exitCode: code, output: all.slice(-this.outputChars), truncated: cut || all.length > this.outputChars, full: all, fullTruncated: cut, timedOut, durationMs: 1, unlisted: [] };
  }
  override async runSeparate(_: Executable, args: readonly string[], cwd: string, timeoutMs: number, o: RunOptions = {}, each?: (b: Buffer) => void): Promise<Separate> {
    const { code, out, err, timedOut, cut, pieces = [out] } = this.#git(args, cwd, timeoutMs, o);
    for (const p of each ? pieces : []) { each!(p); if (pieces.length > 1) await Bun.sleep(0); }
    return { exitCode: code, stdout: out.subarray(0, FULL_OUTPUT_CHARS), stdoutCut: cut, stderr: err.toString(), timedOut, durationMs: 1 };
  }
}
export interface Bare { readonly git: GitOperations; /** One call's runs, for what no call of its own shows. */ readonly runs: () => GitRuns; readonly ran: Ran[]; readonly events: Event[]; /** The home of its session, where ~/.jharness is. */ readonly home: string }
interface Setup extends Partial<GitOptions> { readonly instead?: Instead; readonly far?: string; /** The file with the user's own settings. */ readonly user?: string;
  /** The home that git sees, whose own settings files it reads then. */
  readonly userHome?: string;
  /** Its home and its session's temp folder, for a test of where things are. */
  readonly home?: string; readonly session?: string }
/** Git operations in `ws` by such a runner. */
export function bareGit(ws: string, { instead = () => {}, far = "/nonexistent", user, userHome, home = temp(), session = temp(), ...o }: Setup = {}): Bare {
  const r = new BareRunner(ws, instead, far, user ?? (userHome === undefined ? "/dev/null" : null), userHome ?? "/nonexistent", home, session);
  const w = new Workspace(ws);
  return { git: new GitOperations(r, GIT, w, { timeoutMs: 60_000, forges: forges(),
    settingsFiles: userHome === undefined ? [user ?? "/dev/null"] : [userHome + "/.config/git/config", userHome + "/.gitconfig"], ...o }), runs: () => new GitRuns(r, GIT, w, "status", 60_000), ran: r.ran, events: r.events, home };
}
