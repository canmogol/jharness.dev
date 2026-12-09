# Tasks 123 — TUI fixes from release test round 2

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-09

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Code (each test fails before its fix)
- [x] T001 F-01: reset the status area before a taller window's resize; `TuiLiveTest.aTallerWindowClearsNoRowAboveTheNewStatusArea` (AC-01)
- [x] T002 F-02: `onAsking` and `WaitingLine.asking`; `WaitingLineTest`, `TuiLiveTest.theWaitingLineHidesWhileAQuestionWaits` (AC-02)
- [x] T003 F-04: a closed terminal at the end isn't a crash; `TuiTest.stoppingTheStatusAfterTheTerminalWentAwayIsQuiet` (AC-03)
- [x] T004 F-05: INT ignored while reading, ` ^C` on a dropped line; `TuiTest.ctrlCOnATypedLineEndsItOnceAndMarksIt` (AC-04)
- [x] T005 F-06: a queued message leaves the screen and shows when it goes; `TuiLiveTest.aQueuedMessageShowsWhenItGoes` (AC-05)
- [x] T006 F-07: `Tui.wrapText` for the trust question, notices, step and start-up errors; `TuiTest.wrapTextKeepsWordsWhole`, `theTrustQuestionWrapsForTheWindow`, `aStartUpErrorWrapsForTheWindow` (AC-06)
- [x] T007 F-10: `1 line`, `1 step` in the TUI and the browser view; `TuiTest` (AC-07)

## Group 2 — Checks
- [x] T008 `tui-tmux-check.py`: the conversation's last lines after each resize, a taller one included (AC-08)
- [x] T009 The findings' steps in tmux with the native binary on Linux (AC-01 to AC-07)

## Group 3 — Docs
- [x] T010 User guide, roadmap, D-158, Q169 (AC-01 to AC-07)

## Group 4 — Check
- [x] T011 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T008, T009 |
| AC-02 | T002, T009 |
| AC-03 | T003, T009 |
| AC-04 | T004, T009 |
| AC-05 | T005, T009 |
| AC-06 | T006, T009 |
| AC-07 | T007, T009 |
| AC-08 | T008 |
