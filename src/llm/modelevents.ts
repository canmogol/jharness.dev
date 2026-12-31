import type { ModelPrice } from "../config/modelprice.ts";
import * as Price from "../config/modelprice.ts";
import type { Fields } from "../events/json.ts";
import type { ChatReply } from "./modelprovider.ts";

/** Most characters of `text` or `thinking` put on the event. */
export const MAX_CHARS = 64 * 1024;
const capped = (key: string, value: string): Fields => value.length <= MAX_CHARS ? { [key]: value }
  : { [key]: value.slice(0, MAX_CHARS), [key + "Cut"]: value.length - MAX_CHARS };

/**
 * The model.completed body every provider publishes (D-046).
 * @param price with one, costUsd is what the request cost (spec 049), at the tier its prompt reached (spec 204): priceTier is that
 *   tier, 0 for the base price, and priceTierAbove the size it passed
 * @param cacheTtl spec 205: the request's cache TTL, when it marked the cache
 */
export function completed(provider: string, model: string, r: ChatReply, price: ModelPrice | null = null, cacheTtl: string | null = null): Fields {
  const some = (key: string, n: number): Fields => n > 0 ? { [key]: n } : {}, tier = price ? Price.tier(price, r.inputTokens) : 0;
  return {
    provider, model, stopReason: r.stopReason, inputTokens: r.inputTokens, outputTokens: r.outputTokens,
    ...some("cacheReadTokens", r.cacheReadTokens), ...some("cacheWriteTokens", r.cacheWriteTokens), ...some("cacheWrite1hTokens", r.cacheWrite1hTokens),
    ...cacheTtl !== null && { cacheTtl }, ...r.thinkingTokens !== null && { thinkingTokens: r.thinkingTokens },
    ...r.endedAt !== null && { endedAt: r.endedAt }, ...r.usageEstimated && { usageEstimated: true }, ...r.inputEstimated && { inputEstimated: true },
    ...price && { costUsd: Math.round(Price.cost(price, r.inputTokens, r.outputTokens, r.cacheReadTokens, r.cacheWriteTokens, r.cacheWrite1hTokens) * 1e8) / 1e8 },
    ...price && price.tiers.length > 0 && { priceTier: tier, ...tier > 0 && { priceTierAbove: price.tiers[tier - 1]!.above } },
    ...capped("text", r.text),
    // Spec 068: the count, so that an event line can say how much the model thought without the text.
    ...r.thinking !== "" && { thinkingChars: r.thinking.length, ...capped("thinking", r.thinking) },
  };
}
