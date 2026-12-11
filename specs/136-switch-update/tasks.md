# Tasks 136 — Switch with update

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-10

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests first
- [x] T001 `GitSwitchUpdateTest`, failing first: the user's scenario, the hint, `.jharness/` refusal with no ref moved, diverged and ahead branches, errors, no force, unchanged plain switch, local changes, current branch, other worktree (AC-01 to AC-05)
- [x] T002 Regression test, failing first: a plain switch to a remote-only branch is checked against it (AC-07)

## Group 2 — Code
- [x] T003 `GitOperations`: `update` field, `fastForward`, `switchUpdate`, summary (AC-01 to AC-03, AC-05)
- [x] T004 `GitOperations`: `switchTargets` and the `update: true` hint for a refused plain switch (AC-04, AC-07)
- [x] T005 `HostApi`: undo note `switch with update`; `ApiTest.switchWithUpdateAsksWithTheFastForward` (AC-02, AC-05, AC-06)

## Group 3 — Docs
- [x] T006 `api.d.ts`, `docs/api.md`, user guide git section (AC-08)
- [x] T007 D-171, Q182, roadmap row (AC-08)

## Group 4 — Check
- [x] T008 `mvn verify` (AC-01 to AC-07)
- [x] T009 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003, T008 |
| AC-02 | T001, T003, T005, T008 |
| AC-03 | T001, T003, T008 |
| AC-04 | T001, T004, T008 |
| AC-05 | T001, T003, T005, T008 |
| AC-06 | T005 |
| AC-07 | T002, T004, T008 |
| AC-08 | T006, T007 |
