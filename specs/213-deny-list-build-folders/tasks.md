# Tasks 213 — Build folders out of the deny list's hiding

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-21

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.
The user decided the exemption (D-249).

## Group 1 — Tests first
- [x] T001 `BuildFoldersTest`: visible, renamed and removed, links, copies, the race, unreadable, D-249's claims; the changed ones fail on master (AC-01–AC-07)
- [x] T002 [P] `ChildSandboxTest#buildFoldersAreNeitherHiddenNorPinned`, `#aWorkspaceNamedTargetHidesItsFiles` (AC-03)
- [x] T003 [P] `BuildFoldersPolicyTest`, `BuildFoldersApiTest`; `deleteFolder` fails on master (AC-08, AC-09)

## Group 2 — The exemption
- [x] T004 `DenyList.BUILD_FOLDERS`, `deniedInWorkspace` (AC-08)
- [x] T005 `ChildSandbox.deniedInWorkspace`: skip build folders, leave an unreadable one alone (AC-01–AC-06)
- [x] T006 `FilePolicy.keepsFolder`, `buildFolder`; `HostApi.deleteFolder` uses it and names no hidden file (AC-08, AC-09)
- [x] T007 [P] `api.d.ts` and `docs/api.md` for `deleteFolder` (AC-10)

## Group 3 — Docs and checks
- [x] T008 D-249, Q260, D-247 and D-041 amended; threat model (T-10, T-20, T-26, F-15, F-23); user guide; roadmap row (AC-10)
- [x] T009 `mvn verify` on `jharness-security`, `jharness-process`, `jharness-sandbox`, `jharness-testkit`; `ThreatModelTest` (AC-01–AC-10)
- [ ] T010 CI green

## Group 4 — Review fixes (PR #345)
- [x] T011 R1: the AC-09 test with checkpoints first; `Checkpoints` names a deny-listed file by its folder and a number, no diff (AC-09)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005, T009 |
| AC-02 | T001, T005, T009 |
| AC-03 | T002, T005 |
| AC-04 | T001, T005 |
| AC-05 | T001, T005 |
| AC-06 | T001, T005 |
| AC-07 | T001, T009 |
| AC-08 | T003, T004, T006 |
| AC-09 | T003, T006 |
| AC-10 | T007, T008, T009 |
