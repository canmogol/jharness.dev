import { describe, expect, test } from "bun:test";
import * as P from "../../src/config/modelprice.ts";
import { cacheTtl, type ModelProfile } from "../../src/config/modelprofiles.ts";
import { badProfile, CLAUDE, LOCAL, profile } from "./help.ts";

type Prices = [input: number, output: number, cacheRead: number, cacheWrite: number, cacheWrite1h?: number];
const rates = ([input, output, cacheRead, cacheWrite, cacheWrite1h = cacheWrite]: Prices): Omit<P.ModelPrice, "tiers"> => ({ input, output, cacheRead, cacheWrite, cacheWrite1h });
const price = (p: Prices, tiers: P.PriceTier[] = []): P.ModelPrice => ({ ...rates(p), tiers }), tier = (above: number, ...p: Prices): P.PriceTier => ({ above, ...rates(p) });
const of = (p: object): P.ModelPrice => profile(p).price!, claude = (model: string, more: object = {}): object => ({ provider: "anthropic", model, ...more });

describe("PriceSettingsTest", () => {
  test("noPriceByDefault", () => { for (const p of [CLAUDE, LOCAL]) expect(profile(p).price).toBeNull(); });
  test("cachePricesDefaultByProvider", () => {
    const c = of({ ...CLAUDE, price: { input: 3, output: 15 } });
    expect(c.cacheRead).toBeCloseTo(0.3, 12);
    expect(c).toMatchObject({ input: 3, output: 15, cacheWrite: 3.75 });
    expect(of({ ...LOCAL, price: { input: 0.5, output: 1, cacheRead: 0.05 } })).toEqual(price([0.5, 1, 0.05, 0.5]));
    expect(of({ ...LOCAL, price: { input: 0, output: 0 } })).toEqual(price([0, 0, 0, 0]));
  });
  test("costCountsCachedTokensAtTheirPrice", () => {
    const p = price([3, 15, 0.3, 3.75]);
    expect(P.cost(p, 10_000, 2000, 6000, 1000)).toBeCloseTo((3000 * 3 + 6000 * 0.3 + 1000 * 3.75 + 2000 * 15) / 1e6, 12);
    expect(P.cost(p, 0, 0, 0, 0)).toBe(0);
    // Never a negative fresh count.
    expect(P.cost(p, 5000, 0, 6000, 0)).toBeCloseTo(6000 * 0.3 / 1e6, 12);
  });
  test("refusesBadPrices", () => {
    for (const [v, says] of [[3, "price: expected an object"], [{ output: 15 }, "price.input is required"], [{ input: 3 }, "price.output is required"], [{ input: -1, output: 15 }, "price.input: expected US dollars per million tokens"],
      [{ input: "3", output: 15 }, "price.input: expected"], [{ input: 3, output: 20_000 }, "from 0 to 10000"], [{ input: 3, output: 15, currency: "EUR" }, "price.currency is not a known price"]] as const) badProfile({ ...CLAUDE, price: v }, says);
  });
});

describe("PriceTierSettingsTest", () => {
  const haiku = (tiers?: unknown): object => ({ ...CLAUDE, contextWindow: 1_000_000, price: { input: 0.1, output: 0.5, ...tiers === undefined ? {} : { tiers } } }), at = (above: number): object => ({ above, input: 1, output: 1 });
  test("tiersParseWithTheBasePricesDefaults", () => {
    const p = of(haiku([{ above: 100_000, input: 0.5, output: 2.5 }, { above: 500_000, input: 1, output: 5, cacheRead: 0.2, cacheWrite: 2 }]));
    expect(p.tiers).toEqual([tier(100_000, 0.5, 2.5, 0.05, 0.625, 1), tier(500_000, 1, 5, 0.2, 2, 2)]);
    expect(of({ ...LOCAL, price: { input: 1, output: 2, tiers: [{ above: 8000, input: 3, output: 4 }] } }).tiers).toEqual([tier(8000, 3, 4, 3, 3)]);
    expect(of(haiku()).tiers).toEqual([]);
  });
  test("upToFourTiersStrictlyRisingBelowTheWindow", () => {
    const four = [1000, 2000, 3000, 999_999].map(at);
    expect(of(haiku(four)).tiers).toHaveLength(4);
    badProfile(haiku([...four, at(4000)]), "models.m.price.tiers: at most 4 tiers");
    badProfile(haiku([at(2000), at(2000)]), "price.tiers[1].above (2000) must be above the previous tier's (2000)");
    badProfile(haiku([at(2000), at(1000)]), "price.tiers[1].above (1000) must be above");
    badProfile(haiku([at(1_000_000)]), "price.tiers[0].above (1000000) must be below contextWindow (1000000)");
    // Without a set contextWindow the window is found at start (spec 066), so only the largest window bounds it.
    expect(of({ ...CLAUDE, price: { input: 3, output: 15, tiers: [at(300_000)] } }).tiers[0]!.above).toBe(300_000);
  });
  test("refusesBadTiers", () => {
    const one = at(1000);
    for (const [v, says] of [[{}, ": expected a list of tiers"], [[], ": expected a list of tiers"], [[3], "[0]: expected an object"], [[{ input: 1, output: 1 }], "[0].above is required"], [[at(0)], "[0].above: expected a whole number of input tokens from 1"],
      [[at(-5)], "[0].above: expected a whole number"], [[at(1000.5)], "[0].above: expected a whole number"], [[{ ...one, above: "100000" }], "[0].above: expected a whole number"], [[{ above: 1000, output: 1 }], "[0].input is required"],
      [[{ above: 1000, input: 1 }], "[0].output is required"], [[{ ...one, input: -1 }], "[0].input: expected US dollars per million tokens"], [[{ ...one, output: 20_000 }], "[0].output: expected US dollars per million tokens, from 0 to 10000"],
      [[{ ...one, cacheRead: "x" }], "[0].cacheRead: expected"], [[{ ...one, cacheWrite: -2 }], "[0].cacheWrite: expected"], [[{ ...one, marginal: true }], "[0].marginal is not a known tier setting"]] as const) badProfile(haiku(v), "models.m.price.tiers" + says);
  });
  test("aProfilesOwnCompactAt", () => {
    expect([profile(CLAUDE), ...[0.5, 0.95].map(compactAt => profile({ ...CLAUDE, compactAt }))].map(p => p.compactAt)).toEqual([0, 0.5, 0.95]);
    for (const compactAt of [0.49, 0.96, 1, 0, "0.7", true]) badProfile({ ...CLAUDE, compactAt }, `models.m.compactAt=${compactAt}: expected a share of the context window from 0.5 to 0.95`);
  });
  test("compactBelowTierIsOnUnlessSetOff", () => {
    expect([profile(CLAUDE), ...[false, true].map(on => profile({ ...CLAUDE, compactBelowTier: on }))].map(p => p.compactBelowTier)).toEqual([true, false, true]);
    badProfile({ ...CLAUDE, compactBelowTier: "no" }, "models.m.compactBelowTier: expected true or false");
  });

  const TIERED = price([0.1, 0.5, 0.01, 0.125], [tier(100_000, 0.5, 2.5, 0.05, 0.625), tier(200_000, 1, 5, 0.1, 1.25)]);
  test("theTierIsTheHighestWhoseAboveThePromptPassed", () => {
    expect([0, 99_999, 100_000, 100_001, 200_000, 200_001].map(n => P.tier(TIERED, n))).toEqual([0, 0, 0, 1, 1, 2]);
    expect(P.tier(price([1, 1, 1, 1]), 5_000_000)).toBe(0);
  });
  test("theWholeRequestIsPricedAtItsTier", () => {
    for (const [input, output, i, o] of [[99_999, 1000, 0.1, 0.5], [100_000, 1000, 0.1, 0.5], [100_001, 1000, 0.5, 2.5], [200_000, 10, 0.5, 2.5], [200_001, 10, 1, 5]] as const)
      expect(P.cost(TIERED, input, output, 0, 0)).toBeCloseTo((input * i + output * o) / 1e6, 12);
  });
  test("cacheTokensCountTowardTheTierAndArePricedAtIt", () => {
    expect(P.cost(TIERED, 100_001, 500, 80_000, 10_000)).toBeCloseTo((10_001 * 0.5 + 80_000 * 0.05 + 10_000 * 0.625 + 500 * 2.5) / 1e6, 12);
    // One token fewer stays at the base price, cache prices included.
    expect(P.cost(TIERED, 100_000, 500, 80_000, 10_000)).toBeCloseTo((10_000 * 0.1 + 80_000 * 0.01 + 10_000 * 0.125 + 500 * 0.5) / 1e6, 12);
    expect(P.cost(TIERED, 200_001, 0, 150_000, 50_000)).toBeCloseTo((1 + 150_000 * 0.1 + 50_000 * 1.25) / 1e6, 12);
  });
  // Rounded toward the safe side.
  test("theMarginIsFivePercentOfAbove", () => expect([P.tierLimit(100_000), P.tierLimit(199)]).toEqual([95_000, 189]));
});

describe("PromptCacheSettingsTest", () => {
  test("onForAnthropicByDefault", () => expect([CLAUDE, { ...CLAUDE, promptCache: false }, LOCAL].map(p => profile(p).promptCache)).toEqual([true, false, false]));
  test("refusesBadValues", () => {
    badProfile({ ...CLAUDE, promptCache: "yes" }, "promptCache: expected true or false");
    badProfile({ ...LOCAL, promptCache: true }, "promptCache applies only to anthropic profiles");
  });
});

describe("PromptCacheTtlSettingsTest", () => {
  const ttl = (more: object): ModelProfile => profile({ ...CLAUDE, ...more });
  test("fiveMinutesByDefaultAndOneHourWhenSet", () => {
    expect(ttl({}).promptCacheTtl).toBe("5m");
    expect([{}, { promptCacheTtl: "1h" }, { promptCacheTtl: "5m" }].map(m => cacheTtl(ttl(m)))).toEqual(["5m", "1h", "5m"]);
  });
  test("noEffectWithTheCacheOff", () => {
    const off = ttl({ promptCache: false, promptCacheTtl: "1h" });
    // Kept, so turning the cache on again uses it.
    expect([off.promptCacheTtl, cacheTtl(off), cacheTtl(profile(LOCAL))]).toEqual(["1h", null, null]);
  });
  test("refusesBadValuesAndTheWrongProvider", () => {
    for (const v of ["10m", "1H", 60, true]) badProfile({ ...CLAUDE, promptCacheTtl: v }, `models.m.promptCacheTtl=${v}: expected "5m" or "1h"`);
    badProfile({ ...LOCAL, promptCacheTtl: "1h" }, "models.m.promptCacheTtl applies only to anthropic profiles");
  });
  test("readMultipliersByModelFamily", () => {
    for (const [x, models] of [
      [0.05, ["claude-opus-5-5", "claude-sonnet-5-5", "anthropic.claude-opus-5-5", "claude-sonnet-5-5@20261101", "us.anthropic.claude-opus-5-5-v1:0", "claude-opus-5.5", "claude-opus-5-6", "claude-sonnet-5-6", "global.anthropic.claude-opus-5-6", "claude-sonnet-5.6"]],
      [0.025, ["claude-fable-5-2", "claude-mythos-5-2", "claude-fable-5-1", "claude-mythos-5-1", "global.anthropic.claude-fable-5-2"]],
      [0.1, ["claude-fable-5", "claude-mythos-5", "claude-opus-5", "claude-sonnet-5", "claude-opus-5-20261001", "claude-haiku-5-5", "claude-opus-4-8", "claude-sonnet-4-6", "claude-opus-5-55", "claude-opus-5-60", "claude-haiku-5-6", "my-proxy-model", ""]],
    ] as const) for (const m of models) expect(P.readMultiplier(m), m).toBe(x);
    expect([P.WRITE_5M, P.WRITE_1H]).toEqual([1.25, 2]);
  });
  test("defaultPricesFollowTheFamilyAndBothTtls", () => {
    for (const promptCacheTtl of ["5m", "1h"]) for (const [model, input, read] of [["claude-opus-5-5", 4, 0.2], ["claude-fable-5-2", 8, 0.2], ["claude-sonnet-5-5", 2, 0.1], ["claude-haiku-5-5", 1, 0.1]] as const) {
      const p = of(claude(model, { promptCacheTtl, price: { input, output: 20 } }));
      expect(p.cacheRead).toBeCloseTo(read, 12);
      expect([p.cacheWrite, p.cacheWrite1h]).toEqual([input * 1.25, input * 2]);
    }
    expect(of({ ...LOCAL, price: { input: 0.5, output: 1 } })).toEqual(price([0.5, 1, 0.5, 0.5]));
  });
  test("aSetPriceAlwaysWins", () => {
    const set = { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 7, cacheWrite1h: 9 };
    expect(of(claude("claude-opus-5-5", { promptCacheTtl: "1h", price: set }))).toEqual({ ...set, tiers: [] });
  });
  test("aSetFiveMinuteWriteLeavesTheOneHourDefault", () => {
    const writes = (p: P.ModelPrice): number[] => [p.cacheWrite, p.cacheWrite1h];
    expect(writes(of(claude("claude-sonnet-4-6", { price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } })))).toEqual([3.75, 6]);
    expect(writes(of({ ...CLAUDE, price: { input: 3, output: 15, cacheWrite1h: 5 } }))).toEqual([3.75, 5]);
    expect(writes(of({ ...LOCAL, price: { input: 0.5, output: 1, cacheWrite: 0.6 } }))).toEqual([0.6, 0.5]);
    expect(writes(of({ ...LOCAL, price: { input: 0.5, output: 1, cacheWrite1h: 0.7 } }))).toEqual([0.5, 0.7]);
  });
  test("refusesABadOneHourWritePrice", () => {
    for (const more of [{ cacheWrite1h: -1 }, { tiers: [{ above: 1000, input: 6, output: 30, cacheWrite1h: "6" }] }]) badProfile({ ...CLAUDE, price: { input: 3, output: 15, ...more } }, "cacheWrite1h: expected US dollars per million tokens");
  });
  test("tiersDefaultTheSameWay", () => {
    const { tiers } = of(claude("claude-opus-5-5", { price: { input: 4, output: 20, tiers: [{ above: 100_000, input: 8, output: 40 }, { above: 200_000, input: 10, output: 50, cacheWrite: 11 }, { above: 300_000, input: 12, output: 60, cacheWrite1h: 13 }] } }));
    expect(tiers[0]!.cacheRead).toBeCloseTo(0.4, 12);
    expect(tiers.map(t => [t.cacheWrite, t.cacheWrite1h])).toEqual([[10, 16], [11, 20], [15, 13]]);
  });
  test("costPricesEachTtlAtItsOwnWritePrice", () => {
    const p = price([4, 20, 0.2, 5, 8]), fixed = 3000 * 4 + 6000 * 0.2 + 100 * 20;
    expect(P.cost(p, 10_000, 100, 6000, 1000, 400)).toBeCloseTo((fixed + 600 * 5 + 400 * 8) / 1e6, 12);
    expect(P.cost(p, 10_000, 100, 6000, 1000)).toBe(P.cost(p, 10_000, 100, 6000, 1000, 0));
    // The 1-hour part is never more than the writes.
    expect(P.cost(p, 10_000, 100, 6000, 1000, 5000)).toBeCloseTo((fixed + 1000 * 8) / 1e6, 12);
  });
});
