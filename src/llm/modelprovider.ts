// A streaming chat model (D-013): what the agent loop knows of one, whoever serves it.
import { DEFAULT_SUMMARY_TOKENS, type CacheTtl } from "../config/modelprofiles.ts";
import type { ModelPrice } from "../config/modelprice.ts";
import type { Origin } from "../events/bus.ts";
import type { EndedAt } from "./replyend.ts";

/** One message. The system prompt goes in the request. */
export interface ChatMessage { readonly role: "user" | "assistant"; readonly content: string }
export const user = (content: string): ChatMessage => ({ role: "user", content });
export const assistant = (content: string): ChatMessage => ({ role: "assistant", content });

export interface ChatRequest {
  /** The prompt's blocks, from what never changes to what changes most (D-312); one text for a one-off request. */
  readonly system: readonly string[] | string | null;
  readonly messages: readonly ChatMessage[];
  /** 0 means the profile's maxTokens. */
  readonly maxTokens: number;
  /** Whether the request may mark its prefix for the prompt cache (spec 040); one-off requests, such as a compaction summary, don't. */
  readonly cache: boolean;
  /** Positions of messages, at most two, up to which the prompt cache should have an entry besides the last one's (D-314). */
  readonly marks?: readonly number[];
  /** The reply ends where a second code block or a made-up result begins (spec 264): for an agent's conversation, where only the first block runs. */
  readonly oneBlock?: boolean;
  /** Without what makes the model stop there by itself, as it once stopped too early. */
  readonly noStops?: boolean;
  /** What the caller knows of this prompt, for a reply whose provider doesn't say: its tokens, 0 when nobody counted it, and how many the prompt cache gave for the last one. */
  readonly expected?: { readonly tokens: number; readonly cached: number };
}
/** About 3.5 characters a token, which overestimates a little for code and English. */
export const estimate = (text: string): number => Math.trunc((text.length * 2 + 6) / 7);
export const chat = (system: ChatRequest["system"], messages: readonly ChatMessage[], maxTokens = 0, cache = true, marks: readonly number[] = []): ChatRequest =>
  ({ system, messages: [...messages], maxTokens, cache, ...marks.length > 0 && { marks } });

/** The whole system prompt as one text, the same characters that a provider sends in blocks. */
export const systemText = (system: ChatRequest["system"]): string => typeof system === "string" ? system : system?.join("") ?? "";

export interface ChatReply {
  /** The reply; the only part searched for code (D-046). */
  readonly text: string;
  /** The model's thinking, or empty; never run or sent back (D-046). */
  readonly thinking: string;
  /** As the provider reported it, such as stop, end_turn or max_tokens. */
  readonly stopReason: string;
  /** The whole prompt, cached parts included (spec 040). */
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** The parts of the prompt read from the provider's cache and written to it. */
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  /** Spec 205: the part of cacheWriteTokens written to the 1-hour cache. */
  readonly cacheWrite1hTokens: number;
  /** The part of outputTokens that was thinking, shown or not; null when the provider doesn't say. */
  readonly thinkingTokens: number | null;
  /** Why the reply was ended early (spec 264), or null. */
  readonly endedAt: EndedAt | null;
  /** Which of our stop sequences the model stopped at, or null. */
  readonly stopSequence: string | null;
  /** The stream was closed before the provider said what the reply took: outputTokens is at least what it was. */
  readonly usageEstimated: boolean;
  /** Not even the prompt's tokens are the provider's: they, their cached share and the cost are about what it was, more or less. */
  readonly inputEstimated: boolean;
}
export const reply = (r: Partial<ChatReply> & Pick<ChatReply, "text" | "stopReason">): ChatReply =>
  ({ thinking: "", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheWrite1hTokens: 0, thinkingTokens: null, endedAt: null, stopSequence: null, usageEstimated: false, inputEstimated: false, ...r });

/** A model call failed: an HTTP error, a provider's error event, a stream cut off or a missing key. */
export class ModelException extends Error {
  /** Some of the answer had come, if only thinking, so the model had read the request and its prompt cache was used. */
  streamed = false;
  /** @param retryable the provider says the request may succeed if it is sent again (an overloaded or rate-limit error event) */
  constructor(message: string, readonly retryable = false) { super(message); }
}

/** The provider's safety filter refused the request, or cut its reply off after some text. */
export class Declined extends ModelException {}
/** The stop reasons of a request that the provider's safety filter refused or cut off: Anthropic's, and that of OpenAI and those like it. */
export const DECLINED: readonly string[] = ["refusal", "content_filter"];

export type OnDelta = (text: string) => void;
/** Takes a part of a reply, and says whether the reply goes on; it takes its time for a large one, and the next may only come then. */
export type OnText = (text: string) => boolean | Promise<boolean>;
export abstract class ModelProvider {
  /** openai-compatible or anthropic. */
  abstract readonly provider: string;
  abstract readonly model: string;
  /** Streams a reply; each part of its text goes to `onDelta` and is published as model.delta. Rejects with a ModelException. */
  abstract stream(request: ChatRequest, onDelta: OnDelta): Promise<ChatReply>;
  /** The most tokens one request may hold, prompt and reply together (spec 039); 0 when unknown. */
  get contextWindow(): number { return 0; }
  /** The reply size this provider asks for, which compaction keeps free (spec 039); 0 when unknown. */
  get maxTokens(): number { return 0; }
  /** The summary a compaction asks for, in tokens (spec 066); a thinking model's reasoning needs room on top. */
  get summaryTokens(): number { return DEFAULT_SUMMARY_TOKENS; }
  /** Spec 204: the profile's price, whose first tier compaction keeps requests under; null when it sets none. */
  get price(): ModelPrice | null { return null; }
  /** Spec 204 (D-233): the profile's own compactAt, which wins over agent.compactAt; 0 when unset. */
  get compactAt(): number { return 0; }
  /** Spec 204 (D-233): whether compaction keeps requests under the price's first tier. */
  get compactBelowTier(): boolean { return true; }
  /** Spec 205 (D-234): the TTL this provider's requests mark the prompt cache with, or null for none. */
  get cacheTtl(): CacheTtl | null { return null; }
  /**
   * Spec 066: asks the server once how much context it loaded the model with, publishes model.context_window, and gives a line
   * for the user, or null when there is nothing to say. Providers that know their window do nothing.
   */
  discoverContext(): Promise<string | null> { return Promise.resolve(null); }
  /** Stops a running `stream`, which then rejects. */
  cancel(): void {}
  /** Spec 171: whether `stream` now waits between attempts of a failed request. */
  get retrying(): boolean { return false; }
  /**
   * Spec 171: ends a retry wait at once, so that `stream` rejects and the caller can send the request elsewhere. A request in
   * flight is never cut. Says whether a wait ended.
   */
  abandonRetry(): boolean { return false; }
  /** This provider for another agent that shares it, whose events go under its own name (spec 030); one built for each agent gives itself. */
  forAgent(_origin: () => Origin): ModelProvider { return this; }
  /**
   * Spec 169: ends what this provider holds. Called by the one that built it, once no call can come. A provider shared through
   * forAgent is never closed by the agent it was shared with.
   */
  close(): void {}
}
