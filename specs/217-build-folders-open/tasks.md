# Tasks 217 — Build folders fully open to the agent

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-22

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.
The user decided the exemption (D-251).

## Group 1 — Tests first
- [x] T001 `BuildFoldersPolicyTest`: calls by name, elsewhere, `..` and links, `.jharness` and credential files, spellings, Q-1, the rules (AC-01–AC-05, AC-10)
- [x] T002 [P] `BuildFoldersSearchTest`: both engines in and above a build folder, rg's arguments and grants, the swap before rg (AC-06, AC-07)
- [x] T003 [P] `HiddenGitOutputTest#denyListedFilesInBuildFoldersShow` (AC-08)
- [x] T004 [P] `BuildFoldersApiTest`: the calls, `deleteFolder` and `/undo`, elsewhere, the swap before a read or write, searches (AC-02, AC-03, AC-06, AC-07, AC-09)

## Group 2 — The exemption
- [x] T005 `DenyList.inBuildFolder`, `buildFolder(root, prefix)`, the lazy `deniedInWorkspace` (AC-01, AC-10)
- [x] T006 `FilePolicy.checkWorkspace` in `read`, `write`, `stage`; `hidden` and `deniedOnDisk` (AC-01–AC-05, AC-08, AC-09)
- [x] T007 `Search.inBuildFolder`; `JavaSearch` and `RipgrepSearch` (exclusions, `IN_BUILD_FOLDER`) (AC-06, AC-07)

## Group 3 — Docs and checks
- [x] T008 D-251, Q262, D-249 and D-250 amended; threat model (T-10, T-26, F-22, F-23, F-24); user guide; roadmap row; `api.d.ts`, and so `docs/api.md`, unchanged (prompt budget) (AC-11)
- [x] T009 `mvn verify` on `jharness-security`, `jharness-process`, `jharness-sandbox`, `jharness-agent`; `ThreatModelTest`, `ApiReferenceTest`, `SystemPromptTest`, `SkillsTest` (AC-01–AC-11)
- [x] T010 macOS run of the policy, api, search and git tests (AC-05, AC-06, AC-07, AC-08)
- [x] T011 CI green

## Group 4 — Review fixes
- [x] T012 F5: `BuildFoldersApiTest#aSearchFolderThatOnlyLeadsToABuildFolderShowsNoDenyListedFile` first, then `FilePolicy.givenInBuildFolder` and the searches' parameter (AC-06)
- [x] T013 F1: `BuildFoldersApiTest#searchesInABuildFolderShowItsDenyListedFiles` checks exact results on both engines; the docs name the dotfile and ignore rules (AC-06, AC-11)
- [x] T014 F2, F4: tests that pin the deny-listed link into a build folder and the globs with a slash; spec, D-251, threat model, user guide (AC-06, AC-11)
- [x] T015 F3: the walk's cost and limit in the spec and D-251 (AC-11)
- [x] T016 F6: stale Javadoc, comments, T008 and the plan's removed overload (AC-11)
- [x] T017 The touched tests on Linux and macOS, `ThreatModelTest`, `ApiReferenceTest`, `SystemPromptTest`, `SkillsTest` (AC-01–AC-11)

## Group 5 — Second review's fixes
- [x] T018 N1, N2, N4: the search texts in one general form; AC-06 as its tests prove it (AC-06, AC-11)
- [x] T019 N3: `BuildFoldersPolicyTest#aLinkWithAHarmlessNameOpensABuildFoldersFile`; the rule's text in the Javadoc, user guide, D-251 and threat model (AC-03, AC-11)
- [x] T020 The short search calls apply the deny list: `BuildFoldersSearchTest#theShortCallsApplyTheDenyListInABuildFolder` (AC-06)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005, T006 |
| AC-02 | T001, T004, T006 |
| AC-03 | T001, T004, T006, T019 |
| AC-04 | T001, T006 |
| AC-05 | T001, T006, T010 |
| AC-06 | T002, T004, T007, T010, T012, T013, T014, T018, T020 |
| AC-07 | T002, T004, T007, T010 |
| AC-08 | T003, T006, T010 |
| AC-09 | T004, T006 |
| AC-10 | T001, T005 |
| AC-11 | T008, T009, T013–T019 |
