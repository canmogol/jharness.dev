# Tasks 114 — Branches and pull requests

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-08

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Code
- [x] T001 `GitOperations`: `switch` with name checks; `pr` fields, repository from the push URL, current branch (AC-01, AC-02)
- [x] T002 `GitHubPulls`: the request through `HttpClients`, readable errors, redaction (AC-02, AC-04, AC-05)
- [x] T003 `HostApi` and `ApiServices`: route `pr`, summary, offline refusal; `Session` wiring; events (AC-03, AC-06)
- [x] T004 `api.d.ts` and examples (AC-07)

## Group 2 — Tests
- [x] T005 `GitOperationsTest`: switch argv and refusals (AC-01)
- [x] T006 `GitHubPullsTest` with a local fake GitHub: body, headers, errors, the token never in results (AC-02, AC-04, AC-05); `RuleChecksTest.pullRequest`
- [x] T007 `HostApi` tests: asks, plan mode denies, offline refuses, no token fails before asking (AC-03, AC-04)

- [x] T012 `FilePolicy.stage` for `add` and `restore --staged`; `switch`, `pull` (fetch, check, fast-forward) and worktree `restore` refuse to change `.jharness/`; `FilePolicyTest`, `GitOperationsTest`, `GitNetworkTest`, `ApiTest` (AC-08)

## Group 3 — Checks
- [x] T008 Native session on the VPS and the Mac: switch, commit, and `pr` up to the question and its refusals (AC-01, AC-03, AC-04)
- [ ] T009 A real pull request, by the user (AC-02)

## Group 4 — Docs
- [x] T010 User guide, D-148, Q159, roadmap (AC-07)

## Group 5 — Check
- [x] T011 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005, T008 |
| AC-02 | T001, T002, T006, T008, T009 |
| AC-03 | T003, T007, T008 |
| AC-04 | T002, T006, T007 |
| AC-05 | T002, T006 |
| AC-06 | T003, T008 |
| AC-07 | T004, T010 |
| AC-08 | T012 |
