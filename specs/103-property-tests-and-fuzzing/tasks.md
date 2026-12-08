# Tasks 103 — Property tests, fuzzing, mutation testing and coverage

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-07

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Property tests

- [x] T001 jqwik and Jazzer in the root pom (AC-01, AC-02)
- [x] T002 [P] `PathPropertiesTest` (AC-01)
- [x] T003 [P] `RangePropertiesTest`, `TerminalSafePropertiesTest`, `UnitsPropertiesTest` (AC-01)
- [x] T004 [P] `ToolArgsPropertiesTest` (AC-01)
- [x] T005 The size overflow: `SettingsTest` case failing first, then `Units` (AC-05)

## Group 2 — Fuzzing

- [x] T006 Fuzz tests and seeds for settings, rules files, tool definitions and code blocks (AC-02)
- [x] T007 Fuzz each for 5 minutes; fix what they find with regression tests (AC-02, AC-05)

## Group 3 — Nightly and coverage

- [x] T008 `coverage` and `mutation` profiles, `@{argLine}`, PIT targets for `jharness-process` (AC-03, AC-04)
- [x] T009 `nightly.yml`, `scripts/mutation-summary.py`; measured thresholds (AC-03)
- [x] T010 Coverage in the linux-amd64 CI job, `scripts/coverage-summary.py` (AC-04)

## Group 4 — Rules as checks

- [x] T011 [P] "environment" rule; `Session`, `Tui`, `Executables` take the environment from `Main` (AC-07)
- [x] T012 [P] "thread name" rule; name the 10 threads (AC-08)
- [x] T013 `Await.until`; replace test sleeps; "test sleep" rule with the allowed list (AC-09)
- [x] T014 Slow terminal: blocking-terminal test failing first, then `BufferedTerminal` (AC-10)
- [x] T015 Esc: tests failing first for what Esc leaves running or unlogged, then the fixes (AC-10)

## Group 5 — Docs and checks

- [x] T016 D-136, Q147, roadmap, `CONTRIBUTING.md` (AC-06)
- [x] T017 `mvn install` on Linux and macOS; CI green; the nightly workflow by hand (AC-01 to AC-04, AC-07 to AC-10)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003, T004, T017 |
| AC-02 | T001, T006, T007, T017 |
| AC-03 | T008, T009, T017 |
| AC-04 | T008, T010, T017 |
| AC-05 | T005, T007 |
| AC-06 | T016 |
| AC-07 | T011, T017 |
| AC-08 | T012, T017 |
| AC-09 | T013, T017 |
| AC-10 | T014, T015, T017 |
