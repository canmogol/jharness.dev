# Spec 151 — Plugin rows never stay blank

Status: Draft · Phase: After v0.1 · Created: 2026-12-12

## Summary

Since spec 128, under load a TUI plugin row was sometimes drawn blank and stayed blank until its text changed. `tui-tmux-check.py`'s plugins check (two plugins' rows, `alpha · alpha ready` and `bravo · bravo ready`, between the prompt and the status line) failed about 1 in 14–36 runs on Linux, and more often on a loaded macOS machine. Spec 143 made plugin lines set before the first draw show and made the check poll, and spec 147 moved the dictation key's setup before the status area started; both made it rarer, neither removed it.

The cause is in how JLine 4.7.1's `Status.update` draws, not in when the rows' text arrives. `Status` writes a row only when its text differs from what its display holds for that row, and its display holds the rows by their place in the list:

| Case | What JLine does | What was left on screen |
| --- | --- | --- |
| The area grows (alpha's row is drawn, then bravo's comes under it) | It makes room by scrolling the screen above the area up, so the rows already drawn stay where they were; then it compares new row `i`, which now goes one row higher per added row, with old row `i` | Alpha's row, unchanged at the top of the list, counts as drawn and isn't written; its new place, emptied by the scroll, stays blank. Bravo's row and the status line differ from the old ones there and are written |
| The screen is cleared after a draw (spec 078's clear before the banner, if a plugin's line was drawn first) | `clear_screen` erases the rows, but the display still holds them | The next update with the same rows writes nothing: the whole area stays blank |

Each plugin's `init` runs on its own thread, so alpha's line drawn before bravo's arrives is a matter of timing; under load the two lines land in separate draws more often. The same happens whenever the area grows under rows that don't change, such as the waiting line coming under the plugin rows as a turn starts.

The fix, in `StatusArea`, makes every status update first tell JLine's display what really is on screen, in one update that isn't flushed: when the area grows, the rows drawn before under as many blank rows as are added; after a clear, blank rows. The real update then compares with the screen as it is. Both updates run under the line reader's lock, like every write to the terminal, so nothing comes between them and no new lock or wait is added.

## Roadmap items

- TUI: plugin rows (and every status row) are drawn when the area grows under an unchanged row or after the screen was cleared (D-187, spec 151)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A plugin's row shows its text as soon as the text is known, every time | Spec 128's tmux check, failing 1 in 14–36 runs on Linux and more often on macOS |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | When a row comes under a row already drawn (alpha's plugin row drawn, then bravo's), both show, right above the status line; no row of the status area is blank or stale once its text is known. A live TUI test fixes the order (bravo's line comes only after alpha's row is on screen) and fails without the fix. |
| AC-02 | Rows drawn before the screen is cleared are drawn again by the next update, even when their text is the same. |
| AC-03 | After any mix of updates (rows coming, changing, going, clears between), the screen's bottom rows are the rows last drawn; a unit test plays JLine's own output onto a test terminal screen and checks this over 400 seeded steps. A test pins JLine's behaviour that makes this necessary, so a JLine upgrade that changes it is noticed. |
| AC-04 | The fix adds no lock and no wait: the status rows are drawn as before, under the line reader's lock, and the prompt keeps reading and takes every key while they redraw. |
| AC-05 | `tui-tmux-check.py` takes `--only NAMES` and `--repeat N`. The plugins check, run at least 30 times on Linux x86-64 under CPU load, shows no blank row; the numbers are in this spec's tasks and `docs/manual-checks.md`. |

## Results

| Run (Linux x86-64, `--only plugins`, four busy loops beside other builds, load 11–20) | Runs failed | Blank rows |
| --- | --- | --- |
| Before (spec 148's binary), 15 runs, 60 checks | 8 | 9, each alpha's row blank right above `bravo · bravo ready` (80x24, 120x40, 50x16); one more failure was tmux's server exiting |
| After, 30 runs, 120 checks | 2 | 0; one tmux server exited at start, and once the prompt wasn't on the row right above the (correct) plugin rows |
| After, again, 30 runs, 120 checks | 0 | 0 |
| After, merged with spec 147 (master), 30 runs, 120 checks | 1 | 0; once the prompt wasn't on any row of its own (`>` nowhere on screen) above the (correct) plugin rows |
| After, merged, 40 runs, 160 checks | 0 | 0 |

In all, 0 blank rows in 130 runs (520 checks) with the fix, against 9 in 15 runs (60 checks) without it. The two prompt-position failures (2 in 520 checks) aren't blank rows and weren't caught again with the whole screen printed (40 more runs). A likely cause, not confirmed, is spec 058's start: it asks the terminal where the cursor is and waits at most 200 ms, so under load a late answer leaves the prompt where it was, and its bytes may reach the prompt as typed keys. The check now says which row the prompt is on.

## Out of scope

- Changing JLine itself (a report upstream is the user's to send; D-187 says what to tell them).
- The plugins' rows' content, order and limits (spec 128).
- The start's 200 ms wait for the cursor position (spec 058, D-091), which keeps a terminal that doesn't answer from holding up the start.

## Dependencies and assumptions

- JLine 4.7.1 (`jline-terminal`'s `org.jline.utils.Status` and `Display`).
- Spec 147 (merged into this branch before the last checks) moves `redrawRows()` onto the frames thread; this spec doesn't touch it and adds no lock.

## Open questions

None.
