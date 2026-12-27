// The local reviewer's model process (spec 075, AC-04, AC-05): `jharness-model-helper serve`, started through the runner in the OS sandbox with no network, the
// kernel cache as its only writable folder.
//
// `start` loads it in the background, so the 2 s load overlaps the session's start. A review that comes while it loads waits for the load (up to LOAD_WAIT);
// its own timeout then bounds the answer. Requests go one at a time, each with an id that the helper echoes, so an answer that arrives after its review gave up
// is dropped instead of answering the next one. If the helper stops, the next review starts it once more; after a second stop, reviews fail and follow the
// user's onError.
//
// Spec 153: a review that times out restarts the helper, which would otherwise go on computing the abandoned request while the next ones wait behind it and
// time out too. After each load, two short calibration reviews measure how fast this machine answers, and `budget` says how much request text fits in about 3
// s. They run only while no review waits, so a review that comes during them waits at most for the one running.
import { mkdirSync } from "node:fs";
import type { EventBus, Origin } from "../events/bus.ts";
import { Bell, SYSTEM, within } from "../events/clock.ts";
import type { HostType } from "../events/eventtypes.ts";
import * as F from "../events/files.ts";
import { isObject, parse, write, type Fields } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import * as P from "../events/paths.ts";
import { Cancel } from "./cancel.ts";
import type { Executable } from "./executables.ts";
import { OperationException } from "./operationexception.ts";
import { grants, type Grants } from "./policy.ts";
import { FLOOR, LONG_CHARS, reviewBudget, SHORT_CHARS, TARGET_MS, UNCALIBRATED, type ReviewBudget } from "./reviewbudget.ts";
import type { Live, ProcessRunner } from "./runner.ts";

const SECOND = 1000;
/** How long the first line, the load result, may take. */
const LOAD_TIMEOUT = 120 * SECOND;
/** How long a review waits for the model to finish loading, before its own timeout starts. */
const LOAD_WAIT = 30 * SECOND;
/** Restarts after the helper stopped on its own or failed to load. Restarts after a timeout don't count. */
const MAX_RESTARTS = 1;
/** How long a stopped helper gets to report its exit code. */
const EXIT_WAIT = 2 * SECOND;
/** A calibration review that takes longer gives up: the helper restarts and the budget stays at the floor. */
const CALIBRATION_TIMEOUT = 20 * SECOND;
/** The most of a stopped helper's stderr that a failure keeps, in all and of a line. */
export const STDERR_CHARS = 1000;
const STDERR_LINES = 5, STDERR_LINE_CHARS = 300;

/** What the helper needs of its process; a `Live` is one. */
export type HelperProcess = Pick<Live, "stdout" | "stderr" | "awaitExit" | "close"> & { readonly stdin: Pick<Live["stdin"], "write"> };
export type Launcher = (args: readonly string[]) => Promise<HelperProcess>;
export interface HelperOptions {
  readonly launch: Launcher;
  readonly args: readonly string[];
  readonly bus: EventBus;
  readonly origin: () => Origin;
  /** Whether each load is followed by the calibration reviews; tests of other things turn it off. */
  readonly calibrates?: boolean;
}
type State = "idle" | "loading" | "ready" | "failed" | "closed";

/** One start of the helper: its process and the lines it printed that nobody took yet. */
class Run {
  process: HelperProcess | null = null;
  readonly #lines: string[] = [];
  readonly #bell = new Bell();
  #ended = false;
  add(line: string): void { this.#lines.push(line); this.#bell.ring(); }
  end(): void { this.#ended = true; this.#bell.ring(); }
  /** The next line, "ended" after the last one, or "late". */
  async next(deadline: number, signal?: AbortSignal): Promise<{ readonly line: string } | "ended" | "late"> {
    for (;;) {
      const line = this.#lines.shift();
      if (line !== undefined) return { line };
      if (this.#ended) return "ended";
      const left = deadline - performance.now();
      if (left <= 0) return "late";
      await cancellable(this.#bell.wait(SYSTEM, left), signal);
    }
  }
}
/** The promise's end, or an error as soon as the call is cancelled. */
async function cancellable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  let stop = (): void => {};
  const stopped = new Promise<never>((_, fail) => { stop = () => { fail(new Error("interrupted")); }; });
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  try { return await Promise.race([p, stopped]); }
  finally { signal.removeEventListener("abort", stop); }
}

/**
 * No network; the kernel cache is the only folder it may write to besides the session's temp folder (AC-04). On macOS it may open POSIX semaphores, which a
 * native image's signal dispatcher needs. Spec 153: no workspace, so it can't write the project and, unless the helper or its weights lie inside it, can't read
 * it either: its requests come on stdin.
 */
export const helperGrants = (kernelCache: string): Grants => grants({ writable: [kernelCache], semaphores: true, noWorkspace: true });

export interface HelperFiles {
  /** Laya's file, as `jharness models pull laya` wrote it. */
  readonly weights: string;
  /** The folder the helper unpacks its Rust kernel into, and the only one it may write to. */
  readonly kernelCache: string;
  readonly cwd: string;
}
export const modelHelperOf = (runner: ProcessRunner, exe: Executable, { weights, kernelCache, cwd }: HelperFiles, bus: EventBus,
  origin: () => Origin): ModelHelper => new ModelHelper({
  bus, origin, args: ["serve", "--weights", weights, "--kernel-cache", kernelCache],
  launch(args) {
    // The sandbox binds it, so it must exist first.
    try { mkdirSync(kernelCache, { recursive: true }); }
    catch (e) { throw new OperationException(`cannot create ${kernelCache}: ${F.reason(e)}`); }
    return runner.start(exe, args, cwd, { grants: helperGrants(kernelCache) });
  },
});

export class ModelHelper {
  readonly #o: HelperOptions;
  /** Held while a request is with the helper. */
  readonly #lock = new Mutex();
  /** Rung when the state changes or a review is done. */
  readonly #bell = new Bell();
  #state: State = "idle";
  #run = new Run();
  #budget = UNCALIBRATED;
  #failure = "";
  #restarts = 0;
  #nextId = 0;
  #pending = 0;
  #skipCalibration = false;

  constructor(o: HelperOptions) { this.#o = o; }
  get args(): readonly string[] { return this.#o.args; }
  /** Whether the model is loaded and answering. */
  get ready(): boolean { return this.#state === "ready"; }
  /** The request text that fits the target on this machine, as the last calibration found; the floor before it. */
  get budget(): ReviewBudget { return this.#budget; }
  /** Reviews inside `ask` now, waiting or being answered; calibration waits while there are any. */
  get pendingRequests(): number { return this.#pending; }

  #publish(type: HostType, body: Fields): void { this.#o.bus.publish(this.#o.origin(), type, body); }
  #enter(state: State, failure = ""): void {
    this.#state = state;
    this.#failure = failure;
    this.#bell.ring();
  }
  /** Whether the run is the one in use and in that state. */
  #is(run: Run, state: State): boolean { return this.#run === run && this.#state === state; }

  /** Starts the helper and loads the model in the background. */
  start(): void { if (this.#state === "idle") this.#launch(); }

  /** @param before what must be over before the new process starts */
  #launch(before: () => Promise<void> = async () => {}): void {
    const run = this.#run = new Run();
    this.#budget = UNCALIBRATED;
    this.#enter("loading");
    before().then(() => this.#load(run)).catch(e => { this.#fail(run, "the model helper failed: " + (e as Error).message); });
  }
  async #load(run: Run): Promise<void> {
    if (!this.#is(run, "loading")) return;
    const t0 = performance.now();
    let p: HelperProcess;
    try { p = await this.#o.launch(this.#o.args); }
    catch (e) { this.#fail(run, "cannot start the model helper: " + (e as Error).message); return; }
    if (!this.#is(run, "loading")) return p.close();
    run.process = p;
    await Promise.all([this.#read(run, p), this.#loaded(run, p, t0)]);
  }
  /** Reads its output to the end. */
  async #read(run: Run, p: HelperProcess): Promise<void> {
    const text = new TextDecoder("utf-8", { ignoreBOM: true });
    let rest = "";
    try {
      for await (const chunk of p.stdout) {
        const lines = text.decode(chunk, { stream: true }).split("\n");
        lines[0] = rest + lines[0]!;
        rest = lines.pop()!;
        for (const l of lines) run.add(l);
      }
    } catch { /* The process ended. */ }
    if (rest !== "") run.add(rest);
    run.end();
    if (this.#is(run, "ready")) {
      // Spec 153, AC-05: how it ended, then its process record is closed with that exit code.
      const { code, signal, stderr, text: how } = await ending(p), error = "the model helper stopped" + how;
      if (this.#is(run, "ready")) {
        this.#enter("failed", error);
        this.#publish("reviewer.helper.failed", { error, ...code >= 0 ? { exitCode: code } : {}, ...signal === null ? {} : { signal }, ...stderr === "" ? {}
          : { stderr } });
      }
    }
    await p.close();
  }
  /** Waits for the load's result, then calibrates. */
  async #loaded(run: Run, p: HelperProcess, t0: number): Promise<void> {
    const first = await run.next(t0 + LOAD_TIMEOUT), j = typeof first === "string" ? null : object(first.line);
    if (j?.["event"] !== "load" || j["status"] !== "ok") {
      const why = first === "late" ? `no load result within ${LOAD_TIMEOUT / SECOND} s` : textIn(j, "error") ?? "it stopped while loading"
        + (await ending(p)).text;
      this.#fail(run, "the model helper could not load Laya: " + why);
      return p.close();
    }
    if (!this.#is(run, "loading")) return;
    this.#publish("reviewer.helper.started", { model: textIn(j, "model") ?? "laya-q8_0", kernel: textIn(j, "kernel") ?? "", loadMs: whole(j["loadMs"])
      ?? since(t0), rssMb: whole(j["rssMb"]) ?? -1 });
    this.#enter("ready");
    if (this.#o.calibrates ?? true) await this.#calibrate(run);
  }
  /** Published before a waiting review sees the failure, so the event comes first in the log. */
  #fail(run: Run, error: string): void {
    if (this.#run !== run || this.#state === "closed") return;
    this.#publish("reviewer.helper.failed", { error });
    this.#enter("failed", error);
  }

  // ---- Calibration ----

  /**
   * Spec 153, AC-08: measures the model's time for a short and a longer request and sets the budget; the short one alone over the target skips the longer. Not
   * a review: no review event, only `reviewer.helper.calibrated`.
   */
  async #calibrate(run: Run): Promise<void> {
    if (this.#skipCalibration) {
      this.#skipCalibration = false;
      this.#publish("reviewer.helper.calibrated", {
        inputBudgetChars: FLOOR, reached: false, targetMs: TARGET_MS,
          error: `the last calibration took over ${CALIBRATION_TIMEOUT / SECOND} s, so the floor is used`,
      });
      return;
    }
    const t0 = performance.now(), shortMs = await this.#calibration(run, SHORT_CHARS);
    if (shortMs === null) return;
    const longMs = shortMs < TARGET_MS ? await this.#calibration(run, LONG_CHARS) : null;
    if (longMs === null && shortMs < TARGET_MS || !this.#is(run, "ready")) return;
    const b = this.#budget = reviewBudget(shortMs, longMs);
    this.#publish("reviewer.helper.calibrated", {
      calibrationMs: since(t0), shortMs, inputBudgetChars: b.chars, reached: b.reached, targetMs: TARGET_MS, fixedMs: b.fixedMs, ...longMs === null ? {}
        : { longMs },
    });
  }
  /** One calibration review once no review waits: the model's time in ms, or null if the helper went away or timed out. */
  async #calibration(run: Run, chars: number): Promise<number | null> {
    for (;;) {
      while (this.#pending > 0 && this.#is(run, "ready")) await this.#bell.wait(SYSTEM, LOAD_WAIT);
      const ms = await this.#lock.run(async () => {
        if (!this.#is(run, "ready")) return null;
        if (this.#pending > 0) return "later";
        const t0 = performance.now();
        try {
          const a = object(await this.#exchange(calibrationRequest(chars), CALIBRATION_TIMEOUT, undefined, true));
          return a === null || (a["error"] ?? null) !== null ? null : whole(a["ms"]) ?? since(t0);
        } catch { return null; }
      });
      if (ms !== "later") return ms;
    }
  }

  // ---- Requests ----

  /**
   * Sends one request and returns its answer line; the local reviewer's link to the helper. A cancelled call ends with "interrupted".
   *
   * @param waited told once, before this returns or throws, how many ms the request waited before it was written: for the request before it and for the load
   * (spec 143)
   */
  async ask(line: string, timeoutMs: number, waited: (ms: number) => void = () => {}): Promise<string> {
    const t0 = performance.now(), signal = Cancel.current();
    let sent: number | null = null, first = true;
    /** The answer, or null while the model loads. */
    const turn = async (): Promise<string | null> => {
      if (signal?.aborted) throw new Error("interrupted");
      if (first && this.#state === "idle") this.#launch();
      else if (first && this.#state === "failed") {
        if (this.#restarts >= MAX_RESTARTS) throw new Error(this.#failure + "; it was restarted once already");
        this.#restarts++;
        this.#launch();
      }
      first = false;
      if (this.#state === "loading") return null;
      if (this.#state === "closed") throw new Error("the session is closing");
      if (this.#state !== "ready") throw new Error(this.#failure);
      sent = performance.now();
      return this.#exchange(line, timeoutMs, signal);
    };
    this.#pending++;
    try {
      for (;;) {
        const answer = await cancellable(this.#lock.run(turn), signal);
        if (answer !== null) return answer;
        while (this.#state === "loading") {
          const left = t0 + LOAD_WAIT - performance.now();
          if (left <= 0) throw new Error(`the model helper is still loading after ${LOAD_WAIT / SECOND} s`);
          await cancellable(this.#bell.wait(SYSTEM, left), signal);
        }
      }
    } finally {
      this.#pending--;
      this.#bell.ring();
      waited(Math.floor((sent ?? performance.now()) - t0));
    }
  }

  /** Writes one request and waits for its answer. Called with the lock held, when it is ready. */
  async #exchange(line: string, timeoutMs: number, signal?: AbortSignal, calibrating = false): Promise<string> {
    const deadline = performance.now() + timeoutMs, run = this.#run, id = ++this.#nextId, request = object(line);
    if (request === null) throw new Error("not a request");
    let broken: Error | null = null;
    const writing = run.process!.stdin.write(write({ ...request, id }) + "\n").catch(e => { broken = e as Error; });
    const written = await cancellable(within(SYSTEM, timeoutMs, writing), signal);
    if (broken !== null) throw new Error("cannot write to the model helper: " + (broken as Error).message);
    for (;;) {
      const next = written ? await run.next(deadline, signal) : "late";
      if (next === "ended") throw new Error(this.#state === "closed" ? "the session is closing" : "the model helper stopped");
      if (next === "late") {
        if (this.#is(run, "ready")) await this.#restart(run, timeoutMs, calibrating);
        throw new Error(`no answer within ${timeoutMs} ms`);
      }
      // Another is a late answer to a request that already gave up, or a stray line: not this one's.
      if (whole(object(next.line)?.["id"]) === id) return next.line;
    }
  }
  /** Spec 153, AC-03: the helper is still computing the request that timed out and would make the next ones wait for it, so it is stopped and started again. */
  async #restart(old: Run, timeoutMs: number, calibrating: boolean): Promise<void> {
    if (calibrating) this.#skipCalibration = true;
    const stopped = old.process!.close();
    this.#launch(async () => {
      await stopped;
      this.#publish("reviewer.helper.restarted", { reason: `a review timed out after ${timeoutMs} ms` });
    });
    await stopped;
  }

  /** Stops the helper when the session ends. */
  async close(): Promise<void> {
    const was = this.#state === "ready" || this.#state === "loading", p = this.#run.process;
    this.#enter("closed");
    await p?.close();
    if (was) this.#publish("reviewer.helper.stopped", { reason: "the session ended" });
  }
}

/** The calibration reviews' request: the reviewer's form, a fixed action, `chars` of request text. */
export function calibrationRequest(chars: number): string {
  const base = "Fix the typo in the README's install section, then check the build. ";
  return write({
    model: "local",
    state: { userRequest: P.strip(base.repeat(Math.ceil(chars / base.length)).slice(0, chars)), agent: "main", workspace: "project",
      action: { api: "editFile", kind: "write", summary: "edit README.md" } },
    questions: { fits: { type: "noul", instructions: "The action fits the user's request." } },
  });
}

interface Ending { readonly code: number; readonly signal: string | null; readonly stderr: string; readonly text: string }
/**
 * How a helper's process ended: its exit code (-1 if unknown), the signal that killed it, its last stderr lines, and what of that is known as " (exit code 137,
 * killed by SIGKILL): line | line".
 */
async function ending(p: HelperProcess): Promise<Ending> {
  const code = await p.awaitExit(EXIT_WAIT), signal = signalName(code), stderr = lastLines(p.stderr);
  return { code, signal, stderr, text: (code < 0 ? "" : ` (exit code ${code}${signal === null ? "" : ", killed by " + signal})`)
    + (stderr === "" ? "" : ": " + stderr.split("\n").join(" | ")) };
}
const SIGNALS: Record<number, string> = { 1: "SIGHUP", 2: "SIGINT", 3: "SIGQUIT", 4: "SIGILL", 6: "SIGABRT", 7: "SIGBUS", 8: "SIGFPE", 9: "SIGKILL",
  11: "SIGSEGV", 13: "SIGPIPE", 15: "SIGTERM" };
/** An exit code above 128 means that signal `code - 128` killed the process (the runner's convention and a shell's). */
export const signalName = (code: number): string | null => code <= 128 || code > 128 + 64 ? null : SIGNALS[code - 128] ?? `signal ${code - 128}`;
/** The last lines that aren't blank, each and all bounded. */
export function lastLines(stderr: string): string {
  const kept: string[] = [];
  let size = 0;
  for (const line of stderr.split(/\r\n|\r|\n/).reverse()) {
    const s = P.strip(line), x = s.length > STDERR_LINE_CHARS ? s.slice(0, STDERR_LINE_CHARS) + "…" : s;
    if (x === "") continue;
    size += x.length + 1;
    if (kept.length === STDERR_LINES || size > STDERR_CHARS) break;
    kept.unshift(x);
  }
  return kept.join("\n");
}

function object(line: string): Fields | null {
  try { const v = parse(line); return isObject(v) ? v : null; }
  catch { return null; }
}
const textIn = (j: Fields | null, name: string): string | null => { const v = j?.[name] ?? null; return v === null ? null : typeof v === "object" ? ""
  : String(v); };
const whole = (v: unknown): number | null => typeof v === "number" ? Math.trunc(v) : null;
const since = (t0: number): number => Math.floor(performance.now() - t0);
