// The questions of an agent that nobody watches, a background subagent or a plugin (specs 033, 054, 099, 120; D-072): each waits until the user turns to it,
// answers it in the browser, or its time is over.
//
// The original woke the waiting thread, which then looked at what had happened. Here the first of them ends the wait in one step, so that a second answer
// always finds the question taken.
import { SYSTEM } from "../events/clock.ts";
import type { HostType } from "../events/eventtypes.ts";
import type { Fields } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import { Cancel } from "../process/cancel.ts";
import { summaries, type Operation } from "../security/operation.ts";
import type { Answer, Prompter, Reply } from "../security/permissions.ts";
import { hookNow } from "./hookrunner.ts";

/** A question that waits. An answer names it by its id, so that a yes that comes late never counts for the next one. */
export interface Held extends Operation { readonly id: string }
/** Counted for all agents: a plugin that was loaded again must not give an old id once more. */
let ids = 0;
type Ending = { readonly outcome: "asked" | "stopped" | "timeout" } | { readonly outcome: "answered"; readonly answer: Answer };
export const NO_ONE: Reply = { answer: "unattended" };
const word = (a: Answer): string => a === "once" ? "yes" : a === "always" ? "always" : "no";

export class HeldQuestions {
  /** One question at a time: a call's own, and those of the connections that its processes make. */
  readonly #one = new Mutex();
  #waiting: { readonly op: Held; readonly end: (e: Ending) => void } | null = null;
  /** From when the user is to be asked in the terminal until the answer. */
  #asking: PromiseWithResolvers<void> | null = null;
  /** How the last one ended, for an answer that comes late. */
  #last: Ending & { readonly id: string } | null = null;

  /**
   * @param publish in the agent's name
   * @param attended whether the user talks to the agent now, so that its questions are asked at once
   * @param over whether the agent ended, so that none is asked any more
   */
  constructor(readonly agent: string, private readonly publish: (type: HostType, body: Fields) => void, private readonly attended: () => boolean,
    private readonly over: () => boolean) {}

  /** The question that waits now, or null. */
  get waiting(): Held | null { return this.#waiting?.op ?? null; }

  /**
   * Holds a question for at most `ms`, those before it included. It ends with the call it is made in. A hook's question about the agent's call says whose it is.
   * @param settled whether a yes to another question has answered this one, asked when its turn comes
   */
  hold(asked: Operation, real: Prompter, ms: number, settled?: () => boolean): Promise<Reply> {
    const until = SYSTEM.now() + ms, signal = Cancel.current(), hook = hookNow.getStore();
    const op = hook === undefined ? asked : { ...asked, summary: `${asked.summary} (asked by hook ${hook})` };
    return this.#one.run(async () => {
      if (settled) {
        // Who asked takes the answer before this one a moment after it was given.
        await new Promise<void>(r => { setImmediate(r); });
        if (!this.over() && settled()) return { answer: "once" };
      }
      if (!this.attended() || signal?.aborted || this.over()) {
        const e = await this.#wait(op, until, signal);
        this.publish("subagent.wait_ended", { outcome: e.outcome });
        if (e.outcome === "answered") return { answer: e.answer, by: "browser" };
        if (e.outcome !== "asked") return NO_ONE;
      }
      return this.#ask(op, real, signal);
    });
  }
  async #wait(op: Operation, until: number, signal: AbortSignal | undefined): Promise<Ending> {
    const ended = Promise.withResolvers<Ending>(), stop = (): void => this.stop();
    this.#waiting = { op: { ...op, id: String(++ids) }, end: ended.resolve };
    this.#last = null;
    this.publish("subagent.waiting", { api: op.api, ...summaries(op) });
    const cancel = SYSTEM.after(Math.max(0, until - SYSTEM.now()), () => { this.#end({ outcome: "timeout" }); });
    signal?.addEventListener("abort", stop);
    if (signal?.aborted || this.over()) stop();
    try { return await ended.promise; }
    finally {
      cancel();
      signal?.removeEventListener("abort", stop);
    }
  }
  /** Asks the user. When the call ends first, nobody waits for the answer, and one that still comes counts for nothing. */
  async #ask(op: Operation, real: Prompter, signal: AbortSignal | undefined): Promise<Reply> {
    const answered = this.#asking ??= Promise.withResolvers<void>(), gone = Promise.withResolvers<Reply>(), stop = (): void => gone.resolve(NO_ONE);
    signal?.addEventListener("abort", stop);
    try {
      const r = await Promise.race([real(op), gone.promise]);
      return signal?.aborted ? NO_ONE : r;
    } finally {
      signal?.removeEventListener("abort", stop);
      this.#asking = null;
      answered.resolve();
    }
  }
  /** Ends the wait; false when nothing waits. */
  #end(e: Ending): boolean {
    const w = this.#waiting;
    if (w === null) return false;
    this.#waiting = null;
    this.#last = { ...e, id: w.op.id };
    if (e.outcome === "asked") this.#asking = Promise.withResolvers<void>();
    w.end(e);
    return true;
  }

  /** Refuses the question that waits: the agent ended. */
  stop(): void { this.#end({ outcome: "stopped" }); }
  /** Has the question that waits asked now; false when none does. */
  askNow(): boolean { return this.#end({ outcome: "asked" }); }
  /** /answer (spec 054): the same, and ends once it was answered. */
  async answer(): Promise<boolean> {
    if (!this.askNow()) return false;
    await this.#asking?.promise;
    return true;
  }
  /** The browser's answer (spec 099) to the question `id`; null when it was taken, else why not. */
  answerWith(id: string, answer: Answer): string | null {
    const no = this.refusal(id);
    if (no === null) this.#end({ outcome: "answered", answer });
    return no;
  }
  /** Why the browser's answer to the question `id` can't be taken now (spec 120), or null when it can. */
  refusal(id: string): string | null {
    if (this.#waiting?.op.id === id) return null;
    if (!this.#waiting && !this.#last) return this.agent + " isn't waiting for an answer.";
    if (this.#last?.id !== id) return `That question of ${this.agent} is over${this.#waiting ? "; it asks another one now" : ""}.`;
    switch (this.#last.outcome) {
      case "answered": return `Already answered in the browser: ${word(this.#last.answer)}.`;
      case "asked": return this.#asking ? `${this.agent}'s question is being asked in the terminal; answer it there.` : "Already answered in the terminal.";
      default: return this.agent + " isn't waiting for an answer.";
    }
  }
}
