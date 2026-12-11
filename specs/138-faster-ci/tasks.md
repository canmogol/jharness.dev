# Tasks 138 — Faster CI

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-11

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Measure
- [x] T001 [P] Baseline step times from #241's runs; the macOS native builds across eleven runs (AC-05)
- [x] T002 [P] Watchdog history: every `ci-macos` run of 2026-12-08 to 12-11, queue times and concurrent macOS jobs (AC-06)
- [x] T003 [P] Parallel JVM tests locally: serial and `-T 4`, three full runs each (AC-07)

## Group 2 — CI
- [x] T004 `host-setup` composite action; `build.yml` as parallel jobs with the aggregate job (AC-01, AC-02)
- [x] T005 `-Ob` for the model helper on pull requests, measured; kept on macOS (AC-03)
- [x] T006 SonarQube Cloud in its own job (AC-04)
- [x] T007 `runner-memory.sh` before macOS native builds (AC-05)
- [x] T008 Watchdog for several macOS jobs and the account's slots; `ci-macos-rerun.yml` and `macos-rerun.sh`; `macos-watchdog-check.sh` in the lint job (AC-06)

## Group 3 — Check
- [x] T009 actionlint, shellcheck and `macos-watchdog-check.sh` (AC-01, AC-06)
- [x] T010 This pull request: every build job green on the three targets; smoke checks and test counts match #241; wall times recorded (AC-01, AC-02, AC-03, AC-04, AC-05)

## Group 4 — Docs
- [x] T011 `CONTRIBUTING.md`, D-173, Q184, roadmap (AC-08)

## Coverage

| AC | Tasks |
| --- | --- |
| AC-01 | T004, T009, T010 |
| AC-02 | T004, T010 |
| AC-03 | T005, T010 |
| AC-04 | T006, T010 |
| AC-05 | T001, T007, T010 |
| AC-06 | T002, T008, T009 |
| AC-07 | T003 |
| AC-08 | T011 |
