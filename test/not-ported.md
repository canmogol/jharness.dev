# Tests of the original that have no counterpart

| Test | Why |
| --- | --- |
| `AnswerSourceAndEventsTest.takeReturnsTheAnswerOnceThenNothing` | Who answered is part of the answer here, not kept beside it |
| `DenyListLineBreakTest.theGlobReadingMatchesTheJdksMatcher` | `compare/security` asks the JDK's matcher through the original's classes |
| `GlobTest.itAgreesWithTheJdksMatcher`, `GlobTest.ignoringCaseItAgreesWithTheJdksMatcherToo` | The same, which asks more and longer globs and measures the time |
| `GlobTest.ignoringCaseTakesTheSameLettersForOne` | "folds case as the patterns that ignore it do" in `test/security/denylist.test.ts` asks it of every letter |
| `AgentIsolateTest.memoryProtectionSettings` | Memory protection keys guard isolates in one process; there are none here (D-301) |
| `AgentIsolateTest.limitNames` | The host names the limits itself, so no message of an engine is read |
| `WatchdogTest.escalatesWhenClosingDoesNotStopTheRun`, `WatchdogTest.stopsEscalatingWhenEngineCloseWorks`, `WatchdogTest.finishedRunsAreNotTouched` | There is nothing to escalate to: a run is stopped by killing its process, which always works |
| `DescriptorSpawnTest.anUnsupportedPlatformIsNamed` | `Bun.spawn` hands descriptors on by itself on every system we build for; there is no table of platforms |
| `DescriptorSpawnTest.aChildThatCantBeTrackedIsKilled` | Bun starts and tracks a child in one step |
| `SessionLogTest.anInterruptedThreadDoesNotCloseTheLog` | There are no threads to interrupt; a write is one call that nothing cuts off |
| `BodyLogTest.anInterruptedCallerStillGetsItsLineWrittenAndKeepsTheInterrupt` | The same; that a cancelled response is written is in `BodyLogTest` here |
| `VersionTest.theModulesKeepTheirInternalVersion` | There are no Maven modules |
| `SessionViewerTest.everyPageFileIsInTheNativeResourceList` | The page's files are imports, so a missing one fails the build |
| `ModelHelperTest.theStartingThreadLivesAsLongAsTheHelper` | bubblewrap's `--die-with-parent` follows the thread that started it, and there is one thread, which lives as long as the program |
| `LocalReviewerTest.theScriptShortensTheSameWay` | `scripts/reviewer-cases.py` sends the stored cases as they are, and shortens none; `compare/net` compares the shortening with the original's |
| `ApiContractTest.nativeMetadataListsEveryHostMethod` | Nothing is found by reflection, so there is no list for a native build |
| `WriteHookTest.aPathWithoutAHooksFolderIsRefused` | A hook is written by its name into a home or a workspace, never by a path |
| `HomeWorkspaceTest.theHandOverToTheScreenLosesNoNotice` | Thirty rounds of a race between threads; taking the kept notices and listening is one step here, which `HomeWorkspaceTest` checks once |
| `EventStreamContractTest.theViewerReadsOnlyFieldsTheContractDefines`, `EventStreamContractTest.theViewerCheckCatchesAWrongRead` | The page is the original's own file but for the questions' ids (see `product/differences.md`), and the contract lost no field |
| `SecuritySuiteTest.idsAreUniqueAndEverySuiteHasCases` | The cases are tests, not a list that a program runs |
| `GuideTest.theReadmeHasTheSameText` | The README here is about the port and links the guides; the text itself is `assets/guide.md`, the original's |
| `BufferedTerminalTest.anUnknownKindOfTerminalFailsLoudly` | There is one kind of terminal, and all its output goes through the buffer |
| `LockedWriterTest.aFlushDuringADrawWaitsForIt`, `LockedWriterTest.theTuiWritesUnderTheReadersLock` | One thread writes, and each write is whole; there is no lock |
| `StatusAreaTest.jlineAloneLeavesTheUnchangedRowBlankWhenTheAreaGrows` | It shows a mistake of JLine's, which isn't here |
| `TuiReaderTest.whenNotReadingRefusesWhileReading` | Rows are drawn by the one thread, while the prompt reads or not |
| `TuiDictationTest.escWhileTheRowsAreBeingDrawnNeverBlocksThePrompt` | There are no locks: the rows are drawn and Esc is taken by the one thread, one after the other |
| `ExecutablesTest.theModelHelperComesOnlyFromNextToJharness`, `ReviewerSessionTest.withoutTheHelperEveryReviewAsks`, `ChildSandboxTest.semaphoresOnlyForTheModelHelper` | There is no such program any more (D-311): `theReviewersProgramIsTheRunningJharnessOnly`, `withoutAProgramForItEveryReviewAsks` and `noChildGetsSemaphores` took their places |
| `HelperTest.theCaseSetsUseRealActions`, `HelperTest.layaRanksFittingActionsAboveMisfits` | The cases are the original's, with the scores it gave them; `scripts/reviewer-cases.py` holds the built program to those scores |
| `ArchitectureTest.testsSleepOnlyWithAReason`, `ArchitectureTest.theSleepRuleCatchesASleepWithoutAReason` | A rule for Java's tests, whose sleeps held a thread; tests here wait with `until`, or for a time that they are about |
| `ModelContractTest.theChaosPassRepliesFitTheContract` | `scripts/chaos-check.py` writes its replies itself, and no test here reads them; the chaos tests in `test/` use the checked ones |
| `LspConnectionTest.theConnectionOutlivesTheThreadThatWroteLast` (0.0.6) | A fault of the fake server's Java pipe, which broke when the thread that wrote to it had ended; there are no threads |
| `AgentLoopTest.codeThatDidntRunGetsOneCorrection` | 0.0.5 replaced it with `codeThatDidntRunGetsTwoReminders`, which is ported |
| `CheckpointsTest.afterAnInterruptFilesAreReadOnlyWhenNeeded` | It interrupts a thread; that files are read late after a stopped `restore` is in `gitfiles.test.ts`, `gitstop.test.ts` and `undomodel.test.ts` |
| `LeakSuiteTest.check` | A helper of its test factory, not a test; each row is a test of its own here |
