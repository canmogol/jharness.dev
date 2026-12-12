# Tasks 153 — Shorter reviewer input, no timeout cascade, a sandbox without the project

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-12

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 [P] `ModelHelperTest`: a slow request then a small one, the small one answers (fails on master); timeouts don't use the stop restart; a stop with exit code, signal and stderr, one `process.completed` (AC-03, AC-05)
- [x] T002 [P] `LocalReviewerTest`: an auto turn keeps the user's request, for reviews and rule checks (AC-06)
- [x] T003 [P] `ChildSandboxTest`: the helper's grants bind no writable workspace (bubblewrap arguments, Seatbelt profile) and a real run can't write or read it (AC-07)

## Group 2 — Input
- [x] T004 Long-request cases and the accuracy rule, written before any run (AC-11)
- [x] T005 Measure review time against input size on the native helper, in CPU-seconds and the helper's `ms` (AC-11)
- [x] T006 `DecisionReviewer.requestTexts`, `LocalReviewer.shorten` and the budget split, `ReviewSummary` 300; the auto-turn fix (AC-01, AC-02, AC-06)
- [x] T007 [P] `LocalReviewerTest`, `SystemOneReviewerTest`, `ReviewSummaryTest`; `helper-cases.py --shorten` and a test that it cuts as Java does (AC-01, AC-02)

## Group 3 — Helper
- [x] T008 `ModelHelper`: restart on timeout, `restartsAfterStop`, `Ending` (exit code, signal, last lines), `Live.awaitExit` and a single `close()` (AC-03, AC-04, AC-05)
- [x] T009 `ReviewBudget` and the calibration: two requests after each load, only while no review waits, `reviewer.helper.calibrated`, `budget()`, a restart recalibrates, a slow calibration falls back to the floor (AC-08, AC-09)
- [x] T010 [P] `ReviewBudgetTest`; `ModelHelperTest` for the calibration, its order and a restart (AC-08, AC-09)
- [x] T011 `ChildSandbox` `noWorkspace` for bubblewrap and Seatbelt; `ModelHelper.grants` (AC-07)
- [x] T012 `Session`'s link gives the budget; `EventTypes` (AC-08)

## Group 4 — Status and docs
- [x] T013 `ReviewerStatus`: `Input:`, last stop, restarts, timeouts apart, failure outcomes, the hint; `ReviewerStatusTest` (AC-08, AC-10)
- [x] T014 Accuracy runs on the native helper; the cascade with the real helper before and after (AC-11)
- [x] T015 User guide, `docs/local-reviewer.md`, D-189, Q200, roadmap (AC-11)

## Group 5 — Check
- [x] T016 JVM tests of the modules touched and jharness-cli (AC-01 to AC-10)
- [x] T017 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T006, T007, T016 |
| AC-02 | T006, T007, T016 |
| AC-03 | T001, T008, T016 |
| AC-04 | T008, T016 |
| AC-05 | T001, T008, T016 |
| AC-06 | T002, T006, T016 |
| AC-07 | T003, T011, T016 |
| AC-08 | T009, T010, T012, T013, T016 |
| AC-09 | T009, T010, T016 |
| AC-10 | T013, T016 |
| AC-11 | T004, T005, T014, T015 |
