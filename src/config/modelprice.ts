// What a model profile's tokens cost, in US dollars per million tokens (spec 049, D-084). Set by the user; JHarness ships no
// price list, since prices change and differ between accounts and servers.

interface Prices {
  readonly input: number;
  readonly output: number;
  /** Prompt tokens read from the cache. */
  readonly cacheRead: number;
  /** Prompt tokens written to the cache, to the 5-minute one when a reply splits them by TTL (spec 205). */
  readonly cacheWrite: number;
  /** Prompt tokens written to the 1-hour cache (spec 205, D-234). */
  readonly cacheWrite1h: number;
}
/** Spec 204 (D-233): the price of a request whose prompt, cached parts included, passes `above` tokens: of all of it, not only of the tokens past it. */
export interface PriceTier extends Prices { readonly above: number }
export interface ModelPrice extends Prices {
  /** Higher prices, `above` strictly rising; empty for none. */
  readonly tiers: readonly PriceTier[];
}
/** The highest price per million tokens a setting may give, and the most tiers a price may list. */
export const MAX = 10_000, MAX_TIERS = 4;

/** Spec 204: the tier a request is priced at: 0 for the base price, else the number of the highest tier its whole prompt passed. */
export const tier = (p: ModelPrice, promptTokens: number): number => p.tiers.findLastIndex(t => promptTokens > t.above) + 1;

/**
 * The cost of one request, in dollars, at the tier its prompt reached.
 * @param input the whole prompt, cached parts included (spec 040)
 * @param write1h the part of `write` that went to the 1-hour cache (spec 205)
 */
export function cost(price: ModelPrice, input: number, output: number, read: number, write: number, write1h = 0): number {
  const p = price.tiers[tier(price, input) - 1] ?? price;
  const fresh = Math.max(0, input - read - write), hour = Math.min(Math.max(write1h, 0), Math.max(0, write));
  return (fresh * p.input + read * p.cacheRead + (write - hour) * p.cacheWrite + hour * p.cacheWrite1h + output * p.output) / 1_000_000;
}
/** The prompt size compaction keeps requests under for a tier: 5% less, for the estimate between the model's counts. */
export const tierLimit = (above: number): number => above - Math.ceil(above * 0.05);

// Spec 205 (D-234): Anthropic's prompt-cache prices as multiples of a model's input price, used when a profile's price
// doesn't set them. From Anthropic's pricing and prompt-caching pages, read 2026-12-22.
export const WRITE_5M = 1.25, WRITE_1H = 2;
/** Claude Opus and Sonnet 5.5 and 5.6, in any provider's id form (claude-opus-5-5, anthropic.claude-sonnet-5-5@…). */
const HALF = /(?:^|[^a-z])(?:opus|sonnet)-5[-.][56](?![0-9])/;
/** Claude Fable and Mythos 5.1 and later point releases; plain 5 reads at the usual tenth. */
const QUARTER = /(?:^|[^a-z])(?:fable|mythos)-5[-.][1-9](?![0-9])/;
/** The cache-read multiplier for a model id. */
export function readMultiplier(model: string): number {
  const m = model.toLowerCase();
  return QUARTER.test(m) ? 0.025 : HALF.test(m) ? 0.05 : 0.1;
}
