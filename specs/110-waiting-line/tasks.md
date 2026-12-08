# Tasks 110 — TUI waiting line

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-08

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Code
- [x] T001 `WaitingLine`: phases from events, rendering, ASCII and width (AC-01 to AC-03, AC-05)
- [x] T002 `TuiScreen` rows and frame thread; `EventPrinter` hand-off (AC-01, AC-04)
- [x] T003 `ui.waitingLine` (AC-05)
- [x] T004 `WaitingLineTest` (AC-01 to AC-03, AC-05)

## Group 2 — Checks
- [x] T005 `tui-tmux-check.py` waiting-line check with a slow fake model server; passes on the VPS (AC-01, AC-04)
- [ ] T006 The tmux and PTY checks on the Mac (AC-04)

## Group 3 — Docs
- [x] T007 User guide, manual checks, D-144, Q155, roadmap (AC-06)

## Group 4 — Check
- [ ] T008 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T004, T005 |
| AC-02 | T001, T004 |
| AC-03 | T001, T004 |
| AC-04 | T002, T005, T006 |
| AC-05 | T001, T003, T004 |
| AC-06 | T007 |
