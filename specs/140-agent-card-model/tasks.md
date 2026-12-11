# Tasks 140 — The model on the agent cards

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-11

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [x] T001 [P] `SubagentModelTest`: inherited, custom agent and explicit profile in state and `subagent.started`; a later profile change relabels none; a real profile's model id (AC-01, AC-03)
- [x] T002 [P] `SubagentTest` (the replay's model id) and `TuiBrowserControlTest` (the control state's `model` and `modelId`) (AC-01)
- [x] T003 [P] `ViewerAgentCardsTest`: `jharnessModelName`, the card's `model`, the tooltip and the started line (AC-02, AC-04)

## Group 2 — Host
- [x] T004 `SubagentRunner` `modelId` and the fallback; `Session.Subagent`; `BrowserControl`; `LogFormat` (AC-01, AC-03, AC-05)

## Group 3 — Browser view
- [x] T005 `jharnessModelName`, the card's model span and tooltip, the `subagent.started` line in `app.js` (AC-02, AC-04)

## Group 4 — Docs and checks
- [x] T006 The model in `viewer-check.mjs`'s agent cards check (AC-06)
- [x] T007 User guide, manual checks, D-175, Q186, roadmap (AC-06)

## Group 5 — Check
- [x] T008 `mvn -o verify`; `viewer-check.mjs` twice and `tui-tmux-check.py` on the native binary on Linux (AC-06)
- [x] T009 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T004 |
| AC-02 | T003, T005 |
| AC-03 | T001, T004 |
| AC-04 | T003, T005 |
| AC-05 | T004 |
| AC-06 | T006, T007, T008 |
