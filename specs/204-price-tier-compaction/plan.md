# Plan 204 — Compaction below a price tier

Spec: `spec.md` · Status: Done · Created: 2026-12-18

## Approach

- Tiers live in the price: `ModelPrice` gains `tiers` (a `PriceTier` list), so the one place that prices a request
  (`ModelEvents.completed`) picks the tier and every total that sums `costUsd` (status line, `jharness usage`,
  `--output json`) follows with no change of its own.
- The tier's size is `ChatReply.inputTokens`: the providers already report the whole prompt there, cache reads and
  writes included (D-078; Anthropic's `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`), which is
  what D-233 counts.
- The profile's `compactAt`, `compactBelowTier` and price reach the loop through `ModelProvider` (defaults: unset, on,
  none), like `contextWindow` and `summaryTokens`. The loop asks its current provider each time, so `/model` and a
  subagent on another profile get that profile's values with nothing else to wire.
- `AgentLoop.ContextUsage` carries the first tier and the opt-out; `threshold()` is the lower of D-077's and the tier
  less 5%, and `reason()` says which. The check stays where D-077 has it, before every model call. The compaction
  request's transcript budget is the same bound (AC-04).
- Two gates before every model call. The window gate is D-077's, unchanged: its threshold, and after a failed or
  unhelpful compaction its own wait of a tenth of the window. Otherwise the tier gate: past the tier less 5% it compacts;
  after a try that fails or ends still past the threshold, not again that turn; the turn start and a model switch clear
  it. The current turn is kept whole when the system
  prompt, the summary and the turn fit under the threshold, else summarized with its prompt kept (#329 review F1, F2,
  N1–N4).
- The one-time line is the terminal's and the browser view's, from `model.completed`'s `priceTier`; the event also
  carries `priceTierAbove` past a tier so both can name it without the profile.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new process, runtime or file | Yes |
| II Host owns side effects | Host code only: config, pricing, when to compact | Yes |
| III Untrusted | No isolate, policy, engine or context change; no limit removed (compaction only starts earlier) | Yes |
| IV No shell | No process started | Yes |
| V Proxy | No network; requests go through the same providers | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Settings are the user's; bad values are config errors naming the profile and field; JHarness ships no prices | Yes |
| VIII Events | No new action; `model.completed` gains `priceTier` and `priceTierAbove`, `context.compacted` `reason`, `session.model_changed` `compactAtTokens` and `priceTier`, all in the event contract | Yes |
| IX Native first | No dependency; records and JSON only | Yes |
| X Tested | Config bounds, cost at each tier edge, compaction with replayed counts, the compaction request's size, the opt-out, a subagent's profile, `/context`, the one-time line in both views | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Design

| Piece | Where |
| --- | --- |
| Tier record, 5% margin, at most 4 | `jharness-config/.../PriceTier.java` |
| Tiers on the price, tier of a request, cost at it | `jharness-config/.../ModelPrice.java` |
| `tiers`, `compactAt`, `compactBelowTier` parsed and checked | `jharness-config/.../ModelProfiles.java`, `ModelProfile.java`, `AgentSettings.java` (shared 0.5–0.95 bounds) |
| Profile values to the loop | `jharness-llm/.../ModelProvider.java`, `HttpProvider.java`, `RecordingProvider.java`, `ReplayProvider.java` (and its `forAgent`) |
| `priceTier`, `priceTierAbove` | `jharness-llm/.../ModelEvents.java` |
| Threshold, reason, compaction request budget, `reason` on the event | `jharness-agent/.../AgentLoop.java` |
| `/model` event carries the new threshold and tier | `jharness-agent/.../Session.java` |
| `/context` text, one-time line, status script's `context.priceTier`, log lines | `jharness-cli/.../CommandRouter.java`, `EventPrinter.java`, `StatusState.java`, `StatusLine.java`, `LogFormat.java` |
| Browser view's one-time line | `jharness-web/.../app.js` (`jharnessTierNotice`) |
| Event contract | `contracts/events/events.schema.json` |
| Tests | `PriceTierSettingsTest`, `ModelEventsTest`, `PriceTierCompactionTest`, `PriceTierLinesTest` |
| Docs | `docs/user-guide.md` (Context, Cost, settings table), `docs/extensions.md`, `product/tech-stack.md`, `product/roadmap.md` |

| Setting | Values | Default |
| --- | --- | --- |
| `price.tiers` | 1 to 4 objects; `above` 1 to 9,999,999, strictly rising, below a set `contextWindow` (Q-4); `input`, `output` required, 0 to 10,000; `cacheRead`, `cacheWrite` as the base price's defaults | none |
| `compactAt` (profile) | 0.5 to 0.95 | `agent.compactAt` |
| `compactBelowTier` | true, false | true |

The built-in profiles carry no prices (D-077, D-084), so none gain tiers.

## Proof runs

Linux x86-64, Java 25 (Oracle GraalVM 25).

| Run | Result |
| --- | --- |
| `PriceTierSettingsTest` (9), `ModelEventsTest` (4), `PriceTierCompactionTest` (7), `PriceTierLinesTest` (4) | pass |
| `CompactionTest`, `StatusLineTest`, `UsageTest`, `CodeLinesTest` | pass, unchanged |
| `mvn -B -ntp verify -pl jharness-config,jharness-events,jharness-llm,jharness-agent,jharness-web,jharness-cli -am` (Checkstyle, Error Prone, tests; `EventContractTest`); `package spotbugs:check` on those (0 bugs); `ArchitectureTest` | pass |

## Checks

- [x] `mvn -B -ntp verify -pl jharness-config,jharness-events,jharness-llm,jharness-agent,jharness-web,jharness-cli -am`
- [x] `ArchitectureTest`, `EventContractTest`
- [x] CI green: all 24 checks at 65f6e2f7, the native jobs on all three targets

## Risks

| Risk | Response |
| --- | --- |
| The estimate between counts runs low and a request passes the tier anyway | The estimate errs high (D-077); the 5% margin covers the rest; the one-time line says so when it happens |
| A turn larger than the tier on its own | Under a tier the current turn is kept whole when the system prompt, the summary and the turn fit under the threshold, else summarized with its prompt kept (#329 review F2, N2); a prompt larger than the tier still passes it, and the line says so |
| A failed compaction's wait passes the tier, or a failed tier try stops compaction | Separate gates: the tier gate compacts whenever the turn passes the tier's threshold, but after a try that fails or ends still past it not again that turn (cleared at the turn start and on a model switch), and D-077's window gate keeps its own threshold and wait, so the window still compacts in the turn a tier try failed (#329 review F1, N1, N3, N4) |
| A provider prices only the tokens past the line | Out of scope; AC-02's `"marginal": true` would add it |
