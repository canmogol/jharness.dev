# Tasks 181 — Model-based tests and a TLA+ model

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-20

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — The model and the harness
- [x] T001 `SessionFlowModelTest.Flow`: the states and steps, `enabled()` and `apply()`; `theModelKeepsTheInvariants` (AC-01, AC-05)
- [x] T002 [P] `GatedModel`: one waiting call per agent, answered by the test, ended by cancel or interrupt (AC-01)
- [x] T003 [P] `KeyFeed`: keys typed one command at a time, blocking reads, no sleeps (AC-01, AC-03)
- [x] T004 The harness: a live `Tui` and `Session`, each step done to both, the observed state compared after every step, a second answer refused, the checks at `/exit` (AC-01)
- [x] T005 Seeds from `Tries.seed()`, `jharness.flow.runs`, `jharness.flow.steps`, `jharness.flow.seed`; failures name the seed, steps, both states and the screen (AC-02)

## Group 2 — Bugs found, regression test first
- [x] T006 `escOnAUsersTurnStartsNoAutomaticTurn`, then `Tui.work` stops the automatic turns after an interrupted turn of the user's (AC-04)
- [x] T007 `escRightAfterAnAnswerStopsTheTurn`, then `Tui.escStopsMainTurn` for the answer's Esc watcher, also while it stops (AC-04)
- [x] T008 `InterruptRaceTest`, then `AgentLoop.interrupt` stops the block and the thread only while its turn runs (AC-04)
- [x] T009 200 seeds in a row, timed in the plan (AC-03)

## Group 3 — TLA+ and CI
- [x] T010 `tla/SessionFlow.tla` and `SessionFlow.cfg`: invariants, `EscStops`, `FgEndsWithTurn`, liveness; TLC passes (AC-05)
- [x] T011 [P] `SessionFlowBefore.cfg` and `SessionFlowLateEsc.cfg` with the fixes off; TLC finds both violations (AC-06)
- [x] T012 `scripts/tlc-check.sh`: pinned jar, SHA-256 check, the three configs (AC-06)
- [x] T013 Job `tla` in `ci.yml`, the jar cached by version; actionlint and action pins (AC-07)

## Group 4 — Docs and checks
- [x] T014 `docs/testing/model-based-tests.md`, `docs/testing/README.md`, D-217 and Q228, the roadmap row (AC-08)
- [x] T015 `mvn verify` on the touched modules with SpotBugs; `ArchitectureTest`; the script and workflow lints (AC-03, AC-07)
- [ ] T016 CI green (AC-07)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003, T004 |
| AC-02 | T005 |
| AC-03 | T003, T009, T015 |
| AC-04 | T006, T007, T008 |
| AC-05 | T001, T010 |
| AC-06 | T011, T012 |
| AC-07 | T013, T015, T016 |
| AC-08 | T014 |
