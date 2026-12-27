// The threads that compute: Workers, all at the same request. The main thread only starts them and hears of their end, so while they compute it is there for the
// input and for what goes wrong. A thread that fails makes the others leave too, and the next request may go well. One that is gone can't be waited for, nor replaced
// within a pass that needs all of them: the crew is broken then.
import { Worker } from "node:worker_threads";
import { reset, stop, type Job } from "./forward.ts";
import type { Plan } from "./plan.ts";

/** What a Worker starts with. */
export interface Start {
  readonly plan: Plan;
  readonly id: number;
  readonly threads: number;
  /** The open weights file, which the threads of a process share. */
  readonly fd: number;
  readonly memory: WebAssembly.Memory;
  readonly module: WebAssembly.Module;
}
/** What a Worker says after each job: null when it did its part, the reason when it failed, and "" when it left because another did. */
export type Said = string | null;

/** worker.ts: a file of the built program, by its place there, so that nothing on the disk is ever looked for; else the source beside this one. */
const ENTRY = Bun.main.startsWith("/$bunfs/") ? "/$bunfs/root/reviewer/worker.js" : new URL("./worker.ts", import.meta.url);

export class Crew {
  readonly #workers: readonly Worker[];
  readonly #control: Int32Array;
  #job: (PromiseWithResolvers<void> & { left: number; failure: string }) | null = null;
  #closed = false;
  /** Why no job can be done any more, or null. */
  broken: Error | null = null;

  /** @param entry tests start another program as the Workers */
  constructor(start: Omit<Start, "id">, entry: string | URL = ENTRY) {
    this.#control = new Int32Array(start.memory.buffer, start.plan.control);
    this.#workers = Array.from({ length: start.threads }, (_, id) => {
      const w = new Worker(entry, { workerData: { ...start, id } satisfies Start });
      w.on("message", (said: Said) => { this.#said(said); });
      w.on("error", e => { this.#gone(e instanceof Error ? e.message : String(e)); });
      w.on("exit", () => { this.#gone("it ended"); });
      return w;
    });
  }
  #said(said: Said): void {
    const job = this.#job;
    if (job === null) return;
    if (said) job.failure ||= said;
    if (--job.left > 0) return;
    this.#job = null;
    reset(this.#control);
    if (job.failure === "") job.resolve(); else job.reject(new Error(job.failure));
  }
  #gone(why: string): void {
    if (this.#closed || this.broken !== null) return;
    this.broken = new Error("a thread of the model is gone: " + why);
    stop(this.#control);
    this.#job?.reject(this.broken);
    this.#job = null;
  }

  /** Throws unless a job can be done now: what it needs may only be written to the memory then. */
  ready(): void {
    if (this.broken !== null) throw this.broken;
    if (this.#job !== null) throw new Error("the model is at another request");
  }
  /** Has all threads do their part; one job at a time. */
  async run(job: Job): Promise<void> {
    this.ready();
    this.#job = { ...Promise.withResolvers<void>(), left: this.#workers.length, failure: "" };
    for (const w of this.#workers) w.postMessage(job);
    return this.#job.promise;
  }
  async close(): Promise<void> {
    this.#closed = true;
    stop(this.#control);
    await Promise.all(this.#workers.map(w => w.terminate()));
  }
}
