# Plan 205 — One-hour prompt cache

Spec: `spec.md` · Status: In progress · Created: 2026-12-18

## Approach

- The TTL is a profile setting: `ModelProfile.promptCacheTtl` (`5m` default, `1h`), and `cacheTtl()` gives the TTL
  requests actually mark, null for `openai-compatible` and with `promptCache: false`. The provider reads it per request,
  so `/model` and a subagent on another profile follow with nothing else to wire.
- The request body changes only for `1h`: `cache_control` gains `"ttl": "1h"` on both breakpoints. A `5m` body is byte
  for byte the old one (no `ttl` key), so caches written by an older JHarness keep hitting (AC-02).
- Prices hold both write prices: `ModelPrice.cacheWrite` (5 minutes) and `cacheWrite1h`, each tier too. Defaults come from
  `CacheMultipliers` (writes 1.25 and 2 times input; reads by the model id's family). `cacheWrite` sets the 5-minute
  price and `cacheWrite1h` the 1-hour one, which is otherwise 2 × input on `anthropic` (Q-4, #332 review F1); a set
  `cacheRead` wins as before.
- Which TTL a write used comes from the reply: `usage.cache_creation.ephemeral_1h_input_tokens` becomes
  `ChatReply.cacheWrite1hTokens`. When the reply doesn't split writes, the provider settles them to the request's TTL
  (Q-8). `ModelPrice.cost` prices the 1-hour part at `cacheWrite1h` and the rest at `cacheWrite` (AC-04).
- Events: `model.request` and `model.completed` carry `cacheTtl` when the request marked the cache, `model.completed`
  `cacheWrite1hTokens` when above 0, and `session.started` and `session.model_changed` `promptCacheTtl` (Q-7). The
  terminal's banner and `/model` rows show `prompt cache 1h`.

## Facts checked

Anthropic's pricing page (`platform.claude.com/docs/en/about-claude/pricing`) and prompt-caching page
(`…/build-with-claude/prompt-caching`), read 2026-12-18:

| Fact | Spec says | Pages say |
| --- | --- | --- |
| 5-minute write | 1.25 × input | Same |
| 1-hour write | 2 × input | Same |
| Read on Opus 5.5, Sonnet 5.5 | 0.05 × | Same ($0.20 on $4, $0.10 on $2) |
| Read on Fable, Mythos | 0.025 × on 5.x | 0.025 × on 5.1 and 5.2 only; Fable 5 and Mythos 5 are 0.1 × ($1 on $10) (Q-5) |
| Read elsewhere | 0.1 × | Same |
| Syntax | `{"type": "ephemeral", "ttl": "1h"}`, no beta header | Same; on every platform with prompt caching |
| Mixing | Longer TTLs first | Same |
| Per-TTL usage | `cache_creation.ephemeral_5m_input_tokens`, `ephemeral_1h_input_tokens` | Same; they add up to `cache_creation_input_tokens` |
| Refresh, breakpoints | A hit refreshes for free; at most 4 | Same |
| Tiers (spec 204) | Whole request at the tier, cache tokens counted | Same (Haiku 5.5 past 100,000) |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new process, runtime or file | Yes |
| II Host owns side effects | Host code only: config, the request body, pricing | Yes |
| III Untrusted | No isolate, policy, engine or context change; no limit removed | Yes |
| IV No shell | No process started | Yes |
| V Proxy | No new connection; requests go through the same provider and proxy | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | The setting is the user's; bad values and the wrong provider are config errors naming the profile and field; JHarness ships multipliers, not prices | Yes |
| VIII Events | No new action; `model.request` and `model.completed` gain `cacheTtl`, `model.completed` `cacheWrite1hTokens`, `session.started` and `session.model_changed` `promptCacheTtl`, all in the event contract | Yes |
| IX Native first | No dependency; records, a regex and JSON only | Yes |
| X Tested | Config values and errors, the stored 5-minute body, both 1-hour breakpoints, defaults per TTL and family, a set price winning, cost from live and replayed per-TTL counts, the events | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Design

| Piece | Where |
| --- | --- |
| Multipliers (writes per TTL, reads per family) | `jharness-config/.../CacheMultipliers.java` |
| `promptCacheTtl`, `cacheTtl()` | `jharness-config/.../ModelProfile.java` |
| `cacheWrite1h`, cost split by TTL | `jharness-config/.../ModelPrice.java`, `PriceTier.java` |
| Parse and check the key; default cache prices | `jharness-config/.../ModelProfiles.java` |
| `ttl` on both breakpoints; per-TTL usage; settle unsplit writes | `jharness-llm/.../AnthropicProvider.java`, `HttpProvider.java`, `ChatReply.java` |
| `cacheTtl` and `cacheWrite1hTokens` on events | `jharness-llm/.../HttpProvider.java`, `ModelEvents.java`, `ReplayProvider.java` |
| Provider's TTL | `jharness-llm/.../ModelProvider.java`, `RecordingProvider.java` |
| `promptCacheTtl` on session events | `jharness-agent/.../Session.java` |
| Banner, `/model` rows, log line | `jharness-cli/.../Tui.java`, `CommandRouter.java`, `LogFormat.java` |
| Event contract | `contracts/events/events.schema.json` |
| Tests | `PromptCacheTtlSettingsTest`, `PromptCacheTtlTest`, `ModelEventsTest`, `PromptCacheTtlEventsTest`, `PromptCacheTtlLinesTest` |
| Docs | `docs/user-guide.md` (Prompt cache, Cost, settings table), `product/tech-stack.md`, `product/roadmap.md` |

| Setting | Values | Default |
| --- | --- | --- |
| `promptCacheTtl` | `"5m"`, `"1h"`; `anthropic` profiles only; kept but unused with `promptCache: false` | `"5m"` |
| `price.cacheWrite1h`, a tier's `cacheWrite1h` | 0 to 10,000 US dollars per million tokens | 2 × that object's `input` (`anthropic`), `input` (`openai-compatible`) |

## Proof runs

Linux x86-64, Java 25 (Oracle GraalVM 25).

| Run | Result |
| --- | --- |
| `PromptCacheTtlSettingsTest` (10), `LogFormatTest` (8), `PromptCacheTtlTest` (5), `ModelEventsTest` (6), `PromptCacheTtlEventsTest` (1), `PromptCacheTtlLinesTest` (1) | pass |
| `PromptCacheSettingsTest`, `PriceSettingsTest`, `PriceTierSettingsTest`, `ProvidersTest`, `ModelContractTest`, `SwitchModelTest` | pass, unchanged |
| `mvn -B -ntp verify -pl jharness-config,jharness-events,jharness-llm,jharness-agent,jharness-web,jharness-cli,jharness-testkit -am` (Checkstyle, Error Prone, tests; `ArchitectureTest`, `EventContractTest`); `package spotbugs:check` on those (0 bugs) | pass |

## Checks

- [x] `mvn -B -ntp verify -pl jharness-config,jharness-events,jharness-llm,jharness-agent,jharness-web,jharness-cli,jharness-testkit -am`
- [x] SpotBugs `check` on those modules
- [x] `ArchitectureTest`, `EventContractTest`
- [x] CI green: all 24 checks at a610b17d (after the #332 review fixes), the native jobs on all three targets

## Risks

| Risk | Response |
| --- | --- |
| A new `ttl` key on 5-minute requests would miss every cache written before the upgrade | No key with `5m`; a test holds the stored body (AC-02) |
| A model id the family match doesn't know, such as a proxy's alias | Falls to the tenth, as before this spec; a set `cacheRead` fixes it (Q-6) |
| Anthropic changes a multiplier or adds a family | The table is one class; the assumption in the spec says it gets a row in that release |
| A server without per-TTL counts | Writes are priced at the request's TTL (Q-8) |
