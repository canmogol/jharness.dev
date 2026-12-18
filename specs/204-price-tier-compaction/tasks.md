# Tasks 204 — Compaction below a price tier

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-18

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Settings and price
- [x] T001 `PriceTier` (margin, at most 4) and `ModelPrice.tiers`, `tier()`, `cost()` at the tier reached, cache tokens counted in the size (AC-01, AC-02)
- [x] T002 `ModelProfiles`: `price.tiers` parsed and checked (shape, keys, `above` range, order, below a set `contextWindow`, prices, cache defaults); a profile's `compactAt` (0.5 to 0.95) and `compactBelowTier`; errors name the profile and field (AC-01, AC-05, AC-06)
- [x] T003 `PriceTierSettingsTest`: every field and bound; cost at, just under and just over each tier with and without cache tokens (AC-09)

## Group 2 — Events and compaction
- [x] T004 `ModelProvider.price()`, `compactAt()`, `compactBelowTier()` on every provider and `forAgent`; `ModelEvents`: `priceTier`, `priceTierAbove` (AC-02, AC-06)
- [x] T005 `AgentLoop.ContextUsage`: the profile's `compactAt`, the tier threshold and `reason()`; the compaction request's transcript under the tier; `context.compacted.reason` (AC-03, AC-04, AC-05, AC-08)
- [x] T006 `PriceTierCompactionTest`: compaction before the request that would pass the tier with replayed counts; the compaction request under the tier; the opt-out; `autoCompact: false`; a profile's `compactAt`; a subagent on another profile (AC-03–AC-06, AC-09)

## Group 3 — What the user sees
- [x] T007 `/context`'s threshold and reason; the one-time line in the terminal and the browser view; the status script's `context.priceTier`; `session.model_changed`'s threshold and tier; log lines; the event contract (AC-07, AC-08)
- [x] T008 `PriceTierLinesTest`, `ModelEventsTest` (AC-07, AC-08, AC-09)

## Group 4 — Docs and checks
- [x] T009 `docs/user-guide.md` Context, Cost and the settings table; `docs/extensions.md`; `product/tech-stack.md`; roadmap row (AC-10)
- [x] T010 `mvn verify` on the touched modules with SpotBugs; `ArchitectureTest`, `EventContractTest` (AC-01–AC-10)
- [x] T011 CI green (AC-09): all 24 checks passed at 65f6e2f7 (#329)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003 |
| AC-02 | T001, T003, T004 |
| AC-03 | T005, T006 |
| AC-04 | T005, T006 |
| AC-05 | T002, T005, T006 |
| AC-06 | T002, T004, T006 |
| AC-07 | T007, T008 |
| AC-08 | T005, T007, T008 |
| AC-09 | T003, T006, T008, T011 |
| AC-10 | T009 |
