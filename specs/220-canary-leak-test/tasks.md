# Tasks 220 — Canary leak test

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-24

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — The suite
- [x] T001 Planting: the kinds of hidden files, the ordinary files next to them, the three places (AC-01)
- [x] T002 The search over all outputs and encodings, with its own tests (AC-04)
- [x] T003 Probes for every `api` method and `@` mentions (AC-02, AC-03)
- [x] T004 Probes for every git operation (AC-02, AC-03)
- [x] T005 Probes for every process kind (AC-02, AC-03)
- [x] T006 The check that nothing is left out (AC-02)
- [x] T007 Rows for the known gaps (AC-06)

## Group 2 — What it finds
- [x] T008 Each leak found is fixed here or handed to the redesign (AC-05)

## Group 3 — Runs and docs
- [x] T009 The native smoke runs it; time measured (AC-07)
- [x] T010 `docs/testing/`, roadmap (AC-08)
- [ ] T011 Full verify and static checks on Linux, the suite on macOS (AC-05, AC-07)
- [ ] T012 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T003, T004, T005, T006 |
| AC-03 | T003, T004, T005 |
| AC-04 | T002 |
| AC-05 | T008, T011 |
| AC-06 | T007 |
| AC-07 | T009, T011 |
| AC-08 | T010 |
