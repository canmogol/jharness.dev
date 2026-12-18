# Tasks 180 — Syntax-tree edits through the language servers

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-16

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Settings
- [x] T001 `editFiles`, `editBytes`, `request` in `LanguageServerSettings` with ranges; `LanguageServerSettingsTest` (AC-07)

## Group 2 — Language server side
- [x] T002 `LspConnection`: async requests, replies to server requests, the `applyEdit` hook (AC-05)
- [x] T003 `LspServer`: edit capabilities, server capabilities, sent text, `ensureSynced`, `awaitReady`, `runCommand` with the `applyEdit` window (AC-01, AC-03, AC-05)
- [x] T004 `WorkspaceEdits`: URIs, resource operations, versions and text, ranges, limits, the plan (AC-02, AC-03)
- [x] T005 `CodeEdits`: server lookup and its failures, rename by position or symbol, organize imports, actions and ids, apply, resync (AC-01, AC-03, AC-06)
- [x] T006 [P] `fake_lsp_server.py` rename, code actions, symbols, commands and hostile options; `WorkspaceEditsTest`, `CodeEditsTest` (AC-01–AC-03, AC-05, AC-06)

## Group 3 — Host
- [x] T007 `ApiServices.code`, `HostApi.code`: path checks, question, atomic apply with checkpoints and `file.changed`, commands as `build` with nested `applyEdit` writes; the shim; `ProjectRules` for `paths` (AC-02, AC-04, AC-05)
- [x] T008 [P] `HostApiCodeTest`, `ProjectRulesPathsTest` (AC-01, AC-02, AC-04, AC-05)
- [x] T009 `Session`, `SubagentRunner`, `AgentDefinition.API` (AC-01)
- [x] T010 Events in `EventTypes`, `EventLevel`, `LogFormat`; `EventPrinter` and `app.js` lines; `CodeLinesTest` (AC-08)

## Group 4 — Docs
- [x] T011 `api.d.ts` and the regenerated `docs/api.md`; the agent's guide if it lists methods (AC-09)
- [x] T012 User guide section and settings row; threat model rows (AC-09)
- [x] T013 D-229, Q240, roadmap (AC-09)

## Group 5 — Checks
- [x] T014 `mvn test` on the changed modules, `ArchitectureTest`, `ThreatModelTest`
- [x] T015 macOS: the lsp and sandbox tests, and `RealServersTest` rename with a real server installed (AC-09)
- [x] T016 CI green

## Group 6 — Deep review at 252f8a22
- [x] T017 F1: before each write, check the path again (`FilePolicy`, no link in any folder, nearest existing folder unchanged) and write through `PlainFiles`, which follows no link; the `applyEdit` path too; T-68; regression tests seen failing on 252f8a22 (AC-02, AC-04)
- [x] T018 F2: `editCount` limit, a cap on text gone through while planning, the request deadline and interrupts in the loop; `WorkspaceEditsTest#manyChangesOfOneFileAreCapped` (AC-03, AC-07)
- [x] T019 F3: D-110 rule checks for `code` writes (renames as moves); `detail.moves`; hook docs; `RuleChecksTest#codeEditsAreCheckedAsWritesAndMoves` (AC-04)
- [x] T020 F4: record each file before writing it, put back every touched file on any failure and record it for `/undo`; `HostApiCodeTest#aWriteThatFailsPartWayPutsEveryFileBack` (AC-04)
- [x] T021 F5: question time doesn't count against `request`; a failed command reports the edits it applied; `HostApiCodeTest#aSlowAnswerToACommandsEditStillApplies` (AC-05)
- [x] T022 F6: drop a versioned publication for a closed file, reset on reopen; `LanguageServersTest#aLatePublicationForAClosedFileDoesntHideTheReopenedOnes`
- [x] T023 Module tests on Linux and macOS, SpotBugs, CI green after the fixes

## Group 7 — Deep re-review at e31a3445
- [x] T024 N1: check the parent's file key right before and after making a missing folder, open it through the parent stream; T-68 and D-229 name the window left; `PlainFilesTest#aParentSwappedBeforeAFolderIsMadeMakesNothingOutside` (AC-02)
- [x] T025 N2: a PlainFiles write is whole or nothing; put back only files the edit changed; `Checkpoints.forget` for a change that didn't happen; `HostApiCodeTest#aFileCreatedMeanwhileByAnotherSurvives` (AC-04)
- [x] T026 N3: replace an existing file by a new file renamed over it, refuse a second name (`unix:nlink`); planning reads can't block on a FIFO; `PlainFilesTest#hardLinksAndFifosAreRefusedAndAReplacedFileKeepsItsMode`, `WorkspaceEditsTest#aFifoIsRefusedWithoutBlockingAndReadOnlyFilesAreRead` (AC-02)
- [x] T027 Native check: api.code rename and create through PlainFiles in the native binary (CI, Linux and macOS)
- [x] T028 Module tests on Linux and macOS, CI green after the fixes

## Group 8 — Re-review at fe269b56
- [x] T029 R1: planning reads open files only for reading, the open bounded on its own thread; read-only files are read again; `WorkspaceEditsTest#aFifoIsRefusedWithoutBlockingAndReadOnlyFilesAreRead` (AC-02)
- [x] T030 R2, R4: the temporary file is created with the old mode and a short fixed-length name, and removed on any failure; `PlainFilesTest#setuidFilesAreRefusedAndLongNamesAreReplaced` (AC-02)
- [x] T031 R3: setuid or setgid files refused; what a replace keeps and loses in D-229 and the user guide
- [x] T032 Module tests on Linux and macOS, CI green

## Group 9 — Re-review at 9ff0b913
- [x] T033 S1: the replacing file checked right before and after the rename, a new file after it is written; anything swapped in removed without being followed and the old text put back; `PlainFilesTest#aTemporaryFileSwappedForALinkIsRefusedAndTheFileKept`, `PlainFilesTest#aCreatedFileSwappedForALinkIsRefused` (AC-02)
- [x] T034 S1: checkpoint saves, hashes, diffs and `/undo` restores through `PlainFiles`, never following a link; `CheckpointsTest#aLinkInPlaceOfAWrittenFileIsAConflictAndUndoNeverWritesThroughIt`, `CheckpointsTest#undoOfACreatedFileSwappedForALinkLeavesTheTarget` (AC-04)
- [x] T035 S1 sweep: planning and re-check reads walk folders from the workspace without following a link; `WorkspaceEditsTest#aFolderSwappedForALinkIsNotReadThrough` (AC-02)
- [x] T036 Module tests on Linux and macOS, CI green

## Group 10 — Deep re-review at ec47eb94
- [x] T037 A1, A2: every open of a file or folder through a folder stream runs bounded on its own copy of the folder (`BoundedOpen`), so a late FIFO can't block it or the stream's close; the unused `openForReading(Path)` removed; `WorkspaceEditsTest#aFifoSwappedInRightBeforeTheOpenIsRefusedInTime`, `WorkspaceEditsTest#readsRacedWithAFifoNeverHang`, `PlainFilesTest#aFifoSwappedInRightBeforeAnOpenIsRefusedInTime` (AC-02)
- [x] T038 A3: the temporary file's mode is set again bounded; `PlainFilesTest#aTemporaryFileSwappedForAFifoBeforeItsModeIsSetIsRefusedInTime` (AC-02)
- [x] T039 A4: `/undo` restores a file with a second name under this name only and says so; each file not restored is named with its reason; the user guide's Undo section says how a file comes back; `CheckpointsTest#undoRestoresAFileWithASecondNameWithoutWritingTheOther` (AC-04)
- [x] T040 A5: `CheckpointsTest#undoOfACreatedFileSwappedForALinkLeavesTheTarget` asserts the link is left and named (AC-04)
- [x] T041 A6: a swap after the rename says whether the old text was put back; `PlainFilesTest#aSwapAfterTheRenameSaysWhetherTheOldTextWasPutBack` (AC-02)
- [x] T042 Module tests on Linux and macOS, CI green

## Group 11 — Deep re-review at 876a3b8e
- [x] T043 B1: at most 16 bounded opens in flight, past that refused at once with no thread or folder copy; a failed start closes the copy; one `/undo`, `/diff` or edit plan waits 5 s once, then 1 s; tech-stack row; `BoundedOpenTest#stuckOpensAreCappedAndTheRestRefusedAtOnce`, `BoundedOpenTest#aPassWaitsTheFullTimeOnlyOnce` (AC-02, AC-04)
- [x] T044 Module tests on Linux and macOS, CI green

## Group 12 — Deep re-review at 6eea8b1e
- [x] T045 C1: a folder's type checked before it is opened; within a pass, every open after a stuck one refused at once; a timed-out open woken through the caller's folder; cap 32; `CheckpointsTest#aFifoAtAFolderNameCostsNothingAndOtherFilesStillWork`, `BoundedOpenTest#aFifoAtAFolderNameIsRefusedWithoutAnOpen`, `#aPassRefusesEveryOpenAfterOneGotStuck`, `#stuckOpensAreCappedRefusedAtOnceWhenFullAndWokenAfterTheWait` (AC-02, AC-04)
- [x] T046 C2: tech-stack.md and D-229 name everything bounded opens gate
- [x] T047 C3: `CheckpointsTest#diffAndUndoRunAsOnePass`, `WorkspaceEditsTest#planningRunsAsOnePass`, `BoundedOpenTest#aCallThatCantStartGivesItsSlotBack` (AC-02, AC-04)
- [x] T048 Module tests on Linux and macOS, CI green

## Group 13 — Deep re-review at 7f37037b
- [x] T049 D1: `/undo` keeps the turn when an open didn't finish or wasn't tried, recording the files it dealt with as they are now, and says to run `/undo` again; a refusal under a folder names the file, not "not a plain folder"; user guide; `CheckpointsTest#aStuckOpenInUndoKeepsTheTurnForAnotherUndo` (AC-04)
- [x] T050 D2 docs: a stuck open holds its slot until woken, or until exit if its FIFO is gone (tech-stack.md, D-229)
- [x] T051 Module tests on Linux and macOS, CI green

## Group 14 — Deep re-review at 9c64bcde
- [x] T052 E1: a partial undo or rewind keeps its target; the next `/undo` or `/rewind` finishes it (cut back to that target); a new agent write, `/clear` or compaction drops it; `CheckpointsTest#aPartialRewindIsFinishedByTheNextUndo`, `UndoTest#aPartialRewindTellsTheModelAndTheNextUndoFinishesIt` (AC-04)
- [x] T053 E2: a file left as it is keeps its entries; `CheckpointsTest#aFileLeftAsItIsKeepsItsEntryForTheNextUndo` (AC-04)
- [x] T054 E3: after a partial undo the model's next prompt says which files went back and which didn't; `UndoTest#aPartialRewindTellsTheModelAndTheNextUndoFinishesIt` (AC-04)
- [x] T055 Module tests on Linux and macOS, CI green

## Group 15 — Deep re-review at a1fa7d04
- [x] T056 F1: an undo names the turns it undid and says when it finished an unfinished undo first; a new prompt drops the unfinished undo; `CheckpointsTest#aPartialRewindIsFinishedByTheNextUndo`, `UndoTest#theNextUndoFinishesAPartialRewindAndSaysSo`, `UndoTest#aNewPromptAfterAPartialRewindTellsTheModelAndMovesOn` (AC-04)
- [x] T057 F2: compaction drops the note about a partial undo; `UndoTest#compactionDropsTheNoteAboutAPartialUndo` (AC-04)
- [x] T058 F3: file names in that note are JSON-quoted; `UndoTest#aNewPromptAfterAPartialRewindTellsTheModelAndMovesOn` (AC-04)
- [x] T059 F4: files a forced partial undo left as they are don't block the plain `/undo` that finishes it; `CheckpointsTest#aForcedPartialUndoIsFinishedByAPlainUndo` (AC-04)
- [x] T060 Module tests on Linux and macOS, CI green

## Group 16 — Re-review at e14dc6dc: the simple undo rule
- [x] T061 Undo checks every file before writing; a write that can't go through keeps the turns as they were and says to finish with `--force`; the pending target, skip set and rewritten hashes are removed; restores open no old text and set the mode only when the umask narrowed it; `CheckpointsTest#aStuckOpenInUndoKeepsTheTurnAsItWas`, `#aPartialRewindIsKeptAsItWasAndNeverPutsBackWrongText`, `#aFileLeftAsItIsKeepsItsEntry` (AC-04)
- [x] T062 G1: a file left alone that the user then edits is reported, never overwritten; `CheckpointsTest#aFileLeftAloneThatTheUserThenEditsIsNeverOverwritten` (AC-04)
- [x] T063 G2: a partial rewind, a prompt, then repeated `/undo` never puts back wrong text; `UndoTest#aPartialRewindThenAPromptNeverPutsBackWrongText` (AC-04)
- [x] T064 G3: names in the model note escape non-ASCII and DEL; `UndoTest#namesInTheUndoNoteAreEscaped` (AC-04)
- [x] T065 User guide Undo section and D-229 for the simple rule
- [x] T066 Module tests on Linux and macOS, CI green

## Group 17 — D2 accepted as a known risk
- [x] T067 Threat-model row T-69, D-229 known-risk line, user guide note and roadmap row for non-blocking FFM opens
- [x] T068 CI green

## Group 18 — Deep re-review at 7c4ba769: H1–H5
- [x] T069 H1: undo is idempotent: a file holding the target text counts as restored, one holding what the agent left is restored, anything else is a conflict; the same command again finishes a partial undo; `--force` names what it overwrote; `CheckpointsTest#userEditsAfterAPartialUndoAreConflictsAndForceNamesThem`, `#aStuckOpenInUndoKeepsTheTurnAsItWas`, `#aPartialRewindIsKeptAsItWasAndNeverPutsBackWrongText` (AC-04)
- [x] T070 H2: any file not restored keeps the turns; `CheckpointsTest#aFileSwappedBetweenCheckAndWriteKeepsTheTurn`, `#aFileLeftAsItIsKeepsItsEntry` (AC-04)
- [x] T071 H3: an entry with no "after" is undone only while the file is as it was before; `CheckpointsTest#anEntryWithoutAnAfterIsAConflictOnceTheFileChanged` (AC-04)
- [x] T072 H4, H5: the user guide says the rest of a stuck undo isn't tried, running it again finishes, and `--force` is terminal-only while the browser's undo can finish a partial one; D-229 and tech-stack.md match (AC-09)
- [x] T073 Module tests on Linux and macOS, CI green

## Group 19 — Follow-up of #312's review: undo messages
- [x] T074 I1: a file only the user can unblock (setuid or setgid bit, a folder, link or other non-file at its name or on its way) is named with what to do first; "run the same command again" alone only when a rerun can finish; the model's note says the same; `CheckpointsTest#aFileOnlyTheUserCanUnblockSaysWhatToDoFirst`, `#aLinkAtAFolderOnTheWayIsNamedAsWhatToMove`, `UndoTest#anUndoOnlyTheUserCanUnblockSaysWhatToDoAndTellsTheModel` (AC-04)
- [x] T075 I2: `--force` names as the user's change only text JHarness never saved or wrote for that file; `CheckpointsTest#forceNeverBlamesTheUserForTextAnEarlierUndoPutBack` (AC-04)
- [x] T076 I3: the browser's undo and rewind over changed files say to resolve them or use `--force` in the terminal; `CheckpointsTest#theBrowsersConflictMessageSendsForceToTheTerminal`, `TuiBrowserControlTest#theBrowsersUndoOverAChangedFileSendsForceToTheTerminal` (AC-04)
- [x] T077 User guide Undo section for the new wording (AC-09)
- [x] T078 Module tests and SpotBugs on Linux, CI green
- [x] T079 Review R1, R2: `--force` names every file it overwrote that matched neither the agent's text nor the target, worded without saying who changed it; only the undone turns' saved copies are read; `CheckpointsTest#forceNeverBlamesTheUserForTextAnEarlierUndoPutBack`, `#forceNamesTheUsersTextThoughATurnSavedIt`, `#forceNamesADeletionThoughAKeptTurnCreatedTheFile`, `#aKeptTurnsMissingCopyNeverBreaksAnUndo` (AC-04)
- [x] T080 Review R3: T072–T079 in the traceability table; user guide `--force` wording; CI green (AC-09)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T003, T005, T006, T008, T009 |
| AC-02 | T004, T006, T007, T008 |
| AC-03 | T003, T004, T005, T006 |
| AC-04 | T007, T008, T073, T074, T075, T076, T078, T079 |
| AC-05 | T002, T003, T006, T007, T008 |
| AC-06 | T005, T006 |
| AC-07 | T001 |
| AC-08 | T010 |
| AC-09 | T011–T013, T015, T072, T077, T080 |
