// Asks for approval in the terminal (AC-04): y once, a always (for this project, unless the question says otherwise), n no.
//
// While the main agent's turn runs beside the prompt, its questions don't take the prompt by themselves: each waits as a held one until it is let go
// (`answerHeld`), stopped, or answered in the browser. A question takes one answer, the first (spec 120, D-154), and goes with the call it is about: once Esc
// or the end of the call has ended that, no answer counts, and least of all an "always".
import type { Fields } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import { strip } from "../events/paths.ts";
import { asText, at } from "../net/jsonfields.ts";
import { Cancel } from "../process/cancel.ts";
import { yesNoOnly, type Operation } from "../security/operation.ts";
import { Caller, type Answer, Unattended, type Reply } from "../security/permissions.ts";
import type { AboveWriter } from "./abovewriter.ts";
import { drain, type EscWatcher } from "./escwatcher.ts";
import type { LineReader } from "./linereader.ts";
import type { Styler } from "./styler.ts";
import { escape, text as safe } from "./terminalsafe.ts";
import { wrapText } from "./wrap.ts";

type Given = Extract<Answer, "once" | "always" | "deny">;
/** An answer and who gave it; `stop` for a question that ended without one. */
interface Claim { readonly answer: Given; readonly by: string }
interface Ticket {
  readonly op: Operation;
  readonly id: number;
  /** The agent whose call it is about. */
  readonly who: string;
  /** held: it waits for the user; released: it was let go and waits for the one before it; asking: it is read in the terminal now. */
  state: "held" | "released" | "asking" | "over";
  claim: Claim | null;
  /** Ends the wait of a held one. */
  readonly go: PromiseWithResolvers<void>;
  readonly done: PromiseWithResolvers<void>;
}
/** A question that waits for the user, for the browser. */
export interface Waiting { readonly id: number; readonly op: Operation; readonly who: string; readonly asking: boolean; readonly choices: readonly string[] }
export const word = (a: Answer): string => a === "once" ? "yes" : a === "always" ? "always" : "no";
/** So many ended questions are remembered, for an answer that comes late. */
const REMEMBERED = 64;
/** A question's text is shown whole up to this; the user can't judge more. */
export const LONGEST = 256 * 1024;
/** How long a terminal that reads may take to get a question; how often one that doesn't is looked at; and how often a question is shown anew. */
const OUT_MS = 20, LOOK_MS = 100, TRIES = 5;

export class TerminalPrompter {
  /** The Esc watcher that has the input now, if any. */
  watcher: EscWatcher | null = null;
  /** The file whose diff the last question showed, and whose question it was. */
  #shown: { readonly who: string; readonly path: string } | null = null;
  /** Whether the main turn runs beside the prompt, so that its questions wait. */
  hold = false;
  onWaiting: (op: Operation) => void = () => {};
  onEnded: (op: Operation, outcome: "asked" | "stopped" | "answered") => void = () => {};
  /** Told when the terminal starts to ask, and when it has done. */
  onAsking: (now: boolean) => void = () => {};
  /** Gets the keys that were typed before a question showed. */
  typedAhead: (keys: string) => void = () => {};
  /** The agent whose question was announced already (/answer). */
  announced: string | null = null;
  /** For tests: as a question starts to ask, before it takes the keys. */
  beforeAsk: () => void | Promise<void> = () => {};
  /** How many turns or answers run: without any, nobody waits for a question. */
  #users = 0;
  #ids = 0;
  readonly #tickets: Ticket[] = [];
  readonly #over = new Map<number, Claim>();
  readonly #one = new Mutex();

  constructor(private readonly reader: LineReader, private readonly styler: Styler, private readonly out: AboveWriter) {}

  /** Whether a question showed this change's diff, so that it isn't printed twice. Another agent's change of that file is one that nobody saw. */
  showed(who: string, path: string): boolean { return this.#shown?.who === who && this.#shown.path === path; }
  /** The agent's call is over, made or refused: what its question showed stands for no later change (spec 260). */
  forget(who: string): void { if (this.#shown?.who === who) this.#shown = null; }

  enter(): void { this.#users++; }
  leave(): void { this.#users = Math.max(0, this.#users - 1); }
  get idle(): boolean { return this.#users === 0; }

  readonly ask = async (op: Operation): Promise<Reply> => {
    if (this.idle) return { answer: "unattended" };
    const t: Ticket = { op, id: ++this.#ids, who: Caller.current(), state: "released", claim: null, go: Promise.withResolvers(),
      done: Promise.withResolvers() }, signal = Cancel.current();
    const stop = (): void => this.#stop(t);
    this.#tickets.push(t);
    signal?.addEventListener("abort", stop);
    try {
      if (signal?.aborted) stop();
      // A background subagent's question comes here once the user chose to answer it.
      if (t.claim === null && this.hold && !Unattended.active()) {
        t.state = "held";
        this.onWaiting(op);
        await t.go.promise;
        // An answer or a stop leaves nothing to ask.
        const c = this.#claimed(t);
        this.onEnded(op, c === null ? "asked" : c.by === "stop" ? "stopped" : "answered");
        if (t.state === "held") t.state = "released";
      }
      await this.#one.run(() => this.#askNow(t));
      const { answer, by } = t.claim!;
      return by === "stop" ? { answer: "deny" } : { answer, by };
    } finally {
      signal?.removeEventListener("abort", stop);
      this.#claim(t, { answer: "deny", by: "stop" });
      t.state = "over";
      this.#tickets.splice(this.#tickets.indexOf(t), 1);
      t.done.resolve();
    }
  };
  // The compiler doesn't see that a claim comes while something is awaited.
  #claimed(t: Ticket): Claim | null { return t.claim; }
  /** Takes the first answer only. */
  #claim(t: Ticket, c: Claim): boolean {
    if (t.claim !== null) return false;
    t.claim = c;
    this.#over.set(t.id, c);
    if (this.#over.size > REMEMBERED) this.#over.delete(this.#over.keys().next().value!);
    return true;
  }
  #stop(t: Ticket): void {
    if (!this.#claim(t, { answer: "deny", by: "stop" })) return;
    t.go.resolve();
    if (t.state !== "asking") return;
    this.out.silence();
    this.reader.interrupt();
  }

  // ---- Held questions

  #held(): Ticket[] { return this.#tickets.filter(t => t.state === "held" && t.claim === null); }
  /** Whether a question of the main agent's is held. */
  get holding(): boolean { return this.#held().length > 0; }
  /** Whose the oldest held one is: main, or a subagent that works inside its step. */
  get nextAsker(): string | null { return this.#held()[0]?.who ?? null; }
  /** Has the oldest held question asked now, and ends once it was answered; false when none is held. */
  async answerHeld(): Promise<boolean> {
    const [t] = this.#held();
    if (t === undefined) return false;
    t.state = "released";
    t.go.resolve();
    await t.done.promise;
    return true;
  }
  /** Esc or the end of the session: every held question is denied. */
  cancelHeld(): void { for (const t of this.#held()) this.#stop(t); }
  /** The program ends: what is asked now ends without an answer, which is no. */
  endAsking(): void { for (const t of this.#tickets) if (t.state === "asking") this.#stop(t); }

  // ---- The browser's answers (spec 097)

  /** The questions that wait for an answer: the one asked in the terminal first, then those let go, then the held ones. */
  waiting(): Waiting[] {
    const order = ["asking", "released", "held"];
    return this.#tickets.filter(t => t.claim === null && order.includes(t.state)).sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.id - b.id)
      .map(({ id, op, who, state }) => ({ id, op, who, asking: state !== "held", choices: yesNoOnly(op) ? ["y", "n"] : ["y", "a", "n"] }));
  }
  /** Answers the question `id` from beside the terminal; an error says why it can't be: the answer isn't one it takes, or it was answered or is over. */
  answer(id: number, answer: Answer, by = "browser"): void {
    if (answer !== "once" && answer !== "always" && answer !== "deny") throw new RangeError("answer y, a or n");
    const t = this.#tickets.find(t => t.id === id), before = t?.claim ?? this.#over.get(id);
    if (before) throw new Error(before.by === "stop" ? "That question was stopped." : `Already answered in the ${before.by}: ${word(before.answer)}.`);
    if (!t) throw new Error(`question ${id} isn't waiting any more`);
    if (answer === "always" && yesNoOnly(t.op)) throw new RangeError("this question takes y or n");
    this.#claim(t, { answer, by });
    t.go.resolve();
    if (t.state === "asking") this.reader.interrupt();
  }
  #answeredElsewhere({ op, claim }: Ticket): void {
    if (claim !== null && claim.by !== "stop") this.out.write(`${safe(`Answered in the ${claim.by}: ${op.api}: ${word(claim.answer)}`)}\n`);
  }

  // ---- Asking

  async #askNow(t: Ticket): Promise<void> {
    // It may have been answered or stopped while it waited for the one before it.
    if (t.claim !== null) { this.#answeredElsewhere(t); return; }
    t.state = "asking";
    await this.beforeAsk();
    const { watcher } = this;
    // Keys typed before the question shows are no answer to it (`read` takes the rest of them).
    await watcher?.pause();
    this.onAsking(true);
    this.out.hold();
    try {
      const typed = this.#claimed(t) === null ? await this.#question(t) : null;
      // The read ended without an answer: by the browser's, which has claimed it, by a stop, or by Ctrl-C, which is no.
      if (this.#claim(t, { answer: typed ?? "deny", by: "terminal" })) return;
      this.#answeredElsewhere(t);
    } finally {
      this.out.release();
      watcher?.resume();
      this.onAsking(false);
    }
  }
  /** The keys that are typed already go to the next prompt. */
  async #takeTyped(): Promise<void> {
    const giveBack = this.reader.terminal.raw();
    try {
      const keys = await drain(this.reader.terminal.input);
      if (keys !== "") if (this.watcher) this.watcher.take(keys); else this.typedAhead(keys);
    } finally { giveBack(); }
  }
  /** Something else drew over the question that is asked, if one is: it shows again. */
  askAgain(): void { if (this.#asks) this.reader.interrupt(); }
  #asks = false;
  /**
   * Shows a question and reads a line for it; null when the read ends without one, or `over` says that the question is. Only what is typed after all of the
   * question left for the terminal is an answer: keys typed before go to the next prompt, and a question that a stalled terminal lost is asked again.
   * @param shown whether it shows already, as after an answer that it doesn't take
   */
  async read(prompt: string, show: () => void = () => {}, over: () => boolean = () => false, shown = false): Promise<string | null> {
    const { reader } = this, t = reader.terminal, ended = (): boolean => over() || t.input.ended;
    const seen = async (): Promise<void> => {
      if (t.dumb || await t.flushed(OUT_MS)) return;
      while (!ended() && !await t.flushed(LOOK_MS)) { /* the terminal takes nothing now */ }
      await this.#takeTyped();
    };
    this.#asks = true;
    try {
      for (let i = 0; i < TRIES && !ended(); i++) {
        const { drops } = t;
        if (!shown || i > 0) {
          show();
          if (!t.dumb) await this.#takeTyped();
          if (over()) break;
        }
        const r = await reader.readLine(() => prompt, { keep: false, shown: seen });
        if (over()) break;
        if (t.drops !== drops && !t.input.ended) continue;
        return "line" in r ? r.line : null;
      }
      return null;
    } finally { this.#asks = false; }
  }
  /** Reads an answer among these words, as often as it takes; null when the read ends without one. Answers stay out of the history. */
  async choose<T>(prompt: string, answers: Readonly<Record<string, T>>, again: string, show?: () => void, over?: () => boolean): Promise<T | null> {
    for (let shown = false; ; shown = true) {
      const line = await this.read(prompt, show, over, shown);
      if (line === null) return null;
      const a = strip(line).toLowerCase();
      if (Object.hasOwn(answers, a)) return answers[a]!;
      this.out.write(again + "\n");
    }
  }
  async #question(t: Ticket): Promise<Given | null> {
    const { op } = t, over = (): boolean => t.claim !== null, show = (): void => this.#show(t);
    const yes = { y: "once", yes: "once", n: "deny", no: "deny" } as const;
    // Spec 036: the plan itself was shown when it was proposed.
    if (op.api === "proposePlan") return this.choose<Given>("Leave plan mode and carry out this plan? [y] yes  [n] no, keep planning: ", yes,
      "Please answer y or n.", show, over);
    if (yesNoOnly(op)) return this.choose<Given>("[y] yes  [n] no: ", yes, "Please answer y or n.", show, over);
    return this.choose<Given>(`[y] once  [a] always ${escape(asText(op.detail?.["always"], "for this project"))}  [n] no: `, { ...yes, a: "always",
      always: "always" }, "Please answer y, a or n.", show, over);
  }
  /** All that the question says before its choices. */
  #show(t: Ticket): void {
    const { out, styler } = this, { op } = t, detail: Fields = op.detail ?? {}, diff = asText(detail["diff"]), say = (s: string): void => out.write(s + "\n"),
      // One that doesn't say how wide it is is as wide as they all once were.
      columns = this.reader.terminal.columns || 80;
    // The user always sees whose question it is.
    if (t.who !== "main" && t.who !== this.announced) say(escape(t.who) + " asks:");
    out.write("\n");
    if (diff !== "") {
      out.write(styler.diff(shortened(diff), columns));
      this.#shown = { who: t.who, path: asText(detail["path"]) };
    }
    if (op.api === "proposePlan") return;
    // Spec 038: why the reviewer made a question of what the mode allows.
    const review = asText(at(detail, "review", "reason"));
    if (review !== "") say(styler.dim(wrapText("Reviewer: " + escape(review), this.reader.terminal.columns)));
    // Spec 069: the whole file as it will be written.
    const file = op.kind === "config" && !("diff" in detail) ? asText(detail["text"]) : "", line = styler.dim("┄".repeat(20));
    if (file !== "") say(`${line}\n${styler.file(shortened(file).replace(/\n$/, ""), columns)}\n${line}`);
    // What JHarness itself says of the change (spec 268).
    const note = asText(detail["note"]);
    if (note !== "") say(wrapText(escape(note), columns));
    say(`Allow ${escape(op.api)}: ${escape(op.summary)}?`);
  }
}
/** A text that would hold the terminal for long, without its middle, and saying so. */
function shortened(s: string): string {
  if (s.length <= LONGEST) return s;
  const half = LONGEST / 2;
  return `${s.slice(0, half)}\n[… ${s.length - LONGEST} characters not shown …]\n${s.slice(-half)}`;
}
