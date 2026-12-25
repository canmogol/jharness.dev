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
- [x] T011 Full verify and static checks on Linux, the suite on macOS (AC-05, AC-07)
- [ ] T012 CI green

## Group 4 — Review findings
- [x] T013 Names are excused for the call that was given them, never in an answer; folder mentions have a turn of their own (R1; AC-05)
- [x] T014 Only an answer proves that a probe ran, and a call that names a hidden file must be refused (R2, R3; AC-03)
- [x] T015 Names everybody knows are looked for too (R4; AC-04)
- [x] T016 The plants are compared with the product's lists, both ways (R5; AC-01, AC-02)
- [x] T017 The history gap allows committed texts only; changed files and the system's temporary folder are searched (R6; AC-04, AC-06)
- [x] T018 A skip hides no leak; the native smoke fails on a skip for want of the sandbox (R9; AC-07)
- [x] T019 The remote git operations go through `api.git`; what a row covers is compared with its events (R10, R12; AC-02)
- [x] T020 What the review found in the product is fixed, each with its probe (R7, R8, R11; AC-05)
- [x] T021 A definition counts as hidden only for files it has, and by its path in the workspace too (second review S1, S2; AC-05)
- [x] T022 Other programs' temporary files can't fail the suite; `@` completion is tried in a mount too (S3, S4; AC-02, AC-04)
- [x] T023 The records say what is fixed, and where open leaks are kept (S5; AC-08)
- [x] T024 A glob's own text tells whether it names a folder or definitions; one from the workspace's top names no definition by its short path; a hidden project definition leaves the user's own usable (third review U1–U5; AC-05)
- [x] T025 A glob with very many choices in braces doesn't hold up the start (AC-05)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T016 |
| AC-02 | T003, T004, T005, T006, T016, T019, T022 |
| AC-03 | T003, T004, T005, T014 |
| AC-04 | T002, T015, T017, T022 |
| AC-05 | T008, T011, T013, T020, T021, T024, T025 |
| AC-06 | T007, T017 |
| AC-07 | T009, T011, T018 |
| AC-08 | T010, T023 |
