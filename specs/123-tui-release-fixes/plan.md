# Plan 123 — TUI fixes from release test round 2

Spec: `spec.md` · Status: Draft · Created: 2026-12-09

## Approach

- F-01: `TuiReader.forgetOldStatusRows` resets the status area (cursor saved around it) before a taller window's resize, so `Status.resize` clears only its new rows. While the prompt reads, `clearBelowPrompt` already erases from the prompt's row down; during a turn, `TuiScreen`'s resize handler erases from the cursor down.
- F-02: `TerminalPrompter.onAsking` says when the terminal starts and stops asking; `WaitingLine.asking` hides the line meanwhile and restarts `running code` after. `question.wait_ended` with `asked` no longer shows it.
- F-04: `Tui.terminalGone` tells a closed terminal from other failures; the prompt loop ends on it as on Ctrl-D, `TuiScreen.stopStatus` skips it, and `nextFrame` skips an `IOError`.
- F-05: `TuiReader` sets INT to `SIG_IGN` in `CALLBACK_INIT` (readLine puts its previous handler back at the end), and its `cleanup` prints ` ^C` after a line Ctrl-C drops.
- F-06: `TuiReader.eraseSent`, set by `readPrompt` while a main turn runs, erases a sent message's prompt rows as `ERASE_LINE_ON_FINISH` does. `Tui.send` queues it without a rule; when the queue goes, `showSent` prints `> text` and sets the rule (`ruleBeforeNext`).
- F-07: `Tui.wrapText` (word wrap, indent kept, long words whole); used by `TrustQuestions`, `TuiScreen.notice`, step errors in `EventPrinter`, and `Main`'s start-up errors with the TUI terminal's width.
- F-10: `EventPrinter.count`; `count` in the browser's `app.js`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | Terminal output only | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Display only; questions still ask, Ctrl-C at a question still denies | Yes |
| VIII Events | No new action; emits none | Yes |
| IX Native first | Checked in the native binary on Linux | Yes |
| X Tested | `TuiLiveTest.aTallerWindowClearsNoRowAboveTheNewStatusArea`, `theWaitingLineHidesWhileAQuestionWaits`, `aQueuedMessageShowsWhenItGoes`; `WaitingLineTest.aQuestionAskedInTheTerminalHidesItUntilAnswered`, `aQuestionAskedAtOnceHidesIt`; `TuiTest.stoppingTheStatusAfterTheTerminalWentAwayIsQuiet`, `ctrlCOnATypedLineEndsItOnceAndMarksIt`, `wrapTextKeepsWordsWhole`, `theTrustQuestionWrapsForTheWindow`, `aStartUpErrorWrapsForTheWindow`; `tui-tmux-check.py` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Taller window | `jharness-cli/.../TuiReader.java`, `TuiScreen.java` |
| Waiting line and questions | `WaitingLine.java`, `TerminalPrompter.java`, `Tui.java` |
| Closed terminal | `TuiScreen.java` |
| Ctrl-C | `TuiReader.java` |
| Queued messages | `TuiReader.java`, `Tui.java` |
| Word wrap | `Tui.java`, `TrustQuestions.java`, `TuiScreen.java`, `EventPrinter.java`, `Main.java` |
| Counts | `EventPrinter.java`, `Talking.java`, `jharness-web/.../app.js` |
| Checks | `scripts/tui-tmux-check.py` |

## Checks

- [x] The CLI tests pass
- [x] `tui-tmux-check.py` and the findings' steps with the native binary on Linux
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A terminal that keeps the old rows in place on a taller window (no lines brought back) | The old status row is then below the cursor and is erased from there |
| A real SIGINT sent to the process while the prompt reads is ignored | Ctrl-C still works through its character; JHarness has no other use for SIGINT while it reads |
| The turn ends between Enter and the queue check | The erased message is shown at once, then the turn starts |
