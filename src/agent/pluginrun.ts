// One loaded plugin (spec 128, D-167): its engine with the `plugin` sandbox profile, the events it named, and the state, display and actions that its last run
// returned. Its runs go one after the other, each in a fresh process; a slow one delays nothing else.
//
// What is shared, and how it is kept now that every `await` lets others in:
// - `#run` is the run under way. `#next` starts one only when there is none, in the same step, so that two never overlap.
// - The queue, the actions and `on` change while a run is under way; the run got its own copy of what it was given. A plugin that is turned off or reloaded
//   meanwhile marks its run as cut, and what that run returns changes nothing.
// - Events come in the middle of other agents' calls. They are only queued there; what follows starts from `#outside`, so that no run belongs to such a call.
import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentEngine, RunResult } from "../engine/agentengine.ts";
import { EventBus } from "../events/bus.ts";
import { Cancel, Interrupted } from "../events/cancel.ts";
import { SYSTEM, within } from "../events/clock.ts";
import type { HostType } from "../events/eventtypes.ts";
import { write, writing, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import type { ApiServices } from "../host/apiservices.ts";
import { runJs } from "../host/hostapi.ts";
import { HttpOperations } from "../net/httpoperations.ts";
import { asText } from "../net/jsonfields.ts";
import type { Operation } from "../security/operation.ts";
import { Caller, Unattended, type Prompter, type Reply, type Waiter } from "../security/permissions.ts";
import { pluginAgent, pluginGate, type Budget } from "./gates.ts";
import { HeldQuestions, NO_ONE } from "./heldquestions.ts";
import { hookNow } from "./hookrunner.ts";
import { cut } from "./javatext.ts";
import type { Plugin } from "./pluginlibrary.ts";
import { clean, parse, type Action, type Display, type PluginResult } from "./pluginresult.ts";
import type { PluginInfo, SessionParts } from "./sessionparts.ts";
import { TurnCounter } from "./turncounter.ts";

const MAX_QUEUE = 1000, MAX_BATCH = 200;
/** One run's events may fill several times this in the message that starts its process. */
const MAX_BATCH_CHARS = 1 << 20;
/** Picked actions that wait. */
const MAX_PICKED = 100;
/** Calls kept for /plugins and the pane. */
const RECENT_CALLS = 20;
/** Refused questions after which a plugin's changes are refused without asking (P-09). */
const MAX_REFUSED_QUESTIONS = 3;
/** Displays are one a second. */
export const DISPLAY_GAP_MS = 1000;
/** How long ending a plugin waits for its run, which itself waits a moment for a call that doesn't notice. */
const END_MS = 5000;
const MINUTE = 60_000;

const ENTRIES = ["init", "onEvents", "onAction"] as const;
type Entry = typeof ENTRIES[number];
/** One run: the function and its arguments as JSON text. */
interface Work { readonly entry: Entry; readonly args: readonly string[]; readonly events: number }
interface Call { readonly api: string; readonly summary: string; readonly status: string }
export interface PluginOptions {
  /** For tests: a shorter wait for an answer than settings allow. */
  readonly questionWait?: () => number;
}
const NO_DISPLAY: Display = { line: "", badge: "", rows: [] };

/** Counts what a plugin does within the last minute; false when there is no room. */
class Rate {
  readonly #times: number[] = [];
  take(perMinute: number): boolean {
    const now = SYSTEM.now();
    while (this.#times.length > 0 && this.#times[0]! < now - MINUTE) this.#times.shift();
    return this.#times.length < perMinute && this.#times.push(now) > 0;
  }
}

export class LivePlugin implements Budget {
  readonly agent: string;
  readonly #questions: HeldQuestions;
  readonly #turns: TurnCounter;
  readonly #services: ApiServices;
  readonly #engine: AgentEngine;
  readonly #outside = AsyncLocalStorage.snapshot();
  #has: readonly Entry[] = [];
  #loading = true;
  #on = true;
  /** Its session or a reload ended it for good. */
  #over = false;
  #status = "on";
  #run: { cut: boolean; readonly ended: Promise<void> } | null = null;

  readonly #queue: string[] = [];
  #dropped = 0;
  readonly #picked: string[] = [];
  #init = false;
  #nextRunAt = 0;
  /** Whether `#next` comes with the next turn of the event loop. */
  #looking = false;
  #alarm: (() => void) | null = null;

  /** As JSON. */
  #state = "null";
  #display = NO_DISPLAY;
  #actions: readonly Action[] = [];
  /** The display as it was last given out, as JSON, so that the same one isn't shown again. */
  #given = "";
  #toShow: Fields | null = null;
  #showAt = 0;
  #shownAt = -Infinity;

  readonly #count = { runs: 0, allowed: 0, asked: 0, refused: 0 };
  /** Settled by its first run: with what that failed with, or null. */
  readonly #first = Promise.withResolvers<string | null>();
  #failures = 0;
  #refusedQuestions = 0;
  #error = "";
  readonly #recent: Call[] = [];
  #callsThisRun = 0;
  readonly #calls = new Rate();
  readonly #events = new Rate();
  readonly #limitedAt = new Map<string, number>();

  constructor(readonly plugin: Plugin, private readonly s: SessionParts, private readonly o: PluginOptions) {
    const { name, manifest: { tools } } = plugin, base = s.pluginServices, { settings } = s, agent = this.agent = pluginAgent(name);
    const turns = this.#turns = new TurnCounter(agent, s.turns);
    this.#questions = new HeldQuestions(agent, this.#publish, () => false, () => !this.#on || this.silenced());
    // A3: plugins get no language servers, and only the user's pick reaches an agent.
    this.#services = { ...base, gate: pluginGate(base.gate, name, tools, this.#planMode, this, this.#waiter), origin: turns.origin, subagents: null, code: null,
      http: new HttpOperations(s.bus, turns.origin, settings.http, settings.timeouts) };
    // The runs' own sandbox events go nowhere: a plugin may run twice a second. No process waits for its next run, which may be long in coming.
    this.#engine = s.engine(agent, turns, "plugin", { bus: new EventBus(s.bus.session), spare: false });
  }
  get #settings(): SessionParts["settings"]["plugins"] { return this.s.settings.plugins; }
  get #name(): string { return this.plugin.name; }
  get on(): boolean { return this.#on; }
  /** Whether it was turned off by the user, not by its failures. */
  get turnedOff(): boolean { return !this.#on && this.#status === "off"; }
  readonly #publish = (type: HostType, body: Fields): void => { this.s.bus.publish(this.#turns.origin(), type, body); };
  readonly #planMode = (): boolean => this.s.permissions?.mode === "plan";

  /** Runs plugin.js once to see what it defines, with every api call refused. Throws what is wrong with it. */
  async load(): Promise<void> {
    const r = await this.#script(`;[${ENTRIES.map(e => "typeof " + e).join(", ")}].join(',')`);
    if (r.status !== "ok") throw new Error("plugin.js doesn't run: " + (r.error ?? r.status));
    const types = (r.value ?? "").split(",");
    this.#has = ENTRIES.filter((_, i) => types[i] === "function");
    if (!this.#has.includes("onEvents") && !this.#has.includes("onAction")) throw new Error("plugin.js defines neither onEvents nor onAction");
    this.#loading = false;
    this.#init = this.#has.includes("init");
  }
  start(): void { this.#soon(); }
  /** Runs plugin.js and then this. All of it is unattended, so what hooks ask about its calls waits with its own questions. */
  #script(js: string): Promise<RunResult> {
    return Unattended.run(this.agent, () => runJs(this.#engine, `${this.plugin.code}\n${js}`, this.#services), this.#waiter);
  }

  /**
   * What its first run, init's, failed with, or null when it went well, was cut off, or there is none; undefined when it isn't over after `ms`, or when the call
   * that waits for it is.
   */
  async firstError(ms: number): Promise<string | null | undefined> {
    if (!this.#has.includes("init") || !this.#on) return null;
    const signal = Cancel.current(), over = Promise.withResolvers<void>(), stop = (): void => over.resolve();
    signal?.addEventListener("abort", stop);
    let error: string | null | undefined;
    try { await within(SYSTEM, signal?.aborted ? 0 : ms, Promise.race([this.#first.promise.then(e => { error = e; }), over.promise])); }
    finally { signal?.removeEventListener("abort", stop); }
    return error;
  }

  // ---- What it is given

  /** An event that it named, as JSON. */
  offer(event: string): void {
    if (!this.#on || !this.#has.includes("onEvents")) return;
    if (this.#queue.length >= MAX_QUEUE) {
      this.#queue.shift();
      this.#dropped++;
    }
    this.#queue.push(event);
    this.#soon();
  }
  /** Keeps what its own api calls came to. */
  called(body: Fields): void {
    const status = asText(body["status"]);
    if (status === "ok") this.#count.allowed++;
    else if (status === "denied" || status === "blocked") this.#count.refused++;
    this.#recent.push({ api: asText(body["api"]), summary: clean(asText(body["summary"])), status });
    if (this.#recent.length > RECENT_CALLS) this.#recent.shift();
  }
  /** What moments of the same step bring makes one run. */
  #soon(): void {
    if (this.#looking || this.#over) return;
    this.#looking = true;
    this.#outside(() => setImmediate(() => { this.#looking = false; this.#next(); }));
  }
  /** Does what is due, one thing at a time, or sets the alarm for what is next. */
  #next(): void {
    this.#alarm?.();
    this.#alarm = null;
    if (this.#run || this.#over) return;
    const now = this.s.clock.now();
    if (this.#toShow && now >= this.#showAt) this.#show(this.#toShow, now);
    const work = this.#on ? this.#work(now) : null;
    if (work) {
      const ended = Promise.withResolvers<void>(), run = this.#run = { cut: false, ended: ended.promise };
      void this.#go(work, run).catch((e: unknown) => this.#fail(work.entry, "error", (e as Error).message)).finally(() => {
        this.#run = null;
        this.#first.resolve(this.#error === "" ? null : this.#error);
        ended.resolve();
        this.#soon();
        // What failed there is a listener; the plugin goes on.
      }).catch(() => {});
      return;
    }
    const due = Math.min(this.#toShow ? this.#showAt : Infinity, this.#on && this.#queue.length > 0 ? this.#nextRunAt : Infinity);
    if (due < Infinity) this.#alarm = this.s.clock.after(due - now, () => this.#next());
  }
  #work(now: number): Work | null {
    if (this.#init) {
      this.#init = false;
      return { entry: "init", args: [write(this.#context())], events: 0 };
    }
    const id = this.#picked.shift();
    if (id !== undefined) return { entry: "onAction", args: [write(id), this.#state], events: 0 };
    if (this.#queue.length === 0 || now < this.#nextRunAt) return null;
    const batch = this.#dropped > 0 ? [write({ type: "plugins.dropped", count: this.#dropped })] : [];
    this.#dropped = 0;
    for (let chars = 0; this.#queue.length > 0 && batch.length < MAX_BATCH && chars < MAX_BATCH_CHARS;) {
      const e = this.#queue.shift()!;
      chars += e.length;
      batch.push(e);
    }
    this.#nextRunAt = now + this.#settings.minInterval;
    return { entry: "onEvents", args: [`[${batch.join(",")}]`, this.#state], events: batch.length };
  }
  #context(): Fields {
    const { bus, workspace, permissions } = this.s;
    return { name: this.#name, scope: this.plugin.scope, session: bus.session, workspace: P.fileName(workspace) ?? workspace,
      mode: permissions?.mode ?? "ask" };
  }

  // ---- Its runs

  async #go({ entry, args, events }: Work, run: { readonly cut: boolean }): Promise<void> {
    const given: string[] = [];
    for (const a of args) given.push(`JSON.parse(${(await inSlices(writing(a))).join("")})`);
    if (run.cut) return;
    this.#callsThisRun = 0;
    const from = SYSTEM.now();
    const r = await this.#script(`;(function () { if (typeof ${entry} !== 'function') return 'null'; ` +
      `const r = ${entry}(${given.join(", ")}); return r === undefined || r === null ? 'null' : JSON.stringify(r); })()`);
    const durationMs = Math.floor(SYSTEM.now() - from), ran = (outcome: "ok" | "error"): void =>
      this.#publish("plugins.ran", { plugin: this.#name, entry, events, calls: this.#callsThisRun, durationMs, outcome });
    this.#count.runs++;
    if (r.status !== "ok") {
      ran("error");
      if (!run.cut) this.#fail(entry, r.limit === null ? "error" : "limit", r.error ?? r.status + (r.limit === null ? "" : ` (${r.limit})`));
      return;
    }
    let result: PluginResult;
    try { result = await parse(this.#name, r.value ?? "null"); }
    catch (e) {
      ran("error");
      if (!run.cut) this.#fail(entry, "result", (e as Error).message);
      return;
    }
    // The text may have taken a while to read.
    if (!run.cut) {
      this.#apply(result);
      this.#failures = 0;
      this.#error = "";
    }
    ran("ok");
  }
  #apply({ state, display, actions, emit }: PluginResult): void {
    if (state !== undefined) this.#state = state ?? "null";
    if (display !== undefined) this.#display = display ?? NO_DISPLAY;
    if (actions !== null) this.#actions = actions;
    const shown = { plugin: this.#name, ...this.#display, actions: this.#actions }, json = write(shown);
    if (json !== this.#given) {
      this.#given = json;
      const now = this.s.clock.now();
      this.#showAt = Math.max(now, this.#shownAt + DISPLAY_GAP_MS);
      this.#toShow = shown;
      if (this.#showAt <= now) this.#show(shown, now);
    }
    for (const raw of emit) {
      if (this.#events.take(this.#settings.eventsPerMinute)) this.s.bus.publishPlugin(this.#turns.origin(), this.#name, raw);
      else this.#limited("eventsPerMinute");
    }
  }
  #show(display: Fields, now: number): void {
    this.#toShow = null;
    this.#shownAt = now;
    this.#publish("plugins.display", display);
  }
  #fail(entry: Entry, reason: "error" | "limit" | "result", why: string): void {
    const error = this.#error = cut(why, 2000);
    this.#publish("plugins.failed", { plugin: this.#name, entry, reason, error });
    if (++this.#failures >= this.#settings.failuresToDisable && this.#on) {
      this.toggle(false, "host", `${this.#failures} failed runs in a row: ${error}`);
      this.#status = "failed";
    }
  }

  // ---- Its limits (P-06): for each run, for each minute, and events for each minute

  loading(): boolean { return this.#loading; }
  silenced(): boolean { return this.#refusedQuestions >= MAX_REFUSED_QUESTIONS; }
  take(op: Operation): string | null {
    const { apiCallsPerRun, apiCallsPerMinute, eventsPerMinute } = this.#settings;
    const no = (limit: string, did: string): string => {
      this.#limited(limit);
      return `plugin ${this.#name} ${did} (plugins.${limit})`;
    };
    // It was turned off while its run went on.
    if (!this.#on) return `plugin ${this.#name} is off`;
    if (this.#callsThisRun >= apiCallsPerRun) return no("apiCallsPerRun", `made its ${apiCallsPerRun} api calls for this run`);
    if (!this.#calls.take(apiCallsPerMinute)) return no("apiCallsPerMinute", `made its ${apiCallsPerMinute} api calls for this minute`);
    if (op.api === "emit" && !this.#events.take(eventsPerMinute)) return no("eventsPerMinute", `emitted its ${eventsPerMinute} events for this minute`);
    this.#callsThisRun++;
    return null;
  }
  /** Says that a limit was reached, once a minute. */
  #limited(limit: string): void {
    const now = SYSTEM.now();
    if (now < (this.#limitedAt.get(limit) ?? -Infinity) + MINUTE) return;
    this.#limitedAt.set(limit, now);
    this.#publish("plugins.limited", { plugin: this.#name, limit });
  }

  // ---- Its questions, held as a background subagent's are (D-072)

  get questions(): Pick<HeldQuestions, "waiting" | "answer" | "answerWith" | "refusal"> { return this.#questions; }
  /** A hook's question about one of its calls waits here too, but isn't the plugin's: a no to it doesn't count. */
  async #ask(op: Operation, real: Prompter, settled?: () => boolean): Promise<Reply> {
    const { interactive, settings: { agent } } = this.s, own = hookNow.getStore() === undefined;
    if (own) this.#count.asked++;
    const r = interactive && agent.backgroundQuestions === "wait"
      ? await this.#questions.hold(op, real, this.o.questionWait?.() ?? agent.backgroundQuestionWait, settled) : NO_ONE;
    if (own && r.answer !== "once" && r.answer !== "always") this.#refusedQuestions++;
    return r;
  }
  readonly #waiter: Waiter = (_, op, real) => this.#ask(op, real);
  /**
   * A question that the egress proxy asks for its connection. As its other questions: none once it is off, in plan mode or silenced; else held, yes or no only,
   * and a refusal counts.
   */
  async networkQuestion(op: Operation, real: Prompter, settled?: () => boolean): Promise<Reply> {
    if (!this.#on || this.#planMode() || this.silenced()) return { answer: "deny" };
    const asked = { ...op, detail: { ...op.detail, yesNoOnly: true } };
    const r = await Unattended.run(this.agent, () => Caller.as(this.agent, () => this.#ask(asked, real, settled)), this.#waiter);
    return r.answer === "always" ? { ...r, answer: "once" } : r;
  }

  // ---- The user's side

  /** The user picks an action (AC-08): the text for the input, or null for one that `onAction` runs. Nothing is sent. */
  pick(id: string, by: string): string | null {
    const a = this.#actions.find(a => a.id === id), name = this.#name;
    if (a === undefined) throw new Error(`Plugin ${name} offers no action ${id}.`);
    if (this.#picked.length >= MAX_PICKED) throw new Error(`Plugin ${name} still has ${MAX_PICKED} actions to run.`);
    const outcome = !this.#on ? "off" : a.kind === "send" ? "filled" : this.#has.includes("onAction") ? "queued" : "no onAction";
    if (outcome === "queued") {
      this.#picked.push(id);
      this.#soon();
    }
    this.#publish("plugins.action", { plugin: name, action: id, kind: a.kind, by, outcome });
    if (outcome === "off") throw new Error(`Plugin ${name} is off; /plugins on ${name} turns it on.`);
    if (outcome === "no onAction") throw new Error(`Plugin ${name} has no onAction.`);
    return outcome === "filled" ? a.send ?? "" : null;
  }
  /** /plugins on|off NAME (P-10), and the host after too many failures. */
  toggle(on: boolean, by: string, reason = on ? "turned on" : "turned off"): void {
    this.#on = on;
    this.#status = on ? "on" : "off";
    if (on) {
      this.#failures = this.#refusedQuestions = 0;
      this.#init = this.#has.includes("init");
      this.#soon();
    } else this.#drop();
    this.#publish("plugins.toggled", { plugin: this.#name, on, by, reason });
  }
  /** Forgets what it was to do and ends what it does. */
  #drop(): void {
    this.#queue.length = this.#picked.length = this.#dropped = 0;
    this.#init = false;
    this.#first.resolve(null);
    this.#questions.stop();
    if (this.#run) this.#run.cut = true;
    this.#engine.cancel();
  }
  /** Ends it for good: its run, its question and its engine. */
  async end(): Promise<void> {
    this.#over = true;
    this.#on = false;
    this.#status = "off";
    this.#alarm?.();
    this.#toShow = null;
    this.#drop();
    if (this.#run) await within(SYSTEM, END_MS, this.#run.ended);
    this.#engine.close();
  }

  /** What plugins.loaded says of it. */
  describe(): Fields {
    const { name, scope, manifest: { description, events, tools } } = this.plugin;
    return { name, scope, description, events, tools: [...tools], functions: this.#has };
  }
  info(): PluginInfo {
    const { name, scope, manifest: { description, events, tools } } = this.plugin, w = this.#questions.waiting, { line, rows } = this.#display;
    return { name, scope, description, status: this.#status, tools: [...tools], events, ...this.#count, calls: [...this.#recent],
      waiting: w === null ? "" : `${w.api}: ${w.summary}`, line, rows, actions: this.#actions, error: this.#error };
  }
  /** Whether nothing runs, waits to run or waits to be shown. */
  get idle(): boolean {
    return !this.#run && !this.#toShow && !this.#looking && (!this.#on || this.#queue.length === 0 && this.#picked.length === 0 && !this.#init);
  }
}
/** Loads the plugin as a start would and ends it again; throws what is wrong with it. It ends with the call that it is made in. */
export async function probe(plugin: Plugin, s: SessionParts): Promise<void> {
  const p = new LivePlugin(plugin, s, {}), signal = Cancel.current(), stop = (): void => { void p.end(); };
  signal?.addEventListener("abort", stop);
  try {
    if (!signal?.aborted) await p.load();
  } catch (e) {
    if (!signal?.aborted) throw e;
  } finally {
    signal?.removeEventListener("abort", stop);
    await p.end();
  }
  if (signal?.aborted) throw new Interrupted("interrupted");
}
