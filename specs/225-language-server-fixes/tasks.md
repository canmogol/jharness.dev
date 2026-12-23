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

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003 |
| AC-02 | T004 |
| AC-03 | T001, T005 |
| AC-04 | T002, T006 |
| AC-05 | T007 |
| AC-06 | T008 |
| AC-07 | T009 |
