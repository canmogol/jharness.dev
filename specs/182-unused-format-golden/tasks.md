# Tasks 182 — Unused code, a formatter gate, golden tests

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-20

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Unused code
- [ ] T001 `scripts/UnusedCode.java` and its cases in `scripts/UnusedCodeTest.java` (AC-01)
- [ ] T002 Measure on master; remove the dead code, rerun until nothing new; `config/unused-code-allowlist.txt` for what stays (AC-02)

## Group 2 — Golden tests
- [ ] T003 `Golden` in the events test jar and `GoldenTest` (AC-05)
- [ ] T004 [P] `EventStreamGoldenTest` and its three golden streams (AC-04)
- [ ] T005 [P] `TuiFramesGoldenTest` and its four frames (AC-04)
- [ ] T006 Each golden test five times on Linux and on macOS; a changed golden fails with the flag; the flag rewrites (AC-04)

## Group 3 — Formatter and CI
- [ ] T007 Spotless with palantir-java-format in the root pom; the pins; `maven-pins.py` runs its check (AC-03)
- [ ] T008 The `spotbugs` job: class path files, the unused-code cases and check with a job summary, `spotless:check` (AC-02, AC-03)

## Group 4 — Docs
- [ ] T009 `docs/testing/golden-tests.md`, `docs/testing/static-analysis.md`, `docs/testing/README.md`, `CONTRIBUTING.md`, D-218, Q229, roadmap (AC-06)

## Group 5 — Format and finish
- [ ] T010 Merge `origin/master`; split the one long string; format the codebase in its own commit; `.git-blame-ignore-revs` (AC-03)
- [ ] T011 `mvn -B -ntp -o verify` on the formatted tree, the lint tools, the testing docs check (AC-03, AC-06)
- [ ] T012 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T002, T008 |
| AC-03 | T007, T008, T010, T011 |
| AC-04 | T004, T005, T006 |
| AC-05 | T003 |
| AC-06 | T009, T011, T012 |
