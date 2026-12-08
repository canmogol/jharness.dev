# Plan 117 — `/help` wraps at word boundaries; a narrower window leaves no stale prompt lines

Spec: `spec.md` · Status: Draft · Created: 2026-12-08

## Approach

- `Tui.wrapHelp(text, columns)` wraps `HELP` for the window; `Tui.help()` passes the terminal's columns. `/help` and Tab on `/` print `help()`. `HELP` and `commands()` stay as they are.
- `TuiReader.handleSignal`: on a resize while the prompt reads, when the grid really changed and the status area shows, `\r` and erase-below run before JLine redraws. Everything erased is drawn again: the prompt by JLine, the status rows by the status area's resize.
- `TuiScreen.keepRoomForStatus` keeps resetting the scroll region but no longer sends a line feed: JLine 4's status area makes room for itself, and the line feed left an empty row between the prompt and the status line.
- `Tui.lineOpen`: `flushPending` prints the last partial line without ending it and marks the line open; the next streamed reply line ends it first. A step line or a new turn starts on its own line, so it clears the mark.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | Terminal output only | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Display only | Yes |
| VIII Events | No new action; emits none | Yes |
| IX Native first | Checked in the native binary on Linux and macOS | Yes |
| X Tested | `TuiTest.helpWrapsAtWordBoundaries`, `TuiTest.noBlankLineAfterAReplyWithoutANewline`, `tui-tmux-check.py` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Help wrapping | `jharness-cli/.../Tui.java`, `CommandRouter.java`, `KeyWidgets.java` |
| Resize | `jharness-cli/.../TuiReader.java`, `TuiScreen.java` |
| Open reply line | `jharness-cli/.../Tui.java`, `EventPrinter.java`, `Talking.java` |
| Checks | `scripts/tui-tmux-check.py` |

## Checks

- [x] The CLI tests pass
- [ ] `tui-tmux-check.py` with the native binary on the VPS and the Mac
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A terminal that doesn't rewrap on resize | The erase covers only rows JLine and the status area draw again, so nothing is lost |
| A resize signal with no grid change (pixel resize) | No erase: JLine doesn't redraw then either |
