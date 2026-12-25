# Tasks 232 — Git calls that run out of time

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-24

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 `switch` with `update`: stopped during the checkout, stopped just after HEAD moved, refused; run red where the behaviour is new (AC-01, AC-02, AC-03)
- [x] T002 [P] A stopped git leaves no lock, by time limit and by interrupt, in the sandbox and outside; one that ignores SIGTERM is killed (AC-04, AC-05)
- [x] T003 [P] Lookups that run out of time, for each network call and pull request call (AC-07)
- [x] T004 [P] `clone` through a linked project folder (AC-09)

## Group 2 — Fixes
- [x] T005 SIGTERM before the kill, for git only (AC-04, AC-05)
- [x] T006 `switchUpdate` reads HEAD before it sets the branch back (AC-01, AC-02, AC-03)
- [x] T007 Lookups (AC-07)
- [x] T008 The closing line of each call and the named lock, with a test for each row (AC-06, AC-08)
- [x] T009 `clone`'s check (AC-09)

## Group 3 — Docs and checks
- [x] T010 User guide, `docs/api.md`, roadmap (AC-10)
- [x] T011 Full verify and the static checks on Linux; the kill tests on macOS (AC-01 to AC-09)
- [x] T012 CI green

## Group 4 — Review findings
- [x] T013 "Nothing was switched" only for git's own refusal; a switch or merge that fails on its way says that files may be half changed (AC-01, AC-03, AC-08)
- [x] T014 Only a signal's exit code counts as one (AC-08)
- [x] T015 A clone that stays is told by its state (AC-08, AC-10)
- [x] T016 The branch goes back whatever keeps the switch from starting (AC-01)
- [x] T017 git's refusals in the middle of a merge, rebase or cherry-pick, and for a lock, raise no doubt, for an update too (AC-01, AC-03)
- [x] T018 Only the first line of git's output tells a refusal, so no file name can pass for one (AC-08)

## Group 5 — At least the default time to change files (D-264)
- [x] T019 Tests first: a short `timeoutMs` for each step that changes files, for those that don't, and for the lookups and the fetch; the limit and Esc (AC-11)
- [x] T020 The time of a step that changes files, one for all files of a `restore`, and the line that names it (AC-11)
- [x] T021 `docs/api.md`, user guide, D-264 (AC-10, AC-11)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T006, T013, T016, T017 |
| AC-02 | T001, T006 |
| AC-03 | T001, T006, T013, T017 |
| AC-04 | T002, T005 |
| AC-05 | T002, T005 |
| AC-06 | T008 |
| AC-07 | T003, T007 |
| AC-08 | T008, T013, T014, T015, T018 |
| AC-09 | T004, T009 |
| AC-10 | T010, T015, T021 |
| AC-11 | T019, T020, T021 |
