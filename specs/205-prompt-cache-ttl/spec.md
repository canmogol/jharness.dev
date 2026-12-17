# Spec 205 — One-hour prompt cache

Status: Draft · Phase: After v0.1 · Created: 2026-12-17

## Summary

Claude profiles mark two cache breakpoints, the system prompt and the last message, with Anthropic's default 5-minute cache (D-078, spec 040). A pause of more than five minutes in a session lets the cache expire, and the next request writes the whole conversation again. A profile setting `promptCacheTtl` (`"5m"`, the default, or `"1h"`) asks for the 1-hour cache instead. The default cache prices follow the TTL, and the default cache-read price is corrected for the models that charge less than a tenth.

## Roadmap items

- One-hour prompt cache: a profile's `promptCacheTtl` (`5m` default, `1h`) sets the TTL of both cache breakpoints; the default cache-write price follows it (1.25 or 2 times input); the default cache-read price comes from a small table of Anthropic's multipliers instead of a flat tenth (D-234, spec 205)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I step away from a long session for half an hour, and my next prompt doesn't pay to write the whole conversation into the cache again | User, 2026-12-17 |
| — | The cost JHarness shows for cached tokens matches my bill on every Claude model | Same (the pricing page check below) |

## Prices checked

From Anthropic's pricing and prompt-caching pages, read 2026-12-17:

| Item | Value |
| --- | --- |
| 5-minute cache write | 1.25 × base input |
| 1-hour cache write | 2 × base input |
| Cache read | 0.1 × base input on most models; 0.05 × on Claude Opus 5.5 and Sonnet 5.5; 0.025 × on Claude Fable 5.x and Mythos 5.x |
| Syntax | `"cache_control": {"type": "ephemeral", "ttl": "1h"}`; no beta header; every active Claude model |
| Mixing | Longer TTLs must come before shorter ones in a request |
| Refresh | A cache hit refreshes the entry at no cost |
| Breakpoints | At most four |

The same pages confirm spec 204's assumption: a request over a tier pays the higher prices for the whole request, and its prompt length counts cache reads and writes.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A profile takes `promptCacheTtl`: `"5m"` (the default) or `"1h"`. Any other value, or the key on an `openai-compatible` profile, is a config error naming the profile and the field. It has no effect with `promptCache: false`. |
| AC-02 | With `"1h"`, both breakpoints carry `"ttl": "1h"`; with `"5m"`, the request is byte-for-byte what it is today (no `ttl` key), so existing caches keep hitting. Both breakpoints always share one TTL, so the longer-before-shorter rule always holds. |
| AC-03 | Default cache prices, used when the profile's `price` doesn't set them: `cacheWrite` is 1.25 × input with `5m` and 2 × input with `1h`; `cacheRead` comes from a table keyed on the model id's family (Opus 5.5 and Sonnet 5.5: 0.05; Fable and Mythos 5.x: 0.025; any other Claude model: 0.1). A set `cacheRead` or `cacheWrite` always wins. The table holds multipliers, not prices (D-084 stands: JHarness ships no prices). |
| AC-04 | The usage Anthropic reports per TTL (`cache_creation.ephemeral_5m_input_tokens` and `ephemeral_1h_input_tokens`) is read when present; each part is priced at its own write multiplier, so a cache entry written with the other TTL before a setting change is priced right. |
| AC-05 | `session.started` and `/model` show the TTL for a Claude profile with the cache on (`prompt cache 1h`). Request events carry `cacheTtl`. |
| AC-06 | Tests: config validation (values, wrong provider, with the cache off); the request body for `5m` (unchanged, checked against a stored body) and `1h` (both breakpoints); default prices for each TTL and each model family in the table, and a set price winning; cost from a replayed reply with both TTL counts. |
| AC-07 | The user guide's prompt-cache and cost paragraphs explain the setting with its trade-off (a 1-hour write costs 2 × input against 1.25 ×; it pays off when a session pauses longer than five minutes between prompts) and correct "a tenth" for the models that charge less. D-078 and D-084 stay; D-234 records this spec's choices. |

## Out of scope

- Different TTLs for the two breakpoints (for example the system prompt on 1 h and the conversation on 5 min).
- More breakpoints, or Anthropic's automatic caching.
- Choosing the TTL by itself from how long the user pauses.
- Caching on `openai-compatible` servers (they cache on their own).
- Keeping the cache warm with requests while the user is away.

## Dependencies and assumptions

- D-078 and spec 040 (the two breakpoints), D-084 and spec 049 (prices), spec 204 (tiers; the tier price's own cache prices follow the same defaults).
- Assumption: the cache-read multipliers in AC-03 change rarely; when Anthropic adds a model family with a new multiplier, the table gets a row in that release.

## Open questions

| ID | Question | Recommendation |
| --- | --- | --- |
| Q-1 | Default TTL: keep `5m`, or switch Claude profiles to `1h`? | Keep `5m`: a session with prompts minutes apart pays 1.25 × per write instead of 2 ×; the user turns on `1h` when they work with long pauses. |
| Q-2 | Fix the default cache-read price with a multiplier table (AC-03), or leave a flat tenth and only correct the docs? | The table: without it, cached tokens on Opus 5.5 and Sonnet 5.5 show at twice their price, and most of a long session's input is cache reads. |
| Q-3 | Spec order? | After spec 204, since both touch the price code. |
