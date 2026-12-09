# Spec 117 — `/help` wraps at word boundaries; a narrower window leaves no stale prompt lines

Status: Draft · Phase: After v0.1 · Created: 2026-12-08

## Summary

Two release test findings in the TUI, and a regression from spec 113:

| Finding | Before | After |
| --- | --- | --- |
| F-08 | `/help` lines longer than the window were cut mid-word by the terminal (`…stay in the main cha` / `t`) | `/help` wraps at word boundaries for the window's width, continuations indented under the description |
| F-10 | Shrinking the window left the old thin line wrapped onto two rows, a second `>` row and a blank row above the input | One thin line and one `>` row; only rows the terminal already scrolled away keep their old wrapping |
| Spec 113 regression | A reply that ended without a newline was followed by a blank line before the thin line | The line ends once; the next reply still starts on a line of its own |

## Roadmap items

- TUI: `/help` wraps at word boundaries, and a narrower window redraws the lines above the input without stale copies (release test findings F-08, F-10)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I can read `/help` in a narrow window | Release test finding F-08 (spec 104) |
| — | After I shrink the window, the prompt looks as it did before | Release test finding F-10 (spec 104) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `/help` (and Tab on `/`) wraps each line at word boundaries to the window's width; a continuation is indented under its description, or, when the command column is wider than half the window, two spaces in from the line's start. The words and their order don't change. A dumb terminal (no width) gets the text as it is; Tab completion's list of commands is unchanged. |
| AC-02 | A narrower window (width, height or both) leaves one `>` row with one thin line right above it, as wide as the new window, and the status line on the last row; no copy of the old thin line or the old `>` row stays on the screen. |
| AC-03 | A wider or taller window, and a resize during a turn, still end with the prompt above the status line (spec 058). |
| AC-04 | Fix (spec 113 regression): a reply that ends without a newline ends its line once, at the end of the turn or before a step line, with no blank line after it; at `/events none` the next reply still starts on a line of its own. |
| AC-05 | `tui-tmux-check.py` checks AC-01 and AC-02; the roadmap, D-151, Q162 and the findings file say so. |

## Out of scope

- Rows already scrolled above the prompt: the terminal rewraps them, as it does for any program's output.
- Empty rows under the prompt after a width-only shrink, where the terminal's rewrapped status line was; the next output fills them.

## Dependencies and assumptions

- JLine 4.7.1's resize handling with a status area: it moves up to the prompt's start for the new width and draws the prompt again, without clearing below.

## Open questions

None.
