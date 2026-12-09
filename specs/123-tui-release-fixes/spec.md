# Spec 123 — TUI fixes from release test round 2

Status: Draft · Phase: After v0.1 · Created: 2026-12-09

## Summary

Release test round 2 (`findings/v0.1.0-SNAPSHOT-2.md`) found seven problems in the terminal UI:

| Finding | Before | After |
| --- | --- | --- |
| F-01 | A taller window erased the last lines of the conversation from the screen and the scrollback | The conversation stays; only rows under the prompt are cleared |
| F-02 | The waiting line stayed on, counting, while a question waited for the user | It hides while the question waits and comes back, counting from the answer, while the code still runs |
| F-04 | Closing the terminal while JHarness ran wrote a crash report (JLine `IOError`, `Terminal has been closed`) | JHarness ends quietly; real failures still write a report |
| F-05 | Ctrl-C on a typed line left `> draft words` as if sent, and about one time in three also printed the quit hint | The dropped line ends with `^C`; one Ctrl-C ends one read |
| F-06 | A message queued during a turn printed `> msg` and its thin line in the middle of that turn; its reply had no thin line above it | Only `▸ queued: …` shows during the turn; `> msg` and its thin line show when it goes, before its reply |
| F-07 | The trust question, start-up errors, the dictation notice and step errors were cut mid-word by the terminal | They wrap at word boundaries, as `/help` does (spec 117); a path longer than the window stays whole |
| F-10 | `▸ step 1: running 1 lines` | `running 1 line`; also `after 1 step` and `1 step so far`, and the same in the browser view |

## Roadmap items

- TUI: a taller window keeps the conversation; the waiting line hides while a question waits; closing the terminal writes no crash report; Ctrl-C marks the line it drops; a queued message shows when it goes; long lines wrap at word boundaries; "1 line" (release test round 2 findings F-01, F-02, F-04–F-07, F-10; D-158, spec 123)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | After I make the window taller, I can still read the end of the reply | Release test round 2, F-01 |
| — | While JHarness asks me something, nothing says it is busy | Release test round 2, F-02 |
| — | Closing the window doesn't leave crash reports to send | Release test round 2, F-04 |
| — | I can tell a line I dropped from a message I sent | Release test round 2, F-05 |
| — | A message I queue shows where it is answered | Release test round 2, F-06 |
| — | Long messages read whole words at any width | Release test round 2, F-07, F-10 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | F-01: a taller window, while the prompt reads or during a turn, clears no row above the new status area by row number: the status area is reset first, so its resize clears only its new rows, and the old status rows, wherever the terminal moved them, are erased from the cursor down. The conversation's last lines stay on the screen or in the scrollback. A shorter or narrower window is handled as in spec 117. |
| AC-02 | F-02: while the terminal asks the user a question (held first or asked at once; permission, network, plan), the waiting line doesn't show. A held question let go to the terminal (`question.wait_ended` with `asked`) doesn't bring it back; the end of the question does, as `running code` from that moment, while the code still runs. |
| AC-03 | F-04: when the terminal is gone (JLine's "Terminal has been closed", or an I/O error writing to it), the prompt's read ends the session as Ctrl-D does, clearing the status area at the end is skipped, and no crash report is written; a frame of the waiting line that can't draw is skipped. Other failures, an interrupted read included, are handled as before. |
| AC-04 | F-05: while the prompt reads, the INT signal JLine 4's system terminal raises for Ctrl-C is ignored; the Ctrl-C character ends the read, once. A typed line that Ctrl-C drops ends with ` ^C`. At an empty prompt Ctrl-C says how to quit, once. |
| AC-05 | F-06: a message sent at the main prompt while a main turn runs leaves the screen when sent (commands and `/switch` chats keep their line), and `▸ queued: …` shows. When the queue goes, each typed message shows as `> text`, and the thin line (D-146) goes out before the first text that follows. Messages queued from the browser keep their browser note. |
| AC-06 | F-07: the trust question, the project tools question, start-up errors of the interactive TUI, notices above the prompt (dictation, status script) and step errors wrap at word boundaries for the window's width, one column short; a continuation keeps its line's indent. A word wider than the window stays whole. `-p`, subcommands and dumb terminals are unchanged. |
| AC-07 | F-10: counts read `1 line`, `2 lines`, `1 step`, `2 steps` in step lines, subagent ends, `/follow` and the browser view. |
| AC-08 | `tui-tmux-check.py` checks AC-01: after each resize, a taller one included, the conversation's last lines are still on the screen or in the scrollback. |

## Out of scope

- F-03, F-08, F-09 (git and diffs; other specs).
- Empty rows between the prompt and the status line after a taller window when the terminal brought back fewer lines than it added; the next output fills them (as spec 117's width-only shrink).
- The status line's `working 9s` while a question waits: the turn is still running, and the status line says so.
- Wrapping the banner's session log path: it is one word, and copying it from the terminal's own wrap gives the whole path.

## Dependencies and assumptions

- JLine 4.7.1: `Status.resize` clears from the old status row by number; `readLine` sets its INT handler before `CALLBACK_INIT`; the system terminal reads with ISIG off and raises INT in software while passing the character on.

## Open questions

None.
