# Spec 078 — TUI output fixes

Status: Done · Phase: v0.1 · Created: 2026-12-02

## Summary

Three things the user saw in the terminal UI. First, part of a reply landed on the input line: "Once sub-4 reports, I can" sat after the `>` prompt. A background subagent's line, printed from the subagent's thread, flushed the main reply's unfinished line onto the terminal from that thread; the per-thread buffer under the prompt kept it there until it was written onto the input line. Second, with a model that streams no thinking, such as Sonnet, nothing showed that the message had gone and an answer was coming; the status line read `turn 17` without `working`. Third, the user asked for a clean start: the screen cleared, the banner and session log at the top, and the input and status line at the bottom.

## Roadmap items

- TUI fixes: no reply text on the input line, a waiting and working count in the status line, a cleared screen at start (D-111)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Never find the model's reply on my input line | User report, 2026-12-02 |
| — | See that my message went to the model and an answer is coming, even without thinking text | User request, 2026-12-02 |
| — | Start on a clean screen: the banner on top, the input and status at the bottom | User request, 2026-12-02 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A background subagent's line never flushes the main reply's unfinished line. The subagent's line shows above the prompt, and the reply's line ends whole when its newline comes. |
| AC-02 | When a main turn ends, every thread's unfinished line is ended above the prompt, not only the turn's own. While the prompt reads, output from other threads goes above the prompt a whole line at a time, whether or not a main turn runs, so nothing is written onto the input line. |
| AC-03 | While a main turn runs, the status line's turn item reads `turn N · waiting for the model 4s` from each of the main agent's model requests until its first streamed chunk, thinking chunk or completed reply, and `turn N · working 12s` otherwise, counting from the turn's start. The seconds are redrawn each second while the turn runs (`1m 05s`, `1h 01m` for longer). Status line refreshes paint one at a time from a value read under the same lock, so an older line never paints over a newer one. The `statusline.js` snapshot gains `waiting` and `busySeconds`. |
| AC-04 | On a terminal that isn't dumb, the TUI clears the screen before the banner, so `JHarness in …` and `Session log: …` are the top lines, the other start-up lines follow, and the line above the input, the input and the status line start at the bottom. A terminal without the clear capability, a dumb terminal and `-p` keep their screen. |
| AC-05 | Tests cover AC-01 to AC-04; `scripts/tui-tmux-check.py` checks the top lines; the full build and the tmux check pass on Linux and macOS. |
| AC-06 | Docs are updated: user guide, extensions (the snapshot), D-111, Q120, D-091's note, roadmap. |

## Out of scope

- **A separate "sent" line above the prompt.** The status line already sits under the input; a line above would scroll away with the reply.
- **A spinner.** A seconds count says the same and redraws once a second, not several times.
- **Clearing on `/clear`.** `/clear` empties the conversation; the screen keeps it.
- **A setting to keep the old screen.** No case for it was given; terminals keep what was cleared in their scrollback.

## Dependencies and assumptions

- D-080, D-088, D-091; specs 042, 055, 058, 067, 068.
- The terminal's `clear_screen` capability (`ESC [H ESC [2J` on xterm) clears the visible screen only; most terminals keep the scrollback.

## Open questions

None. The user reported the two issues and asked for the cleared start on 2026-12-02, and accepted the recommended options while away.
