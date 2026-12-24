# Tasks 229 — Project configuration loads only from a real folder

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-23

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests first
- [x] T001 `LayeredSettingsTest`, `ProjectLinksTest`, `MainTest`, `TuiTest` (AC-01, AC-02, AC-03, AC-04, AC-05)
- [x] T002 `SpellingPolicyTest`, `SpellingApiTest`, `GitSwitchUpdateTest` (AC-06, AC-07)
- [x] T003 `ProjectFolderHardLinkTest`, on both systems (AC-08)
- [x] T004 `REPO-16` in the security suite (AC-02, AC-03, AC-06)

## Group 2 — The fixes
- [x] T005 `ProjectFolder.loads` in every reader; linked agent folders (AC-01, AC-05)
- [x] T006 Settings and network rules behind a link (AC-02, AC-03)
- [x] T007 The notice and the reasons (AC-04)
- [x] T008 `.jharness` at any depth in the file policy (AC-06)
- [x] T009 The same in git (AC-07)

## Group 3 — Docs and checks
- [x] T010 User guide, threat model, security suites, decision, roadmap (AC-10)
- [x] T011 Tests of every module on Linux, the touched ones on macOS (AC-01, AC-02, AC-03, AC-04, AC-05, AC-06, AC-07, AC-08, AC-09)

## Group 4 — After the review
- [x] T012 `GitSwitchChecksTest`, `GitNetworkTest#aPullIsCheckedOrRefused`, `SpellingPolicyTest#aLinkIntoAProjectFolderIsRefusedByWhereItLeads`, seen failing (AC-06, AC-11, AC-12)
- [x] T013 Checks that get no answer refuse; JHarness's own limit for them (AC-11)
- [x] T014 Nested repositories are never replaced (AC-12)
- [x] T015 Docs, every module's tests on Linux, the touched ones on macOS (AC-10, AC-11, AC-12)
- [x] T016 `LayeredSettingsTest`, `ProjectFolderTest` and `ProjectLinksTest` for the loading half, seen failing (AC-01, AC-02, AC-04, AC-13, AC-14)
- [x] T017 The stricter mode and network default behind a link; what the notice, `/network` and the docs say (AC-02, AC-04, AC-10)
- [x] T018 Only regular files opened; every link named; the user's own kept (AC-04, AC-13, AC-14)
- [x] T019 `GitSwitchChecksTest`, `NestedRepositoriesTest`, `ProcessRunnerSeparateTest` and the pull test for names below a nested repository, other spellings, many files and unreadable names, seen failing (AC-11, AC-12)
- [x] T020 The index's repositories compared with every added name; a branch made from the ref that was checked (AC-11, AC-12)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005, T011, T016 |
| AC-02 | T001, T004, T006, T011, T016, T017 |
| AC-03 | T001, T004, T006, T011 |
| AC-04 | T001, T007, T011, T016, T017, T018 |
| AC-05 | T001, T005, T011 |
| AC-06 | T002, T004, T008, T011, T012 |
| AC-07 | T002, T009, T011 |
| AC-08 | T003, T011 |
| AC-09 | T011 |
| AC-10 | T010, T015, T017 |
| AC-11 | T012, T013, T015, T019, T020 |
| AC-12 | T012, T014, T015, T019, T020 |
| AC-13 | T016, T018 |
| AC-14 | T016, T018 |
