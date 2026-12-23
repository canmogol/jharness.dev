# Tasks 225 — Language server fixes from release test 4

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-23

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Reproduce
- [x] T001 `RealServersTest#aFirstUseRenameReachesEveryFile`: red for TypeScript and Go; Python's race reproduced on a second machine (AC-01, AC-03)
- [x] T002 [P] jdtls in the real sandbox, one obstacle at a time (AC-04)

## Group 2 — Fixes with their tests
- [x] T003 Wait for loading, open the files that hold the name, ask again; `CodeEditsTest#aRenameWaitsForAServerThatIsStillLoading`, `#aLinkIsNeverOpenedInTheServer` (AC-01)
- [x] T004 `note` and `unchanged`; `CodeEditsTest#aRenameThatMissesAFileSaysSo`, `HostApiCodeTest#aRenameThatMissesFilesSaysWhich`, `CodeLinesTest` (AC-02)
- [x] T005 Version 0; `WorkspaceEditsTest#versionZeroOfAFileThatIsntOpenIsTheTextOnDisk`, `CodeEditsTest#aRenameInFilesThatArentOpenIsntRefused` (AC-03)
- [x] T006 The shipped `java` entry, `{home}`, the messages; `RealServersTest#javaChecksAMavenProjectOffline`, `LanguageServersTest#aProjectThatDoesntLoadSaysWhy`, `#aStackTraceGivesItsCause`, `CodeEditsTest#aSymbolMatchesWithoutItsParameters` (AC-04)
- [x] T007 The shipped `go` entry; `RealServersTest#goSeesTheModuleCache`, `LanguageServersTest#aVariableNamingAHomeFolderMakesItReadableOnly` (AC-05)
- [x] T008 Merge `env` and `initializationOptions`; `LanguageServerSettingsTest#envAndInitializationOptionsAddToTheShippedOnes` (AC-06)

## Group 3 — Docs and checks
- [x] T009 User guide, agent guide and README, `docs/api.md`, threat model T-63, roadmap (AC-07)
- [x] T010 The changed modules' tests on Linux and macOS

## Group 4 — Review of PR #371 (each test failed first)
- [x] T011 F1: files read for a server under the agent's policy and without following links; `LanguageServersTest#aServersFilesAreReadWithoutFollowingLinks`, `#aServersFilesAreReadUnderTheAgentsPolicy` (AC-08)
- [x] T012 F2, F8: borrowed files; `CodeEditsTest#aRenameLeavesAFileAnotherAgentUsesOpen`, `#aRestartDoesntReopenARenamesFiles` (AC-09)
- [x] T013 F3: Go finds its own module cache; `LanguageServerSettingsTest#goFindsItsModuleCacheFromTheUsersSettings`, `RealServersTest#goSeesTheModuleCache` (AC-05)
- [x] T014 F4: `HostApiCodeTest#installedPackagesDontCrowdOutTheProjectsFiles`, `SearchTest` (AC-09)
- [x] T015 F5: `HostApiCodeTest#anEmptyRenameSaysWhereTheNameStillIs` (AC-02)
- [x] T016 F6: the guide names what isn't searched (AC-07)
- [x] T017 F7: `CodeEditsTest#anEditForOlderTextsIsRefusedOnceForAllItsFiles` (AC-03)
- [x] T018 F9: `CodeEditsTest#aServerWithoutDiagnosticsHoldsUpOnlyTheFirstRename` (AC-01)
- [x] T019 F10: `HostApiCodeTest#aDeniedFileTheServerNamesIsntSentToIt`, red with the policy check taken out (AC-02)

## Group 5 — Second review of PR #371 (each test failed first)
- [x] T020 N1: a server gets no text its own sandbox hides, and no edit of it onto such a file is applied; `LanguageServersTest#aFileTheServersSandboxHidesIsntSentToIt`, `#aFileOfAnotherTypeTheServerNamesIsntSentToIt`, `#aServerCantChangeAFileItsSandboxHides`, `ChildSandboxTest#theHiddenPathsTellWhatARunCantRead` (AC-08)
- [x] T021 N2, N3, N4: one lock and one rule for texts and open files; `LspServerTest` (AC-09)
- [x] T022 N5: `WorkspaceEditsTest#versionZeroOfAFileClosedMeanwhileIsRefused` (AC-03)
- [x] T023 N6: `SearchTest#javaFallbackSaysWhatItDidntSearch`, `HostApiCodeTest#aRenameSaysWhichFilesWerentSearched` (AC-02)
- [x] T024 N7: `LanguageServerSessionTest#aServerGetsOnlyWhatTheAgentsPolicyLetsItRead`, red when the session allows every file (AC-08)
- [x] T025 N8: the record `Uses` copies its lists; SpotBugs and the unused-code check are clean
- [x] T026 Names in either Unicode form and other letter cases, on Linux and macOS; `FilePolicyTest#readsPlainOnlyAFilesOwnName`, `HostApiCodeTest#aRenameReachesFilesWithAnyName` (AC-02, AC-08)

## Group 6 — Last check of PR #371
- [x] T027 A missing Maven plugin, dependency or parent: the step names the guide's section, whose steps were followed with the real jdtls from an empty repository; `LanguageServersTest#onlyAMissingArtifactSaysHowToGetIt`, `#aStepSaysHowToGetAMissingPlugin`, `RealServersTest#javaChecksAMavenProjectOffline` (AC-04)
- [x] T028 `CodeEditsTest#aRestartDoesntReopenARenamesFiles` waits for the second start; 50 runs in a row pass (AC-09)
- [x] T029 Without `rg`, UTF-16 text is searched and folders that can't be read are named; the guide says what neither search names; `SearchTest#javaFallbackReadsUtf16AndNamesFoldersItCantList`, `HostApiCodeTest#aRenameSaysWhichFilesWerentSearched` (AC-02)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003, T018 |
| AC-02 | T004, T015, T019, T023, T026, T029 |
| AC-03 | T001, T005, T017, T022 |
| AC-04 | T002, T006, T027 |
| AC-05 | T007, T013 |
| AC-06 | T008 |
| AC-07 | T009, T016 |
| AC-08 | T011, T020, T024, T026 |
| AC-09 | T012, T014, T021, T028 |
