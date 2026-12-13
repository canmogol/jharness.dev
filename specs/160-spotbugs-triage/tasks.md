# Tasks 160 — SpotBugs as a gate

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-13

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Triage
- [x] T001 SpotBugs on master as the nightly runs it; every finding listed by pattern, module, class, member and line (AC-01)
- [x] T002 Each group read in the code; each flagged pattern timed on hostile inputs (AC-01, AC-02, AC-03)

## Group 2 — Security fixes, tests first
- [x] T003 Regression tests for the requirements check (whitespace runs, long specifier and extras lists, 300 hashes, pip's line ends), seen failing (AC-02)
- [x] T004 [P] `ProjectChecks`: whitespace made one space, hashes taken off first, a 1,024-character cap, lines split as pip splits them (AC-02)
- [x] T005 [P] `JsBlocks.CODE_LINE` possessive, with its test (AC-03)

## Group 3 — Other fixes
- [x] T006 [P] `volatile` and atomic fields for the `IS2` and `AT_STALE` findings (AC-04)
- [x] T007 [P] `IsolateManager`'s static probe lock; `SubagentRunner.Run.thread` removed; single `getFileName` calls (AC-04)

## Group 4 — Gate
- [x] T008 `config/spotbugs-exclude.xml`: one narrow entry with its reason per class and pattern (AC-01)
- [x] T009 `failOnError` and the filter in the pom; `spotbugs:check` at 0, a planted finding fails it (AC-05)
- [x] T010 `spotbugs` job in `ci.yml`, nightly job removed, summary script; time measured (AC-05)

## Group 5 — Docs and checks
- [x] T011 D-196, Q207, roadmap, `CONTRIBUTING.md` (AC-06)
- [x] T012 `mvn test` on every module; ruff, actionlint, shellcheck, action pins (AC-04, AC-05)
- [ ] T013 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T008 |
| AC-02 | T002, T003, T004 |
| AC-03 | T002, T005 |
| AC-04 | T006, T007, T012 |
| AC-05 | T009, T010, T012, T013 |
| AC-06 | T011 |
