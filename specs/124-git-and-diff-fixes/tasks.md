# Tasks 124 — git and diffs: pull requests per mode, git-style line counts, a refused GitHub host

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-09

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Reproduce
- [x] T001 F-03, F-08 and F-09 with `--replay`, a temp `--home` and a placeholder token (AC-01 to AC-03)

## Group 2 — Code and tests
- [x] T002 [P] `PermissionEngineTest.pullRequestsAskExceptInPlanAndAuto` (AC-01)
- [x] T003 [P] `DiffsTest`, failing first; `Diffs.lines`, the no-newline line and one-line ranges (AC-02)
- [x] T004 [P] `GitHubPullsTest.aRefusedTunnelSaysHowToAllowApiGithubCom`, failing first; `GitHubPulls.unanswered` (AC-03)

## Group 3 — Docs
- [x] T005 User guide (git, rule checks, troubleshooting), the local reviewer's rule check table, changelog 114, spec 114 plan, D-148 wording (AC-01, AC-03)
- [x] T006 D-159, Q170, roadmap row and the web companion tick; F-03, F-08 and F-09 statuses in the findings file (AC-04)

## Group 4 — Check
- [x] T007 `mvn verify`; the findings' steps again (AC-01 to AC-03)
- [ ] T008 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T005, T007 |
| AC-02 | T001, T003, T007 |
| AC-03 | T001, T004, T005, T007 |
| AC-04 | T006 |
