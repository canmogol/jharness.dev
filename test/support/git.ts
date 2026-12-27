import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { EventBus, type Event } from "../../src/events/bus.ts";
import * as Environment from "../../src/events/environment.ts";
import type { Fields } from "../../src/events/json.ts";
import { forges } from "../../src/net/forges.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { Executable, resolve } from "../../src/process/executables.ts";
import { GitOperations, type GitOptions } from "../../src/process/gitoperations.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { sessionPolicy } from "../../src/process/policy.ts";
import { ProcessRunner, within, type ProcessResult, type Waiting } from "../../src/process/runner.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { dir, file, temp } from "./help.ts";
import { failure, main, sandbox } from "./sandbox.ts";

export const GIT: Executable = resolve("git", null, Environment.get("PATH") ?? "")!;
const WHO = { NAME: "Test", EMAIL: "test@example.invalid" };
/** Outside the sandbox and JHarness, for setting a test up: nobody's settings but the repository's. */
export const HOST_ENV: Record<string, string> = {
  PATH: "/usr/bin:/bin", HOME: "/nonexistent", LC_ALL: "C.UTF-8", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  ...Object.fromEntries(Object.entries(WHO).flatMap(([k, v]) => [["GIT_AUTHOR_" + k, v], ["GIT_COMMITTER_" + k, v]])),
};
export interface Ran { readonly code: number; readonly out: Buffer; readonly text: string }
export function tryGit(cwd: string, args: readonly string[], stdin?: Uint8Array | string): Ran {
  const p = Bun.spawnSync([GIT.path, ...args], { cwd, env: HOST_ENV, stdin: stdin === undefined ? "ignore" : Buffer.from(stdin as string), stderr: "pipe" });
  return { code: p.exitCode ?? -1, out: p.stdout, text: p.stdout.toString() + p.stderr.toString() };
}
/** What git prints, without the line break at its end; it must succeed. */
export function sh(cwd: string, ...args: readonly string[]): string {
  const r = tryGit(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.text}`);
  return r.out.toString().replace(/\n$/, "");
}
/** A new repository there, whose own settings name who commits. */
export function repository(at: string): string {
  dir(at);
  sh(at, "init", "-q", "-b", "main");
  identity(at);
  return at;
}
export function identity(repo: string): void { for (const [k, v] of Object.entries(WHO)) sh(repo, "config", "user." + k.toLowerCase(), v); }
export function commitFile(repo: string, path: string, text = "x\n", message = path): void {
  file(`${repo}/${path}`, text);
  sh(repo, "add", "-f", path);
  sh(repo, "commit", "-q", "-m", message);
}

/** A sandbox whose children write in `open` and don't see the credential files of `home`. */
export const boxOf = async (open: string, home?: string): Promise<ChildSandbox> => sandbox(sessionPolicy(open, temp(), home ?? temp()));

export interface Setup extends Partial<GitOptions> {
  readonly sandbox?: ChildSandbox;
  readonly exe?: Executable;
  readonly events?: Event[];
  /** Ends a run's time where the test wants it. */
  readonly waiting?: Waiting;
  /** Given the runner before anything runs. */
  readonly runner?: (r: ProcessRunner) => void;
}
/** Git operations on a workspace in the real sandbox. */
export async function gitIn(ws: string, { sandbox, exe = GIT, events = [], waiting, runner, ...o }: Setup = {}): Promise<GitOperations> {
  const bus = new EventBus("s-git"), r = new ProcessRunner(bus, () => main, 30_000, sandbox ?? await boxOf(ws));
  bus.subscribe(e => { events.push(e); });
  if (waiting) r.waiting = waiting;
  runner?.(r);
  return new GitOperations(r, exe, new Workspace(ws), { timeoutMs: 60_000, forges: forges(), ...o });
}

/** Whether these arguments hold the words, one after the other. */
export const holds = (args: readonly string[], command: string): boolean => ` ${args.join(" ")} `.includes(` ${command} `);
/** The time of these commands runs out once the file `mark` is there, however long that takes. */
export const outOfTimeAt = (mark: string, which: (args: readonly string[]) => boolean): Waiting => async (ended, args, timeoutMs) => {
  if (!which(args)) return within(ended, timeoutMs);
  for (const end = performance.now() + 60_000; !existsSync(mark);) {
    if (await within(ended, 5)) return true;
    if (performance.now() > end) throw new Error("the program never got to " + mark);
  }
  return false;
};
/** The time of the commands that hold these words is out at once. */
export const noTimeFor = (command: string): Waiting => async (ended, args, timeoutMs) => !holds(args, command) && within(ended, timeoutMs);
export const policyFor = (ws: string, home: string, deny: readonly string[] = []): ((p: string) => boolean) => {
  const p = new FilePolicy(new Workspace(ws), { deny, home });
  return x => p.hidden(x);
};

/** A git that does `instead` for commands holding `command`, and is the real one for the others. */
export function stub(repo: string, command: string, instead: string): Executable {
  const f = repo + "/.git/stub-git";
  writeFileSync(f, `#!/bin/sh\ncase " $* " in *" ${command} "*) ${instead};; esac\nexec '${GIT.path}' "$@"\n`);
  chmodSync(f, 0o700);
  return new Executable("git", f);
}
export const refusal = async (g: GitOperations, req: Fields, ...more: [hidden?: ((p: string) => boolean) | null]): Promise<string> => {
  const e = await failure(() => g.run(req, ...more));
  if (!(e instanceof OperationException)) throw e;
  return e.message;
};
export async function ok(g: GitOperations, req: Fields, hidden: ((p: string) => boolean) | null = null): Promise<ProcessResult> {
  const r = await g.run(req, hidden);
  if (r.exitCode !== 0) throw new Error(JSON.stringify(req) + ": " + r.full);
  return r;
}
/** The argv of each process that started. */
export const argvs = (events: readonly Event[]): string[][] => events.filter(e => e.type === "process.started").map(e => e.body["args"] as string[]);
