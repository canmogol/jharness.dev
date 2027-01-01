// api.spawnAgent (specs 026, 027, 080; D-064): a subagent is a fresh agent loop with its own conversation and its own engine (the `subagent` sandbox profile).
// It shares the session's files, tools, rules and permission gate, narrowed by the custom agent it runs as. It can't start agents itself.
//
// What is shared, and how it is kept now that every `await` lets others in:
// - `#runs` and the counts of what runs and what this turn started change in one step with the check that allows it: `#spawn` waits for its files first, then
//   checks and registers without a pause. `#claim` does the same for a new turn of an idle one, so that nobody starts two at once in one conversation.
// - A run's status, reply and steps are set together in `#finish`, before its event, so that whoever hears of the end reads them all.
// - A stop marks the run and cancels its loop, which then ends a turn that hasn't begun too; only the next `#claim` takes that back.
// - Closing comes first: from then on nothing starts, and what waits for its files finds the session closed.
import { AsyncLocalStorage } from "node:async_hooks";
import { ConfigError } from "../config/check.ts";
import { MODES } from "../config/permissionsettings.ts";
import type { AgentEngine } from "../engine/agentengine.ts";
import type { Event } from "../events/bus.ts";
import { Bell, SYSTEM, within } from "../events/clock.ts";
import type { HostType } from "../events/eventtypes.ts";
import { write, writing, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { CHUNK, inSlices } from "../events/slices.ts";
import type { ApiServices } from "../host/apiservices.ts";
import type { ModelProvider, OnDelta } from "../llm/modelprovider.ts";
import { HttpOperations } from "../net/httpoperations.ts";
import { asText } from "../net/jsonfields.ts";
import { Cancel, Interrupted } from "../process/cancel.ts";
import type { Operation } from "../security/operation.ts";
import { around, Caller, modeOf, stricter, Unattended, type Answer, type Mode, type PermissionGate, type Prompter, type Reply,
  type Waiter } from "../security/permissions.ts";
import { resolve, type AgentDefinition } from "./agentdefinition.ts";
import { AgentLoop, capped } from "./agentloop.ts";
import { both, planGate, toolsGate } from "./gates.ts";
import { HeldQuestions, NO_ONE, type Held } from "./heldquestions.ts";
import { cut } from "./javatext.ts";
import type { SessionParts, SessionSubagents, SubagentInfo, SubagentsFactory } from "./sessionparts.ts";
import { Turnstile } from "./turnstile.ts";
import { TurnCounter } from "./turncounter.ts";
import type { TurnResult } from "./turnstop.ts";

const MAX_TASK_CHARS = 20_000;
/** Subagents kept open for talking when idle; the oldest idle one beyond this is closed. */
export const MAX_OPEN = 16;
/** How long the browser card's current step and reply preview may be (spec 131). */
const CARD_LINE = 200;
/** Put before a message, so that it knows who is asking now. */
export const FROM_USER = "The user is talking to you directly now (not the agent that gave you the task). They say:\n\n";
export const FROM_AGENT = "The agent that gave you your task has a follow-up for you. It says:\n\n";
const FIELDS = ["agent", "background", "maxSteps", "mode", "model", "task"];

/** What a subagent needs only as long as it can take a turn. */
interface Live {
  readonly loop: AgentLoop;
  readonly engine: AgentEngine;
  /** A provider built for this subagent (spec 169), closed with it; null when it shares the parent's. */
  readonly own: ModelProvider | null;
}
interface Run {
  readonly name: string;
  readonly task: string;
  readonly customAgent: string;
  readonly model: string;
  /** Spec 140: the model id its provider calls, from its start; a later /model of main doesn't change it. */
  readonly modelId: string;
  readonly background: boolean;
  /** Spec 072: a /a-NAME run is the user's. */
  readonly byUser: boolean;
  /** Spec 069: the mode it asked for or its custom agent sets, or undefined for the session's. */
  readonly mode: Mode | undefined;
  readonly tools: ReadonlySet<string> | null;
  readonly turns: TurnCounter;
  readonly questions: HeldQuestions;
  /** Kept after the task, so that it can be talked to (spec 032); null once it is closed. */
  live: Live | null;
  /** running, or how its last turn ended. */
  status: string;
  steps: number;
  /** Those of its last turn alone. */
  lastSteps: number;
  startedAt: number;
  /** -1 while it runs. */
  durationMs: number;
  /** When its last turn ended (spec 148). */
  endedAt: number;
  reply: string;
  replyLine: string;
  error: string | null;
  /** The latest api call's summary while it runs (spec 131). */
  current: string;
  stopped: boolean;
  /** Its reply reached the main agent, or isn't meant for it. */
  collected: boolean;
  ended: PromiseWithResolvers<void>;
}
export interface SubagentOptions {
  /** For tests: a provider for each subagent instead of its profile's. */
  readonly provider?: (turns: TurnCounter) => ModelProvider;
  /** For tests: a shorter wait than settings allow. */
  readonly questionWait?: () => number;
}

/** Spec 131: text on one line for the browser's agent card, without control characters. */
export function cardLine(s: string, max: number): string {
  const one = P.strip(s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/ +/g, " "));
  // Never half of a surrogate pair (an emoji, say).
  return one.length <= max ? one : one.slice(0, /[\ud800-\udbff]/.test(one[max - 1]!) ? max - 1 : max) + "…";
}
/** Spec 131: a reply's first line with text, without a heading's `#`s. Looked for in the reply's first 64 KB. */
export function firstLine(reply: string): string {
  for (const [line] of reply.slice(0, CHUNK).matchAll(/[^\n\x0b\f\r\u0085\u2028\u2029]+/g)) {
    const t = P.strip(line).replace(/^#{1,6}[ \t]+/, "");
    if (t !== "" && !t.startsWith("```")) return cardLine(t, CARD_LINE);
  }
  return "";
}
/** A failure that another key, address or model may mend. */
const REFUSED = /returned HTTP 40[134]\b|^cannot reach |jharness egress proxy: cannot reach |^set the environment variable /;
const running = (r: Run): boolean => r.status === "running";
const fails = (why: string): never => { throw new Error(why); };
const strip = (v: unknown): string => P.strip(asText(v));
function only(req: Fields, method: string, known: readonly string[]): void {
  for (const f of Object.keys(req)) if (!known.includes(f)) fails(`${method} does not take "${f}" (takes: ${known.join(", ")})`);
}
/** What was wrong with a setting or a file, as the agent's own mistake. */
const asked = async <T>(body: () => T | Promise<T>): Promise<T> => {
  try { return await body(); }
  catch (e) { return e instanceof ConfigError ? fails(e.message) : Promise.reject(e); }
};

export class SubagentRunner implements SessionSubagents {
  onFinished: () => void = () => {};
  /** How long /stop, api.stopAgent and closing the session wait for a stopped subagent to end. */
  stopWaitMs = 5000;
  readonly #runs = new Map<string, Run>();
  /** The highest number given to one. */
  #started = 0;
  /** What the main agent's turn started or continued; only the latest turn counts. */
  #turn = { turn: 0, count: 0 };
  /** The one the user switched to (spec 032): its questions are asked at once. */
  #attended: string | null = null;
  #closed = false;
  /** Rung when a turn ends. */
  readonly #ends = new Bell();
  /** Work in the background belongs to no call: it has neither its caller nor its end. */
  readonly #outside = AsyncLocalStorage.snapshot();
  readonly #holds: boolean;

  constructor(private readonly s: SessionParts, private readonly o: SubagentOptions = {}) {
    this.#holds = s.interactive && s.settings.agent.backgroundQuestions === "wait";
    s.bus.subscribe(this.#observe);
  }
  #publish(r: Run, type: HostType, body: Fields): void { this.s.bus.publish(r.turns.origin(), type, body); }
  /** Spec 131: keeps each running subagent's latest api call. */
  readonly #observe = ({ type, agent, body }: Event): void => {
    const r = type === "api.call" ? this.#runs.get(agent) : undefined;
    if (r === undefined || !running(r)) return;
    const summary = asText(body["summary"]);
    r.current = cardLine(P.isBlank(summary) ? asText(body["api"]) : summary, CARD_LINE);
  };
  /** For tests: a subagent's loop. */
  loopOf(name: string): AgentLoop | null { return this.#find(name).live?.loop ?? null; }
  #find(name: string): Run {
    return this.#runs.get(name) ?? fails(`no subagent ${name} in this session${this.#runs.size === 0 ? "" : ` (known: ${[...this.#runs.keys()].join(", ")})`}`);
  }

  // ---- Starting one

  spawn(req: Fields): Promise<string> { return this.#spawn(req, false); }
  /**
   * /a-NAME TASK (spec 072): its reply goes to the user, not to the main agent. The limit for each turn is the model's and doesn't hold here; the one for what
   * runs does.
   */
  async startForUser(agent: string | null, task: string): Promise<string> {
    return (JSON.parse(await this.#spawn({ task, agent, background: true }, true)) as { agent: string }).agent;
  }

  async #spawn(req: Fields, byUser: boolean): Promise<string> {
    const { s } = this, { settings, loop: parent } = s, limits = settings.agent;
    only(req, "spawnAgent", FIELDS);
    const task = strip(req["task"]);
    if (task === "") fails('spawnAgent needs a "task"');
    if (task.length > MAX_TASK_CHARS) fails(`the task is longer than ${MAX_TASK_CHARS} characters`);
    const { agent = null, model = null, background: bg = null, maxSteps = null, mode: asksMode = null } = req;
    const def = agent === null ? null : await asked(() => resolve(s.home, s.workspace, s.trusted, asText(agent), s.definitionDeny, byUser));
    if (model !== null) {
      if (typeof model !== "string" || P.isBlank(model)) fails('"model" must be a profile name from api.models()');
      await asked(() => settings.models.resolve(model as string));
    } else if (def?.model != null && !this.o.provider) await asked(() => settings.models.resolve(def.model));
    if (bg !== null && typeof bg !== "boolean") fails('"background" must be true or false');
    const background = bg === true, most = parent.maxSteps;
    if (maxSteps !== null && (typeof maxSteps !== "number" || !Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > most))
      fails(`"maxSteps" must be a whole number from 1 to ${most} (this session's agent.maxSteps)`);
    const steps = maxSteps as number | null ?? Math.min(def?.maxSteps ?? limits.subagentMaxSteps, most);
    const room = (): void => {
      if (background) this.#room("start this one when one of them has finished", byUser);
      if (!byUser && this.#startedIn(s.turns.current) >= limits.subagentsPerTurn)
        fails(`this turn already started ${limits.subagentsPerTurn} subagents, the most one turn may (agent.subagentsPerTurn)`);
    };
    // Before the work for the prompt, and again when it is done, as others may have started meanwhile.
    room();
    const profile = model as string | null ?? def?.model ?? s.profile, listed = s.instructionFiles(profile), system = await s.prompt(profile, def);
    this.#alive();
    room();

    if (!byUser) this.#turn.count++;
    const name = `sub-${++this.#started}`, turns = new TurnCounter(name, s.turns);
    // Spec 069: a mode from the request or the custom agent; the stricter of the two, and never looser than the session.
    let mode = def?.mode ? modeOf(def.mode) : undefined;
    if (asksMode !== null) {
      if (!(MODES as readonly unknown[]).includes(asksMode)) fails('"mode" is plan, ask, accept-edits or auto');
      mode = stricter(modeOf(asksMode as string), mode);
    }
    const questions: HeldQuestions = new HeldQuestions(name, (type, body) => s.bus.publish(turns.origin(), type, body), () => !background || this.#attended === name,
      () => run.stopped || run.live === null);
    const { provider, own } = this.#provider(profile, turns), modelId = provider.model, engine = s.engine(name, turns, "subagent");
    const services: ApiServices = { ...s.services, gate: this.#gate(s.services.gate, name, def, mode, background), origin: turns.origin, subagents: null,
      http: new HttpOperations(s.bus, turns.origin, settings.http, settings.timeouts) };
    engine.functions = s.functions.sources;
    engine.helpers = def?.helpers ?? null;
    engine.skillHelpers = () => s.skills.helpers(name);
    const live = { loop: this.#loop({ provider, engine, services, turns, system, maxSteps: steps }), engine, own };
    const run: Run = {
      name, task, customAgent: def?.name ?? "default", model: profile ?? (modelId === "" ? "session" : modelId), modelId, background, byUser, mode, turns, live,
      questions, tools: both(s.agent?.tools ?? null, def?.tools ?? null),
      status: "running", steps: 0, lastSteps: 0, startedAt: SYSTEM.now(), durationMs: -1, endedAt: 0, reply: "", replyLine: "", error: null, current: "", stopped: false,
      // A run that the user started is never delivered to the main agent (spec 072).
      collected: byUser || !background, ended: Promise.withResolvers(),
    };
    if (mode !== undefined) s.permissions?.limit(name, mode);
    s.folders?.register(name, () => listed);
    this.#runs.set(name, run);
    this.#publish(run, "subagent.started", { task: cut(task, 2000), customAgent: run.customAgent, model: run.model, modelId, maxSteps: steps, background,
      mode: this.#modeOf(run), by: byUser ? "user" : "agent" });
    return this.#run(run, live, task);
  }
  /** The count of this turn, which starts anew with each. */
  #startedIn(turn: number): number {
    if (this.#turn.turn !== turn) this.#turn = { turn, count: 0 };
    return this.#turn.count;
  }
  /** Refuses another one in the background when as many run as may. */
  #room(then: string, byUser = false): void {
    const most = this.s.settings.agent.subagentsRunning;
    if (this.running().length >= most)
      fails(`${most} background subagents are running, the most at once (agent.subagentsRunning); ${byUser ? "" : "end your turn, and "}${then}`);
  }
  /** After a wait: the run that asked may be over, and the session closed. */
  #alive(): void {
    if (Cancel.cancelled()) throw new Interrupted("interrupted");
    if (this.#closed) fails("the session is closed");
  }
  /** The profile's own client, so that its events carry the subagent's name; without a profile (a replay) the parent's is shared. */
  #provider(profile: string | null, turns: TurnCounter): { provider: ModelProvider; own: ModelProvider | null } {
    if (this.o.provider) return { provider: this.o.provider(turns), own: null };
    if (profile === null) return { provider: this.s.loop.provider.forAgent(turns.origin), own: null };
    const own = this.s.provider(profile, turns);
    return { provider: own, own };
  }
  #gate(session: PermissionGate, name: string, def: AgentDefinition | null, mode: Mode | undefined, background: boolean): PermissionGate {
    let gate = def?.tools ? toolsGate(session, def.name, def.tools) : session;
    if (mode === "plan") gate = planGate(gate, def?.mode === "plan" ? def.name : name);
    const inner = gate, decide: PermissionGate["decide"] = background ? op => Unattended.run(name, () => inner.decide(op), this.#waiter)
      : op => inner.decide(op);
    // The gate is shared; marked as whose decision this is, the action reviewer sees the subagent's task (spec 038).
    return around(inner, { decide: op => Caller.as(name, () => decide(op)) });
  }
  #loop(o: Pick<ConstructorParameters<typeof AgentLoop>[0], "provider" | "engine" | "services" | "turns" | "system" | "maxSteps">): AgentLoop {
    const { s } = this, { loop: parent, settings: { agent } } = s, name = o.turns.agent, l = new AgentLoop({ ...o, resultChars: parent.resultChars, clock: s.clock });
    l.autoCompact = agent.autoCompact;
    l.compactAt = agent.compactAt;
    l.letGoAt = agent.letGoAt;
    l.around = block => s.around(block, name);
    // Spec 091: the user's changes to its todo list reach it with its next result, or its next turn.
    l.notes = l.stepNotes = () => s.plans.drainAgentNotes(name);
    l.stopHook = parent.stopHook;
    // Spec 166: diagnostics for the files it changes, from the session's servers.
    l.stepFeedback = parent.stepFeedback;
    // Spec 214: the run's --max-cost covers its requests too, also when it is set later.
    l.requestGate = () => parent.requestGate();
    l.gitSteps = parent.gitSteps;
    // Spec 164: it runs the checks only with checks.subagents; else main's cover its changes.
    if (parent.checks?.runsFor(name)) l.checks = parent.checks;
    l.folders = s.folders;
    return l;
  }

  // ---- Its turns

  /** A turn for the main agent: at once with its result, or in the background. */
  async #run(run: Run, live: Live, prompt: string): Promise<string> {
    if (!run.background) return this.#finish(run, await this.#take(live, prompt));
    // All of it is unattended, so what its hooks ask waits with its own questions.
    void this.#outside(() => Unattended.run(run.name, async () => { this.#finish(run, await this.#take(live, prompt)); }, this.#waiter))
      // `#finish` has ended the run; what failed is a listener.
      .catch(() => {});
    return write({ agent: run.name, status: "running" });
  }
  /** One turn, which ends with the call that it is made in. Never rejects. Between turns no process waits for its next block. */
  async #take({ loop, engine }: Live, prompt: string, onDelta?: OnDelta): Promise<TurnResult> {
    const signal = Cancel.current(), stop = (): void => loop.cancel();
    signal?.addEventListener("abort", stop);
    if (signal?.aborted) stop();
    engine.wake();
    try { return await loop.turn(prompt, onDelta ? { onDelta } : {}); }
    catch (e) { return { reply: "", stopReason: "error", steps: 0, error: (e as Error).message }; }
    finally {
      signal?.removeEventListener("abort", stop);
      engine.rest();
    }
  }
  #finish(run: Run, { reply: said, stopReason, steps, error: failure, cutOff }: TurnResult): string {
    // A report that was cut off looks whole to whoever waits for it.
    const own = run.live?.own ?? null, error = failure === null || own === null || !REFUSED.test(failure) || !this.s.outdated(own) ? failure ?? cutOff ?? null
      : `${failure} (${run.name} has the model entry and key from before /extensions reload; start a new subagent for the new ones)`;
    const status = run.stopped ? "stopped" : stopReason, durationMs = Math.floor(SYSTEM.now() - run.startedAt), reply = capped(said, this.s.loop.resultChars);
    Object.assign(run, { status, steps: run.steps + steps, lastSteps: steps, durationMs, endedAt: SYSTEM.now(), reply, replyLine: firstLine(said), error, current: "" });
    const why = error === null ? {} : { error };
    try { this.#publish(run, "subagent.completed", { stopReason: status, steps, durationMs, ...why }); }
    finally {
      run.ended.resolve();
      this.#ends.ring();
      this.#closeExtra();
    }
    if (run.background && !this.#closed) this.onFinished();
    return write({ agent: run.name, status, reply, stopReason: status, steps, ...why });
  }
  /** Takes an idle one for a new turn, in the same step as the checks before it. */
  #claim(run: Run, live: Live): void {
    Object.assign(run, { status: "running", stopped: false, current: "", ended: Promise.withResolvers<void>() });
    live.loop.resume();
  }

  async message(req: Fields): Promise<string> {
    only(req, "messageAgent", ["agent", "message"]);
    const name = strip(req["agent"]), message = strip(req["message"]), { settings: { agent: limits }, turns } = this.s;
    if (name === "") fails('messageAgent needs an "agent", such as sub-2 from api.agents()');
    if (message === "") fails('messageAgent needs a "message"');
    if (message.length > MAX_TASK_CHARS) fails(`the message is longer than ${MAX_TASK_CHARS} characters`);
    const run = this.#find(name), { live, background } = run;
    if (run.byUser) fails(name + " was started by the user (/a-NAME); its replies are theirs");
    if (name === this.#attended) fails(`the user is talking to ${name} (/switch); leave it to them`);
    this.#alive();
    if (live === null) return fails(`${name} is closed (by stopAgent, the user, or when more than ${MAX_OPEN} finished subagents were open); spawn a new one`);
    if (running(run)) fails(`${name} is still running${background ? "; end your turn: its reply starts a new turn of yours" : ""}`);
    if (background) this.#room(`message ${name} when one of them has finished`);
    if (this.#startedIn(turns.current) >= limits.subagentsPerTurn)
      fails(`this turn already started or continued ${limits.subagentsPerTurn} subagents, the most one turn may (agent.subagentsPerTurn)`);
    this.#turn.count++;
    this.#claim(run, live);
    Object.assign(run, { startedAt: SYSTEM.now(), durationMs: -1, collected: !background });
    this.#publish(run, "subagent.continued", { message: cut(message, 2000), background });
    return this.#run(run, live, FROM_AGENT + message);
  }
  async talk(name: string, message: string, onDelta?: OnDelta): Promise<TurnResult> {
    const run = this.#find(name), { live } = run;
    if (live === null) return fails(name + " is closed; you can't talk to it any more");
    if (running(run)) fails(name + " is still running its turn");
    this.#alive();
    this.#claim(run, live);
    // The user took the conversation over; the main agent isn't handed this reply.
    run.collected = true;
    const r = await this.#take(live, FROM_USER + message, onDelta);
    Object.assign(run, { status: r.stopReason, steps: run.steps + r.steps, endedAt: SYSTEM.now(), reply: r.reply, replyLine: firstLine(r.reply), current: "" });
    run.ended.resolve();
    this.#ends.ring();
    return r;
  }
  interrupt(name: string): void { this.#runs.get(name)?.live?.loop.interrupt(); }
  isOpen(name: string): boolean { return this.#runs.get(name)?.live != null; }
  reply(name: string): string | null {
    const r = this.#find(name);
    return running(r) ? null : r.reply;
  }
  tools(name: string): ReadonlySet<string> | null { return this.#find(name).tools; }

  // ---- Its questions

  /** A block that waits for the user keeps no reload waiting. */
  #ask(run: Run, op: Operation, real: Prompter, settled?: () => boolean): Promise<Reply> {
    if (run.background && !this.#holds && run.name !== this.#attended) return Promise.resolve(NO_ONE);
    return Turnstile.aside(() => run.questions.hold(op, real, this.o.questionWait?.() ?? this.s.settings.agent.backgroundQuestionWait, settled));
  }
  readonly #waiter: Waiter = (agent, op, real) => this.#ask(this.#find(agent), op, real);
  attend(name: string | null): void {
    this.#attended = name;
    if (name !== null) this.#runs.get(name)?.questions.askNow();
  }
  owns(agent: string): boolean { return this.#runs.has(agent); }
  /** A background one's waits as its other questions do; a foreground one's is asked as soon as those before it are answered. */
  async networkQuestion(agent: string, op: Operation, real: Prompter, settled?: () => boolean): Promise<Reply> {
    const run = this.#find(agent), ask = (): Promise<Reply> => Caller.as(agent, () => this.#ask(run, op, real, settled));
    return run.background ? Unattended.run(agent, ask, this.#waiter) : ask();
  }
  heldQuestions(): Map<string, Held> { return new Map([...this.#runs.values()].flatMap(r => r.questions.waiting ? [[r.name, r.questions.waiting]] : [])); }
  held(): string[] { return [...this.heldQuestions().keys()]; }
  async answer(agent: string): Promise<boolean> { return this.#find(agent).questions.answer(); }
  answerWith(agent: string, id: string, a: Answer): string | null { return this.#find(agent).questions.answerWith(id, a); }
  refusal(agent: string, id: string): string | null { return this.#find(agent).questions.refusal(id); }

  // ---- What the main agent gets

  get deliveryPending(): boolean {
    // One that was stopped starts no turn; its status comes with the next one.
    return [...this.#runs.values()].some(r => r.background && !running(r) && !r.collected && !r.stopped);
  }
  async awaitFinished(): Promise<boolean> {
    while (!this.deliveryPending) {
      if (this.running().length === 0) return false;
      await this.#ends.wait(SYSTEM, 60_000);
    }
    return true;
  }
  drainFinished(): string {
    const ready = [...this.#runs.values()].filter(r => r.background && !running(r) && !r.collected);
    if (ready.length === 0) return "";
    let text = "[Background subagents that finished since your last turn]";
    for (const r of ready) {
      r.collected = true;
      text += `\n\n${r.name} (${r.status} after ${r.steps} steps): ${r.reply}`;
      // Spec 163: one that failed says why, so that the main agent isn't left with an empty reply.
      if (r.error !== null) text += `${r.reply === "" ? "" : " "}[error: ${r.error}]`;
    }
    this.s.bus.publish(this.s.turns.origin(), "subagent.delivered", { agents: ready.map(r => r.name),
      ended: ready.map(r => ({ agent: r.name, status: r.status, steps: r.lastSteps })) });
    return text;
  }
  models(): string {
    const { settings: { models }, profile } = this.s;
    return write({ current: profile ?? models.defaultName, models: [...models.all.values()].map(({ name, provider, model, notes }) =>
      ({ name, provider, model, ...notes !== null && { notes } })) });
  }
  async agents(): Promise<string> {
    const rows = [...this.#runs.values()].map(r => {
      const status = this.#status(r), { live } = r;
      // Spec 080: whether api.messageAgent can continue it, and how much it already knows; spec 148: the provider's prompt cache lasts about 5 minutes.
      const idle = live === null || running(r) ? null : { contextTokens: live.loop.context().tokens, idleMs: Math.floor(SYSTEM.now() - r.endedAt) };
      return { agent: r.name, task: r.task, customAgent: r.customAgent, model: r.model, modelId: r.modelId, background: r.background, mode: this.#modeOf(r),
        status,
        steps: this.#steps(r), durationMs: this.#elapsed(r), open: live !== null, idle: idle !== null, by: r.byUser ? "user" : "agent", ...idle };
    });
    return (await inSlices(writing(rows))).join("");
  }
  list(): SubagentInfo[] {
    return [...this.#runs.values()].map(r => ({ name: r.name, task: r.task, customAgent: r.customAgent, model: r.model, modelId: r.modelId,
      background: r.background,
      status: this.#status(r), steps: this.#steps(r), durationMs: this.#elapsed(r), open: r.live !== null, mode: this.#modeOf(r),
      current: !running(r) ? "" : r.questions.waiting ? cardLine(r.questions.waiting.summary, CARD_LINE) : r.current, replyLine: r.replyLine }));
  }
  #status(r: Run): string { return running(r) && r.questions.waiting ? "waiting" : r.status; }
  #steps(r: Run): number { return running(r) && r.live ? r.live.loop.stepsNow : r.steps; }
  #elapsed(r: Run): number { return r.durationMs >= 0 ? r.durationMs : Math.floor(SYSTEM.now() - r.startedAt); }
  /** Spec 069: the mode its calls are decided in now. */
  #modeOf(r: Run): Mode { return this.s.permissions?.modeFor(r.name) ?? r.mode ?? "ask"; }

  // ---- Stopping and closing

  running(): string[] { return [...this.#runs.values()].filter(r => r.background && running(r)).map(r => r.name); }
  /** Stops these and waits for them; one whose call doesn't end in time ends when it returns. */
  async #stop(all: readonly Run[]): Promise<void> {
    for (const r of all) {
      r.stopped = true;
      r.questions.stop();
      r.live?.loop.cancel();
    }
    await within(SYSTEM, this.stopWaitMs, Promise.all(all.map(r => r.ended.promise)));
  }
  async stop(name: string): Promise<boolean> {
    const r = this.#runs.get(name);
    if (r === undefined || !running(r)) return false;
    await this.#stop([r]);
    return true;
  }
  async stopAll(): Promise<string[]> {
    const all = [...this.#runs.values()].filter(running);
    await this.#stop(all);
    return all.map(r => r.name);
  }
  /** api.stopAgent: stops a running one, or closes an idle one (spec 148), but not one that is the user's. */
  async stopAgent(name: string): Promise<string> {
    const run = this.#find(name), open = run.live !== null;
    if (await this.stop(name)) {
      // Its files are the main agent's too, and its own conversation is the only other place that says so.
      const left = this.s.loop.gitSteps?.stoppedAgent(name, !running(run)) ?? [];
      return write({ agent: name, status: run.status, ...left.length > 0 && { message: left.join(" ") } });
    }
    if (run.byUser && open) fails(name + " was started by the user (/a-NAME); leave it to them");
    if (name === this.#attended && open) fails(`the user is talking to ${name} (/switch); leave it to them`);
    const message = this.#close(run, "agent", "api.stopAgent");
    return write({ agent: name, status: run.status, open: false, ...message !== null && { message } });
  }
  closeByUser(name: string, reason: string): string {
    const run = this.#find(name);
    if (running(run)) fails(`${name} is running; /stop ${name} stops it`);
    if (name === this.#attended && run.live !== null) fails(`you're talking to ${name}; /switch main first`);
    return this.#close(run, "user", reason) ?? `Closed ${name}.`;
  }
  closeIdleByUser(reason: string): string[] {
    return this.#idle().filter(r => this.#close(r, "user", reason) === null).map(r => r.name);
  }
  /** Those that could be closed, oldest first: not the one that the user talks to. */
  #idle(): Run[] { return [...this.#runs.values()].filter(r => r.live !== null && !running(r) && r.name !== this.#attended); }
  /** Closes an idle one, which stays in the list; null, or why nothing changed. */
  #close(run: Run, by: string, reason: string): string | null {
    if (run.live === null) return run.name + " was already closed";
    this.#free(run);
    this.#publish(run, "subagent.closed", { by, reason });
    return null;
  }
  #closeExtra(): void { for (const r of this.#idle().slice(0, -MAX_OPEN)) this.#close(r, "host", `more than ${MAX_OPEN} open`); }
  #free(run: Run): void {
    const { live } = run;
    run.live = null;
    run.questions.stop();
    live?.engine.close();
    live?.own?.close();
  }
  async close(): Promise<void> {
    this.#closed = true;
    await this.stopAll();
    const late = [...this.#runs.values()].filter(running);
    for (const r of this.#runs.values()) this.#free(r);
    // Without an engine and a model nothing can hold these for long.
    if (late.length > 0) await within(SYSTEM, this.stopWaitMs, Promise.all(late.map(r => r.ended.promise)));
  }
}
export const subagents = (o?: SubagentOptions): SubagentsFactory => s => new SubagentRunner(s, o);
