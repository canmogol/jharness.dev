# Spec 204 — Compaction below a price tier

Status: Done · Phase: After v0.1 · Created: 2026-12-17

## Summary

Some models charge more per token once a request's prompt passes a size: Claude Haiku 5.5 costs five times as much past 100,000 input tokens. JHarness compacts at 80% of the context window (D-077), so with Haiku 5.5's 1,000,000-token window a long session sends every request between about 100,000 and 790,000 tokens at the higher price, and the cost it shows uses the lower one. A profile's `price` can now list its tiers. With tiers, compaction happens before a request would cross the first one, the compaction request itself stays below it, and each request's cost uses the tier its prompt reached. A profile can also set its own `compactAt`.

## Roadmap items

- Compaction below a price tier: a profile's `price` lists its tiers (`above`, `input`, `output`, `cacheRead`, `cacheWrite`); compaction keeps requests under the first tier unless the profile opts out; the cost of each request uses the tier its prompt reached; a profile's own `compactAt` (D-233, spec 204)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I use a cheap model with a large window, and long sessions don't quietly cost five times as much because the conversation grew past the price tier | User, 2026-12-17 (Haiku 5.5's 5× price past 100,000 input tokens) |
| — | The cost JHarness shows matches my bill when a request passes a tier | Same |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A profile's `price` takes an optional `tiers` list: `[{"above": 100000, "input": 0.5, "output": 2.5, "cacheRead": 0.05, "cacheWrite": 0.625}]`. `above` is a whole number of input tokens; the prices are US dollars per million tokens like the base price, and `cacheRead` and `cacheWrite` default as the base price's do. At most four tiers, `above` strictly rising, each `above` below the profile's `contextWindow`; any other value is a config error naming the profile and the field. JHarness still ships no prices. |
| AC-02 | A request's input for the tier is its input tokens plus cache-read and cache-write tokens, as the provider reports them. The whole request (input, output, cache) is priced at the highest tier whose `above` that input passed; at or below every `above`, the base price applies. `costUsd` on the request event uses that price, and the event carries `priceTier` (0 for the base price, 1 for the first tier, and so on) when the profile has tiers. |
| AC-03 | With tiers, the compaction threshold is the lower of D-077's threshold and the first tier's `above` less a margin (5% of `above`), so the request that would pass the tier is preceded by a compaction. The margin covers the character estimate between the model's counts; the check stays where D-077 puts it, before every model call. |
| AC-04 | The compaction request itself stays under the first tier: the transcript it sends is cut (as D-077 cuts it for the window) so its prompt is under the first tier's `above` less the margin. |
| AC-05 | A profile can opt out with `"compactBelowTier": false`; then only D-077's threshold applies, and costs still use the tiers. `agent.autoCompact: false` turns off automatic compaction as before; `/compact` still works. |
| AC-06 | A profile can set its own `compactAt` (0.5 to 0.95, the same range as `agent.compactAt`), which wins over `agent.compactAt` for that profile; a subagent uses its own profile's value. |
| AC-07 | When a request still passes a tier (the current turn alone is larger, compaction failed, or the profile opted out), the terminal prints one dim line the first time in a session, `▸ this request passed the 100,000-token price tier; it costs the tier's price`, and the browser view shows the same once. |
| AC-08 | `/context` shows the threshold and why: `compacts at about 95,000 (below the 100,000-token price tier)` or `compacts at about 790,000 (80% of the window)`. `context.compacted` gains `reason` (`window` or `priceTier`). `docs/extensions.md`'s `context` gains `priceTier` (the first tier's `above`, or null). |
| AC-09 | Tests: config validation of every field and bound in AC-01 and AC-06; cost at, just under and just over each tier with and without cache tokens; compaction before the request that would pass the tier, with a replayed model reporting token counts; the compaction request under the tier; the opt-out; a subagent with a different profile; `/context`'s text; the one-time line. |
| AC-10 | The user guide's Context and Cost sections explain tiers with Haiku 5.5 as the example and say to copy the numbers from the provider's price list. D-077 and D-099 stay; D-233 records this spec's choices. |

## Out of scope

- Shipping prices or tiers for any model (D-077's rule that prices come from the user stands; they change).
- Reading prices or tiers from a provider's API.
- Tiers on anything but input size (time of day, batch, fast mode, priority).
- Compacting below a later tier when the profile opts out of the first.
- A budget that stops a session at a cost.

## Dependencies and assumptions

- D-077 (token counting and compaction), D-099 (summary size), spec 049 (`price` and `costUsd`).
- Checked on Anthropic's pricing page, 2026-12-17: a request over the threshold pays the higher prices for the whole request, even where part of its prompt is a cache hit, and its prompt length counts cache reads and writes. Only Claude Haiku 5.5 has a tier (100,000 input tokens). If another provider prices only the tokens past the line, AC-02 gains a `"marginal": true` tier option.

## Open questions

| ID | Question | Default meanwhile |
| --- | --- | --- |
| Q-4 | AC-01 says each `above` is below the profile's `contextWindow`. A profile without `contextWindow` finds its window at start (spec 066; 1,000,000 for Claude Opus 5.5 and Sonnet 5.5, while the default it falls back to is 200,000), so a check against the fallback would refuse a real tier such as `above: 200000`. Check only a set `contextWindow`? | Checked when the profile sets `contextWindow`; without it, `above` is bounded by the largest window (10,000,000). A tier at or past the window found at start never moves compaction, since D-077's threshold is lower |
| Q-5 | `context.compacted`'s `reason` on a `/compact`, which no threshold started? | Only on automatic compactions (`by: auto`); `/compact` has `by: user` and no `reason` |

Answered by the user on 2026-12-17 (D-233, Q244):

| ID | Question | Answer |
| --- | --- | --- |
| Q-1 | Compact below the first tier by default when tiers are set, or only when asked? | By default, with `compactBelowTier: false` to opt out |
| Q-2 | Margin under the tier: fixed 5% of `above`, or configurable? | Fixed 5% |
| Q-3 | Spec order? | After the non-blocking file opens spec, before 200 |
