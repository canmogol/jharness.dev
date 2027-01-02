// Models whose replies a test lets go when it wants: one call of an agent waits until `reply`.
import type { Origin } from "../../src/events/bus.ts";
import type { EventBus } from "../../src/events/bus.ts";
import { ModelException, ModelProvider, reply, type ChatReply, type ChatRequest, type OnDelta } from "../../src/llm/modelprovider.ts";

interface Call { readonly request: ChatRequest; readonly answer: PromiseWithResolvers<string> }
export class GatedModel extends ModelProvider {
  readonly provider = "gated";
  readonly model = "gated";
  readonly #waiting: Map<string, Call>;
  readonly #calls: Map<string, number>;
  /** What broke the fake's own rules, such as two calls of one agent at once. */
  readonly faults: string[];
  constructor(private readonly bus: EventBus, private readonly origin: () => Origin, private readonly of: GatedModel | null = null) {
    super();
    this.#waiting = of ? of.#waiting : new Map();
    this.#calls = of ? of.#calls : new Map();
    this.faults = of ? of.faults : [];
  }
  /** The agents whose call waits for a reply now. */
  get waiting(): string[] { return [...this.#waiting.keys()].sort(); }
  request(agent: string): ChatRequest | null { return this.#waiting.get(agent)?.request ?? null; }
  calls(agent: string): number { return this.#calls.get(agent) ?? 0; }
  /** Answers the agent's call that waits. */
  reply(agent: string, text: string): void {
    const c = this.#waiting.get(agent);
    if (!c) throw new Error(`no model call of ${agent} waits; waiting: ${this.waiting.join(", ")}`);
    c.answer.resolve(text);
  }
  /** The agent's call that waits fails. */
  fail(agent: string, why: string): void { this.#waiting.get(agent)!.answer.reject(new ModelException(why)); }
  override cancel(): void { this.#waiting.get(this.origin().agent)?.answer.reject(new ModelException("cancelled")); }
  override forAgent(origin: () => Origin): ModelProvider { return new GatedModel(this.bus, origin, this.of ?? this); }
  override async stream(request: ChatRequest, onDelta: OnDelta): Promise<ChatReply> {
    const o = this.origin(), call: Call = { request, answer: Promise.withResolvers() }, who = { provider: "gated", model: "gated" };
    if (this.#waiting.has(o.agent)) { this.faults.push(`a second model call of ${o.agent} while one waits`);
      throw new ModelException("a second call of " + o.agent); }
    this.#waiting.set(o.agent, call);
    this.#calls.set(o.agent, this.calls(o.agent) + 1);
    let text: string;
    try {
      this.bus.publish(o, "model.request", { ...who, messages: request.messages.length });
      text = await call.answer.promise;
    } catch (e) {
      this.bus.publish(o, "model.error", { provider: "gated", message: (e as Error).message });
      throw e;
    } finally { this.#waiting.delete(o.agent); }
    this.bus.publish(o, "model.delta", { text });
    onDelta(text);
    this.bus.publish(o, "model.completed", { ...who, stopReason: "stop", inputTokens: 0, outputTokens: 0, text });
    return reply({ text, stopReason: "stop" });
  }
}
/** Its first reply stops in the middle of a word until `rest` is resolved, its thinking text likewise; the others come at once. */
export class HalfwayModel extends ModelProvider {
  readonly provider = "halfway";
  readonly model = "halfway";
  static readonly BEFORE = "alpha bravo char";
  static readonly AFTER = "lie delta echo";
  stopped = false;
  readonly rest = Promise.withResolvers<void>();
  #calls = 0;
  constructor(private readonly bus: EventBus, private readonly origin: () => Origin, private readonly thinking: boolean) { super(); }
  override async stream(_request: ChatRequest, onDelta: OnDelta): Promise<ChatReply> {
    const say = (text: string, thought = false): void => { this.bus.publish(this.origin(), thought ? "model.thinking_delta" : "model.delta", { text });
      if (!thought) onDelta(text); };
    let text = "Second reply.";
    if (this.#calls++ === 0) {
      say(HalfwayModel.BEFORE, this.thinking);
      this.stopped = true;
      await this.rest.promise;
      say(HalfwayModel.AFTER, this.thinking);
      say("\n\nThe end.");
      text = HalfwayModel.BEFORE + HalfwayModel.AFTER + "\n\nThe end.";
    } else say(text);
    this.bus.publish(this.origin(), "model.completed", { provider: "halfway", model: "halfway", stopReason: "stop", inputTokens: 0, outputTokens: 0, text });
    return reply({ text, stopReason: "stop" });
  }
}
