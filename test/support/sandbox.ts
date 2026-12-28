import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { EventBus, type Event, type Origin } from "../../src/events/bus.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { Executable } from "../../src/process/executables.ts";
import { sessionPolicy, type Policy } from "../../src/process/policy.ts";
import { above, type Proc } from "../../src/process/sharedproc.ts";
import { ProcessRunner, type ProcessResult, type RunOptions } from "../../src/process/runner.ts";
import { dir, file, goesAfterTheTest, temp } from "./help.ts";

export const LINUX = process.platform === "linux", MAC = process.platform === "darwin";
export const PYTHON = "/usr/bin/python3";
export const main: Origin = { agent: "main", turn: 1 };

/** A folder outside /tmp, as a real home is: a bubblewrap child has its own /tmp. Gone after the test. */
export function outsideTmp(): string {
  const root = join(import.meta.dir, "../../work/sandbox-test");
  mkdirSync(root, { recursive: true });
  const d = realpathSync(mkdtempSync(root + "/t-"));
  goesAfterTheTest(d);
  return d;
}

export interface Box {
  /** Under /tmp, as is the workspace. */
  readonly tmp: string;
  readonly ws: string;
  readonly childTmp: string;
  /** The home and the outside folder's own, not under /tmp. */
  readonly base: string;
  readonly home: string;
  readonly outside: string;
}
export function box(): Box {
  const tmp = temp(), base = outsideTmp();
  return { tmp, ws: dir(tmp, "ws"), childTmp: dir(tmp, "child-tmp"), base, home: dir(base, "home"), outside: dir(base, "outside") };
}
export const policyOf = (b: Pick<Box, "ws" | "childTmp" | "home">, deny: readonly string[] = [], more: Partial<Policy> = {}): Policy =>
  ({ ...sessionPolicy(b.ws, b.childTmp, b.home, deny), ...more });

/** A sandbox that works here; the tests need one on every machine they run on. */
export async function sandbox(p: Policy): Promise<ChildSandbox> {
  const s = await ChildSandbox.detect(p);
  expect(s.reason).toBeNull();
  return s;
}

/** The /proc its children get, for a test that builds bubblewrap's arguments itself. */
export const procOf = (s: ChildSandbox): Proc => s.proc === "shared" ? { covers: above() } : "new";

let scripts = 0;
/** A test-only script; production code can only resolve git, rg and the tools of definitions. */
export const script = (folder: string, body: string, name = "script"): Executable => {
  const f = file(join(folder, `script-${++scripts}.sh`), `#!/bin/bash\n${body}\n`);
  Bun.spawnSync(["/bin/chmod", "700", f]);
  return new Executable(name, f);
};
export function runner(s: ChildSandbox, events: Event[] = [], outputChars = 30_000): ProcessRunner {
  const bus = new EventBus("s-test");
  bus.subscribe(e => events.push(e));
  return new ProcessRunner(bus, () => main, outputChars, s);
}
/** Runs a script of the workspace in it. */
export const runs = (s: ChildSandbox, lines: string | readonly string[], o: RunOptions = {}, args: readonly string[] = []): Promise<ProcessResult> => {
  const ws = s.policy.workspace;
  return runner(s).run(script(ws, typeof lines === "string" ? lines : lines.join("\n")), args, ws, 20_000, o);
};
export const output = async (...a: Parameters<typeof runs>): Promise<string> => (await runs(...a)).output;

/** The error a call ends in. */
export async function failure(call: () => unknown): Promise<Error> {
  try { await call(); }
  catch (e) { return e as Error; }
  throw new Error("the call did not fail");
}
/** A command on the host, for fixtures. */
export async function host(cwd: string, ...argv: string[]): Promise<string> {
  const p = Bun.spawn(argv, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", HOME: "/nonexistent" } });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`${argv.join(" ")}: ${out}${err}`);
  return out;
}
/** The numbers of the processes whose command line holds `text`. */
export async function processesWith(text: string): Promise<number[]> {
  const p = Bun.spawn(["/bin/ps", "-axww", "-o", "pid=,command="], { stdio: ["ignore", "pipe", "ignore"], env: {} });
  return (await new Response(p.stdout).text()).split("\n").filter(l => l.includes(text)).map(l => Number.parseInt(l, 10)).filter(n => n !== p.pid);
}
/** Waits until something holds. */
export async function until(what: string, holds: () => unknown, ms = 10_000): Promise<void> {
  for (const end = performance.now() + ms; !await holds();) {
    if (performance.now() > end) throw new Error("waited in vain for " + what);
    await Bun.sleep(20);
  }
}
