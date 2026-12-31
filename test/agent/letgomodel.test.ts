// Spec 248: a conversation changes in many ways (turns, stops, errors, compactions, undo, rewind, clear, resume, another model), and old results may go between any
// two of them. Each seed plays one random order against a model of a few lines, which keeps every message as it was and says what each request must hold.
// `LETGO_SEEDS=5000` tries more of them.
import { expect, test } from "bun:test";
import { AgentLoop, SUMMARY_ACK, SUMMARY_PREFIX, type Snapshot } from "../../src/agent/agentloop.ts";
import { RESULT_PREFIX } from "../../src/agent/oldresults.ts";
import { parse as parseState } from "../../src/agent/sessionstate.ts";
import { TurnCounter } from "../../src/agent/turncounter.ts";
import type { CacheTtl } from "../../src/config/modelprofiles.ts";
import type { AgentEngine, RunResult } from "../../src/engine/agentengine.ts";
import { Clock, type Host } from "../../src/engine/engine.ts";
import { EventBus, type Event } from "../../src/events/bus.ts";
import { write } from "../../src/events/json.ts";
import type { ApiServices } from "../../src/host/apiservices.ts";
import { Declined, ModelException, ModelProvider, reply, type ChatReply, type ChatRequest, type OnDelta } from "../../src/llm/modelprovider.ts";
import { allowAll } from "../../src/security/permissions.ts";
import { Gen } from "../support/gen.ts";
import { SimClock } from "../support/simclock.ts";
import { Kit } from "../llm/help.ts";

const SYSTEM = "You are a test. ".repeat(20);
const MINUTE = 60_000, SECOND = 1000;
/** For the bodies of requests. */
const ANTHROPIC = new Kit().provider("anthropic", "http://127.0.0.1:1");
/** A message as it was first, how much of it was printed when it is a result, and the number of its note. */
interface Msg { readonly role: string; readonly full: string; readonly printed: number | null; note: number | null }
const tokens = (s: string): number => Math.trunc((s.length * 2 + 6) / 7);
/** What a request must hold for it. No text here has a character that a cut could halve. */
function shown({ full, printed, note }: Msg, n = note): string {
  if (n === null) return full;
  const text = full.slice(RESULT_PREFIX.length, RESULT_PREFIX.length + printed!);
  return `${RESULT_PREFIX}${text.slice(0, 300)}\n[${(printed! - 600).toLocaleString("en-US")} characters let go to save room. api.oldResult(${n}) gives the whole result as it was; ` +
    `files may have changed since.]\n${text.slice(-300)}${full.slice(RESULT_PREFIX.length + printed!)}`;
}

/** A long message as a compaction's request has it. */
const middle = (s: string): string => s.length <= 6000 ? s : `${s.slice(0, 3000)}\n[… ${s.length - 6000} characters left out …]\n${s.slice(-3000)}`;

class World {
  readonly clock = new SimClock();
  readonly g: Gen;
  readonly events: Event[] = [];
  /** The model: the messages, when each turn began, what the notes stood for, and the time of the last reply. */
  msgs: Msg[] = [];
  starts = new Map<number, number>();
  given = new Map<number, string>();
  last: number | null = null;
  /** The last message with a note before results went again, until an answer came. */
  cached: Msg | null = null;
  /** How many messages the provider has counted, or 0, and the tokens it said. */
  counted = 0;
  known = 0;
  through = 0;
  letGoAt = 40_000;
  kind: { provider: string; ttl: CacheTtl | null; window: number; counts: boolean } = { provider: "anthropic", ttl: "5m", window: 200_000, counts: false };
  loop!: AgentLoop;
  turnNow = 0;
  /** For the coverage at the end. */
  readonly seen = new Map<string, number>();
  summary: { prompt: Msg; tail: Msg[] } | null = null;
  n = 0;
  constructor(seed: number) { this.g = new Gen(seed); this.start(null); }
  saw(what: string): void { this.seen.set(what, (this.seen.get(what) ?? 0) + 1); }
  text(chars: number): string { return `${this.n++}: ${"some words of a result\n".repeat(chars / 23 + 1)}`.slice(0, chars); }

  start(from: { snapshot: Snapshot; at: number } | null): void {
    const bus = new EventBus("s-model"), turns = new TurnCounter("main");
    bus.subscribe(e => {
      this.events.push(e);
      if (e.type === "loop.nudged") this.push("user", "Your last reply had code that didn't run (a code block marked ts, not js). Only a fenced block marked js runs:\n\n```js\n// your code\n```\n\nIf " +
        "you meant to run it, send it again in one js block. If you meant to finish, reply again without code.");
    });
    const engine = { run: this.#run, cancel: () => {} } as unknown as AgentEngine;
    const services = { bus, origin: turns.origin, gate: allowAll } as unknown as ApiServices;
    this.loop = new AgentLoop({ provider: this.provider(), engine, services, turns, system: [SYSTEM], maxSteps: 100, resultChars: 30_000, tracksStops: true, clock: this.clock });
    this.loop.stepNotes = () => this.#note;
    this.loop.letGoAt = this.letGoAt;
    this.loop.autoCompact = false;
    if (from) this.loop.restore(from.snapshot, from.at);
  }
  provider(): ModelProvider {
    const { kind } = this, answer = (q: ChatRequest, onDelta: OnDelta): Promise<ChatReply> => this.#answer(q, onDelta, kind.counts);
    return new class extends ModelProvider {
      readonly provider = kind.provider;
      readonly model = "m";
      override get contextWindow(): number { return kind.window; }
      override get cacheTtl(): CacheTtl | null { return kind.ttl; }
      stream(q: ChatRequest, onDelta: OnDelta): Promise<ChatReply> { return answer(q, onDelta); }
    }();
  }

  // ---- What the model says a request holds

  /** The rule of the spec, written a second time. */
  #expectLetGo(): void {
    const { msgs, kind, letGoAt } = this, results = msgs.filter(m => m.printed !== null), old = results.slice(0, Math.max(0, results.length - 5));
    const may = old.filter(m => m.note === null && m.printed! >= 2000), first = Math.max(0, ...this.given.keys()) + 1, now = this.clock.millis();
    if (letGoAt === 0 || may.length === 0) return;
    const size = this.counted <= msgs.length ? this.counted : 0, scale = this.known / (tokens(SYSTEM) + msgs.slice(0, size).reduce((n, m) => n + tokens(shown(m)) + 4, 0));
    const sum = (all: Msg[]): number => all.reduce((n, m) => n + tokens(m.full) - tokens(shown(m, first + may.indexOf(m))), 0), before = (m: Msg): boolean => msgs.indexOf(m) < size;
    const ofCounted = size === 0 ? 0 : Math.round(sum(may.filter(before)) * scale), saves = ofCounted + sum(may.filter(m => !before(m)));
    const paused = kind.ttl !== null && this.last !== null && now - this.last > (kind.ttl === "5m" ? 5 : 60) * MINUTE, off = kind.ttl === null && kind.provider === "anthropic";
    const least = Math.min(5000, letGoAt), needed = paused || off ? least : Math.max(least, Math.min(letGoAt, Math.floor(kind.window / 4)));
    if (saves < needed) return;
    this.cached = msgs.findLast(m => m.note !== null) ?? null;
    for (const [i, m] of may.entries()) {
      m.note = first + i;
      this.given.set(first + i, m.full.slice(RESULT_PREFIX.length, RESULT_PREFIX.length + m.printed!));
    }
    this.known -= ofCounted;
    this.saw(paused ? "pause" : "size");
    const e = this.events.findLast(e => e.type === "context.let_go")!.body;
    expect(e).toMatchObject({ results: may.length, reason: paused ? "pause" : "size" });
    expect((e["tokensBefore"] as number) - (e["tokensAfter"] as number)).toBe(saves);
    this.told++;
  }
  told = 0;
  check(what: string, messages: readonly { role: string; content: string }[]): void {
    const want = this.msgs.map(m => ({ role: m.role, content: shown(m) }));
    if (Bun.deepEquals(messages, want)) return;
    const i = want.findIndex((m, k) => messages[k]?.content !== m.content || messages[k]?.role !== m.role), cut = (s?: string): string => s === undefined ? "nothing" : JSON.stringify(s.slice(0, 80) + " … " + s.slice(-200));
    throw new Error(`${what}: ${messages.length} messages, not ${want.length}; the first other one is ${i}: ${cut(messages[i]?.content)}, not ${cut(want[i]?.content)}`);
  }
  /** Every copy is there exactly as long as its message. */
  copies(): void {
    const there = new Set(this.msgs.map(m => m.note));
    for (const [n, text] of this.given) {
      let got: string | null = null;
      try { got = this.loop.services.oldResults!.get(n); } catch (e) { expect((e as Error).message).toContain(`the copy of result ${n} is gone`); }
      if (got !== (there.has(n) ? text : null)) throw new Error(`copy ${n} is ${got === null ? "gone" : "there"}`);
    }
  }
  push(role: string, full: string, printed: number | null = null): void { this.msgs.push({ role, full, printed, note: null }); }

  // ---- The provider and the engine

  #answer = async (q: ChatRequest, onDelta: OnDelta, counts: boolean): Promise<ChatReply> => {
    const { g } = this;
    if (typeof q.system === "string") {
      // A compaction's request, which changes neither the time nor anything else until it has succeeded. It has each result as it was, for the last time.
      if (this.turning) { this.#expectLetGo(); this.asked = true; }
      const asked = q.messages[0]!.content;
      expect(asked).not.toContain("let go to save room. api.oldResult(");
      for (const m of this.msgs) if ((m.printed ?? 0) >= 2000 && !m.full.startsWith(RESULT_PREFIX + "[") && asked.includes(m.full.slice(0, 60))) {
        this.saw(m.note === null ? "summarized" : "summarized whole");
        // One that was read again twice may be there once, when the oldest messages are left out.
        if (!this.msgs.some(o => o.full.slice(0, 60) === m.full.slice(0, 60) && asked.includes(middle(o.full)))) throw new Error(`a compaction's request has a result only in part: ${JSON.stringify(m.full.slice(0, 80))}, note ${m.note}`);
      }
      this.clock.advance(g.of([0, 6 * MINUTE]));
      if (g.below(4) === 0) throw new ModelException("no summary");
      this.saw("compaction");
      this.compacted = true;
      return reply({ text: "Summary " + this.n++, stopReason: "end_turn" });
    }
    if (this.compacted) this.#afterCompaction(q.messages);
    // Old results go once before each request, and before its compaction.
    if (!this.asked) this.#expectLetGo();
    this.asked = false;
    this.check("a request", q.messages);
    const marks = [...new Set([this.cached, this.msgs.findLast(m => m.note !== null)])].map(m => m ? this.msgs.indexOf(m) : -1).filter(i => i >= 0);
    expect(q.marks ?? []).toEqual(marks);
    if (marks.length > 0) {
      const body = JSON.stringify(ANTHROPIC.body(q)).split('"cache_control"').length - 1;
      expect(body, "Anthropic takes 4").toBe(1 + marks.length + Math.min(1, 3 - marks.length));
      this.saw(marks.length + " marks");
    }
    this.saw("request");
    // A compaction while the turn has notes of its own, which it may keep.
    if (g.below(2) === 0 && this.msgs.slice(this.starts.get(this.loop.turnCounter.current)).some(m => m.note !== null)) [this.loop.autoCompact, this.loop.compactAt] = [true, 0.0001];
    this.clock.advance(g.of([0, SECOND, MINUTE]));
    const ended = (): void => { this.last = this.clock.millis(); this.cached = null; };
    switch (g.below(25)) {
      case 0: this.saw("error"); throw new ModelException("overloaded");
      case 1: this.saw("declined"); throw new Declined("no");
      case 2: onDelta("half a rep"); ended(); this.saw("cut off"); throw new ModelException("the stream was cut off");
      case 3: this.saw("stopped"); this.loop.interrupt(); throw new ModelException("interrupted");
      case 4: onDelta("half a rep"); this.loop.interrupt(); ended(); this.saw("stopped half way"); this.push("assistant", "half a rep"); throw new ModelException("interrupted");
      case 5: ended(); this.saw("cut off while it thought"); throw Object.assign(new ModelException("the stream broke"), { streamed: true });
    }
    const names = [...this.given.keys()], code = g.below(8) === 0 ? null : names.length > 0 && g.below(5) === 0 ? "old " + g.of([...names, 999_999])
      : g.below(12) === 0 ? "stop" : "print " + g.of([0, 100, 1990, 1992, 2100, 9000, 20_000, 31_000]);
    const text = code === null ? g.below(6) === 0 ? "```ts\napi.x()\n```" : "done" : "```js\n" + code + "\n```" + (g.below(6) === 0 ? "\n" : "");
    onDelta(text);
    ended();
    this.push("assistant", text);
    // A model that counts more tokens than we estimate, or fewer.
    const all = tokens(SYSTEM) + q.messages.reduce((n, m) => n + tokens(m.content) + 4, 0), inputTokens = Math.round(g.of([0.7, 1, 2]) * all), outputTokens = tokens(text) + 300;
    if (counts) [this.counted, this.known] = [this.msgs.length, inputTokens + outputTokens];
    return reply({ text, stopReason: "end_turn", endedAt: text.endsWith("```\n") ? "block" : null, ...counts && { inputTokens, outputTokens } });
  };
  compacted = false;
  asked = false;
  #note = "";
  #run = async (code: string, host: Host): Promise<RunResult> => {
    const { g } = this, [what, arg] = code.trim().split(" "), ok = (value: string): RunResult => ({ status: "ok", value, error: null, line: 0, limit: null, output: "", durationMs: 1 });
    // The code takes a while, at times longer than the cache lasts.
    this.clock.advance(g.of([0, 0, 0, MINUTE, 5 * MINUTE, 5 * MINUTE + 1]));
    this.#note = g.below(5) === 0 ? `The user's note ${this.n++}.` : "";
    const rest = this.#note === "" ? "" : "\n\n" + this.#note;
    if (what === "stop") {
      this.saw("stopped code");
      this.loop.interrupt();
      this.push("user", RESULT_PREFIX + "The user stopped this code with Esc." + rest, 0);
      return { status: "cancelled", value: null, error: "interrupted", line: 0, limit: null, output: "", durationMs: 1 };
    }
    let r: RunResult;
    if (what === "old") {
      const n = Number(arg), a = JSON.parse(await host("oldResult", [arg!], new Clock(), new AbortController().signal)) as { value?: string; error?: string };
      const want = this.msgs.some(m => m.note === n) ? this.given.get(n) : undefined;
      expect(a.value).toBe(want as string);
      this.saw(want === undefined ? "no copy" : "copy");
      r = ok(a.value ?? a.error!);
    } else r = ok(this.text(Number(arg)));
    // An old result may take a little more, so that one that was cut isn't cut again.
    const said = "Result: " + r.value, most = what === "old" && this.given.get(Number(arg)) === r.value ? Math.min(Math.max(30_000, r.value.length + 100), 31_000) : 30_000;
    const printed = said.length <= most ? said : `[${said.length - most} characters cut]\n${said.slice(-most)}`;
    const more = this.msgs.at(-1)!.full.endsWith("```\n") ? "\n\nNote: your reply was ended where its second code block began, as only the first one runs. Send the next one after you have read this result. If it was an answer for the user, they saw nothing from there on: write it again, with another label than js." : "";
    this.push("user", RESULT_PREFIX + printed + more + rest, printed.length);
    return r;
  };

  // ---- What the user does

  async turn(): Promise<void> {
    const prompt = "prompt " + this.n++, { g, loop } = this;
    this.push("user", prompt);
    this.starts.set(loop.turnCounter.current + 1, this.msgs.length - 1);
    // At times the context fills up in the turn.
    loop.autoCompact = g.below(4) === 0;
    loop.compactAt = loop.autoCompact ? g.of([0.0001, 0.05, 0.3]) : 0.8;
    this.asked = false;
    const r = await loop.turn(prompt);
    loop.autoCompact = false;
    if (this.compacted) this.#afterCompaction(loop.conversation);
    if (r.unsent) { this.msgs.pop(); this.starts.delete(loop.turnCounter.current); this.saw("taken back"); }
    expect(r.error ?? "").not.toMatch(/Error:/);
  }
  /** A summary stands for what was there; the turn's own messages stay, notes and all, or only its prompt. */
  #afterCompaction(now: readonly { role: string; content: string }[]): void {
    this.compacted = false;
    this.cached = null;
    const current = this.loop.turnCounter.current, inTurn = this.turning, start = inTurn ? this.starts.get(current)! : this.msgs.length, tail = this.msgs.slice(start);
    const fits = now.length === 2 + tail.length && tail.length > 0;
    expect(now[0]!.content).toStartWith(SUMMARY_PREFIX);
    expect(now[1]!.content).toBe(SUMMARY_ACK);
    this.msgs = [];
    this.push("user", now[0]!.content);
    this.push("assistant", SUMMARY_ACK);
    this.starts.clear();
    if (inTurn) this.starts.set(current, 2);
    if (fits && now[2]!.content === tail[0]!.full) { this.msgs.push(...tail); if (tail.some(m => m.note !== null)) this.saw("kept notes"); this.saw("kept turn"); }
    else if (inTurn) { expect(now[2]!.content).toStartWith(tail[0]!.full); this.push("user", now[2]!.content); }
    this.through = inTurn ? current - 1 : current;
    this.counted = 0;
  }
  turning = false;
  async act(): Promise<void> {
    const { g, loop } = this, cut = (turn: number): void => {
      this.counted = 0;
      const at = Math.min(...[...this.starts].filter(([t]) => t >= turn).map(([, i]) => i));
      this.msgs.length = Math.min(this.msgs.length, at);
      for (const t of [...this.starts.keys()]) if (t >= turn) this.starts.delete(t);
    };
    switch (g.below(20)) {
      case 0: { const t = loop.turns.at(-1); await loop.undo(); if (t !== undefined) { cut(t); this.saw("undo"); } break; }
      case 1: {
        const t = g.of([...loop.turns, 0]);
        if (t === 0 || t <= this.through) break;
        await loop.rewind(t - 1);
        cut(t);
        this.saw("rewind");
        break;
      }
      case 2: await loop.clear(); this.msgs = []; this.starts.clear(); this.counted = 0; this.cached = null; this.through = loop.turnCounter.current; this.saw("clear"); break;
      case 3: await loop.compact(); if (this.compacted) this.#afterCompaction(loop.conversation); break;
      case 4: case 5: {
        const s = await loop.snapshot(), at = this.clock.millis(), text = write({ version: 1, session: "s-model", workspace: "/w", updated: "x", forkedFrom: null, profile: null, model: null, ...s, conversation: s.conversation });
        const { conversation, turn, compactedThrough, firstPrompt, oldResults = null } = await parseState(text);
        // An older version keeps the conversation alone.
        const older = g.below(5) === 0;
        this.start({ snapshot: { conversation, turn, compactedThrough, firstPrompt, oldResults: older ? null : oldResults }, at });
        this.last = at;
        this.cached = null;
        this.starts.clear();
        this.counted = 0;
        this.through = turn;
        if (older) this.msgs = this.msgs.map(m => ({ role: m.role, full: shown(m), printed: null, note: null }));
        // Numbers whose notes are gone too may come again only when nothing tells of them.
        if (older) this.given = new Map([...this.given].filter(([n]) => this.msgs.some(m => m.full.includes(`api.oldResult(${n})`))));
        this.saw(older ? "resumed from 0.0.7" : "resumed");
        break;
      }
      case 6: this.kind = { ...g.of([{ provider: "anthropic", ttl: "5m" }, { provider: "anthropic", ttl: "1h" }, { provider: "anthropic", ttl: null }, { provider: "openai-compatible", ttl: null }] as const),
        window: g.of([8000, 32_000, 200_000, 1_000_000]), counts: g.below(2) === 0 }; loop.useProvider(this.provider()); this.cached = null; this.saw("model"); break;
      case 7: loop.letGoAt = this.letGoAt = g.of([0, 1000, 5000, 20_000, 40_000]); break;
      case 8: case 9: this.clock.elapsed += g.of([4 * MINUTE, 5 * MINUTE, 6 * MINUTE, 61 * MINUTE, -30 * MINUTE]); break;
      default: this.turning = true; try { await this.turn(); } finally { this.turning = false; }
    }
    this.check("the conversation", this.loop.conversation);
    this.copies();
  }
}

test("random orders of everything that changes a conversation", async () => {
  const seen = new Map<string, number>(), seeds = Number(process.env["LETGO_SEEDS"] ?? 150), first = Number(process.env["LETGO_FIRST"] ?? 1);
  for (let seed = first; seed < first + seeds; seed++) {
    const w = new World(seed);
    try { for (let i = 0; i < 60; i++) await w.act(); }
    catch (e) { throw new Error(`seed ${seed}: ${(e as Error).message}`, { cause: e }); }
    expect(w.events.filter(e => e.type === "context.let_go"), `seed ${seed}: nothing goes but by the rule`).toHaveLength(w.told);
    for (const [k, n] of w.seen) seen.set(k, (seen.get(k) ?? 0) + n);
  }
  if (process.env["LETGO_SEEDS"]) console.log([...seen].map(([k, n]) => `${k} ${n}`).join(", "));
  for (const what of ["request", "pause", "size", "copy", "no copy", "compaction", "summarized whole", "kept turn", "kept notes", "undo", "rewind", "clear", "resumed", "resumed from 0.0.7", "model", "error", "declined",
    "cut off", "cut off while it thought", "1 marks", "2 marks", "stopped", "stopped half way", "stopped code", "taken back"]) expect(seen.get(what) ?? 0, what).toBeGreaterThan(0);
}, 60_000);
