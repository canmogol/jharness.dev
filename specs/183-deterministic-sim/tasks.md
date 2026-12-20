# Tasks 183 — Deterministic simulation: a controllable clock

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-20

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — The clock
- [x] T001 Measure before: real sleeps in tests, and the time of the classes to touch (AC-04)
- [x] T002 `HostClock` and `HostClock.SYSTEM` in `jharness-events` (AC-01, AC-02)
- [x] T003 `SimClock` in the events test jar: `advance`, `advanceToNext`, `stepTo`, `runUntil`, `awaitQuiet`, `isParked`, `describe`; `SimClockTest` (AC-01)

## Group 2 — The Esc watcher
- [x] T004 `EscWatcher` takes a clock for its pause bound, idle poll and close's join; the product passes `SYSTEM` (AC-02)
- [x] T005 `SimReader`, and `EscWatcherSimTest`'s model of the watcher and its seeded scripts; `-Djharness.sim.seed`, `-Djharness.sim.runs` (AC-03)
- [x] T006 [P] Fixed cases: the 10 ms window, the pause's drain bound against a key held down, Esc while stopping, Esc in a drain; the same script 21 times; a watcher without its paused check fails (AC-03)

## Group 3 — The session's clock
- [x] T007 `Session.Access.clock`, `Session.clock()`; the main provider, `/model`'s provider and the plugins get it (AC-02)
- [x] T008 [P] `HttpProvider`'s retry wait and `retry-after` date read it; `ModelProviders.create(…, clock)` (AC-02)
- [x] T009 [P] `PluginRunner`'s display gap and run interval read it; the waiting line's and status line's seconds read it (AC-02)
- [x] T010 `TuiModelErrorsTest` on a simulated clock, with a latch for the slow server and exact prompt waits; `PluginRunnerTest` without its sleeps, and `aDisplayWithinTheGapIsShownWhenTheGapEnds` (AC-04)
- [x] T011 Measure after; the touched classes 8 runs in a row (AC-04)

## Group 4 — Docs and checks
- [x] T012 `docs/testing/deterministic-sim.md`, `docs/testing/README.md`, D-219 and Q230, the roadmap row (AC-05)
- [x] T013 `mvn verify` on the touched modules; `ArchitectureTest`; `testing-docs-check.py` (AC-02, AC-05)
- [ ] T014 CI green (AC-02)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T003 |
| AC-02 | T002, T004, T007, T008, T009, T013, T014 |
| AC-03 | T005, T006 |
| AC-04 | T001, T010, T011 |
| AC-05 | T012, T013 |
