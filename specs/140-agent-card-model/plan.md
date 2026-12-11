# Plan 140 — The model on the agent cards

Spec: `spec.md` · Status: Draft · Created: 2026-12-11

## Approach

- What exists: `SubagentRunner.modelName` already resolved the profile at the start (request, else custom agent, else main's current profile) into the run's final `model`, so `/model` never relabelled a subagent; a session without a profile gave `session`. Nothing carried the model id.
- `SubagentRunner`: the run's provider is built first; its `model()` becomes the run's final `modelId`. `modelName` falls back to that id instead of `session`. `subagent.started`, `api.agents` and `Info` carry `modelId`.
- `Session.Subagent` gets `modelId`; `BrowserControl` puts it in each `agents[]` row. `LogFormat` lists it for `subagent.started`.
- `app.js`: top-level `jharnessModelName(model, modelId)` gives `{label, title}` as the header names main's model; `jharnessAgentCard` returns it as `model`; the card adds a `card-model` span first in its second row with `title`; the `subagent.started` step line adds ` on TITLE`.
- TUI: `/agents` already shows the profile in MODEL; unchanged.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | Only labels; nothing new reaches the agent but `modelId` in `api.agents` | Yes |
| III Untrusted | No sandbox or limit change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | `modelId` is a JSON string | Yes |
| VII Safe by default | `textContent` and `title` only, no `setAttribute`, CSP unchanged | Yes |
| VIII Events | `subagent.started` gains `modelId`, host-stamped as before | Yes |
| IX Native first | No reflection or resources; the native binary runs `viewer-check.mjs` | Yes |
| X Tested | `SubagentModelTest`, `SubagentTest`, `TuiBrowserControlTest`, `ViewerAgentCardsTest`, `viewer-check.mjs` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Host | `jharness-agent/.../SubagentRunner.java`, `Session.java`; `jharness-cli/.../BrowserControl.java`, `LogFormat.java` |
| Browser | `jharness-web/.../app.js` |
| Tests | `SubagentModelTest`, `SubagentTest` (jharness-agent); `TuiBrowserControlTest`, `ViewerAgentCardsTest` (jharness-cli); `scripts/viewer-check.mjs` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify`
- [x] `viewer-check.mjs` twice and `tui-tmux-check.py` on the native binary on Linux
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A long profile name widens the narrow card | Cut to 24 characters; the tooltip has it whole |
| Replay sessions' `session` label changes to the model id | Only replays and tests had it; old logs' `session` shows no model |
