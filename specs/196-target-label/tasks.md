# Tasks 196 — The message box names a custom agent as the Agent select does

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-15

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Page
- [x] T001 `jharnessAgentLabel`, used by `jharnessAgentChoices` and `jharnessTodoGroups`; the copies go (AC-04)
- [x] T002 `jharnessTargetChoices` and `jharnessMessageHint`; `options` takes `{ value, label }`; the To select and placeholder use them (AC-01, AC-02, AC-03)
- [x] T003 `ViewerTargetTest`; `ViewerEventsTest` and `ViewerMenuSectionsTest` load the label (AC-01, AC-02, AC-03, AC-04)

## Group 2 — Terminal
- [x] T004 `Talking.talkingLabel()` for `/switch main`, `/switch`'s usage and `/follow all`'s refusal; `TuiTest` (AC-05)

## Group 3 — Browser check and docs
- [x] T005 `target` check in `scripts/viewer-check.mjs`; `docs/manual-checks.md`, the user guide, the roadmap (AC-06)
- [x] T006 `mvn verify` for `jharness-cli` with `-am` (AC-01, AC-02, AC-03, AC-04, AC-05)
- [x] T007 The viewer check on Linux: chromium, firefox, webkit (AC-06)
- [x] T008 The viewer check on macOS arm64: webkit, chromium, firefox (AC-06)
- [x] T009 CI green (AC-01, AC-02)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T003, T006, T009 |
| AC-02 | T002, T003, T006, T009 |
| AC-03 | T002, T003, T006 |
| AC-04 | T001, T003, T006 |
| AC-05 | T004, T006 |
| AC-06 | T005, T007, T008 |
