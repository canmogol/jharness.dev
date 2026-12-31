// The host's side of the engine: one locked process for each run, watched from outside and stopped by killing it.
//
// Walls, from the outside in: bubblewrap (own user, pid, network, mount, ipc, uts and cgroup namespaces; no files but the
// program and its libraries, read-only; an empty environment), a cgroup with a hard memory limit, two seccomp filters, and
// last a bare context. Only frames of text cross, and every one is checked here.
import { accessSync, closeSync, constants, openSync, readFileSync, readSync, realpathSync, statSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FileSink, Subprocess } from "bun";
import * as Environment from "../events/environment.ts";
import type { Fields } from "../events/json.ts";
import * as Kin from "../events/kin.ts";
import { inMb, limitNow, OWN as KEPT, type MemoryLimit } from "../events/memorylimit.ts";
import { memoryWatch, type Ended } from "../events/memorywatch.ts";
import { VERSION } from "../events/version.ts";
import { usage } from "./mac.ts";
import { outer } from "./seccomp.ts";
import { frame, Kind, MAX_DONE, MAX_FRAME, MAX_RESULT, MAX_SMALL, MB, texts, type Done, type Job } from "./wire.ts";

export interface Limits { memory: number; heap: number; cpuMs: number; wallMs: number; output: number; errors: number }

const profile = (memory: number, heap: number, cpu: number, wall: number): Limits =>
  ({ memory: memory * MB, heap: heap * MB, cpuMs: cpu * 1000, wallMs: wall * 1000, output: 256 << 10, errors: 256 << 10 });
/** The three profiles of product/tech-stack.md. */
export const PROFILES = { main: profile(512, 256, 30, 900), subagent: profile(256, 128, 30, 900), plugin: profile(128, 64, 2, 60) };

export function validate(l: Limits): Limits {
  for (const [k, v] of Object.entries(l)) if (!Number.isFinite(v) || v <= 0) throw new Error(`the limit ${k} is missing or out of range`);
  if (l.heap > l.memory || l.memory < 64 * MB) throw new Error("the memory limits are out of range");
  return l;
}

/** A run's wall clock, without the time its host calls mark as waiting for the user or a subagent. Pauses may nest. */
export class Clock {
  #paused = 0;
  #since = 0;
  #depth = 0;
  readonly #start = performance.now();
  /**
   * How long a stopped run waits for the call under way. Calls end by themselves when their run does; this is for one that doesn't notice. The host gives more
   * to one that has something to say then, such as what git left.
   */
  endMs = 2000;
  /** Called when that wait ran out: what the run's end has to say of the call, which goes on without its run. */
  unheard: () => Fields = () => ({});
  pause(): void { if (this.#depth++ === 0) this.#since = performance.now(); }
  resume(): void { if (this.#depth > 0 && --this.#depth === 0) this.#paused += performance.now() - this.#since; }
  get isPaused(): boolean { return this.#depth > 0; }
  get wall(): number {
    const now = performance.now();
    return now - this.#start - this.#paused - (this.#depth > 0 ? now - this.#since : 0);
  }
}

/** Answers one api call with JSON: {"value": string} or {"error": string}. A run that is stopped doesn't wait for it. */
export type Host = (method: string, args: (string | null)[], clock: Clock, signal: AbortSignal) => string | Promise<string>;

export interface Result {
  status: "ok" | "error" | "limit" | "cancelled" | "failed";
  value: string | null;
  error: string;
  line: number;
  limit: string;
  output: string;
  ms: number;
  cpuMs: number;
  /** Most memory the worker had in use, files included, as far as the watcher saw. */
  peakMB: number;
  /** No worker started, so none of the code ran. */
  unstarted?: true;
  /** What it held when it was ended for want of memory in the container. */
  memory?: Ended;
}

export interface Options {
  /** A fresh context in the same process, instead of a fresh process for each run. */
  reuse?: boolean;
  /** Start the next worker as soon as one is taken. */
  spare?: boolean;
  /** Told once, in a sentence for the user, when something the engine wants from the system is missing. */
  onNotice?: (notice: string) => void;
  /** Why the system lets no engine start, when that is known: a run that gets none says it. */
  without?: string | null;
  /** For tests: how long a process may take to start. */
  startMs?: number;
  /** For tests and measurements only. */
  cgroup?: "scope" | "none";
  /** Another program than systemd-run, for a test of a system without it. */
  scopeProgram?: string;
  bare?: boolean;
  owned?: boolean;
  env?: Record<string, string>;
  /** For tests, which run in Bun itself: the engine's program. */
  program?: string;
  /** For tests: another version than this program's own. */
  version?: string;
}

/** What one run gets: the block, and what is defined before it. */
export interface Block extends Partial<Pick<Job, "functions" | "helpers" | "skillHelpers">> { code: string }

const MAC = process.platform === "darwin";
const NAME = "jharness-engine", BUILT = Bun.main.startsWith("/$bunfs/");
/** Found at the start: when an update has replaced this program, Linux names the old file, which is gone. */
const OWN = ((): string => { try { return realpathSync(process.execPath); } catch { return process.execPath; } })();

/** This program's own file by its real path, or null when it isn't a built one. */
export const ownProgram = (): string | null => BUILT ? OWN : null;
/** The worker's program: the one beside this one, and no other. */
export function program(): string[] { return [join(dirname(OWN), NAME)]; }

/** Installs the newest release for this user, in ~/.local/bin. */
export const INSTALLER = "curl -fsSL https://github.com/canmogol/jharness.dev/releases/latest/download/install.sh | sh";
/** Whether a folder is one of Homebrew's for JHarness, which only `brew` changes. */
export const isHomebrews = (folder: string): boolean => /\/Cellar\/jharness\//.test(folder + "/");
/** What installs both programs again. Homebrew's lie in its Cellar, and the installer would only put others beside them. */
const again = (folder: string): string => isHomebrews(folder) ? "brew reinstall jharness" : INSTALLER;

/**
 * How many bytes a program must have at least for what the system loads of it, or 0 where its headers don't say. A file that a full disk or a broken download cut short
 * still starts like a whole one, and the system runs it until it reaches what is missing.
 * @param head the file's first bytes
 */
export function neededSize(head: Buffer): number {
  const long = (at: number): number => Number(head.readBigUInt64LE(at));
  let most = 0;
  try {
    if (head.toString("latin1", 0, 4) === "\x7fELF") {
      for (let i = 0, at = long(32); i < head.readUInt16LE(56); i++, at += head.readUInt16LE(54)) most = Math.max(most, long(at + 8) + long(at + 32));
    } else if (head.toString("hex", 0, 4) === "cffaedfe") {
      const SEGMENT = 0x19;
      for (let i = 0, at = 32; i < head.readUInt32LE(16); i++, at += head.readUInt32LE(at + 4))
        if (head.readUInt32LE(at) === SEGMENT) most = Math.max(most, long(at + 40) + long(at + 48));
    }
  } catch { /* more headers than were read: what they said so far holds */ }
  return most;
}

/** What is wrong with the engine's file, or null when it looks right. @param ran whether an engine was there when the session began */
export function fault(path: string, ran: boolean): string | null {
  const folder = dirname(path), wrong = (what: string): string => `${path} ${what}. This installs both programs again: ${again(folder)}`;
  // Its first bytes, when it can be read; what may be run needn't be. Without waiting, should it be a pipe.
  const head = Buffer.alloc(32 << 10);
  let read = 0;
  try {
    const f = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try { read = readSync(f, head, 0, head.length, 0); } finally { closeSync(f); }
  } catch { /* what follows says why */ }
  let s;
  try { s = statSync(path, { throwIfNoEntry: false }); }
  catch (e) { return wrong(`can't be reached (${(e as NodeJS.ErrnoException).code})`); } // a link that loops, or leads into a closed folder
  if (!s) return ran ? `${NAME} isn't in ${folder} any more: JHarness was updated or removed while it ran. Start it again; jharness --resume goes on with the session`
    : `${NAME} is missing in ${folder}. JHarness is two programs, jharness and ${NAME}, which must lie side by side. This installs both: ${again(folder)}`;
  if (!s.isFile()) return wrong(s.isDirectory() ? "is a folder, not a program" : "isn't a program");
  try { accessSync(path, constants.X_OK); } catch { return wrong("isn't executable"); }
  if (read === 0 && s.size > 0) return null;
  // ELF for this processor, or Mach-O, for one processor or several.
  const fits = MAC ? ["cffaedfe", "cafebabe"].includes(head.toString("hex", 0, 4))
    : head.toString("latin1", 0, 4) === "\x7fELF" && head.readUInt16LE(18) === (process.arch === "x64" ? 0x3e : 0xb7);
  if (!fits) return wrong("isn't a program for this system");
  const needed = neededSize(head.subarray(0, read));
  return s.size < needed ? wrong(`is cut short: it has ${s.size} bytes of at least ${needed}`) : null;
}
/** For an engine that looks right and doesn't start: once may be a busy machine, always is another program or a damaged one. */
const notStarted = (path: string): string => `the engine's process did not start. If this goes on, ${path} may be damaged; this installs both programs again: `
  + again(dirname(path));

/** Why no engine can start beside this program, or null. From source there is none beside Bun, and the tests name one. */
export const lacksEngine = (): string | null => BUILT ? fault(program()[0]!, false) : null;

/** What to tell the user of an engine that isn't this program's version. `said` comes from that engine: only a version is shown of it. */
export function otherVersion(said: string, own: string, path: string): string {
  const its = /^\d[\w.-]{0,40}$/.test(said) ? `is version ${said}` : "doesn't say its version";
  return `${NAME} in ${dirname(path)} ${its}, and this jharness is version ${own}. They may not fit each other. If JHarness was updated while it ran, start it again;`
    + ` otherwise install both again: ${again(dirname(path))}`;
}

/** The shared libraries this process itself was loaded with; the worker is made by the same Bun and needs the same. */
function libraries(): string[] {
  const l = new Set<string>();
  for (const m of readFileSync("/proc/self/maps", "utf8").matchAll(/ (\/\S+\.so[.\d]*)$/gm)) {
    if (/\/(ld-linux-[\w-]+|libc|libm|libdl|libpthread)\.so/.test(m[1]!)) l.add(m[1]!);
  }
  return [...l];
}

let bwrapArgs: string[] | null = null;
function sandbox(): string[] {
  if (bwrapArgs) return bwrapArgs;
  // Not --as-pid-1: with it, bubblewrap 0.11.1 leaves the engine running when the host is killed.
  const a = ["--unshare-all", "--die-with-parent", "--new-session", "--clearenv", "--cap-drop", "ALL"];
  const libs = libraries();
  for (const lib of libs) a.push("--ro-bind", lib, lib);
  const loader = libs.find((x) => x.includes("ld-linux"));
  const known = process.arch === "x64" ? "/lib64/ld-linux-x86-64.so.2" : "/lib/ld-linux-aarch64.so.1"; // written into every program
  if (loader && loader !== known) a.push("--ro-bind", loader, known);
  const dirs = new Set(libs.map((x) => dirname(x)));
  for (const d of dirs) if (d.startsWith("/usr/")) a.push("--symlink", d, d.slice(4)); // the loader looks in /lib/... too
  bwrapArgs = a;
  return a;
}

/** Whether systemd makes scopes for this user: true until one failed and a plain try failed too. */
let scopes = true;
/** Tried after a start failed, as asking every time would cost more than it finds. */
async function askForScope(env: Record<string, string>): Promise<void> {
  try { scopes = await Bun.spawn(["systemd-run", "--user", "--scope", "--quiet", "--collect", "--", "true"], { env, stdio: ["ignore", "ignore", "ignore"], timeout: 5000 }).exited === 0; }
  catch { scopes = false; }
}
export const NO_SCOPE = "there is no systemd user session, so agent code runs without a hard memory limit; JHarness still watches its memory and stops it";
/** The same in a container with a memory limit, which is a hard one (spec 247). */
export const noScope = (l: MemoryLimit | null): string => l === null ? NO_SCOPE : "Agent code has no memory limit of its own from the system here. JHarness watches it, and "
  + (l.container ? `the container's limit of ${inMb(l.bytes)}` : `the limit of ${inMb(l.bytes)} on this session`) + " holds for all of it together.";
/** Spec 247: a run's heap limit where a container's memory has to do for JHarness too: never more than the settings say. */
export const heapWithin = (heap: number, l: MemoryLimit | null): number => l === null ? heap : Math.min(heap, Math.max(LEAST_HEAP, l.bytes - KEPT));
const LEAST_HEAP = 64 * MB;
/** More than Bun's own threads need; a script that got hold of the process could start any number. */
const MAX_THREADS = 64;

/** The outer filter in an unlinked file: bubblewrap reads it from a descriptor. */
function filterFile(): number {
  const name = `jharness-${process.pid}-${crypto.randomUUID()}.bpf`, own = Environment.get("XDG_RUNTIME_DIR");
  let path = join(own ?? "/tmp", name), w: number;
  // The variable may name the folder of a session that has ended, or of the system outside a container.
  try { w = openSync(path, "wx+", 0o600); }
  catch (e) { if (own === null || own === undefined) throw e; w = openSync(path = join("/tmp", name), "wx+", 0o600); }
  try {
    // At a place of its own, which leaves the descriptor at the start, where bubblewrap reads.
    const filter = outer();
    if (writeSync(w, filter, 0, filter.length, 0) !== filter.length) throw new Error("no room for the system call filter in " + path);
    return w;
  } catch (e) { closeSync(w); throw e; }
  finally { unlinkSync(path); }
}

const TICK = 10; // ms per clock tick in /proc/PID/stat; USER_HZ is 100 on x86-64 and ARM64

class Worker {
  readonly proc: Subprocess<"pipe", "pipe", "ignore">;
  readonly #in: FileSink;
  readonly #out: { read(): Promise<{ done: boolean; value?: Uint8Array | undefined }> };
  readonly #maxOutput: number;
  readonly #maxErrors: number;
  #have: Uint8Array[] = [];
  #size = 0;
  #state: "starting" | "doomed" | "ready" = "starting";
  /** Whether we have killed it. */
  #killed = false;
  pid = 0;
  /** With bubblewrap's two processes, for measuring. */
  pids: number[] = [];
  idleMB = 0;
  /** What to tell the user when the engine is another version's, once it is ready. */
  mismatch: string | null = null;
  readonly ready: Promise<void>;

  constructor(l: Limits, o: Options) {
    const jsc: Record<string, string> = {
      // The collector sizes its steps by this, so that garbage doesn't look like a full heap. It doesn't stop a script.
      BUN_JSC_forceRAMSize: String(2 * l.heap), BUN_JSC_useWasm: "0", BUN_JSC_useShadowRealm: "0",
      BUN_JSC_numberOfGCMarkers: "2", ...o.env,
    };
    this.#maxOutput = 3 * l.output + MAX_SMALL;
    this.#maxErrors = 3 * l.errors + MAX_SMALL;
    const systemd = o.scopeProgram ?? "systemd-run", prog = o.program ? [realpathSync(o.program)] : program(), cpu = o.reuse ? "" : "cpu=" + (Math.ceil(l.cpuMs / 1000) + 5);
    const direct = o.bare || MAC;
    let scoped = !direct && o.cgroup !== "none" && scopes;
    // systemd-run needs the user's bus; the worker itself gets nothing of this environment.
    const env: Record<string, string> = direct ? jsc : { PATH: "/usr/bin:/bin" };
    if (!direct) for (const k of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) {
      const v = Environment.get(k);
      if (v) env[k] = v;
    }
    let filter = -1;
    try {
      let argv: string[];
      if (o.bare) argv = [...prog, "nolock"];
      else if (MAC) argv = [...prog, cpu]; // it shuts itself in: mac.ts
      else {
        filter = filterFile();
        argv = ["bwrap", ...Kin.marked, ...sandbox(), "--seccomp", "3", "--ro-bind", prog[0]!, "/engine"];
        for (const [k, v] of Object.entries(jsc)) argv.push("--setenv", k, v);
        argv.push("--", "/engine", ...prog.slice(1), cpu);
      }
      Kin.starting();
      const start = (a: string[]): Subprocess<"pipe", "pipe", "ignore"> =>
        Bun.spawn(a, { stdio: ["pipe", "pipe", "ignore", ...filter < 0 ? [] : [filter]] as ["pipe", "pipe", "ignore"], env, cwd: "/" });
      if (scoped) {
        const scope = [systemd, "--user", "--scope", "--quiet", "--collect", "-p", `MemoryMax=${l.memory}`, "-p", "MemorySwapMax=0",
          "-p", `TasksMax=${MAX_THREADS}`, "-p", "OOMPolicy=continue", "--"];
        // Where the program is missing or broken, starting it throws, and nothing runs yet that could fail and be asked about.
        try { this.proc = start([...scope, ...argv]); }
        catch (e) {
          if (!["ENOENT", "EACCES", "ENOEXEC"].includes((e as { code?: string }).code ?? "")) throw e;
          scopes = scoped = false;
        }
      }
      this.proc ??= start(argv);
    } finally { if (filter >= 0) closeSync(filter); }
    Kin.started(this.proc.pid, this.proc.exited, () => !direct && Kin.foreign(this.proc.signalCode, this.#killed));
    this.#in = this.proc.stdin;
    this.#out = this.proc.stdout.getReader();
    this.ready = this.#start(o, scoped ? env : null, prog[0]!);
    this.ready.catch(() => {});
  }

  /** @param env what systemd was asked with, or null when it wasn't */
  async #start(o: Options, env: Record<string, string> | null, path: string): Promise<void> {
    const late = setTimeout(() => this.#force(), o.startMs ?? 15_000);
    try {
      // When a signal ends bubblewrap in the middle of its start, what it leaves holds the output open for ever. What came before the end is still read.
      const f = await Promise.race([this.read(), this.proc.exited.then(() => Bun.sleep(200)).then(() => null)]);
      const [, state, version] = /^(locked|not locked)(?: (.*))?$/s.exec(f?.text ?? "") ?? [], own = o.version ?? VERSION;
      if (f?.kind !== Kind.Ready || (!o.bare && state !== "locked")) throw new Error("the engine's process did not start");
      if (version !== own) this.mismatch = otherVersion(version ?? "", own, path);
      // bubblewrap stays as the parent, and its child is process 1 of the sandbox; the worker is that one's only child.
      this.pids = o.bare || MAC ? [this.proc.pid] : [this.proc.pid, ...below(this.proc.pid)];
      if (this.pids.length !== (o.bare || MAC ? 1 : 3)) throw new Error("the engine's process was not found");
      this.pid = this.pids.at(-1)!;
      this.idleMB = this.memory().own;
    } catch (e) {
      const doomed = this.#state === "doomed";
      this.#force();
      if (env && !doomed) await askForScope(env);
      throw e;
    } finally { clearTimeout(late); }
    const doomed = this.#state === "doomed";
    this.#state = "ready";
    if (doomed) this.kill();
  }

  /** The next frame, or null when the worker is gone or sent nonsense. */
  async read(): Promise<{ kind: Kind; text: string } | null> {
    const want = async (n: number): Promise<boolean> => {
      while (this.#size < n) {
        const { done, value } = await this.#out.read();
        if (done || !value) return false;
        this.#have.push(value);
        this.#size += value.length;
      }
      if (this.#have.length > 1) this.#have = [Buffer.concat(this.#have)];
      return true;
    };
    if (!(await want(5))) return null;
    const head = this.#have[0]!;
    const n = head[0]! | (head[1]! << 8) | (head[2]! << 16) | (head[3]! << 24);
    const kind: Kind = head[4]!; // or any other byte: the reader refuses it
    const most = kind === Kind.Call ? MAX_FRAME : kind === Kind.Done ? MAX_DONE : kind === Kind.Output ? this.#maxOutput
      : kind === Kind.Errors ? this.#maxErrors : MAX_SMALL;
    if (n < 0 || n > most) throw new Refused("a frame of " + (n >>> 0) + " bytes");
    if (!(await want(5 + n))) return null;
    const all = this.#have[0]!;
    const text = Buffer.from(all.buffer, all.byteOffset + 5, n).toString("utf8");
    this.#have = all.length > 5 + n ? [all.subarray(5 + n)] : [];
    this.#size -= 5 + n;
    return { kind, text };
  }

  /** Resolves when the worker has taken it, so that one that never reads can't fill the host's memory. */
  async send(kind: Kind, text: string): Promise<void> {
    try {
      void this.#in.write(frame(kind, text));
      await this.#in.flush();
    } catch { /* it has just died; the reader says so */ }
  }

  /** CPU time of all the worker's threads, the JIT's and the collector's included. */
  cpuMs(): number {
    if (MAC) return usage(this.pid)?.cpuMs ?? 0;
    try {
      const s = readFileSync(`/proc/${this.pid}/stat`, "utf8");
      const f = s.slice(s.lastIndexOf(")") + 2).split(" ");
      return (Number(f[11]) + Number(f[12])) * TICK;
    } catch { return 0; }
  }

  /**
   * All resident memory in MB, and the worker's own: without the pages of files, but with memory it could share with others,
   * which is a script's own doing. And its threads.
   */
  memory(): { all: number; own: number; threads: number } {
    if (MAC) {
      const u = usage(this.pid);
      return { all: (u?.resident ?? 0) / MB, own: (u?.footprint ?? 0) / MB, threads: 0 };
    }
    try {
      const s = readFileSync(`/proc/${this.pid}/status`, "utf8");
      const kb = (name: string): number => { const at = s.indexOf(`\n${name}:`); return at < 0 ? 0 : parseInt(s.slice(at + name.length + 2), 10); };
      return { all: kb("VmRSS") / 1024, own: (kb("RssAnon") + kb("RssShmem") + kb("VmSwap")) / 1024, threads: kb("Threads") };
    } catch { return { all: 0, own: 0, threads: 0 }; }
  }

  /** How the process ended, or "" while it runs. bubblewrap reports the worker's signal N as code 128 + N. */
  get ended(): string {
    if (this.proc.signalCode) return String(this.proc.signalCode);
    return this.proc.exitCode === null ? "" : this.proc.exitCode === 137 ? "SIGKILL" : "code " + this.proc.exitCode;
  }

  /**
   * Ends it for good. One that is still starting ends when it has started: bubblewrap, killed in the middle, can leave a
   * process behind that waits for ever. When this program ends before that, its guard ends it (process/guard.ts).
   */
  kill(): void {
    if (this.ended) return; // its number may be another process's by now
    if (this.#state === "ready") {
      if (this.pid !== this.proc.pid) signal(this.pid);
      this.#killed = true;
      this.proc.kill("SIGKILL");
    } else if (this.#state === "starting") {
      this.#state = "doomed";
      try { void Promise.resolve(this.#in.end()).catch(() => {}); } catch { /* it has just died */ }
    }
  }
  /** Ends one that didn't start in time, or didn't start right, with whatever it has started. */
  #force(): void {
    if (this.ended) return;
    if (!MAC) for (const p of below(this.proc.pid)) signal(p);
    this.#killed = true;
    this.proc.kill("SIGKILL");
  }
}
const signal = (pid: number): void => { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } };
/** The processes below one, parents first. */
function below(pid: number): number[] {
  try {
    const next = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").split(" ").filter((p) => p.trim() !== "").map(Number);
    return next.flatMap((p) => [p, ...below(p)]);
  } catch { return []; }
}

class Refused extends Error {}

type Stop = "cpu" | "wall" | "output" | "errors" | "heap" | "all" | "threads" | "memory" | "cancel";

/** One agent's engine. One run at a time; cancel() may be called whenever. */
export class Engine {
  readonly limits: Limits;
  readonly #o: Options;
  #next: Worker | null = null;
  #halt: ((why: Stop) => void) | null = null;
  #closed = false;
  #resting = false;

  constructor(limits: Limits, o: Options = {}) {
    this.limits = validate(limits);
    this.#o = { spare: true, ...o };
    if (this.#o.spare) this.#next = this.#worker();
  }

  /** Why the system lets no engine start, where that is found out only after this one was made. */
  set without(why: string | null) { this.#o.without = why; }
  /** A new process, or null when it can't be started; the run that needs it says why. */
  #worker(): Worker | null {
    try { return new Worker(this.#fitting(), this.#o); }
    catch { return null; }
  }
  /** The limits as they are for a run that starts now: a pod's memory may be changed while it runs. */
  #fitting(): Limits { return { ...this.limits, heap: heapWithin(this.limits.heap, limitNow()) }; }
  #noticed = false;
  /** Whether the engine's other version was named. */
  #told = false;
  /** Says once that the hard memory limit is missing. */
  #notice(): void {
    // Where nothing runs there is no memory to limit, and the reason has been told.
    if (this.#noticed || MAC || scopes || this.#o.without || this.#o.bare || this.#o.cgroup === "none") return;
    this.#noticed = true;
    // Then the container's limit, if there is one, is the only hard one for all that runs in this program.
    memoryWatch.start();
    this.#o.onNotice?.(noScope(limitNow()));
  }

  /** For measurements: the idle worker, once it is ready. */
  async idle(): Promise<{ pid: number; pids: number[]; idleMB: number }> {
    let w = this.#next ??= new Worker(this.#fitting(), this.#o);
    // The first may have failed for want of systemd; the second then does without.
    try { await w.ready; }
    catch { w = this.#next = new Worker(this.#fitting(), this.#o); await w.ready; }
    return { pid: w.pid, pids: w.pids, idleMB: w.idleMB };
  }

  /** Starts the process of the next run ahead of it, where one is wanted. */
  #ahead(): void { if (this.#o.spare && !this.#resting && !this.#closed) this.#next ??= this.#worker(); }
  /** No run comes for a while: ends the process that waits for one, until `wake`. A run meanwhile starts its own. */
  rest(): void {
    this.#resting = true;
    this.#next?.kill();
    this.#next = null;
  }
  wake(): void {
    this.#resting = false;
    if (!this.#halt) this.#ahead();
  }

  cancel(): void { this.#halt?.("cancel"); }

  close(): void {
    this.#closed = true;
    this.#halt?.("cancel");
    this.#next?.kill();
    this.#next = null;
  }

  check(code: string): Promise<Result> { return this.run(code, () => '{"error":"parsing only"}', true); }

  async run(block: string | Block, host: Host, parseOnly = false): Promise<Result> {
    const b = typeof block === "string" ? { code: block } : block;
    const l = this.#fitting(), t0 = performance.now(), clock = new Clock(), abort = new AbortController();
    const r: Result = { status: "failed", value: null, error: "", line: 0, limit: "", output: "", ms: 0, cpuMs: 0, peakMB: 0 };
    const output: string[] = [], printed = { output: 0, errors: 0 };
    let stage = "", why: Stop | null = null, w: Worker | null = null;
    // What the run waits for right now, if anything: halt() and the worker's end cut it short. Not a race with one promise that
    // lives as long as the run: that would keep every frame and every answer until the end.
    let wake: (() => void) | null = null, calling = false;
    const waitFor = <T>(p: Promise<T>): Promise<T | null> => why ? (p.catch(() => {}), Promise.resolve(null)) : new Promise((ok, no) => {
      wake = () => ok(null);
      p.then(ok, no);
    });
    const halt = (s: Stop): void => {
      if (why) return;
      why = s;
      w?.kill();
      abort.abort();
      wake?.();
    };
    if (this.#closed) return { ...r, error: "this agent's isolate was stopped; start a new one" };
    if (this.#halt) throw new Error("this engine is running");
    this.#halt = halt;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done: Done | null = null, watched: { over(): string | null } | null = null, bySystem: string | null;
    try {
      // A spare that died while it waited is replaced once, and so is one that failed for want of systemd.
      for (let i = 0; i < 2 && !w && !why; i++) {
        const x = this.#next ?? this.#worker();
        this.#next = null;
        if (x && await waitFor(x.ready.then(() => true, () => false)) && !x.ended) w = x;
        else x?.kill();
      }
      this.#notice();
      if (w?.mismatch && !this.#told) {
        this.#told = true;
        this.#o.onNotice?.(w.mismatch);
      }
      if (!w && !why) r.unstarted = true;
      if (!w && !why && this.#o.without) throw new Error("agent code can't run here: " + this.#o.without);
      const gone = w || why || !(BUILT || this.#o.program) ? null : fault(this.#o.program ?? program()[0]!, true);
      if (gone !== null) throw new Error("agent code can't run here: " + gone);
      if (!w && !why) throw new Error(MAC || Bun.which("bwrap", { PATH: "/usr/bin:/bin" }) ? BUILT || this.#o.program ? notStarted(this.#o.program ?? program()[0]!) : "the engine's process did not start"
        : "agent code needs bubblewrap, and /usr/bin/bwrap isn't there; install it with your system's package manager");
      if (w && !why) {
        const cpu0 = w.cpuMs(), box: Worker = w;
        watched = memoryWatch.add({ name: "agent code", pid: box.proc.pid, tell: notice => this.#o.onNotice?.(notice), end: e => { if (!why) r.memory = e; halt("memory"); } });
        const watch = (): void => {
          r.cpuMs = Math.max(r.cpuMs, box.cpuMs() - cpu0);
          const mb = box.memory();
          r.peakMB = Math.max(r.peakMB, mb.all);
          const wall = clock.wall;
          if (r.cpuMs >= l.cpuMs) return halt("cpu");
          if (wall >= l.wallMs) return halt("wall");
          if (mb.own - box.idleMB > l.heap / MB) return halt("heap");
          // macOS has no limit of its own for a process, and hardly counts as the script's what it gave back and took again.
          // All that is in memory holds that too.
          if (MAC && mb.all > l.memory / MB) return halt("all");
          if (mb.threads > MAX_THREADS) return halt("threads");
          // Several threads can use CPU time faster than the clock runs, so look again before the limit could be reached.
          timer = setTimeout(watch, Math.max(1, Math.min(10, l.wallMs - wall, (l.cpuMs - r.cpuMs) / 2)));
        };
        timer = setTimeout(watch, 2);
        void box.proc.exited.then(() => { if (calling) { abort.abort(); wake?.(); } });
        await waitFor(box.send(Kind.Job, JSON.stringify({ functions: [], helpers: null, skillHelpers: [], ...b, code: b.code.toWellFormed(), parseOnly, outputLimit: l.output, errorLimit: l.errors, owned: this.#o.owned ?? false } satisfies Job)));
        for (let frames = 1; !why; frames++) {
          // Many small frames come in one piece: let the clocks and the prompt have their turn.
          if (frames % 256 === 0) await Bun.sleep(0);
          const f = await waitFor(box.read());
          if (!f) break;
          if (f.kind === Kind.Output || f.kind === Kind.Errors) {
            if (f.text === "") throw new Refused("empty output");
            const to = f.kind === Kind.Output ? "output" : "errors";
            if ((printed[to] += Buffer.byteLength(f.text)) > l[to]) halt(to);
            else output.push(f.text);
          } else if (f.kind === Kind.Stage) stage = f.text === "helpers" ? "in the agent's helpers.js: " : "";
          else if (f.kind === Kind.Call) {
            const [method, ...args] = readCall(f.text);
            calling = true;
            const a = box.ended ? null : await waitFor(answer(host, method, args, clock, abort.signal));
            calling = false;
            if (a !== null) await waitFor(box.send(Kind.Answer, a));
          } else if (f.kind === Kind.Done) {
            done = readDone(f.text);
            break;
          } else throw new Refused("a frame of type " + f.kind);
        }
        r.cpuMs = Math.max(r.cpuMs, box.cpuMs() - cpu0);
      }
    } catch (e) {
      r.error = e instanceof Refused ? "the engine's process sent " + e.message + " and was stopped" : e instanceof Error ? e.message : String(e);
    } finally {
      clearTimeout(timer);
      this.#halt = null;
      bySystem = watched?.over() ?? null;
    }
    r.output = output.join("");
    if (why) {
      name(r, why, l);
      if (r.status === "limit") r.error = stage + r.error;
    }
    else if (done) {
      r.status = done.ok ? "ok" : "error";
      r.value = done.value;
      r.error = done.error;
      r.line = done.line;
    } else if (!r.error && w) {
      await Promise.race([w.proc.exited, Bun.sleep(500)]);
      // Nobody but the kernel's memory limit kills the worker with SIGKILL when the host didn't.
      if (w.ended === "SIGKILL" && bySystem !== null) limit(r, CONTAINER, "Stopped: " + bySystem);
      else if (w.ended === "SIGKILL") name(r, "all", l);
      else r.error = `the engine's process ended (${w.ended || "no answer"})`;
    }
    // Nothing of a run reaches the next one: the process goes, unless it is kept for a measurement.
    if (w && this.#o.reuse && done && !why) this.#next = w;
    else {
      w?.kill();
      this.#ahead();
    }
    r.ms = performance.now() - t0;
    return r;
  }
}

function limit(r: Result, name: string, message: string): void {
  r.status = "limit";
  r.limit = name;
  r.error = message;
}

/** Spec 247: the name of the limit that isn't in the settings. */
const CONTAINER = "container.memory";
/** A stopped run, with GraalJS's names for the limits. */
function name(r: Result, why: Stop, l: Limits): void {
  if (why === "cpu") limit(r, "sandbox.MaxCPUTime", `Maximum CPU time limit of ${l.cpuMs / 1000}s exceeded.`);
  else if (why === "heap") limit(r, "sandbox.MaxHeapMemory", `Maximum heap memory limit of ${l.heap} bytes exceeded.`);
  else if (why === "all") limit(r, "engine.MaxIsolateMemory", `Maximum engine memory of ${l.memory} bytes exceeded.`);
  else if (why === "memory") limit(r, CONTAINER, "Stopped: " + r.memory!.reason);
  else if (why === "threads") r.error = `the engine's process started more than ${MAX_THREADS} threads and was stopped`;
  else if (why === "output") limit(r, "sandbox.MaxOutputStreamSize", `Maximum output stream size of ${l.output} exceeded.`);
  else if (why === "errors") limit(r, "sandbox.MaxErrorStreamSize", `Maximum error stream size of ${l.errors} exceeded.`);
  else {
    r.status = "cancelled";
    r.limit = why === "wall" ? "wallClock" : "";
    r.error = why === "wall" ? `stopped by the wall-clock watchdog after ${l.wallMs / 1000} s` : "interrupted";
  }
}

function readCall(text: string): [string, ...(string | null)[]] {
  const v = texts(text, 8);
  if (!v || typeof v[0] !== "string") throw new Refused("a call that isn't a list of texts");
  return v as [string, ...(string | null)[]];
}

function readDone(text: string): Done {
  const v = texts(text, 4), line = Number(v?.[3]);
  if (v?.length !== 4 || v[0] !== "ok" && v[0] !== "error" || v[2] === null || !Number.isSafeInteger(line) || line < 0) throw new Refused("a result of the wrong shape");
  return { ok: v[0] === "ok", value: v[1]?.slice(0, MAX_RESULT + 100) ?? null, error: v[2]!.slice(0, 64 << 10), line };
}

async function answer(host: Host, method: string, args: (string | null)[], clock: Clock, signal: AbortSignal): Promise<string> {
  try { return await host(method, args, clock, signal); }
  catch (e) { return JSON.stringify({ error: "host error: " + (e instanceof Error ? e.message : String(e)) }); }
}
