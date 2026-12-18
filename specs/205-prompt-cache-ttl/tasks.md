# Tasks 205 — One-hour prompt cache

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-18

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Settings and prices
- [x] T001 `CacheMultipliers` (writes per TTL, reads per model family); `ModelPrice.cacheWrite1h` and `PriceTier.cacheWrite1h`; `cost` with the 1-hour part (AC-03, AC-04)
- [x] T002 `ModelProfile.promptCacheTtl` and `cacheTtl()`; `ModelProfiles`: the key checked (values, provider), default cache prices from the multipliers, a set price winning (AC-01, AC-03)
- [x] T003 `PromptCacheTtlSettingsTest`: values, wrong provider, cache off, each family, each TTL, set prices, tiers, cost split (AC-06)

## Group 2 — Requests and replies
- [x] T004 `AnthropicProvider`: `ttl` on both breakpoints with `1h`, none with `5m`; `usage.cache_creation` read; unsplit writes settled to the request's TTL; `ChatReply.cacheWrite1hTokens` (AC-02, AC-04)
- [x] T005 Events: `cacheTtl` on `model.request` and `model.completed`, `cacheWrite1hTokens`; replayed counts; the event contract (AC-04, AC-05)
- [x] T006 `PromptCacheTtlTest` (stored 5-minute body, both 1-hour breakpoints, nothing marked, per-TTL and unsplit cost) and `ModelEventsTest` (a replayed reply with both counts) (AC-06)

## Group 3 — What the user sees
- [x] T007 `promptCacheTtl` on `session.started` and `session.model_changed`; the banner and `/model` rows; the log line (AC-05)
- [x] T008 `PromptCacheTtlEventsTest`, `PromptCacheTtlLinesTest` (AC-05, AC-06)

## Group 4 — Review fixes (#332)
- [x] T012 F1: `cacheWrite1h` on `price` and each tier; unset, 2 × that object's input on `anthropic`, whatever `cacheWrite` is; Q-4 updated; tests first in `PromptCacheTtlSettingsTest` (AC-03, AC-04, AC-06)
- [x] T013 F3: `jharness log` shows `cacheWrite1hTokens` and `cacheTtl` on `model.completed`; test first in `LogFormatTest` (AC-05)

## Group 5 — Docs and checks
- [x] T009 `docs/user-guide.md` Prompt cache, Cost (with the price keys table) and the settings table; `product/tech-stack.md`; roadmap row; the spec's Prices checked and Open questions (AC-07)
- [x] T010 `mvn verify` on the touched modules with SpotBugs; `ArchitectureTest`, `EventContractTest` (AC-01–AC-07)
- [x] T011 CI green (AC-06): all 24 checks passed at a610b17d (#332), after the review fixes

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T003, T010 |
| AC-02 | T004, T006 |
| AC-03 | T001, T002, T003, T012 |
| AC-04 | T001, T004, T005, T006, T012 |
| AC-05 | T005, T007, T008, T013 |
| AC-06 | T003, T006, T008, T011, T012 |
| AC-07 | T009 |
