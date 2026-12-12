# Tasks 157 — Replace jqwik with plain JUnit tests

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-12

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Before
- [x] T001 PIT on master, as the nightly runs it, for `jharness-security`, `jharness-net`, `jharness-process`; and for `Units` and `TerminalSafe` with their tests (AC-03)

## Group 2 — Tests
- [x] T002 `Tries` and `Tries.Gen` in `jharness-events`' test jar; the events test jar in `jharness-config` and `jharness-security` (AC-01)
- [x] T003 [P] `TerminalSafePropertiesTest` and `UnitsPropertiesTest` on `Tries` (AC-01)
- [x] T004 [P] `RangePropertiesTest` on `Tries` (AC-01)
- [x] T005 [P] `PathPropertiesTest` and `ToolArgsPropertiesTest` on `Tries` (AC-01)
- [x] T006 A planted bug fails with the try, the seed and the input; `-Djharness.seed` reaches the test (AC-01)

## Group 3 — Removal and after
- [x] T007 jqwik out of the root pom and `.gitignore`; no jqwik in `mvn dependency:tree` (AC-02)
- [x] T008 PIT again; no score lower than in T001 (AC-03)

## Group 4 — Docs and checks
- [x] T009 `product/tech-stack.md`, `CONTRIBUTING.md`, `plan.md`, a note in spec 103, D-193, Q204, roadmap (AC-04)
- [x] T010 `mvn test` on the changed modules
- [x] T011 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T003, T004, T005, T006 |
| AC-02 | T007, T010 |
| AC-03 | T001, T008 |
| AC-04 | T009, T011 |
