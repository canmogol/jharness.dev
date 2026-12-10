# Tasks 135 — Consistent pull request result

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-10

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Code
- [x] T001 `GitHubPulls.create`: `exitCode`, `output`, `truncated`, `timedOut`, `durationMs`; the old fields unchanged; failures still throw (AC-01, AC-02, AC-03, AC-04)
- [x] T002 `api.d.ts` `PullRequest` help; `docs/api.md` regenerated; `HostApi.pullRequest` note (AC-05)

## Group 2 — Tests
- [x] T003 `GitHubPullsTest` with the local fake GitHub: git's fields and the line, the old fields in order, a draft; refusals still throw (AC-01, AC-02, AC-03, AC-04)

## Group 3 — Docs
- [x] T004 User guide, D-170 (D-148's note), Q181, roadmap (AC-05)

## Group 4 — Check
- [x] T005 `mvn -o verify -DskipNative` (AC-01, AC-02, AC-03, AC-04, AC-05)
- [x] T006 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003, T005 |
| AC-02 | T001, T003, T005 |
| AC-03 | T001, T003, T005 |
| AC-04 | T001, T003, T005 |
| AC-05 | T002, T004, T005 |
