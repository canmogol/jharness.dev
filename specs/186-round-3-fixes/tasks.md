# Tasks 186 — Release test round 3 fixes

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-15

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 `HiddenSettingsTest`: Maven with `~/.m2/settings.xml` hidden, with it read back; Yarn and Gradle with theirs hidden; run red on Linux (AC-01, AC-02, AC-03)
- [x] T002 [P] `ChildSandboxTest#aHiddenFileReadsAsEmptyOnLinuxAndIsRefusedOnMacOs` (AC-03)
- [x] T003 [P] `BufferedTerminalTest#closingWithTheStatusOpenIsQuiet` with `ClosingPtyChild`, red (AC-04)
- [x] T004 [P] `TuiLiveTest#aSecondQuestionOfTheSameStepFollowsWithoutAStillWaitingLine`, red (AC-05)
- [x] T005 [P] `TurnStopTest#escAtAQuestionSaysAQuestionWaited`, red (AC-07)
- [x] T006 [P] `TuiTest#commandOutputWrapsAtWords`, red (AC-06)

## Group 2 — Fixes
- [x] T007 Maven `--settings` unless read back; Linux's empty stand-in (AC-01, AC-02, AC-03)
- [x] T008 `BufferedTerminal.Sys` after close (AC-04)
- [x] T009 "Still waiting" without main in the main chat (AC-05)
- [x] T010 `CommandWrap`, the context notice (AC-06)
- [x] T011 The retry line's forms, `TurnStop`, the cancelled step's words (AC-07)
- [x] T012 The tool note's wording (AC-08)
- [x] T013 Process lines at details (AC-09)
- [x] T014 The viewer token: `app.js`, `reopen.html`, `reopen.js`, `SessionViewer` (AC-10)
- [x] T015 `ArchitectureTest#theIsolateClassesUseNoProcessNetworkOrMcpCode` (AC-11)
- [x] T016 After #294: the proxy summary's hosts and the pinned reasons (AC-12)

## Group 3 — Docs and checks
- [x] T017 `docs/user-guide.md`, `docs/threat-model.md`, `docs/manual-checks.md` (AC-13)
- [x] T018 D-222, Q233, the roadmap row (AC-13)
- [x] T019 Maven on the Mac before and after the fix; green both times, since macOS Maven skips a refused file (AC-01)
- [x] T020 `scripts/viewer-check.mjs` on Linux and the Mac with a native build (AC-10)
- [x] T021 `mvn test` on the changed modules
- [x] T022 CI green

## Group 4 — Review of PR #303 (each test failed first)
- [x] T023 R1: `reopen.js` fetches the page and writes it in place; `SessionViewerTest#theReopeningScriptNavigatesNowhere`; the browser check counts visits with the token (AC-10)
- [x] T024 R2: the stand-in's folder hidden from a run that can write it; `ChildSandboxTest#aRunThatCanWriteTheTempFolderCantFillTheStandIn` (AC-03)
- [x] T025 R3: `hosts` in `LogFormat`'s `network.refused` fields; `LogFormatTest#aRefusalSummaryShowsItsHosts` (AC-12)
- [x] T026 R4: the architecture rule reads the compiled classes' constant pools (AC-11)
- [x] T027 R5: the XDG credential files on the hidden list (AC-03)
- [x] T028 D-222, the user guide, the threat model (AC-13)

## Group 5 — Second review of PR #303 (each test failed first)

- [x] T029 B2: the stand-in's folder is masked for every run that can write it; `ChildSandboxTest#aRunWithoutHiddenFilesCantFillTheStandInEither` (AC-03)
- [x] T030 B3: the host's XDG and tool folder variables; `ChildSandboxTest#theHostsXdgAndToolFoldersAreHiddenToo` (AC-03)
- [x] T031 B4: pip, Poetry, Bundler, Terraform, NuGet and Helm on the hidden list (AC-03)
- [x] T032 D-222, the user guide, the threat model for B2 to B4; B1 recorded as closed by spec 194 (AC-13)

## Group 6 — Third review of PR #303 (each test failed first)

- [x] T033 C1: the macOS places of pip, Poetry, Helm, pnpm and glab; `ChildSandboxTest#everyCredentialFileOnTheListIsHidden` on Linux and macOS (AC-03)
- [x] T034 C2: the tools' own variables for files already hidden; D-222, the guide and T-20 name exactly the variables read (AC-03, AC-13)
- [x] T035 C3: a variable linking to a folder holding the workspace or the home hides nothing; `ChildSandboxTest#aVariableLinkingToTheWorkspacesParentHidesNothing` (AC-03)
- [x] T036 C4: entries under `/dev`, `/proc`, `/sys` are skipped; `ChildSandboxTest#aVariableNamingDevFdOrAPipeLeavesTheSandboxWorking` (AC-03)
- [x] T037 C5: a session's stand-in lives in `~/.jharness`; the fallback is never made again; `ChildSandboxTest#aSessionsStandInLivesInJharnessesOwnFolder` (AC-03)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T007, T019 |
| AC-02 | T001, T007 |
| AC-03 | T001, T002, T007, T024, T027, T029, T030, T031, T033, T034, T035, T036, T037 |
| AC-04 | T003, T008 |
| AC-05 | T004, T009 |
| AC-06 | T006, T010 |
| AC-07 | T005, T011 |
| AC-08 | T012 |
| AC-09 | T013 |
| AC-10 | T014, T020, T023 |
| AC-11 | T015, T026 |
| AC-12 | T016, T025 |
| AC-13 | T017, T018, T022, T028, T032, T034 |
