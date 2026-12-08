# Tasks 116 — macOS CI: a 5-minute queue limit and local runs

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-08

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — CI
- [x] T001 `build.yml` from `ci.yml`'s build job; `ci.yml` calls it for Linux (AC-01)
- [x] T002 `ci-macos.yml` and `scripts/macos-watchdog.sh` (AC-01, AC-02)
- [x] T003 `release-candidate.sh` takes the macOS archive from `ci-macos` (AC-03)

## Group 2 — Checks
- [x] T004 actionlint and shellcheck as CI runs them; the watchdog against a stand-in `gh` (AC-01, AC-02)
- [ ] T005 This pull request's runs: both workflows run, the watchdog acts or exits (AC-01, AC-02)

## Group 3 — Docs
- [x] T006 `CONTRIBUTING.md`, `docs/release-test.md`, P2 and P3 gate docs, D-149, Q160, roadmap (AC-04, AC-05)

## Group 4 — Check
- [ ] T007 CI green (AC-01)

## Coverage

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T004, T005, T007 |
| AC-02 | T002, T004, T005 |
| AC-03 | T003 |
| AC-04 | T006 |
| AC-05 | T006 |
