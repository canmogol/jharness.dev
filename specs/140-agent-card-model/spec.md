# Spec 140 — The model on the agent cards

Status: Draft · Phase: After v0.1 · Created: 2026-12-11

## Summary

The browser view's agent cards (spec 131) don't say which model a subagent runs. Each card's second row now starts with it, `opus · 8 steps · 23s`, and its tooltip names it whole, as the header names main's: `opus (claude-opus-4)`, or just the profile when the profile and the model id are the same. The model is the one the subagent got at its start; a later `/model` of main doesn't relabel it. The watch link's `started` line names it from `subagent.started`, which now carries the model id too.

## Roadmap items

- Browser view: each agent card names the model its subagent runs, resolved at its start (D-175, spec 140)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I see which model each subagent runs on its card | User, 2026-12-11 ("the Agents section doesn't show the subagent's model") |

## What a subagent runs

| Started as | Profile (`model`) | Model id (`modelId`) |
| --- | --- | --- |
| `api.spawnAgent({task})`, inheriting | main's profile at that moment | that profile's model |
| A custom agent with `model` | the custom agent's profile | that profile's model |
| `api.spawnAgent({task, model})` | the named profile | that profile's model |
| Any of these in a session without a profile (`--replay`) | the shared provider's model id (was `session`) | the same |

Main's `/model` changes the profile for subagents started later; a running or finished subagent keeps its provider and its label.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Each subagent's profile and model id are resolved once, at its start: `Session.Subagent`, `api.agents`, the control state's `agents[]` and `subagent.started` carry `model` (the profile) and `modelId` (the model its provider calls), as in the table; `jharness log` shows `modelId`. |
| AC-02 | The card's second row starts with the profile, cut to 24 characters, `opus · 8 steps · 23s`; its tooltip reads `model: opus (claude-opus-4)`, or `model: NAME` when the profile and model id are the same; a log's old `session` shows no model. Text only through `textContent` and `title`, no `setAttribute`, no `innerHTML`, the CSP unchanged, no new colors. |
| AC-03 | Main's `/model` after a subagent started doesn't change that subagent's `model` or `modelId`. |
| AC-04 | The watch link (and the control link's timeline) shows `started on opus (claude-opus-4): TASK` from `subagent.started`. |
| AC-05 | The TUI's `/agents` shows the same profile in its MODEL column, as before. |
| AC-06 | `SubagentModelTest`, `SubagentTest`, `TuiBrowserControlTest` and `ViewerAgentCardsTest` cover AC-01 to AC-04; `viewer-check.mjs` sees `replay · ` and the tooltip on both cards and the `started on replay:` lines. The user guide, manual checks, D-175, Q186 and the roadmap say so. |

## Out of scope

- Picking or changing a running subagent's model from the card.
- The model id in the TUI's 12-column MODEL column.

## Dependencies and assumptions

- Agent cards (spec 131, D-165), model profiles for subagents (`api.spawnAgent({model})`, custom agents' `model`), the header's model naming (spec 115).

## Open questions

None.
