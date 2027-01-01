import { Breath } from "../events/slices.ts";
import { appendFileSync } from "node:fs";
import type { CacheTtl } from "../config/modelprofiles.ts";
import { DEFAULT_SUMMARY_TOKENS } from "../config/modelprofiles.ts";
import type { ModelPrice } from "../config/modelprice.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { sleep, SYSTEM } from "../events/clock.ts";
import { reason } from "../events/files.ts";
import { parse, utf8, write, type Fields } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import { isBlank } from "../events/paths.ts";
import { readText } from "../events/readtext.ts";
import { asBool, asInt, asText, at } from "../net/jsonfields.ts";
import { completed } from "./modelevents.ts";
import { ReplyEnd, STOP_SEQUENCES } from "./replyend.ts";
import { ModelException, ModelProvider, reply, type ChatReply, type ChatRequest, type OnDelta } from "./modelprovider.ts";

/** Spec 133: the longest wait between a reply's streamed lines. */
export const MAX_DELTA_MS = 1000;
/** For tests and recordings: what this replay claims, as a profile would. */
interface Claims { contextWindow: number; maxTokens: number; summaryTokens: number; price: ModelPrice | null; compactAt: number; compactBelowTier: boolean }
/** A recording as it is played, by one agent or several. `requests` is null where nobody asks for them: a long session would keep every prompt. */
interface Recording { readonly lines: readonly unknown[]; next: number; readonly requests: ChatRequest[] | null; readonly turn: Mutex; cut: AbortController; readonly claims: Claims }

/** A text's lines, each with its end. */
const withEnds = (s: string): string[] => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/**
 * Plays back recorded replies for tests that always go the same way (US-6.2). A recording is JSONL, one line for each model call:
 * {"reply":"…"}, optionally with "thinking", or {"error":"…"}. It publishes the same events as a real provider and connects to
 * nothing. Spec 133: "deltaMs":N waits N milliseconds before each streamed line after the first, so that a check can watch a
 * reply arrive; `cancel` stops the wait.
 */
export class ReplayProvider extends ModelProvider {
  readonly provider = "replay";
  readonly model = "replay";
  readonly #of: Recording;
  constructor(lines: readonly unknown[] | Recording, readonly bus: EventBus, readonly origin: () => Origin, claims: Partial<Claims> = {}) {
    super();
    this.#of = "claims" in lines ? lines : { lines: [...lines], next: 0, requests: [], turn: new Mutex(), cut: new AbortController(),
      claims: { contextWindow: 0, maxTokens: 0, summaryTokens: DEFAULT_SUMMARY_TOKENS, price: null, compactAt: 0, compactBelowTier: true, ...claims } };
  }
  /** Replies given as plain text, one for each call. */
  static ofReplies(replies: readonly string[], bus: EventBus, origin: () => Origin, claims: Partial<Claims> = {}): ReplayProvider {
    return new ReplayProvider(replies.map(reply => ({ reply })), bus, origin, claims);
  }
  static load(jsonl: string, bus: EventBus, origin: () => Origin): ReplayProvider {
    const lines = readText(jsonl).split(/\r\n|\r|\n/).filter(l => !isBlank(l)).map(l => parse(l));
    if (lines.some(l => at(l, "reply") === undefined && at(l, "error") === undefined)) throw new RangeError(jsonl + ': each line needs "reply" or "error"');
    const all = new ReplayProvider(lines, bus, origin).#of;
    return new ReplayProvider({ ...all, requests: null }, bus, origin);
  }
  override get contextWindow(): number { return this.#of.claims.contextWindow; }
  override get maxTokens(): number { return this.#of.claims.maxTokens; }
  override get summaryTokens(): number { return this.#of.claims.summaryTokens; }
  override get price(): ModelPrice | null { return this.#of.claims.price; }
  override get compactAt(): number { return this.#of.claims.compactAt; }
  override get compactBelowTier(): boolean { return this.#of.claims.compactBelowTier; }
  /** Changes what it claims, for tests. */
  claim(c: Partial<Claims>): this { Object.assign(this.#of.claims, c); return this; }
  /** The requests seen so far, for tests. */
  get requests(): readonly ChatRequest[] { return [...this.#of.requests ?? []]; }
  get remaining(): number { return this.#of.lines.length - this.#of.next; }
  /** The same recording, consumed in the same order, with another agent's events under its name (spec 030). */
  override forAgent(origin: () => Origin): ModelProvider { return new ReplayProvider(this.#of, this.bus, origin); }
  /** Spec 133: ends a paced reply's wait. */
  override cancel(): void { this.#of.cut.abort(new ModelException("interrupted")); }

  override stream(request: ChatRequest, onDelta: OnDelta): Promise<ChatReply> { return this.#of.turn.run(() => this.#play(request, onDelta)); }
  async #play(request: ChatRequest, onDelta: OnDelta): Promise<ChatReply> {
    const o = this.#of, publish = (type: Parameters<EventBus["publish"]>[1], body: Fields): void => { this.bus.publish(this.origin(), type, body); };
    const fail = (e: ModelException): never => { publish("model.error", { provider: "replay", message: e.message }); throw e; };
    o.cut = new AbortController();
    o.requests?.push(request);
    publish("model.request", { provider: "replay", model: "replay", messages: request.messages.length });
    if (o.next >= o.lines.length) return fail(new ModelException(`replay recording has no more replies (${o.lines.length} used)`));
    const line = o.lines[o.next++];
    if (at(line, "error") !== undefined) return fail(new ModelException(asText(at(line, "error"), "null")));
    const text = asText(at(line, "reply"), "null"), thinking = asText(at(line, "thinking")), n = (name: string): number => asInt(at(line, name));
    for (const t of withEnds(thinking)) publish("model.thinking_delta", { text: t });
    // Line by line, so that who reads it sees more than one delta, as with a real model.
    const pause = Math.min(Math.max(n("deltaMs"), 0), MAX_DELTA_MS);
    const breath = new Breath(), say = (t: string): void => { publish("model.delta", { text: t }); onDelta(t); }, end = request.oneBlock ? new ReplyEnd(say, o.cut.signal) : null;
    for (const [i, t] of withEnds(text).entries()) {
      await breath.take();
      if (i > 0) try { await sleep(SYSTEM, pause, o.cut.signal); } catch (e) { fail(e as ModelException); }
      if (end === null) { say(t); continue; }
      try { if (!await end.feed(t)) break; } catch (e) { if (e !== o.cut.signal.reason) throw e; fail(e as ModelException); }
    }
    // "stopSequence" in a recording: where the model stopped, as Anthropic names it, if the request asked for it.
    const named = asText(at(line, "stopSequence")), stopSequence = request.oneBlock && !request.noStops && STOP_SEQUENCES.includes(named) ? named : null;
    if (stopSequence !== null) end?.met(stopSequence);
    end?.finish();
    // A recording may give the token counts that the real model reported (spec 039).
    const r = reply({
      text: end?.text ?? text, thinking, stopSequence, endedAt: end?.ended ?? (stopSequence === null ? null : "sequence"),
      stopReason: asText(at(line, "stopReason"), "replay"), inputTokens: n("inputTokens"), outputTokens: n("outputTokens"),
      cacheReadTokens: n("cacheReadTokens"), cacheWriteTokens: n("cacheWriteTokens"), cacheWrite1hTokens: n("cacheWrite1hTokens"),
    });
    // Spec 214: "unpriced": true answers as a profile without a price would.
    publish("model.completed", completed("replay", "replay", r, asBool(at(line, "unpriced")) ? null : this.price));
    return r;
  }
}

/** Passes calls on to a real provider and appends each reply or error to a JSONL file that a ReplayProvider can play. */
export class RecordingProvider extends ModelProvider {
  constructor(readonly inner: ModelProvider, readonly file: string) { super(); }
  override get provider(): string { return this.inner.provider; }
  override get model(): string { return this.inner.model; }
  override get contextWindow(): number { return this.inner.contextWindow; }
  override get maxTokens(): number { return this.inner.maxTokens; }
  override get summaryTokens(): number { return this.inner.summaryTokens; }
  override get price(): ModelPrice | null { return this.inner.price; }
  override get compactAt(): number { return this.inner.compactAt; }
  override get compactBelowTier(): boolean { return this.inner.compactBelowTier; }
  override get cacheTtl(): CacheTtl | null { return this.inner.cacheTtl; }
  override get retrying(): boolean { return this.inner.retrying; }
  override discoverContext(): Promise<string | null> { return this.inner.discoverContext(); }
  override cancel(): void { this.inner.cancel(); }
  override abandonRetry(): boolean { return this.inner.abandonRetry(); }
  override close(): void { this.inner.close(); }

  override async stream(request: ChatRequest, onDelta: OnDelta): Promise<ChatReply> {
    try {
      const r = await this.inner.stream(request, onDelta);
      this.#append({ reply: r.text, ...r.thinking !== "" && { thinking: r.thinking } });
      return r;
    } catch (e) {
      if (e instanceof ModelException) this.#append({ error: e.message });
      throw e;
    }
  }
  #append(line: Fields): void {
    try { appendFileSync(this.file, utf8(write(line) + "\n")); }
    catch (e) { throw new Error(`cannot write recording ${this.file}: ${reason(e)}`); }
  }
}
