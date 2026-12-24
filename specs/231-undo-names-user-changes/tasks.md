# Tasks 231 — Undo names every change of yours

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-24

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 Tests for a change before a move, by the api and by a code rename, run red (AC-01, AC-02)
- [x] T002 Tests for a change between turns, run red (AC-03, AC-04, AC-05, AC-06)
- [x] T003 Test for a change to a file created and deleted in one turn, run red (AC-07)

## Group 2 — Fixes
- [x] T004 The mark goes with a move (AC-01, AC-02)
- [x] T005 The comparison between turns and the hint (AC-03, AC-04, AC-05, AC-06)
- [x] T006 The note (AC-07)

## Group 3 — Docs and checks
- [x] T007 User guide, roadmap (AC-08)
- [x] T008 Tests of the touched modules and those above them, SpotBugs, lint on Linux (AC-01 to AC-07)
- [ ] T009 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T004 |
| AC-02 | T001, T004 |
| AC-03 | T002, T005 |
| AC-04 | T002, T005 |
| AC-05 | T002, T005 |
| AC-06 | T002, T005 |
| AC-07 | T003, T006 |
| AC-08 | T007 |
