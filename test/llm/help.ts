import type { ModelProfile } from "../../src/config/modelprofiles.ts";
import { parse as settings } from "../../src/config/settings.ts";
import { EventBus, main, toLine, type Event } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import type { HttpProvider, Options } from "../../src/llm/httpprovider.ts";
import { chat, ModelException, user, type ModelProvider } from "../../src/llm/modelprovider.ts";
import { create } from "../../src/llm/modelproviders.ts";

export const ANTHROPIC = "anthropic", OPENAI = "openai-compatible";
export const REQ = chat("You write JS.", [user("read a")]);

/** Providers whose events and retry waits are kept; the waits end at once. */
export class Kit {
  readonly bus = new EventBus("s-llm");
  readonly events: Event[] = [];
  readonly waited: number[] = [];
  constructor() { this.bus.subscribe(e => this.events.push(e)); }
  /** A provider for a profile named p; the key is what its variable holds. `over` sets what settings would refuse, such as a very short timeout. */
  provider(kind: string, serverUrl: string, profile: Fields = {}, key: string | null = "key", o: Options = {}, over: Partial<ModelProfile> = {}): HttpProvider {
    const base = kind === OPENAI ? serverUrl + "/v1" : serverUrl, keys = kind === ANTHROPIC ? { apiKeyEnv: "TEST_KEY" } : {};
    const s = settings(write({ models: { p: { provider: kind, baseUrl: base, model: "m-1", maxTokens: 100, ...keys, ...profile } } }), "test");
    return create({ ...s.models.resolve("p"), ...over }, this.bus, () => main(1), n => n === "TEST_KEY" ? key : null, { waiter: async ms => { this.waited.push(ms); return true; }, ...o });
  }
  of(type: string): Fields[] { return this.events.filter(e => e.type === type).map(e => e.body); }
  first(type: string): Fields { return this.of(type)[0]!; }
  get types(): string[] { return this.events.map(e => e.type); }
  get deltas(): unknown[] { return this.of("model.delta").map(b => b["text"]); }
  /** Whether any event holds the text. */
  says(text: string): boolean { return this.events.some(e => toLine(e).includes(text)); }
}
export async function fails(p: ModelProvider, req = REQ): Promise<string> {
  try { await p.stream(req, () => {}); }
  catch (e) { if (e instanceof ModelException) return e.message; throw e; }
  throw new Error("the call didn't fail");
}
