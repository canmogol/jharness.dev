// Ends what a jharness that is gone has left running, however it went: also by SIGKILL or a crash, which leave it no time.
//
// bubblewrap's --die-with-parent isn't enough. It asks the kernel for its death signal some milliseconds after it started, and doesn't look whether its parent is
// still there: when it isn't, the sandboxed program runs to its own end. And when it dies between cloning the sandbox's first process and letting that one go
// on, this one waits for ever for a word that only it could still give, and as process 1 of its namespace it takes no signal but SIGKILL. Nothing that is set
// for a process closes that, as there is always a moment before it is set. macOS has no such option at all.
//
// So a process of our own waits for the end of a pipe that only jharness holds, and then looks for this run's processes until there have been none for a while.
import { closeSync, readdirSync, readFileSync, readSync, writeSync } from "node:fs";
import { allEnded, MARK, type Watcher } from "../events/kin.ts";
import { pipe } from "../events/libc.ts";

export const FLAG = "__guard";
/** How long it looks after the last one it found: a start under way (systemd-run, on a busy machine) shows up a little later. */
const QUIET = 1500, MOST = 20_000;
const BYE = "bye";

/** How this program starts itself as the guard: the built program with FLAG, or Bun with this file. */
const command = (): string[] => Bun.main.startsWith("/$bunfs/") ? [process.execPath, FLAG] : [process.execPath, "--no-env-file", "--config=/dev/null", import.meta.path];
/** Starts the guard of this program; null when that fails, which leaves --die-with-parent. */
export function guard(argv = command()): Watcher | null {
  let ends: [number, number];
  try { ends = pipe(); } catch { return null; }
  const [theirs, ours] = ends;
  try {
    // In a session of its own, so that the terminal's Ctrl+C and hangup don't reach it.
    Bun.spawn(argv, { stdio: [theirs, "ignore", "ignore"], env: {}, cwd: "/", detached: true }).unref();
  } catch {
    closeSync(ours);
    return null;
  } finally { closeSync(theirs); }
  const say = (line: string): void => { try { writeSync(ours, line + "\n"); } catch { /* it is gone */ } };
  say(MARK);
  // Nothing is left to look for then.
  process.on("exit", () => { if (allEnded()) say(BYE); });
  return process.platform === "darwin" ? { started: pid => say("+" + pid), ended: pid => say("-" + pid) } : { started: () => {}, ended: () => {} };
}

/** What jharness said until it was gone. Reads without an event loop, so that waiting takes no time and little memory. */
function heard(): string[] {
  const b = Buffer.alloc(4096), parts: Buffer[] = [];
  let size = 0;
  for (;;) {
    let n: number;
    try { n = readSync(0, b); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "EINTR") continue; break; }
    if (n === 0) break;
    parts.push(Buffer.from(b.subarray(0, n)));
    // A long session starts many: only who is alive still counts.
    if ((size += n) > 64 * 1024) { const lines = kept(Buffer.concat(parts).toString()); parts.splice(0, parts.length, Buffer.from(lines)); size = lines.length; }
  }
  return Buffer.concat(parts).toString().split("\n");
}
function kept(text: string): string {
  const [mark = "", ...lines] = text.split("\n"), last = lines.pop() ?? "", alive = new Set<string>();
  for (const l of lines) if (l[0] === "+") alive.add(l.slice(1)); else if (l[0] === "-") alive.delete(l.slice(1));
  return [mark, ...[...alive].map(p => "+" + p), last].join("\n");
}
const kill = (pid: number): void => { try { process.kill(pid, "SIGKILL"); } catch { /* it ended meanwhile, or isn't ours */ } };

/** Linux: every process that has the mark right after --unsetenv in its arguments. The first process of a sandbox is one of them, and takes the rest with it. */
function marked(mark: string): number[] {
  const option = `\0--unsetenv\0${mark}\0`;
  return readdirSync("/proc").filter(n => /^\d+$/.test(n)).map(Number).filter(p => {
    try { return p !== process.pid && readFileSync(`/proc/${p}/cmdline`, "latin1").includes(option); }
    catch { return false; }
  });
}
/** macOS: those that jharness named, when they are init's children now, and all below them. */
async function named(lines: readonly string[]): Promise<number[]> {
  const { orphans } = await import("./runner.ts");
  return orphans(kept(["", ...lines, ""].join("\n")).split("\n").filter(l => l[0] === "+").map(l => Number(l.slice(1))));
}

/** The guard's own program. */
export async function run(): Promise<void> {
  // pkill and the like mean jharness, whose end this one waits for.
  for (const s of ["SIGTERM", "SIGHUP", "SIGINT"] as const) process.on(s, () => {});
  const [mark = "", ...lines] = heard(), start = performance.now();
  if (lines.includes(BYE) || !/^JHARNESS_RUN_[0-9a-f]{32}$/.test(mark)) return;
  for (let last = start, now = start; now - last < QUIET && now - start < MOST; now = performance.now()) {
    let found: number[] | null = null;
    try { found = process.platform === "darwin" ? await named(lines) : marked(mark); } catch { /* no list this time: it looks on */ }
    found?.forEach(kill);
    if (found?.length !== 0) last = performance.now();
    Bun.sleepSync(now - start < 300 ? 10 : 50);
  }
}
if (import.meta.main) void run().then(() => process.exit());
