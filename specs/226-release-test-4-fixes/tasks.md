# Tasks 226 — Release test 4 fixes

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-23

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first

- [x] T001 `TuiBrowserControlTest`: Stop with a message queued in the browser and in the terminal, red (AC-01)
- [x] T002 [P] `ToolsFlowTest`, `HomeWorkspaceTest`: the home folder as the workspace, red; a real project and links (AC-02, AC-03, AC-04)
- [x] T003 [P] `NoticeDuringReplyTest`, red (AC-05)
- [x] T004 [P] `MainTest#offlineWithACloudModelSaysOfflineModeRefusedIt`, red (AC-06)
- [x] T005 [P] `TuiTest#startUpNoticesWrapAtWords`, red (AC-07)
- [x] T006 [P] `MainTest#aRefusedKeyIsSaidAtOnce`, red (AC-09)
- [x] T007 [P] `TuiTest#aNoticeFromTheSessionsOpeningShows`, red (AC-10)
- [x] T008 [P] `ApprovalsTest#deniedAndHeadless`, red (AC-11)

## Group 2 — Fixes

- [x] T009 Stop keeps the queue (AC-01)
- [x] T010 `ProjectFolder`, asked where each kind is read and saved (AC-02, AC-03, AC-04)
- [x] T011 Events beside a reply (AC-05)
- [x] T012 The offline refusal's words (AC-06)
- [x] T013 Start-up output through `CommandWrap`, with the opening's notices (AC-07, AC-10)
- [x] T014 A 401 without a challenge (AC-09)
- [x] T015 `Prompter.Answer.NOBODY` (AC-11)

## Group 3 — Docs and checks

- [x] T016 `docs/user-guide.md`, the roadmap row (AC-08)
- [x] T017 The full tests of the changed modules (AC-01 to AC-11)
- [x] T018 Terminal checks on a native build, on Linux and macOS (AC-05, AC-06, AC-07)
- [x] T019 Browser check on a native build (AC-01)
- [ ] T020 CI green

## Group 4 — Review of PR #372 (each test failed first)

- [x] T021 R1: the proxy reads a refused request's body, bounded; `EgressProxyTest#aRefusalAlwaysArrives`, `#aTricklingBodyDoesNotHoldARefusalOpen`, `#anEndlessBodyDoesNotHoldARefusalOpen` (AC-06)
- [x] T022 R2: no rule is saved through a link; `EgressProxyTest#alwaysIsNotSavedThroughALink` (AC-04)
- [x] T023 R3: `/mount` isn't saved through a link; `HomeWorkspaceTest#aMountIsNotSavedThroughAProjectsLink` (AC-04)
- [x] T024 R4: network questions name every project; `HomeWorkspaceTest#aNetworkQuestionInTheHomeFolderNamesEveryProject`, `TuiTest#aQuestionSaysWhatAlwaysCountsFor`, `TuiBrowserControlTest#aNetworkQuestionNamesEveryProjectInTheHomeFolder` (AC-08)
- [x] T025 R5: the notices' hand-over; `HomeWorkspaceTest#theHandOverToTheScreenLosesNoNotice` (AC-10)
- [x] T026 A second stop; `TuiBrowserControlTest#aSecondStopLeavesTheQueuedMessagesTurn`, `#aSecondEscLeavesTheQueuedMessagesTurnUntilLater` (AC-01)

## Group 5 — Second review of PR #372 (each test failed first)

- [x] T027 N1: the reason beside a test's sleep; `ArchitectureTest` (AC-06)
- [x] T028 N2: a mount keeps to the scope and folder its question named; `HomeWorkspaceTest#aMountForTheSessionIsNotSavedOnceTheLinkIsGone`, `#aMountThatCanNotBeSavedAsAskedLastsTheSession`, `#aMountIsTheFolderTheQuestionNamed`, `#aMountsScopeFollowsTheFiles`, `#aSessionMountIsRemovedInALinkedProject` (AC-04, AC-12)
- [x] T029 The same for saves and deletes of agents, skills, functions and commands; `HomeWorkspaceTest#aDeleteStaysWithTheFileTheQuestionNamed` (AC-12)
- [x] T030 N3: `/network … --project` isn't written through a link; `TuiTest#networkCommandsDoNotWriteThroughAProjectsLink` (AC-04)
- [x] T031 N4: an "always" keeps to its question, and the notice says what happened; `EgressProxyTest#aYesForTheSessionIsNotSavedOnceTheLinkIsGone`, `#aYesForTheProjectIsNotSavedForEveryProject`, `#aSavedRuleInAFileThatDoesNotLoadIsNotCalledUnsaved` (AC-12)
- [x] T032 N5: notices from the screen's start; `TuiTest#aNoticeFromTheScreensStartIsNotWiped` (AC-10)
- [x] T033 N6: a stop names its turn; `TuiBrowserControlTest#aStopThatComesAsItsTurnEndsLeavesTheQueuedOne` (AC-01)
- [x] T034 N7: "always" in an untrusted project; `EgressProxyTest#alwaysInAnUntrustedProjectSaysItWaitsForTrust` (AC-08)
- [x] T035 The full tests of the changed modules, SpotBugs, unused code and format; the terminal and browser checks on a Linux native build (AC-01 to AC-12)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T009, T017, T019, T026, T033, T035 |
| AC-02 | T002, T010, T017 |
| AC-03 | T002, T010, T017 |
| AC-04 | T002, T010, T017, T022, T023, T028, T030 |
| AC-05 | T003, T011, T017, T018 |
| AC-06 | T004, T012, T017, T018, T021, T027 |
| AC-07 | T005, T013, T017, T018 |
| AC-08 | T016, T024, T034 |
| AC-09 | T006, T014, T017 |
| AC-10 | T007, T013, T017, T025, T032 |
| AC-11 | T008, T015, T017 |
| AC-12 | T028, T029, T031, T035 |
