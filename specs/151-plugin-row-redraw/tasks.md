# Tasks 151 — Plugin rows never stay blank

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-12

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Cause and regression test
- [x] T001 Find the cause: JLine's `Status` alone, played in tmux and onto `Vt`, leaves the unchanged top row blank when the area grows, and draws nothing after a clear (AC-01, AC-02)
- [x] T002 `Vt`, a test terminal screen; `TuiPluginRowsTest.aRowAddedUnderOneAlreadyDrawnLeavesNoBlankRow`, failing before the fix: the row above bravo's was empty (AC-01)

## Group 2 — Fix
- [x] T003 `StatusArea`: the first, unflushed update when the area grows or after a clear; `TuiScreen` draws the rows through it and calls `cleared()` after its `clear_screen`; no lock or wait added (AC-01, AC-02, AC-04)
- [x] T004 `StatusAreaTest`: JLine's behaviour pinned, growth under unchanged rows, a clear, 400 seeded random updates (AC-02, AC-03)

## Group 3 — Check and docs
- [x] T005 `tui-tmux-check.py --only NAMES --repeat N` (AC-05)
- [x] T006 Stress: `--only plugins --repeat 30` on the native binary under CPU load on Linux x86-64, before and after the fix (AC-05)
- [x] T007 `docs/manual-checks.md` (the options, the run record), D-187, Q198, roadmap (AC-05)

## Group 4 — Check
- [x] T008 `mvn -q -pl jharness-cli -am test`; native build; full `tui-tmux-check.py` on Linux (AC-01, AC-02, AC-03, AC-04, AC-05)
- [ ] T009 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003, T008 |
| AC-02 | T001, T003, T004, T008 |
| AC-03 | T004, T008 |
| AC-04 | T003, T008 |
| AC-05 | T005, T006, T007, T008 |
