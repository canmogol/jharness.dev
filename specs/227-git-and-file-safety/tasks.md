# Tasks 227 — Git and file safety fixes from release test 4

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-23

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 `GitFileSafetyTest`: F-L01, F-L02, F-L04 and F-L09 through the api, run red (AC-01, AC-03, AC-04, AC-05, AC-06, AC-07, AC-08)

## Group 2 — Fixes
- [x] T002 `GitWorkFiles`; `add`, `restore` and unstaging by checked file names (AC-01, AC-02, AC-03, AC-04, AC-05)
- [x] T003 The commit's count of hidden files (AC-03)
- [x] T004 `GitUndo`: checkpoints for every file a restore changes (AC-04, AC-05)
- [x] T005 `--no-overwrite-ignore` for switch and the fast-forward merges (AC-06)
- [x] T006 Permission bits in checkpoints, moves and code renames (AC-07)
- [x] T007 The questions (AC-08)
- [x] T008 `GitWorkFilesTest`: races, repositories inside, many files, case on macOS (AC-01, AC-02)

## Group 2b — Review findings
- [x] T013 A regression test for each of the 11 findings, run red, then the fixes (AC-01, AC-03, AC-04, AC-05, AC-06, AC-08, AC-11)
- [x] T014 `GitDifferentialTest`: random repositories and names that differ in case or accents, against plain git (AC-10)
- [x] T015 The second review's 8 findings: tests run red, then the fixes (AC-01, AC-02, AC-04, AC-06, AC-11)
- [x] T016 `GitDifferentialTest` with the workspace in a folder of the repository (AC-10)
- [x] T017 The final check's 3 findings: tests run red, then the fixes (AC-04, AC-06, AC-11)

## Group 3 — Docs and checks
- [x] T009 User guide, threat model (T-12, T-57, F-27 to F-29), roadmap (AC-09)
- [x] T010 F-L10 weighed and written up as a proposal (AC-09)
- [x] T011 Tests of the touched modules and the security suite on Linux; the new tests on macOS (AC-01 to AC-08)
- [ ] T012 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T008, T011 |
| AC-02 | T002, T008 |
| AC-03 | T001, T002, T003 |
| AC-04 | T001, T002, T004, T013, T015, T017 |
| AC-05 | T001, T002, T004 |
| AC-06 | T001, T005, T013, T015, T017 |
| AC-07 | T001, T006 |
| AC-08 | T001, T007 |
| AC-09 | T009, T010 |
| AC-10 | T014, T016 |
| AC-11 | T013, T015, T017 |
