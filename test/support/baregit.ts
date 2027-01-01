import { EventBus, type Event } from "../../src/events/bus.ts";
import { forges } from "../../src/net/forges.ts";
import type { ChildSandbox } from "../../src/process/childsandbox.ts";
import { GitOperations, type GitOptions } from "../../src/process/gitoperations.ts";
import { ProxyRoute } from "../../src/process/policy.ts";
import { FULL_OUTPUT_CHARS, ProcessRunner, type ProcessResult, type RunOptions, type Separate } from "../../src/process/runner.ts";
import { Workspace } from "../../src/security/workspace.ts";
import type { Executable } from "../../src/process/executables.ts";
import { GIT, HOST_ENV } from "./git.ts";
import { main } from "./sandbox.ts";

/** What a git says in place of the real one. */
export interface Said { readonly exitCode?: number; readonly output?: string; readonly timedOut?: boolean }
export interface Ran { readonly args: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly timeoutMs: number; /** Whether it does the call's own work. */ readonly work: boolean }
/** Looks at a git that is about to start: gives what it says, or nothing for the real one's answer. What it throws is how the run ends. */
export type Instead = (r: Ran) => Said | undefined | void;

const ROUTE = new ProxyRoute(3128, "/nonexistent/proxy.sock", "jharness", "secret-of-the-proxy"), FAR = "https://git.test/";
/** The port that the proxy is said to have. */
export const PORT = ROUTE.port;
/**
 * A runner that starts git by itself, in no sandbox and with no proxy: each run takes a few milliseconds, so a test can have many. It is for what JHarness makes of
 * git's answers, in a repository that the test made; what keeps git in has its tests elsewhere. https://git.test/NAME is the folder NAME in `far`.
 */
class BareRunner extends ProcessRunner {
  readonly ran: Ran[] = [];
  constructor(workspace: string, readonly instead: Instead, readonly far: string, readonly user: string) {
    const bus = new EventBus("s-bare"), events: Event[] = [];
    bus.subscribe(e => { events.push(e); });
    super(bus, () => main, 30_000, { policy: { workspace }, mustRun: () => {}, route: () => ROUTE } as unknown as ChildSandbox);
    this.events = events;
  }
  readonly events: Event[];
  #git(args: readonly string[], cwd: string, timeoutMs: number, o: RunOptions): { code: number; out: Buffer; err: Buffer; timedOut: boolean } {
    const r: Ran = { args, env: o.env ?? {}, timeoutMs, work: o.lookup === undefined };
    o.beforeStart?.();
    this.ran.push(r);
    const said = this.instead(r);
    o.onStart?.();
    if (said) return { code: said.timedOut ? -1 : said.exitCode ?? 0, out: Buffer.from(said.exitCode ? "" : said.output ?? ""), err: Buffer.from(said.exitCode ? said.output ?? "" : ""), timedOut: said.timedOut ?? false };
    const near = (s: string): string => s.replaceAll(FAR, `file://${this.far}/`), net = o.grants?.network === true;
    const env = Object.fromEntries(Object.entries({ ...HOST_ENV, GIT_CONFIG_GLOBAL: this.user, ...o.env }).map(([k, v]) => [k, net ? near(v) : v]));
    const p = Bun.spawnSync([GIT.path, ...net ? args.map(near) : args], { cwd, env: { ...env, ...net && { GIT_ALLOW_PROTOCOL: "file" } }, stdin: "ignore", stderr: "pipe" });
    const back = (b: Buffer): Buffer => net ? Buffer.from(b.toString().replaceAll(`file://${this.far}/`, FAR)) : b;
    return { code: p.exitCode ?? -1, out: back(p.stdout), err: back(p.stderr), timedOut: false };
  }
  override async run(_: Executable, args: readonly string[], cwd: string, timeoutMs: number, o: RunOptions = {}): Promise<ProcessResult> {
    const { code, out, err, timedOut } = this.#git(args, cwd, timeoutMs, o), all = Buffer.concat([err, out]).toString();
    return { exitCode: code, output: all.slice(-this.outputChars), truncated: all.length > this.outputChars, full: all, fullTruncated: false, timedOut, durationMs: 1, unlisted: [] };
  }
  override async runSeparate(_: Executable, args: readonly string[], cwd: string, timeoutMs: number, o: RunOptions = {}, each?: (b: Buffer) => void): Promise<Separate> {
    const { code, out, err, timedOut } = this.#git(args, cwd, timeoutMs, o);
    each?.(out);
    return { exitCode: code, stdout: out.subarray(0, FULL_OUTPUT_CHARS), stdoutCut: false, stderr: err.toString(), timedOut, durationMs: 1 };
  }
}
export interface Bare { readonly git: GitOperations; readonly ran: Ran[]; readonly events: Event[] }
interface Setup extends Partial<GitOptions> { readonly instead?: Instead; readonly far?: string; /** The file with the user's own settings. */ readonly user?: string }
/** Git operations in `ws` by such a runner. */
export function bareGit(ws: string, { instead = () => {}, far = "/nonexistent", user = "/dev/null", ...o }: Setup = {}): Bare {
  const r = new BareRunner(ws, instead, far, user);
  return { git: new GitOperations(r, GIT, new Workspace(ws), { timeoutMs: 60_000, forges: forges(), ...o }), ran: r.ran, events: r.events };
}
