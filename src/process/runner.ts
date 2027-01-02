// The only place JHarness starts a process (constitution Article IV, D-008), but for the engine and the proxy bridge. It takes an
// argv list, never a command string; the executable comes from executables.ts; the environment is cleared except for named
// variables; the executable must still be the file it resolved to; argument sizes are capped; stdin is empty; the whole process
// tree is killed on timeout (D-028), once git had a moment to clean up; and every process runs inside the OS sandbox, or not at all (D-048).
import { closeSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { constants } from "node:os";
import type { FileSink, Subprocess } from "bun";
import type { EventBus, Origin } from "../events/bus.ts";
import * as F from "../events/files.ts";
import type { HostType } from "../events/eventtypes.ts";
import type { Fields } from "../events/json.ts";
import * as Kin from "../events/kin.ts";
import { peek, pipe } from "../events/libc.ts";
import { memoryWatch, type Ended } from "../events/memorywatch.ts";
import * as P from "../events/paths.ts";
import { BWRAP } from "./bubblewrap.ts";
import { Cancel, Interrupted } from "./cancel.ts";
import { stillChecked } from "./checked.ts";
import type { ChildSandbox, Launch } from "./childsandbox.ts";
import type { Executable } from "./executables.ts";
import { hides } from "./hiding.ts";
import { userHome } from "./hostpaths.ts";
import { OperationException } from "./operationexception.ts";
import { NO_GRANTS, type Grants } from "./policy.ts";
import { checkFree, PortForward } from "./portforward.ts";
import type { Receipt } from "./receipt.ts";
import { CHURN, lostCover, STARTS } from "./sharedproc.ts";
import { StreamRedactor } from "./streamredactor.ts";
import { envNameAllowed } from "./tooldefinition.ts";

/** Output kept from the start of a run for parsing and the session log. */
export const FULL_OUTPUT_CHARS = 1 << 20;
/** What is kept of a streamed run's standard output, for its event. */
const STREAMED_KEPT = 65_536;
/** How long a kill waits for bubblewrap to start its sandbox child before it kills what there is. */
const WRAPPER_START = 2000;
/** How long bubblewrap may take to set a sandbox up that shares /proc, whose start is waited for. */
const SETUP = 15_000;
/** What is said of one that took longer. */
export const TOO_SLOW = "bubblewrap didn't set its sandbox up in time; is the machine very busy?";
/** How long the last output of a process that ended is waited for at most, and a killed one's end. */
const GRACE = 5000;
/** How long a git that was asked to end may take before it is killed, and when memory runs out meanwhile. */
const ASKED = 2000, ASKED_SHORT = 100;
/** The PATH of every child whose run gives no other. */
export const BASE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

export type Env = Readonly<Record<string, string>>;

/** Whether `what` settled within `ms`. */
export async function within(what: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: Timer | undefined;
  const late = new Promise<boolean>(done => { timer = setTimeout(done, Math.min(ms, 2 ** 31 - 1), false); });
  try { return await Promise.race([what.then(() => true), late]); }
  finally { clearTimeout(timer); }
}

// ---- One child ----

interface Start {
  readonly cwd: string;
  readonly env: Env;
  readonly pipeStdin?: boolean;
  readonly merge: boolean;
  readonly descriptors?: readonly number[];
  readonly ownGroup?: boolean;
}

export class Child {
  readonly #p: Subprocess;
  /** Settles when it ended. */
  readonly ended: Promise<void>;
  readonly stdin: Stdin | null = null;
  /** The ends to read, whoever takes them closes them. */
  readonly stdout: number;
  readonly stderr: number | null;
  /** Why it was ended, when that was for want of memory (events/memorywatch.ts). */
  endedFor: string | null = null;
  /** Whether JHarness has killed it, for whatever reason. */
  killed = false;

  /**
   * Starts `argv` with exactly `env`: stdin from /dev/null or a pipe, stdout and stderr as pipes (or stderr into stdout), the given
   * descriptors as 3, 4, ..., and every other descriptor closed.
   * With `ownGroup` in a session and process group of its own, by which askThenKill finds what it started when no namespace holds that.
   */
  constructor(argv: readonly string[], { cwd, env, pipeStdin = false, merge, descriptors = [], ownGroup = false }: Start) {
    if (!argv[0]?.startsWith("/")) throw new Error("the program must be an absolute path");
    // Bun would say that the program is missing.
    if (!F.isDirectory(cwd)) throw new Error(`Cannot run program "${argv[0]}" (in directory "${cwd}"): No such file or directory`);
    const ours: number[] = [], theirs: number[] = [];
    const made = (output: boolean): number => {
      const [r, w] = pipe();
      ours.push(output ? r : w);
      theirs.push(output ? w : r);
      return output ? w : r;
    };
    try {
      const input = pipeStdin ? made(false) : "ignore", out = made(true), err = merge ? out : made(true);
      Kin.starting();
      this.#p = Bun.spawn(argv[0] === BWRAP ? [BWRAP, ...Kin.marked, ...argv.slice(1)] : [...argv],
        { cwd, env: { ...env }, stdio: [input, out, err, ...descriptors], detached: ownGroup });
    } catch (e) {
      ours.forEach(fd => closeSync(fd));
      throw e;
    } finally { theirs.forEach(fd => closeSync(fd)); }
    if (pipeStdin) this.stdin = new Stdin(ours.shift()!);
    [this.stdout, this.stderr] = [ours[0]!, ours[1] ?? null];
    this.ended = this.#p.exited.then(() => {});
    Kin.started(this.#p.pid, this.ended, () => argv[0] === BWRAP && Kin.foreign(this.#p.signalCode, this.killed));
  }
  get pid(): number { return this.#p.pid; }
  get alive(): boolean { return this.#p.exitCode === null && this.#p.signalCode === null; }
  /** Its exit status, 128 + N when signal N ended it, or -1 while it runs. */
  get exitCode(): number { return this.#p.exitCode ?? (this.#p.signalCode === null ? -1 : 128 + constants.signals[this.#p.signalCode as NodeJS.Signals]); }

  /**
   * Kills every descendant first (they would be re-parented once the parent dies), then the process.
   *
   * A bubblewrap root (`wrapper`) clones its sandbox child once, shortly after it starts, and that child sets no parent-death
   * signal until its setup is done. A kill whose snapshot missed the fresh child left it running with nothing to stop it, and the
   * sandboxed program ran to its end. So the kill first waits for the root to have its child or to end. That child is the pid
   * namespace's first process: killing it kills every process in the sandbox, and the root clones no other.
   *
   * @param afterLook runs between the snapshot of the tree and the kill; tests use it to widen that window
   */
  async killTree(wrapper: boolean, afterLook: () => void = () => {}): Promise<void> {
    this.killed = true;
    let tree: Running[] = [];
    // Alive means not reaped, so its number is still its own.
    for (const end = performance.now() + WRAPPER_START; this.alive; await Bun.sleep(2)) {
      // Without a list, such as for want of a free descriptor, it is tried again, and then the process itself is killed all the same.
      const found = orNull(() => descendants(this.pid));
      if (found !== null) tree = found;
      if (found !== null && (!wrapper || found.length > 0) || performance.now() >= end) break;
    }
    afterLook();
    for (const p of orNull(() => running(tree)) ?? tree) send(p.pid, "SIGKILL");
    this.#p.kill("SIGKILL");
    await within(this.ended, GRACE);
  }
  /**
   * Waits until bubblewrap has got past the covers of a shared /proc, or has ended before.
   *
   * @returns what it said when it ended, so that its program never ran, or TOO_SLOW, and then it is killed; else null, and the output is untouched
   */
  async notStarted(receipt: Receipt, goOn: () => boolean, ms = SETUP): Promise<string | null> {
    let state;
    for (const end = performance.now() + ms; (state = receipt.state) === "waiting"; await Bun.sleep(1)) {
      if (!goOn()) return null;
      if (performance.now() < end) continue;
      await this.killTree(true);
      return TOO_SLOW;
    }
    // One that was called off and killed meanwhile is told as such by whoever waits for its end.
    if (state === "taken" || !goOn()) return null;
    await within(this.ended, GRACE);
    return peek(this.stderr ?? this.stdout).toString().trim() || "bubblewrap ended";
  }
  /** Closes its output, which nobody will read. */
  drop(): void { for (const fd of [this.stdout, this.stderr]) if (fd !== null) closeSync(fd); }
  /** Asks this process alone to end (SIGTERM). */
  ask(): void { this.#p.kill("SIGTERM"); }
  /** Kills it alone. */
  kill(): void {
    this.killed = true;
    this.#p.kill("SIGKILL");
  }
}

/**
 * Asks the program in `c` to end, kills what is left after `asking` at most, and waits until all of it is gone, so that the caller may read what it left. A git
 * that is asked removes its lock files, which would stop later git commands, and a clone whose commits haven't all arrived.
 *
 * Only the program itself is asked. Bubblewrap, or the first process inside it, would end at once and take the program with it before that has cleaned up; so
 * would the bridge. A program that is only about to start is waited for, as one that starts between a look at the processes and a kill would leave its files
 * behind after all.
 *
 * @param wrappers how many processes are between `c` and the program (ChildSandbox.wrappers)
 * @param going how long the killed ones may take to be gone
 * @param gaveUp gets the promise of their end when that was too short; it keeps nothing running
 * @returns whether they are
 */
export async function askThenKill(
  c: Pick<Child, "pid" | "alive" | "ended" | "ask" | "kill" | "killTree">, wrappers: number,
  { asking = ASKED, going = GRACE, gaveUp = () => {} }: { asking?: number; going?: number; gaveUp?: (end: Promise<void>) => void } = {},
): Promise<boolean> {
  /** What it started and still runs, each with what tells the guard of its end. */
  const seen = new Map<string, { readonly pid: number; readonly ended: PromiseWithResolvers<void> }>();
  let start: string | null = null;
  /**
   * What it started that runs now, from one look; null without a list. Also what lies below one whose parent is gone, and with nothing around it all of its
   * group: what starts right before its parent ends is init's child when it is first seen.
   */
  const all = (): Listed[] | null => {
    const { alive } = c, now = orNull(() => look().filter(p => !over(p.state)));
    if (now === null) return null;
    const itself = now.find(p => p.pid === c.pid), keys = new Set(now.map(key));
    if (alive) start ??= itself?.start ?? null;
    // A number may be another's once its process has ended, so the guard mustn't know it any longer.
    for (const [k, p] of seen) if (!keys.has(k)) { seen.delete(k); p.ended.resolve(); }
    const mine = new Set(below(now, [...alive ? [c.pid] : [], ...[...seen.values()].map(p => p.pid)]));
    // The group's number isn't given to another process while the group has one.
    if (wrappers === 0 && (itself === undefined || itself.start === start)) for (const p of now) if (p.group === c.pid && p.pid !== c.pid) mine.add(p);
    for (const p of mine) {
      if (seen.has(key(p))) continue;
      const ended = Promise.withResolvers<void>();
      seen.set(key(p), { pid: p.pid, ended });
      // With nothing around it no namespace takes along what it started, so the guard has to know of it, whatever becomes of its parent.
      if (wrappers === 0) Kin.started(p.pid, ended.promise, () => false);
    }
    return [...mine];
  };
  /** Kills what a look still finds, and says whether that was nothing. The first process of a sandbox is gone only when all others in it are. */
  const gone = (): boolean => {
    const { alive } = c, found = all();
    for (const { pid } of seen.values()) send(pid, "SIGKILL");
    if (alive) c.kill();
    return !alive && found !== null && seen.size === 0;
  };
  try {
    // A look goes through all processes of the machine, and on macOS it starts one: fewer and fewer, as the end is heard of without.
    for (let end = performance.now() + asking, asked = false, pause = 4; c.alive && performance.now() < end; pause = Math.min(pause * 1.5, 100)) {
      const found = all() ?? [];
      if (!asked && wrappers === 0) {
        c.ask();
        asked = true;
      } else if (!asked) {
        let level = [c.pid];
        for (let i = 0; i < wrappers; i++) level = found.filter(p => level.includes(p.parent)).map(p => p.pid);
        level.forEach(p => send(p, "SIGTERM"));
        asked = level.length > 0;
        if (asked) pause = 4;
      }
      await within(c.ended, Math.max(0, Math.min(asked ? pause : 10, end - performance.now())));
    }
    const end = performance.now() + going;
    if (c.alive && wrappers > 0) await c.killTree(true);
    // Until a look after its end finds nothing more.
    for (let pause = 5; !gone(); pause = Math.min(pause * 1.5, 100)) {
      if (performance.now() >= end) {
        gaveUp(goneLater(gone));
        return false;
      }
      await Bun.sleep(pause);
    }
    return true;
  } finally { for (const p of seen.values()) p.ended.resolve(); }
}
/** Looks less and less often, without keeping the program from its end. */
async function goneLater(gone: () => boolean): Promise<void> {
  for (let pause = 100; ; pause = Math.min(pause * 1.5, 5000)) {
    await new Promise<void>(done => { setTimeout(done, pause).unref(); });
    if (gone()) return;
  }
}
/** What `f` gives, or null when it fails. */
function orNull<T>(f: () => T): T | null {
  try { return f(); } catch { return null; }
}
const send = (pid: number, name: NodeJS.Signals): void => { try { process.kill(pid, name); } catch { /* it ended meanwhile */ } };

/** The write end of a child's stdin. */
export class Stdin {
  readonly #fd: number;
  readonly #to: FileSink;
  #ended: Promise<void> | null = null;
  constructor(fd: number) {
    this.#fd = fd;
    this.#to = Bun.file(fd).writer();
  }
  /** Settles when the pipe has taken it; fails when nobody reads it any more. */
  async write(data: string | Uint8Array): Promise<void> {
    if (this.#ended) throw new Error("stdin is closed");
    void this.#to.write(data);
    await this.#to.flush();
  }
  end(): Promise<void> { return this.#ended ??= this.#end(); }
  async #end(): Promise<void> {
    try { await this.#to.end(); }
    catch { /* nobody reads it any more */ }
    finally { closeSync(this.#fd); } // Bun leaves a descriptor it was given open
  }
}

/** A process, by its number and when it started: a number is another's once its process ended. */
export interface Running { readonly pid: number; readonly start: string }

/** A process as the system lists it: its parent, its process group and its state, as one letter. */
export interface Listed extends Running { readonly parent: number; readonly group: number; readonly state: string }
/** One that ended is listed until its parent has asked about its end, which init in a sandbox may do late; it does nothing any more. */
const over = (state: string): boolean => state === "Z" || state === "X";

/** What Linux says of a process: PID (NAME) STATE PPID PGRP ...; the name may hold spaces and brackets. Null when it is gone. */
function stat(pid: number): Listed | null {
  let s: string;
  try { s = readFileSync(`/proc/${pid}/stat`, "latin1"); }
  // Any other failure, such as no free descriptor, says nothing about the process.
  catch (e) { if (["ENOENT", "ESRCH"].includes((e as NodeJS.ErrnoException).code!)) return null; throw e; }
  const f = s.slice(s.lastIndexOf(")") + 2).split(" ");
  return { pid, state: f[0]!, parent: Number(f[1]), group: Number(f[2]), start: f[19]! };
}
/** The same of every process on macOS. */
const ps = (): Listed[] =>
  Bun.spawnSync(["/bin/ps", "-ax", "-o", "pid=,ppid=,pgid=,state=,lstart="], { env: {}, stderr: "ignore" }).stdout.toString().split("\n").flatMap(l => {
    const [pid, parent, group, state, ...start] = l.split(" ").filter(Boolean);
    return state === undefined ? [] : [{ pid: Number(pid), parent: Number(parent), group: Number(group), state: state[0]!, start: start.join(" ") }];
  });
/** Every process of the machine, from one look; throws when the system gives no list. */
export function listed(): Listed[] {
  if (process.platform === "linux") return readdirSync("/proc").filter(n => /^\d+$/.test(n)).flatMap(n => stat(Number(n)) ?? []);
  const all = ps();
  if (all.length === 0) throw new Error("ps lists no process");
  return all;
}
let look = listed;
/** For tests: another list, or null for the system's again. */
export function listedForTests(f: (() => Listed[]) | null): void { look = f ?? listed; }

const key = (p: Running): string => `${p.pid} ${p.start}`;
/** Those of `some` that are the processes they were, and haven't ended, from one look. */
function running(some: readonly Running[]): Running[] {
  if (some.length === 0) return [];
  const now = new Set(look().filter(p => !over(p.state)).map(key));
  return some.filter(p => now.has(key(p)));
}
export const stillRuns = (p: Running): boolean => running([p]).length > 0;
/** Those of `all` that `pids` started, and theirs. */
function below(all: readonly Listed[], pids: readonly number[]): Listed[] {
  const children = Map.groupBy(all, p => p.parent), out = new Set(pids.flatMap(p => children.get(p) ?? []));
  for (const p of out) children.get(p.pid)?.forEach(c => out.add(c));
  return [...out];
}
/** Every process that `pid` started, and theirs, from one look at the system's list. */
export const descendants = (pid: number): Listed[] => below(look(), [pid]);

/** For the guard: those of `pids` that are init's children, as their parent is gone, and every process below them. */
export function orphans(pids: readonly number[]): number[] {
  const all = listed(), own = all.filter(p => p.parent === 1 && pids.includes(p.pid)).map(p => p.pid);
  return [...below(all, own).map(p => p.pid), ...own];
}

/** Reads a pipe to its end. */
interface Reading {
  /** Whether the end was reached; settles once the last piece was given out and the pipe closed. */
  readonly done: Promise<boolean>;
  /** The pieces read so far. */
  readonly pieces: number;
  /** Whether a piece is being worked on. */
  readonly busy: boolean;
  stop(): void;
}
/** @param each the next piece is read once what it gives has settled, so that a program waits for one that takes its time */
export function reading(fd: number, each: (b: Uint8Array) => void | Promise<void>, last: () => void | Promise<void>): Reading {
  const r = Bun.file(fd).stream().getReader();
  let stopped: Promise<void> | null = null, pieces = 0, busy = false;
  const read = async (): Promise<boolean> => {
    try {
      for (;;) {
        const { done, value } = await r.read();
        if (done) return stopped === null;
        pieces++;
        busy = true;
        await each(value);
        busy = false;
      }
    } catch {
      await r.cancel().catch(() => {}); // the reader failed, or who takes the output
      return false;
    } finally {
      // Bun lets go of it first: its number may be another file's a moment after it is closed.
      await stopped;
      closeSync(fd);
    }
  };
  return {
    done: read().then(async whole => { await last(); return whole; }),
    get busy() { return busy; },
    get pieces() { return pieces; },
    stop: () => { stopped ??= r.cancel().catch(() => {}); },
  };
}
/** The same for text, redacted. */
function readingText(fd: number, r: StreamRedactor, each: (s: string) => void | Promise<void>, last = (): void => {}): Reading {
  const d = new TextDecoder("utf-8", { ignoreBOM: true });
  return reading(fd, b => each(r.feed(d.decode(b, { stream: true }))), async () => { await each(r.feed(d.decode()) + r.finish()); last(); });
}
/**
 * Waits for the last output of a process that ended. On macOS it may have left one that holds its pipe: what it wrote is taken,
 * but the other isn't waited for. Several quiet looks, as one may come late when the thread was busy.
 */
async function finished(r: Reading): Promise<boolean> {
  for (let quiet = 0, seen = r.pieces, end = performance.now() + GRACE; quiet < 3 && performance.now() < end; seen = r.pieces) {
    if (await within(r.done, 100)) return r.done;
    quiet = r.pieces === seen && !r.busy ? quiet + 1 : 0;
    // It is the work on what came that takes long, not another that holds the pipe.
    if (r.busy) end = performance.now() + GRACE;
  }
  r.stop();
  return false;
}

/**
 * Runs a short check (the sandbox's probe) without events: argv as given, a clean environment, the first `max` bytes of output.
 * Exit code -1 when it didn't start or took too long.
 *
 * @param started runs once the child has its copies of the descriptors, or can't be started
 */
export async function probe(argv: readonly string[], cwd: string, timeoutMs: number, max = 4096, descriptors: readonly number[] = [], started = (): void => {}): Promise<{ exitCode: number; output: string }> {
  let c: Child;
  try { c = new Child(argv, { cwd, env: { PATH: BASE_PATH }, merge: true, descriptors }); }
  catch (e) { return { exitCode: -1, output: (e as Error).message }; }
  finally { started(); }
  let out = Buffer.alloc(0);
  const r = reading(c.stdout, b => { if (out.length < max) out = Buffer.concat([out, b]).subarray(0, max); }, () => {});
  if (!await within(c.ended, timeoutMs)) {
    r.stop();
    await c.killTree(argv[0] === "/usr/bin/bwrap");
    return { exitCode: -1, output: "timed out" };
  }
  await finished(r);
  return { exitCode: c.exitCode, output: out.toString() };
}

// ---- Results ----

export interface ProcessResult {
  readonly exitCode: number;
  /** The last `outputChars` characters of combined stdout and stderr (D-028). */
  readonly output: string;
  /** Whether `output` was cut. */
  readonly truncated: boolean;
  /** Up to FULL_OUTPUT_CHARS characters from the start, for parsing and the session log. */
  readonly full: string;
  readonly fullTruncated: boolean;
  readonly timedOut: boolean;
  readonly durationMs: number;
  /** Spec 197: paths a failed run's output names that the child's root on Linux didn't hold. */
  readonly unlisted: readonly string[];
  /** Spec 247: why it was ended for want of memory; its exit code is that of a killed program, and the output ends with this. */
  readonly endedFor?: string;
}
/** The reason as the last line of what the program said. */
const lastLine = (why: string): string => `[${why}]\n`;
/**
 * Spec 216: a run's standard output as bytes, apart from its error stream, for output that is parsed (git ... -z) and must not be
 * mixed with the program's own messages.
 */
export interface Separate {
  readonly exitCode: number;
  /** Up to FULL_OUTPUT_CHARS bytes of standard output, as written. */
  readonly stdout: Buffer;
  /** Whether there was more; of a streamed run, whether its taker didn't get everything, or failed. */
  readonly stdoutCut: boolean;
  /** Up to FULL_OUTPUT_CHARS characters of the error stream. */
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly durationMs: number;
  /** As in ProcessResult. */
  readonly endedFor?: string;
}

/**
 * Keeps the first FULL_OUTPUT_CHARS characters and a sliding tail of `tailChars`, of text whose secrets were replaced as it arrived
 * (spec 193, D-225): a secret across a cut leaves no prefix at the end of the full output and no suffix at the start of the tail.
 * Sizes and the truncated flags count the redacted output.
 */
class Capture {
  readonly #tailChars: number;
  #full = "";
  #tail = "";
  #total = 0;
  constructor(tailChars: number) { this.#tailChars = tailChars; }

  /** Adds a line of JHarness's own after what the program said. */
  add(line: string): void { this.keep((this.#tail === "" || this.#tail.endsWith("\n") ? "" : "\n") + line); }
  keep(s: string): void {
    this.#total += s.length;
    if (this.#full.length < FULL_OUTPUT_CHARS) this.#full += s.slice(0, FULL_OUTPUT_CHARS - this.#full.length);
    this.#tail += s;
    if (this.#tail.length > 2 * this.#tailChars) this.#tail = lastOf(this.#tail, this.#tailChars);
  }
  result(exitCode: number, timedOut: boolean, durationMs: number): ProcessResult {
    return {
      exitCode, output: lastOf(this.#tail, this.#tailChars), truncated: this.#total > this.#tailChars, full: this.#full,
      fullTruncated: this.#total > FULL_OUTPUT_CHARS, timedOut, durationMs, unlisted: [],
    };
  }
}
const lastOf = (s: string, n: number): string => s.length > n ? s.slice(s.length - n) : s;

// ---- What a caller may pass ----

/** Argument limits (spec 015, AC-07); Linux caps one argument at 128 KiB. */
export const MAX_ARGS = 4096;
const MAX_ARG_BYTES = 131_072, MAX_TOTAL_BYTES = 1 << 20;
/**
 * The only variables a caller may add to the clean base of PATH, HOME, LANG, LC_ALL and the sandbox's TMPDIR (spec 015, AC-06),
 * besides those a tool definition may set.
 */
const ENV_NAMES: ReadonlySet<string> = new Set([
  "PATH", "JAVA_HOME", "JAVA_TOOL_OPTIONS", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_GLOBAL", "GIT_TERMINAL_PROMPT", "GIT_OPTIONAL_LOCKS", "GIT_WORK_TREE", "GIT_ASKPASS",
  "GIT_ALLOW_PROTOCOL", "GIT_CONFIG_COUNT", "GIT_NO_LAZY_FETCH", "GIT_REFLOG_ACTION", "npm_config_offline", "npm_config_proxy", "npm_config_https_proxy", "npm_config_update_notifier", "npm_config_fund",
  "npm_config_audit", "npm_config_color", "npm_config_progress", "YARN_HTTP_PROXY", "YARN_HTTPS_PROXY", "pnpm_config_proxy", "pnpm_config_https_proxy",
  "XDG_RUNTIME_DIR", "HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "NO_PROXY", "no_proxy",
]);
/** How git gets the proxy without argv (spec 017). */
const GIT_CONFIG_ENTRY = /^GIT_CONFIG_(KEY|VALUE)_[0-9]{1,2}$/;

export function checkArgs(args: readonly string[]): void {
  if (args.length > MAX_ARGS) throw new RangeError(`too many arguments: ${args.length} (at most ${MAX_ARGS})`);
  let total = 0;
  for (const a of args) {
    if (a.includes("\0")) throw new RangeError("argument contains a NUL character");
    // It would arrive as another text than the one that was checked.
    if (!a.isWellFormed()) throw new RangeError("argument isn't valid Unicode");
    const bytes = Buffer.byteLength(a);
    if (bytes > MAX_ARG_BYTES) throw new RangeError(`argument too long: ${bytes} bytes (at most ${MAX_ARG_BYTES})`);
    total += bytes;
  }
  if (total > MAX_TOTAL_BYTES) throw new RangeError(`arguments too long: ${total} bytes (at most ${MAX_TOTAL_BYTES})`);
}
export function checkEnv(env: Env): void {
  for (const [name, value] of Object.entries(env)) {
    if (!ENV_NAMES.has(name) && !GIT_CONFIG_ENTRY.test(name) && !envNameAllowed(name))
      throw new RangeError(`environment variable ${name} is not one JHarness passes to processes`);
    if (typeof value !== "string" || value.includes("\0")) throw new RangeError(`environment variable ${name} has no value or a NUL character`);
  }
}

/** Runs of a process whose proxy connection the sandbox refused, first run included (spec 019, D-057). */
export const PROXY_ATTEMPTS = 3;
/** A retry starts only if at least this much of the call's timeout is left. */
const MIN_RETRY_TIME = 1000;
/**
 * Whether a build tool's output shows the sandbox refusing its connection to the proxy port: one line with EPERM or "Operation not
 * permitted" and 127.0.0.1:PORT, localhost:PORT or 127.0.0.1 port PORT. npm prints "connect EPERM 127.0.0.1:PORT"; Maven and
 * Gradle print "Connect to 127.0.0.1:PORT [/127.0.0.1] failed: Operation not permitted".
 */
export function proxyRefused(output: string, port: number): boolean {
  const at = new RegExp(`(?:127\\.0\\.0\\.1|localhost)(?::| port )${port}(?![0-9])`);
  return output.split("\n").some(l => /EPERM|operation not permitted/i.test(l) && at.test(l));
}

// ---- The runner ----

const interrupted = (name: string): Interrupted => new Interrupted("interrupted while running " + name);
/** A git that was killed and hasn't gone (it waits for a disk that doesn't answer, say): what it leaves can't be told. */
export class StillRunning extends OperationException {
  /** @param end when it has ended after all */
  constructor(name: string, readonly end: Promise<void>) { super(name + " ran out of time and hasn't ended even though it was killed, so what it leaves isn't known yet"); }
}
/** The same for one that the user stopped. */
export class StoppedRunning extends Interrupted {
  constructor(name: string, readonly end: Promise<void>) { super(name + " was told to stop but hasn't ended even though it was killed"); }
}
/** When the failure says that its process couldn't be ended: the end that is still to come; else null. */
export const endAfter = (e: unknown): Promise<void> | null =>
  [e, (e as Error).cause].find(x => x instanceof StoppedRunning || x instanceof StillRunning)?.end ?? null;
/** Waits for a run that ends when `ended` settles, also because the call was cancelled; says whether that came within its time. */
export type Waiting = (ended: Promise<unknown>, args: readonly string[], timeoutMs: number) => Promise<boolean>;

export interface RunOptions {
  /** Extra environment variables on top of the clean base. */
  readonly env?: Env;
  /** Cache folders and proxy network for build tools (D-049). */
  readonly grants?: Grants;
  /**
   * Values passed in `env` that must not show in the output or events, such as git tokens (spec 017) or an MCP server's secret
   * variables (spec 193); the proxy password never does.
   */
  readonly secrets?: readonly string[];
  /** Takes out of run()'s output, as it comes and before any limit counts it, what nobody may know of. */
  readonly filter?: OutputFilter;
  /** What `process.completed` may hold of run()'s output, which the caller gets whole: for a program that prints what the file policy hides. */
  readonly shown?: (r: ProcessResult) => Promise<string>;
  /** What `process.started` has for run()'s arguments, when they name what the file policy hides. */
  readonly shownArgs?: readonly string[];
  /**
   * What happens when its time runs out, the call is cancelled or the session ends: it is asked to end (askThenKill) and killed when it doesn't, instead of
   * killed at once, with all it started. For git's own runs only.
   */
  readonly askFirst?: boolean;
  /** What JHarness asks this for, such as "git add": its events say so, and the views show a call's lookups as one line. Not for the call's own work. */
  readonly lookup?: string;
  /** For what was checked and any process in the workspace could swap: called right before the start, with no wait in between; what it throws stops the run. */
  readonly beforeStart?: () => void;
  /** For `run`: called once the program has started. */
  readonly onStart?: () => void;
}
export interface OutputFilter {
  /** The next piece of the output: what is left of what can be told by now. */
  feed(s: string): Promise<string>;
  /** What is left of the rest, once no more comes. */
  end(): string;
  /** The exit code that goes with what is left, when the program's own tells of the rest. */
  exitCode(own: number): number;
}
const forLookup = (lookup: string | undefined): Fields => lookup === undefined ? {} : { lookup };
/** What the event holds; nothing when that can't be told. */
const forEvent = (r: ProcessResult, shown: RunOptions["shown"]): Promise<string> | string => shown ? shown(r).catch(() => "") : r.full;
export interface BackgroundOptions extends Omit<RunOptions, "secrets" | "askFirst" | "lookup" | "beforeStart" | "onStart" | "filter" | "shown" | "shownArgs"> {
  /** Characters of output kept, the latest. */
  readonly keepChars: number;
  /** Runs once when it ended, by itself or stopped. */
  readonly onExit?: (b: Background) => void;
}

/** Ends a run, once: the end of the session may come while a cancelled git cleans up. */
export class Stop {
  #ends: Promise<boolean> | null = null;
  /** The end of all of it, once `stop` has said that it isn't known to be gone. */
  end: Promise<void> = new Promise(() => {});
  /** @param how says whether all of it is known to be gone; else it gives `later` the promise of that */
  constructor(private readonly how: (later: (end: Promise<void>) => void) => Promise<boolean>) {}
  get begun(): boolean { return this.#ends !== null; }
  stop(): Promise<boolean> {
    // One that failed is forgotten: whoever stops it next tries again.
    return this.#ends ??= this.how(end => { this.end = end; }).catch(e => { this.#ends = null; throw e; });
  }
}

export class ProcessRunner {
  readonly #bus: EventBus;
  readonly #origin: () => Origin;
  readonly #running = new Map<Child, Stop>();
  #ended = false;
  /**
   * Test hooks: right before each read-back path is opened, and after the sandbox's arguments are made, right before the child
   * starts, where a test swaps a checked path for a link. Not reachable from agent JavaScript or configuration.
   */
  beforeOpen: () => void = () => {};
  beforeStart: () => void = () => {};
  /** Called when a process has ended that may have changed the workspace. git's callers know better what theirs did, and rg changes nothing. */
  onChanges: () => void = () => {};
  /** Tests let a run's time end at a moment of their choice here, such as once the program has got somewhere. */
  waiting: Waiting = (ended, _, timeoutMs) => within(ended, timeoutMs);

  /** @param outputChars the characters of output returned to the model (timeouts.outputChars) */
  constructor(bus: EventBus, origin: () => Origin, readonly outputChars: number, readonly sandbox: ChildSandbox) {
    this.#bus = bus;
    this.#origin = origin;
  }
  #publish(type: HostType, body: Fields, by = this.#origin()): void { this.#bus.publish(by, type, body); }
  get #wraps(): boolean { return this.sandbox.mechanism === "bubblewrap"; }

  /** Ends every process that runs, with its tree, and starts no other: the session is breaking off. */
  async end(): Promise<void> {
    this.#ended = true;
    await Promise.all([...this.#running.values()].map(s => s.stop()));
  }

  /** Spec 150: the folder a process runs in, relative to the workspace ("." for its root), or absolute outside it. */
  cwdShown(cwd: string): string {
    const c = P.absolute(cwd);
    let ws = P.absolute(this.sandbox.policy.workspace);
    try { ws = F.toRealPath(ws); } catch { /* as written */ }
    return P.startsWith(c, ws) ? P.relativize(ws, c) || "." : cwd;
  }

  /** The clean environment every child starts with: a short PATH, the home, UTF-8, then the run's and the sandbox's. */
  #childEnv(env: Env): Env {
    return Object.assign(Object.create(null) as Env, { PATH: BASE_PATH, HOME: userHome(), LANG: "C.UTF-8", LC_ALL: "C.UTF-8" }, env, this.sandbox.env());
  }

  /** Everything before the start: the checks, the sandbox's argv and descriptors, and process.started. */
  async #prepare(
    exe: Executable, args: readonly string[], cwd: string, { env = {}, grants = NO_GRANTS, askFirst = false, lookup, beforeStart }: RunOptions, more: Fields = {}, by?: Origin,
    quiet = false,
  ): Promise<Prepared> {
    if (askFirst && exe.name !== "git") throw new RangeError("only git is asked to end before it is killed, not " + exe.name);
    const { sandbox } = this;
    const refused = (e: unknown): void => {
      if (e instanceof OperationException) this.#publish("process.refused", { executable: exe.name, path: exe.path, reason: e.message });
    };
    sandbox.mustRun(exe.name);
    checkArgs(args);
    checkEnv(env);
    try { exe.verify(); }
    catch (e) {
      if (!quiet) refused(e);
      throw e;
    }
    const argv = [exe.launchPath, ...args], childEnv = this.#childEnv(env);
    let launch: Launch;
    try { launch = await sandbox.prepare(argv, cwd, grants, childEnv, this.beforeOpen); }
    catch (e) {
      refused(e);
      throw e;
    }
    // The sandbox took a while: a call that was cancelled meanwhile starts nothing, and says nothing of a process.
    if (Cancel.cancelled()) {
      launch[Symbol.dispose]();
      launch.receipt?.[Symbol.dispose]();
      throw interrupted(exe.name);
    }
    // Here nobody has heard of a process yet; it is asked again right before the start.
    try { beforeStart?.(); }
    catch (e) {
      launch[Symbol.dispose]();
      launch.receipt?.[Symbol.dispose]();
      throw e;
    }
    this.#publish("process.started", {
      executable: exe.name, path: exe.path, cwd: this.cwdShown(cwd), sandbox: sandbox.mechanism, network: grants.network, loopback: grants.loopback,
      ...more, args: more["args"] ?? [...args], ...forLookup(lookup),
    }, by);
    return { exe, argv, cwd, env: childEnv, grants, launch, askFirst, lookup, beforeStart };
  }

  /** Starts a prepared run, which `end` then finds; JHarness's copies of the descriptors are closed once the child has started. */
  #start(run: Prepared, pipeStdin: boolean, merge: boolean, background?: string): { c: Child; stops: Stop } {
    try {
      using launch = run.launch;
      this.beforeStart();
      if (this.#ended) throw new Error("the session is ending");
      if (Cancel.cancelled()) throw interrupted(run.exe.name);
      // Again, as the sandbox took a while, and every process in the workspace goes on meanwhile. No wait from here to the start.
      if (run.grants.checked) stillChecked(run.grants.checked);
      run.beforeStart?.();
      run.exe.verify();
      const c = new Child(launch.argv, { cwd: run.cwd, env: run.env, pipeStdin, merge, descriptors: launch.descriptors,
        ownGroup: run.askFirst && !this.#wraps });
      const stops = new Stop(async gaveUp => {
        if (run.askFirst) return askThenKill(c, this.sandbox.wrappers(run.grants), { gaveUp, ...c.endedFor !== null && { asking: ASKED_SHORT } });
        await c.killTree(this.#wraps);
        return true;
      });
      this.#running.set(c, stops);
      this.#watchMemory(c, run, stops);
      const changes = !["git", "rg"].includes(run.exe.name) && !run.grants.noWorkspace;
      void c.ended.then(() => {
        this.#running.delete(c);
        if (changes) this.onChanges();
      });
      return { c, stops };
    } catch (e) {
      // Spec 163: a child that could not start (its folder deleted under the agent, say) still ends its process.started, saying why.
      const stopped = e instanceof Interrupted, why = stopped ? e.message : `cannot start ${run.exe.name}: ${(e as Error).message}`;
      this.#publish("process.completed", {
        ...background === undefined ? {} : { process: background }, executable: run.exe.name, exitCode: -1, durationMs: 0, timedOut: false,
        ...stopped && { cancelled: true }, output: "", outputTruncated: false, error: why, ...forLookup(run.lookup),
      });
      throw stopped ? e : new Error(why, { cause: e });
    }
  }

  /** Spec 247: in a container with a memory limit it may be ended before that is reached. */
  #watchMemory(c: Child, { exe }: Prepared, stops: Stop): void {
    const by = this.#origin(), watched = memoryWatch.add({
      name: exe.name, pid: c.pid,
      tell: notice => this.#publish("session.log_notice", { notice }, by),
      end: (e: Ended) => {
        if (!c.alive || stops.begun) return;
        c.endedFor = e.reason;
        void stops.stop().catch(() => {}); // whoever waits for the run stops it again
        this.#publish("memory.stopped", { ...e }, by);
      },
    });
    // Before anybody else hears of its end.
    void c.ended.then(() => {
      const bySystem = watched.over();
      if (!c.killed && c.exitCode === 137) c.endedFor = bySystem;
    });
  }

  /** The secrets that are never shown: the run's own, and the proxy password, which children get in their proxy URL. */
  #hidden(secrets: readonly string[] = []): string[] {
    const route = this.sandbox.route();
    return route === null ? [...secrets] : [...secrets, route.password];
  }

  /**
   * Waits for its end: whether it had to be stopped for taking too long, and its later end when it isn't gone. A cancelled call stops it and calls `stopped`; nothing cuts
   * that short.
   */
  async #wait({ c, stops, run: { exe, argv } }: Begun, timeoutMs: number, stopped: () => void | Promise<void>): Promise<{ timedOut: boolean; goesOn: Promise<void> | null }> {
    const signal = Cancel.current();
    let stop = (): void => {};
    const cancelled = new Promise<void>(done => { stop = done; });
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop);
    try {
      const inTime = await this.waiting(Promise.race([c.ended, cancelled]), argv.slice(1), timeoutMs);
      const gone = c.alive || stops.begun ? await stops.stop() : true;
      if (signal?.aborted) {
        await stopped();
        throw gone ? interrupted(exe.name) : new StoppedRunning(exe.name, stops.end);
      }
      // The first end counts: its time may run out while it goes for want of memory.
      return { timedOut: !inTime && c.endedFor === null, goesOn: gone ? null : stops.end };
    } finally { signal?.removeEventListener("abort", stop); }
  }

  /**
   * Prepares and starts a program. Spec 247: where children share a container's /proc, bubblewrap doesn't get to the program when a process or thread that it
   * should cover ends just then. That is no run, and its exit code, which rg and git have for "nothing found", is no answer. So it is waited for here, before
   * anybody reads the output: the start is made again with a new list, and after STARTS of them it fails.
   */
  async #begin(prepare: () => Promise<Prepared>, pipeStdin: boolean, merge: boolean, background?: string): Promise<Begun> {
    for (let i = 1; ; i++) {
      const run = await prepare();
      using receipt = run.launch.receipt;
      const t0 = performance.now(), { c, stops } = this.#start(run, pipeStdin, merge, background), { covers } = run.launch;
      const output = receipt === null ? null : await c.notStarted(receipt, () => !this.#ended && !Cancel.cancelled());
      // It may have ended by now, and `#running` have forgotten it.
      if (output === null) return { run, c, stops, t0 };
      c.drop();
      await c.stdin?.end();
      this.#publish("process.completed", {
        ...background === undefined ? {} : { process: background }, executable: run.exe.name, exitCode: -1, durationMs: Math.floor(performance.now() - t0), timedOut: false,
        output, outputTruncated: false, error: "the program didn't start", ...forLookup(run.lookup),
      });
      const lost = lostCover(covers, output);
      if (!lost || i >= STARTS) throw new OperationException(`cannot run ${run.exe.name}: ${lost ? CHURN : output}`);
    }
  }

  /** Runs a program to its end, with stdout and stderr together. */
  async run(exe: Executable, args: readonly string[], cwd: string, timeoutMs: number, o: RunOptions = {}): Promise<ProcessResult> {
    const { grants, secrets, filter, shown, shownArgs } = o;
    const begun = await this.#begin(() => this.#prepare(exe, args, cwd, o, { ...grants?.userTemp && { userTemp: true }, ...shownArgs && { args: [...shownArgs] } }),
      false, true), { run, c, t0 } = begun, ms = (): number => Math.floor(performance.now() - t0);
    o.onStart?.();
    const capture = new Capture(this.outputChars);
    const reader = readingText(c.stdout, new StreamRedactor(this.#hidden(secrets)),
      filter ? async s => { capture.keep(await filter.feed(s)); } : s => capture.keep(s), filter && (() => capture.keep(filter.end())));
    // Spec 103, AC-10: a process stopped by Esc is logged as stopped, with what it printed, like every other end.
    const { timedOut, goesOn } = await this.#wait(begun, timeoutMs, async () => {
      reader.stop();
      const r = capture.result(-1, false, ms()), output = await forEvent(r, shown);
      this.#publish("process.completed", {
        executable: exe.name, exitCode: -1, durationMs: r.durationMs, timedOut: false, cancelled: true, output, outputTruncated: r.fullTruncated,
        ...forLookup(o.lookup),
      });
    });
    await finished(reader);
    const why = c.endedFor;
    if (why !== null) capture.add(lastLine(why));
    const r = capture.result(timedOut ? -1 : why !== null ? 137 : filter?.exitCode(c.exitCode) ?? c.exitCode, timedOut, ms()), output = await forEvent(r, shown);
    this.#publish("process.completed", {
      executable: exe.name, exitCode: r.exitCode, durationMs: r.durationMs, timedOut, output, outputTruncated: r.fullTruncated, ...why !== null && { reason: why },
      ...forLookup(o.lookup),
    });
    if (goesOn) throw new StillRunning(exe.name, goesOn);
    if (why !== null) return { ...r, endedFor: why };
    return r.exitCode === 0 || timedOut ? r : { ...r, unlisted: this.#unlisted(run, r.full) };
  }

  /**
   * Spec 216: as `run`, with standard output and the error stream read apart. The events are the same: process.completed's output
   * is the error stream, then the standard output as text.
   *
   * @param each spec 229: for output of any length, gets all of standard output, redacted, in pieces as it comes; the result keeps
   *   only its start
   */
  async runSeparate(exe: Executable, args: readonly string[], cwd: string, timeoutMs: number, o: RunOptions = {}, each?: (b: Buffer) => void): Promise<Separate> {
    const begun = await this.#begin(() => this.#prepare(exe, args, cwd, o), false, false), { c, t0 } = begun, ms = (): number => Math.floor(performance.now() - t0);
    const secrets = this.#hidden(o.secrets), keep = each ? STREAMED_KEPT : FULL_OUTPUT_CHARS;
    const pieces: Buffer[] = [];
    let size = 0, cut = false;
    const take = (b: Buffer): void => {
      const room = keep - size;
      cut ||= b.length > room;
      // A copy: a slice would keep the whole piece.
      if (room > 0) pieces.push(Buffer.from(b.subarray(0, room)));
      size += Math.min(room, b.length);
      each?.(b);
    };
    // Redacted as run()'s is, before the cap cuts it. It is read as bytes, so the redactor sees each byte as one ISO-8859-1
    // character and each secret as its UTF-8 bytes.
    const redactor = new StreamRedactor(secrets.map(s => Buffer.from(s).toString("latin1")));
    let failed = false;
    const out = reading(c.stdout, b => take(redactor.none ? Buffer.from(b) : Buffer.from(redactor.feed(Buffer.from(b).toString("latin1")), "latin1")),
      () => { try { take(Buffer.from(redactor.finish(), "latin1")); } catch { failed = true; } });
    const said = new Capture(FULL_OUTPUT_CHARS), err = readingText(c.stderr!, new StreamRedactor(secrets), s => said.keep(s));
    const { timedOut, goesOn } = await this.#wait(begun, timeoutMs, () => {
      out.stop();
      err.stop();
      this.#publish("process.completed", {
        executable: exe.name, exitCode: -1, durationMs: ms(), timedOut: false, cancelled: true, output: "", outputTruncated: false, ...forLookup(o.lookup),
      });
    });
    const [whole] = await Promise.all([finished(out), finished(err)]);
    const why = c.endedFor;
    if (why !== null) said.add(lastLine(why));
    const exitCode = timedOut ? -1 : why !== null ? 137 : c.exitCode, durationMs = ms(), stdout = Buffer.concat(pieces), stderr = said.result(0, false, 0).full;
    const shown = stderr + stdout.toString();
    this.#publish("process.completed", {
      executable: exe.name, exitCode, durationMs, timedOut, output: shown.slice(0, FULL_OUTPUT_CHARS), outputTruncated: cut || shown.length > FULL_OUTPUT_CHARS,
      ...why !== null && { reason: why }, ...forLookup(o.lookup),
    });
    if (goesOn) throw new StillRunning(exe.name, goesOn);
    return { exitCode, stdout, stdoutCut: each ? !whole || failed : cut, stderr, timedOut, durationMs, ...why !== null && { endedFor: why } };
  }

  /**
   * Spec 197 (D-227): the paths a failed run's output names that its child's root doesn't hold, in a process.unlisted event so the
   * user sees which folder to add to processes.readable.
   */
  #unlisted({ exe, argv, cwd, grants, env }: Prepared, output: string): string[] {
    let paths: string[];
    try { paths = this.sandbox.unlisted(argv, cwd, grants, env, output); }
    catch { return []; } // a hint, not worth failing the run's result for
    if (paths.length > 0) this.#publish("process.unlisted", { executable: exe.name, setting: "processes.readable", paths });
    return paths;
  }

  /** Starts a program in the OS sandbox with pipes, for a process that keeps running, such as a stdio MCP server (spec 037). */
  async start(exe: Executable, args: readonly string[], cwd: string, o: Omit<RunOptions, "askFirst" | "lookup" | "beforeStart" | "onStart" | "filter" | "shown" | "shownArgs"> = {}): Promise<Live> {
    const { grants, secrets } = o;
    const { run, c } = await this.#begin(() => this.#prepare(exe, args, cwd, o, grants?.userTemp ? { userTemp: true } : {}, undefined, true), true, false);
    return new Live(c, exe.name, this.#wraps, this.#hidden(secrets), {
      hides: hides(run.launch.hidden), failed: err => { this.#unlisted(run, err); }, ended: body => this.#publish("process.completed", body),
    });
  }

  /** Spec 092: starts a program in the OS sandbox in the background, as `run` would run it, and returns at once. */
  async startBackground(id: string, exe: Executable, args: readonly string[], cwd: string, o: BackgroundOptions): Promise<Background> {
    const given = o.grants ?? NO_GRANTS, by = this.#origin();
    // Spec 093: a served port is checked, and on Linux listened on, before anything starts.
    this.sandbox.mustRun(exe.name);
    const served = given.serves === 0 ? null : await this.#serve(given);
    try {
      const { c } = await this.#begin(() => this.#prepare(exe, args, cwd, { env: o.env ?? {}, grants: served?.grants ?? given },
        { process: id, background: true, ...given.userTemp ? { userTemp: true } : {}, ...given.serves === 0 ? {} : { serves: given.serves } }, by), false, true, id);
      return new Background(c, given.serves, o.keepChars, this.#hidden(), this.#wraps, b => {
        served?.close();
        // Under the agent that started it, whichever turn is running now.
        this.#publish("process.completed", {
          executable: exe.name, process: id, exitCode: b.exitCode, durationMs: b.durationMs, timedOut: false, stopped: b.stopped,
          output: b.tail(FULL_OUTPUT_CHARS), outputTruncated: b.total > FULL_OUTPUT_CHARS, ...b.endedFor !== null && { reason: b.endedFor },
        }, by);
        o.onExit?.(b);
      });
    } catch (e) {
      served?.close();
      throw e;
    }
  }
  /** A served port's grants, and on Linux the listener and the socket's folder, closed when the process ends. */
  async #serve(grants: Grants): Promise<{ grants: Grants; close(): void }> {
    const port = grants.serves;
    if (!this.#wraps) {
      await checkFree(port);
      return { grants, close: () => {} };
    }
    const dir = mkdtempSync(P.resolve(P.parent(this.sandbox.policy.tmp)!, "serve-")), socket = P.resolve(dir, "s");
    const gone = (): void => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* the session's folder goes at its end anyway */ } };
    try {
      const f = await PortForward.open(port, socket);
      return { grants: { ...grants, serveSocket: socket }, close: () => { f.close(); gone(); } };
    } catch (e) {
      gone();
      throw e;
    }
  }

  /**
   * Runs `attempt` and runs it again, up to PROXY_ATTEMPTS times in all, while it fails and `refused` says the sandbox refused its
   * connection to the proxy port. Seatbelt does this now and then on macOS (spec 019). All runs share `timeoutMs`; a run that timed
   * out or succeeded is never repeated. Each retry emits process.retried.
   */
  async retryingProxyRefusals(
    executable: string, timeoutMs: number, refused: (r: ProcessResult) => boolean, attempt: (timeoutMs: number) => Promise<ProcessResult>,
  ): Promise<ProcessResult> {
    const deadline = performance.now() + timeoutMs;
    let r = await attempt(timeoutMs);
    for (let n = 2; n <= PROXY_ATTEMPTS; n++) {
      const left = Math.floor(deadline - performance.now());
      if (r.exitCode === 0 || r.timedOut || !refused(r) || left < MIN_RETRY_TIME) break;
      this.#publish("process.retried", { executable, attempt: n, attempts: PROXY_ATTEMPTS, reason: "proxy-connect-refused", remainingMs: left });
      r = await attempt(left);
    }
    return r;
  }
}
/** A program that was started, how to end it, and when it started. */
interface Begun { readonly run: Prepared; readonly c: Child; readonly stops: Stop; readonly t0: number }
interface Prepared {
  readonly exe: Executable;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Env;
  readonly grants: Grants;
  readonly launch: Launch;
  readonly askFirst: boolean;
  readonly lookup: string | undefined;
  readonly beforeStart: (() => void) | undefined;
}

interface LiveEvents {
  hides(file: string): boolean;
  /** It ended by itself, failing, with this on stderr. */
  failed(err: string): void;
  ended(body: Fields): void;
}
/**
 * A long-running child with its stdin and stdout as pipes, such as a stdio MCP server (spec 037, D-076); stderr keeps its last
 * 4 KB for error messages.
 */
export class Live {
  readonly #c: Child;
  readonly #name: string;
  readonly #wrapped: boolean;
  readonly #err: Reading;
  readonly #on: LiveEvents;
  readonly #t0 = performance.now();
  #said = "";
  #closed: Promise<void> | null = null;
  readonly stdin: Stdin;
  /** Read it to its end before `close`, which ends it. */
  readonly stdout: ReadableStream<Uint8Array>;
  readonly #closeOut: () => Promise<void>;

  /**
   * @param wrapped whether the process is the bubblewrap that runs the program
   * @param secrets never shown in `stderr`, which start errors quote (spec 193)
   */
  constructor(c: Child, name: string, wrapped: boolean, secrets: readonly string[], on: Partial<LiveEvents> = {}) {
    this.#c = c;
    this.#name = name;
    this.#wrapped = wrapped;
    this.#on = { hides: () => false, failed: () => {}, ended: () => {}, ...on };
    this.stdin = c.stdin!;
    const out = owned(c.stdout);
    [this.stdout, this.#closeOut] = [out.stream, out.close];
    // The last 4 KB, cut only after secrets were replaced.
    this.#err = readingText(c.stderr!, new StreamRedactor(secrets), s => { this.#said = lastOf(this.#said + s, 4096); });
  }
  get alive(): boolean { return this.#c.alive; }
  /** Spec 166: for watching its tree's memory and CPU time (`descendants`); never for signalling. */
  get pid(): number { return this.#c.pid; }
  /**
   * Spec 225: whether the OS sandbox this process runs in hides `file` from it, so the host doesn't hand it the content either.
   * What its sandbox was built with when it started: the same for as long as it runs.
   */
  hides(file: string): boolean { return this.#on.hides(file); }
  /** The last 4 KB the process wrote to stderr, and why it was ended for want of memory. */
  get stderr(): string { return this.endedFor === null ? this.#said : this.#said + (this.#said === "" || this.#said.endsWith("\n") ? "" : "\n") + lastLine(this.endedFor); }
  get endedFor(): string | null { return this.#c.endedFor; }

  /**
   * Waits for the process to end and for its stderr to be read to the end (spec 153): its exit code (128 + N when signal N killed
   * it), or -1 if it is still running.
   */
  async awaitExit(timeoutMs: number): Promise<number> {
    const end = performance.now() + timeoutMs;
    if (!await within(this.#c.ended, timeoutMs)) return -1;
    await within(this.#err.done, Math.max(1, end - performance.now()));
    return this.#c.exitCode;
  }

  /** Stops the process if it still runs and records its end in process.completed, once. */
  close(): Promise<void> { return this.#closed ??= this.#close(); }
  async #close(): Promise<void> {
    const c = this.#c;
    if (c.alive) await c.killTree(this.#wrapped);
    else if (c.exitCode !== 0 && c.endedFor === null) {
      // It ended by itself, failing: an MCP or language server that couldn't start, perhaps for a folder its root lacks.
      await within(this.#err.done, 200);
      this.#on.failed(this.#said);
    }
    await this.stdin.end();
    await this.#closeOut(); // whoever stopped reading left it open
    if (!await within(this.#err.done, 200)) this.#err.stop();
    this.#on.ended({
      executable: this.#name, exitCode: c.exitCode, durationMs: Math.floor(performance.now() - this.#t0), timedOut: false, output: "", outputTruncated: false,
      ...c.endedFor !== null && { reason: c.endedFor },
    });
  }
}
/** What comes out of a pipe, which is closed at its end, when nobody wants the rest, or by `close`: then the stream ends. */
function owned(fd: number): { stream: ReadableStream<Uint8Array>; close: () => Promise<void> } {
  const r = Bun.file(fd).stream().getReader();
  let open = true, to!: ReadableStreamDefaultController<Uint8Array>;
  const close = async (): Promise<void> => {
    if (!open) return;
    open = false;
    await r.cancel().catch(() => {}); // Bun lets go of it before its number may be another's
    closeSync(fd);
    try { to.close(); } catch { /* cancelled, or failed */ }
  };
  const stream = new ReadableStream<Uint8Array>({
    start(c) { to = c; },
    async pull() {
      try {
        const { done, value } = await r.read();
        if (done) await close();
        else if (open) to.enqueue(value);
      } catch (e) {
        to.error(e);
        await close();
      }
    },
    cancel: close,
  });
  return { stream, close };
}

/**
 * Spec 092: a child that keeps running in the background, such as a dev server. Its stdout and stderr go into one buffer that keeps
 * the latest characters, with secrets replaced as they arrive; stdin is empty. When it ends, by itself or by `stop`,
 * process.completed carries its id as `process`.
 */
export class Background {
  readonly #c: Child;
  readonly #wrapped: boolean;
  readonly #t0 = performance.now();
  #out = "";
  #dropped = 0;
  #exitCode: number | null = null;
  stopped = false;
  /** Settles after its end was published and its watcher told. */
  readonly ended: Promise<void>;

  /** @param serves the port it serves on the user's computer (spec 093), or 0 */
  constructor(c: Child, readonly serves: number, keepChars: number, secrets: readonly string[], wrapped: boolean, onExit: (b: Background) => void) {
    this.#c = c;
    this.#wrapped = wrapped;
    // A secret split across two reads is replaced once whole, before the buffer drops its oldest characters (spec 193).
    const reader = readingText(c.stdout, new StreamRedactor(secrets), s => {
      this.#out += s;
      const cut = this.#out.length - keepChars;
      if (cut <= keepChars / 2) return;
      this.#out = this.#out.slice(cut);
      this.#dropped += cut;
    });
    this.ended = c.ended.then(() => finished(reader)).then(() => {
      this.#exitCode = this.stopped ? -1 : c.exitCode;
      if (this.endedFor !== null) this.#out += (this.#out === "" || this.#out.endsWith("\n") ? "" : "\n") + lastLine(this.endedFor);
      onExit(this);
    });
    this.ended.catch(() => {}); // for a watcher that fails: `stop` tells its caller
  }
  get alive(): boolean { return this.#c.alive; }
  /** Why it was ended for want of memory, or null; also when it was stopped. */
  get endedFor(): string | null { return this.stopped ? null : this.#c.endedFor; }
  /** The exit code once it ended (-1 when stopped), else null. */
  get exitCode(): number | null { return this.#exitCode; }
  get durationMs(): number { return Math.floor(performance.now() - this.#t0); }
  /** Every character it printed so far, including those no longer kept. */
  get total(): number { return this.#dropped + this.#out.length; }
  /** The offset of the first character still kept. */
  get first(): number { return this.#dropped; }
  /** Up to `max` characters from offset `from`, or from the first one kept if that is later. */
  read(from: number, max: number): string {
    const at = Math.max(from, this.#dropped) - this.#dropped;
    return this.#out.slice(at, at + max);
  }
  /** The last `max` characters. */
  tail(max: number): string { return lastOf(this.#out, max); }

  /** Stops it and every process it started; returns once it ended. */
  async stop(): Promise<void> {
    if (this.alive) {
      this.stopped = true;
      await this.#c.killTree(this.#wrapped);
    }
    await this.ended;
  }
}
