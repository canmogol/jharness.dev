// Model-based tests of the session flow (spec 181, D-217). `Flow` is a small model of the allowed states and steps of the main agent's turns, its questions,
// the prompt's queue, Esc and subagents: the original's tla/SessionFlow.tla. A run makes a random sequence of steps from its seed, each one allowed in the
// model's state, runs them against the real UI and session, whose model answers only when the test says, and after every step waits until the real state is the
// model's. JHARNESS_FLOW_RUNS and JHARNESS_FLOW_STEPS make more and longer ones; JHARNESS_FLOW_SEED runs only the one that a failure named.
import { afterEach, describe, expect, test } from "bun:test";
import { AUTO_PROMPT } from "../../src/agent/session.ts";
import type { Event } from "../../src/events/bus.ts";
import { js, open, type Opened } from "../agent/opened.ts";
import { cleanUp, Gen } from "../support/help.ts";
import { GatedModel } from "./gated.ts";
import { Ui } from "./ui.ts";

afterEach(cleanUp);
const env = (name: string, usual: number): number => Number(process.env[name] ?? usual);
const RUNS = env("JHARNESS_FLOW_RUNS", 12), STEPS = env("JHARNESS_FLOW_STEPS", 24), SEED = env("JHARNESS_SEED", 1212);
/** agent.autoTurns in the runs, small so that the cap is reached; and the most messages, background and foreground subagents. */
const AUTO_TURNS = 2, MAX_MESSAGES = 5, MAX_BACKGROUND = 3, MAX_FOREGROUND = 2, STEP_LIMIT = 30_000;

type Main = "idle" | "model" | "question" | "fgsub";
/** Finished waits for a main turn to deliver its reply. */
type Sub = "model" | "question" | "finished" | "delivered" | "stopped" | "interrupted";
type Step = "type" | "mainDone" | "mainAsk" | "answerYes" | "answerNo" | "answerBrowser" |
  "spawnBg" | "spawnFg" | "fgDone" | "esc" | "subDone" | "subAsk" | "subAnswer" | "stop";
type Move = readonly [step: Step, sub?: string];
/** What is compared after every step. */
interface View {
  readonly busy: boolean;
  readonly queue: readonly string[];
  /** Whose model call waits. */
  readonly waiting: readonly string[];
  readonly asking: number;
  readonly held: number;
  readonly subs: Readonly<Record<string, string>>;
  readonly deliveryPending: boolean;
  /** The main turns started and ended. */
  readonly prompts: readonly string[];
  readonly stops: readonly string[];
}
class Flow {
  main: Main = "idle";
  auto = false;
  queue: string[] = [];
  typed = 0;
  autoRun = 0;
  readonly prompts: string[] = [];
  readonly stops: string[] = [];
  readonly subs = new Map<string, Sub>();
  readonly background: string[] = [];
  spawned = 0;
  foreground = 0;
  fg: string | null = null;
  questions = 0;
  get busy(): boolean { return this.main !== "idle"; }
  get deliveryPending(): boolean { return this.background.some(s => this.subs.get(s) === "finished"); }
  enabled(): Move[] {
    const m: Move[] = [], { main } = this;
    if (this.typed < MAX_MESSAGES && main !== "question") m.push(["type"]);
    if (main === "model") {
      m.push(["mainDone"], ["mainAsk"]);
      if (this.background.length < MAX_BACKGROUND) m.push(["spawnBg"]);
      if (this.foreground < MAX_FOREGROUND) m.push(["spawnFg"]);
    } else if (main === "question") m.push(["answerYes"], ["answerNo"], ["answerBrowser"]);
    else if (main === "fgsub") m.push(["fgDone"]);
    if (main !== "idle") m.push(["esc"]);
    for (const s of this.background) {
      const at = this.subs.get(s);
      if (at === "model") m.push(["subDone", s], ["subAsk", s]);
      if (at === "question") m.push(["subAnswer", s]);
      if ((at === "model" || at === "question") && main !== "question") m.push(["stop", s]);
    }
    return m;
  }
  /** A main turn starts; the finished replies go with it. */
  #start(prompt: string, auto: boolean): void {
    this.main = "model";
    this.auto = auto;
    this.prompts.push(prompt);
    for (const s of this.background) if (this.subs.get(s) === "finished") this.subs.set(s, "delivered");
  }
  #after(stop: string, autoRun: number): void {
    this.stops.push(stop);
    if (this.queue.length > 0) {
      const joined = this.queue.join("\n\n");
      this.queue = [];
      this.autoRun = 0;
      this.#start(joined, false);
    } else if (this.deliveryPending && autoRun < AUTO_TURNS) {
      this.autoRun = autoRun + 1;
      this.#start(AUTO_PROMPT, true);
    } else {
      this.autoRun = autoRun;
      this.main = "idle";
      this.auto = false;
    }
  }
  /** Gives the message typed, for `type`. */
  apply([step, sub = ""]: Move): string {
    switch (step) {
      case "type": {
        const text = "message " + ++this.typed;
        if (this.main === "idle") { this.autoRun = 0; this.#start(text, false); } else this.queue.push(text);
        return text;
      }
      case "mainDone": this.#after("done", this.autoRun); break;
      case "mainAsk": this.main = "question"; this.questions++; break;
      case "answerYes": case "answerNo": case "answerBrowser": this.main = "model"; break;
      case "spawnBg": { const s = "sub-" + ++this.spawned; this.subs.set(s, "model"); this.background.push(s); break; }
      case "spawnFg": this.fg = "sub-" + ++this.spawned; this.foreground++; this.subs.set(this.fg, "model"); this.main = "fgsub"; break;
      case "fgDone": this.subs.set(this.fg!, "delivered"); this.fg = null; this.main = "model"; break;
      case "esc":
        if (this.main === "fgsub") { this.subs.set(this.fg!, "interrupted"); this.fg = null; }
        // Esc stops the chain of automatic turns, whatever turn it stopped.
        this.#after("interrupted", AUTO_TURNS);
        break;
      case "subDone":
        this.subs.set(sub, "finished");
        if (this.main === "idle" && this.autoRun < AUTO_TURNS) { this.autoRun++; this.#start(AUTO_PROMPT, true); }
        break;
      case "subAsk": this.subs.set(sub, "question"); break;
      case "subAnswer": this.subs.set(sub, "model"); break;
      case "stop": this.subs.set(sub, "stopped"); break;
    }
    return "";
  }
  get view(): View {
    const status: Record<Sub, string> = { model: "running", question: "waiting", finished: "done", delivered: "done", stopped: "stopped",
      interrupted: "interrupted" };
    return { busy: this.busy, queue: [...this.queue],
      waiting: [...this.main === "model" ? ["main"] : [], ...[...this.subs].filter(([, p]) => p === "model").map(([s]) => s)].sort(),
      asking: this.main === "question" ? 1 : 0, held: 0, subs: Object.fromEntries([...this.subs].map(([s, p]) => [s, status[p]])),
      deliveryPending: this.deliveryPending,
      prompts: [...this.prompts], stops: [...this.stops] };
  }
}

/** A live UI and its session on a gated model, driven one step at a time. */
class Harness {
  readonly flow = new Flow();
  readonly trace: string[] = [];
  readonly events: Event[] = [];
  /** Broken rules in the events as they came. */
  readonly faults: string[] = [];
  // The model has no clock: each Esc is one of its own, never the double of the one before.
  readonly ui = new Ui({ stopAgainMs: 0 });
  #model!: GatedModel;
  #o!: Opened;
  #run!: Promise<void>;
  #over = false;
  #running = 0;
  #question = -1;
  #escaped = 0;
  async start(): Promise<void> {
    this.#o = this.ui.opened = await open({ settings: `{"agent":{"autoTurns":${AUTO_TURNS}}}`, prompter: op => this.ui.tui.prompter.ask(op), interactive: true,
      provider: (bus, origin) => this.#model = new GatedModel(bus, origin) });
    this.#o.bus.subscribe(e => {
      this.events.push(e);
      if (e.agent !== "main") return;
      if (e.type === "turn.started" && ++this.#running > 1) this.faults.push("two main turns at once");
      if (e.type === "turn.completed") this.#running--;
    });
    this.#run = this.ui.tui.run(this.#o.session).finally(() => { this.#over = true; });
    this.#run.catch(e => { this.faults.push("the UI failed: " + String(e)); });
    await this.settle("the start");
  }
  keys(text: string): void { this.ui.term.input.type(text); }
  async act(m: Move): Promise<void> {
    const { flow } = this, { session } = this.#o, model = this.#model, { main: before, fg } = flow, text = flow.apply(m), [step, sub = ""] = m;
    this.trace.push(`${this.trace.length + 1}. ${m.join(" ")}`);
    if (before === "question" && step === "esc") this.#escaped++;
    switch (step) {
      case "type": this.keys(text + "\r"); break;
      case "mainDone": model.reply("main", "Done."); break;
      case "mainAsk": model.reply("main", js(`api.writeFile('q${flow.questions}.txt', 'x')`)); break;
      case "answerYes": this.keys("y\r"); break;
      case "answerNo": this.keys("n\r"); break;
      case "answerBrowser": this.ui.tui.prompter.answer(this.#asked(), "once"); break;
      case "spawnBg": model.reply("main", js("api.spawnAgent({task: 'look around', background: true})")); break;
      case "spawnFg": model.reply("main", js("api.spawnAgent({task: 'look here'})")); break;
      case "fgDone": model.reply(fg!, "Looked here."); break;
      case "esc": this.keys("\x1b"); break;
      case "subDone": model.reply(sub, "Looked around."); break;
      case "subAsk": model.reply(sub, js(`api.writeFile('${sub}-${this.trace.length}.txt', 'x')`)); break;
      case "subAnswer": {
        const { id } = session.heldQuestions().get(sub)!;
        expect(session.answerWith(sub, id, "once"), "the browser's answer to " + sub).toBeNull();
        expect(session.answerWith(sub, id, "deny"), sub + "'s question took a second answer").not.toBeNull();
        break;
      }
      case "stop": this.keys(`/stop ${sub}\r`); break;
    }
    const question = this.#question;
    await this.settle(m.join(" "));
    // A question takes one answer: a late one is refused, and told why.
    if (before === "question" && ["answerYes", "answerNo", "answerBrowser", "esc"].includes(step))
      expect(() => this.ui.tui.prompter.answer(question, "deny")).toThrow(/^Already answered|stopped|isn't waiting/);
  }
  /** The id of the question that is asked in the terminal now. */
  #asked(): number {
    const w = this.ui.tui.prompter.waiting();
    expect(w.length, "one question waits").toBe(1);
    return this.#question = w[0]!.id;
  }
  /** Waits until the real session is in the model's state, and the terminal reads, so that the next keys reach what the model expects. */
  async settle(step: string): Promise<void> {
    const want = this.flow.view, { tui } = this.ui;
    let got!: View;
    for (const end = performance.now() + STEP_LIMIT; ;) {
      got = this.#observe();
      if (this.faults.length + this.#model.faults.length > 0) throw new Error([...this.faults, ...this.#model.faults].join("\n"));
      if (Bun.deepEquals(got, want) && tui.reader.reading && (want.asking === 1 || tui.prompter.watcher === null)) break;
      if (performance.now() > end) throw new Error(`after ${step}:\n  model: ${JSON.stringify(want)}\n  real:  ${JSON.stringify(got)}`);
      await Bun.sleep(2);
    }
    if (this.flow.main === "question") this.#asked();
  }
  #observe(): View {
    const { tui } = this.ui, w = tui.prompter.waiting(), asking = w.filter(x => x.asking).length, { subagents } = this.#o.session;
    const of = (type: string, field: string): string[] => this.events.filter(e => e.agent === "main" && e.type === type).map(e => String(e.body[field]));
    return { busy: tui.busy, queue: tui.queued.map(q => q.text), waiting: this.#model.waiting, asking, held: w.length - asking,
      subs: Object.fromEntries(subagents!.list().map(s => [s.name, s.status])), deliveryPending: subagents!.deliveryPending,
      prompts: of("turn.started", "prompt"), stops: of("turn.completed", "stopReason") };
  }
  /** /exit: the turn that runs stops, every subagent ends, and nothing is left. */
  async finish(): Promise<void> {
    const { flow } = this, count = (type: string): number => this.events.filter(e => e.type === type).length;
    if (flow.main === "question") await this.act(["answerNo"]);
    this.trace.push("/exit");
    this.keys("/exit\r");
    await this.#run;
    await this.#o.close();
    expect([...this.faults, ...this.#model.faults]).toEqual([]);
    expect(this.#model.waiting, "no model call waits after the session closed").toEqual([]);
    for (const s of this.#o.session.subagents!.list()) expect(s.status).not.toBe("running");
    const sent = flow.prompts.filter(p => p !== AUTO_PROMPT).flatMap(p => p.split("\n\n"));
    expect(sent, "each message sent once, in order").toEqual(Array.from({ length: flow.typed - flow.queue.length }, (_, i) => `message ${i + 1}`));
    expect(count("turn.completed"), "every turn ended").toBe(count("turn.started"));
    // Esc ends the call that asked, and with it its question, which then has no decision in the log.
    expect(count("permission.decided"), "every question got its decision").toBeGreaterThanOrEqual(count("permission.asked") - this.#escaped);
  }
  async stop(): Promise<void> {
    if (!this.#over) { this.ui.term.input.end(); await this.#run?.catch(() => {}); }
    await this.#o?.close();
  }
}
async function drive(name: string, play: (h: Harness) => Promise<void>): Promise<void> {
  const h = new Harness();
  try {
    await h.start();
    await play(h);
    await h.finish();
  } catch (e) {
    throw new Error(`session flow failed, ${name}\nsteps:\n${h.trace.join("\n")}\n${(e as Error).message}\nscreen's end:\n${h.ui.plain.slice(-2000)}`,
      { cause: e });
  } finally { await h.stop(); }
}
const steps = (name: string, ...moves: Move[]): Promise<void> => drive(name, async h => {
  for (const m of moves) {
    expect(h.flow.enabled(), `${m.join(" ")} is allowed in the model's state`).toContainEqual(m);
    await h.act(m);
  }
});
const play = (seed: number): Promise<void> => drive(`seed ${seed} (rerun with JHARNESS_FLOW_SEED=${seed})`, async h => {
  const g = new Gen(seed);
  for (let i = 0; i < STEPS; i++) {
    const moves = h.flow.enabled();
    // Idle with nothing left to type: the run is over.
    if (moves.length === 0) break;
    await h.act(g.of(moves));
  }
});

describe("SessionFlowModelTest", () => {
  test("randomStepsKeepTheRealSessionInTheModelsState", async () => {
    const only = process.env["JHARNESS_FLOW_SEED"];
    if (only !== undefined) { await play(Number(only)); return; }
    for (let i = 0; i < RUNS; i++) await play(SEED * 1000 + i);
  }, 600_000);
  test("escOnAUsersTurnStartsNoAutomaticTurn", () => steps("Esc after a reply waits", ["type"], ["spawnBg"], ["subDone", "sub-1"], ["esc"]), STEP_LIMIT);
  test("escOnAQuestionStopsItOnce", () => steps("Esc on a question", ["type"], ["mainAsk"], ["esc"], ["type"], ["mainDone"]), STEP_LIMIT);
  test("escStopsAForegroundSubagentWithItsParent", () => steps("Esc on a foreground subagent", ["type"], ["spawnFg"], ["type"], ["esc"], ["mainDone"]),
    STEP_LIMIT);
  // The Esc is read after the answer and before the prompt reads again: it stops the turn there too.
  test("escRightAfterAnAnswerStopsTheTurn", () => drive("Esc right after an answer", async h => {
    await h.act(["type"]);
    await h.act(["mainAsk"]);
    h.trace.push("answerNo and esc in one write");
    h.flow.apply(["answerNo"]);
    h.flow.apply(["esc"]);
    h.keys("n\r\x1b");
    await h.settle("answerNo and esc");
  }), STEP_LIMIT);
  test("theModelKeepsTheInvariants", () => {
    const g = new Gen(SEED), holds = (ok: boolean, what: string): void => { if (!ok) throw new Error(what); };
    for (let run = 0; run < 2000; run++) {
      const f = new Flow();
      for (let i = 0; i < 40; i++) {
        const moves = f.enabled();
        if (moves.length === 0) break;
        const m = g.of(moves), queued = f.queue.length;
        f.apply(m);
        holds(f.queue.length === 0 || f.busy, "a message waits only while a turn runs");
        holds(f.autoRun <= AUTO_TURNS, "automatic turns stay under the cap");
        holds(f.fg === null || f.main === "fgsub", "a foreground subagent runs only in its parent's turn");
        holds(m[0] !== "esc" || f.main === "idle" || queued > 0 && !f.auto, "Esc returns to idle unless typed messages go next");
        holds(f.prompts.length === f.stops.length + (f.busy ? 1 : 0), "one main turn at a time");
      }
    }
  });
});
