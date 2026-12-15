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
- [ ] T022 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T007, T019 |
| AC-02 | T001, T007 |
| AC-03 | T001, T002, T007 |
| AC-04 | T003, T008 |
| AC-05 | T004, T009 |
| AC-06 | T006, T010 |
| AC-07 | T005, T011 |
| AC-08 | T012 |
| AC-09 | T013 |
| AC-10 | T014, T020 |
| AC-11 | T015 |
| AC-12 | T016 |
| AC-13 | T017, T018, T022 |
