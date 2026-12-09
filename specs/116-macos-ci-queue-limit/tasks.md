# Tasks 116 — macOS CI: a 5-minute queue limit and local runs

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-08

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — CI
- [x] T001 `build.yml` from `ci.yml`'s build job; `ci.yml` calls it for Linux (AC-01)
- [x] T002 `ci-macos.yml` and `scripts/macos-watchdog.sh` (AC-01, AC-02)
- [x] T003 `release-candidate.sh` takes the macOS archive from `ci-macos` (AC-03)

## Group 2 — Checks
- [x] T004 actionlint and shellcheck as CI runs them; the watchdog against a stand-in `gh` (AC-01, AC-02)
- [x] T005 This pull request's runs: both workflows run, the watchdog acts or exits (AC-01, AC-02); on #211 the watchdog cancelled the macOS run after its job sat queued 5 minutes

## Group 3 — Docs
- [x] T006 `CONTRIBUTING.md`, `docs/release-test.md`, P2 and P3 gate docs, D-149, Q160, roadmap (AC-04, AC-05)

## Group 4 — Check
- [x] T007 CI green (AC-01): lint and Linux green; the macOS job never got a runner, so under D-149 a full `mvn verify` of b4eec7c ran on a Mac instead and passed

## Coverage

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T004, T005, T007 |
| AC-02 | T002, T004, T005 |
| AC-03 | T003 |
| AC-04 | T006 |
| AC-05 | T006 |
