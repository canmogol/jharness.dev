# Tasks 162 — Testing docs in one place

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-14

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Survey
- [x] T001 List every workflow job, `scripts/*-check*` script, test doc and test section of `CONTRIBUTING.md` on `master` (AC-01, AC-03)

## Group 2 — Watchdog
- [x] T002 API error cases in `scripts/macos-watchdog-check.sh` with a stand-in error, failing against the old script (AC-06)
- [x] T003 `scripts/macos-watchdog.sh`: retries, then unknown without failing or cancelling (AC-06)

## Group 3 — Folder and index
- [x] T004 `git mv` the test docs into `docs/testing/` and fix their relative links; move `CONTRIBUTING.md`'s test sections into `static-analysis.md`, `property-fuzz-mutation.md` and `chaos.md` (AC-03)
- [x] T005 Fix every live link and path to the old locations, `ThreatModelTest` and the scripts included (AC-03)
- [x] T006 `docs/testing/README.md`: test types, CI jobs, not done and why, planned work (AC-01, AC-02)

## Group 4 — Check and links
- [x] T007 `scripts/testing-docs-check.py` and its cases, in the `lint` job (AC-04)
- [x] T008 Links from `README.md`, `CONTRIBUTING.md`, `plan.md` and `CLAUDE.md`; D-198, Q209, roadmap (AC-05)

## Group 5 — Master's new test docs
- [x] T011 Merge `master`: `git mv` `load-test.md`, `differential-tests.md`, `contract-tests.md` and `adversarial-review.md` into `docs/testing/`; fold `CONTRIBUTING.md`'s new sections (static-analysis rows, pinned Maven artifacts, third-party notices, reproducible jars, coverage floors, sandbox skips, load and differential rows, contract tests) into the testing docs; index rows for the new tests, CI jobs and check scripts; every link to the new paths (AC-01, AC-03, AC-04)

## Group 6 — Checks
- [x] T009 Lint tools, the module tests touched and a link check over all Markdown (AC-03)
- [ ] T010 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T006, T011 |
| AC-02 | T006 |
| AC-03 | T001, T004, T005, T009, T011 |
| AC-04 | T007, T010, T011 |
| AC-05 | T008 |
| AC-06 | T002, T003, T010 |
