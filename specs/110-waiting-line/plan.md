# Plan 110 — TUI waiting line

Spec: `spec.md` · Status: Draft · Created: 2026-12-08

## Approach

- `WaitingLine` follows events into a phase and its start time, and renders one frame; it holds no terminal.
- `TuiScreen` draws the status area's rows together (questions, waiting line, status line) under one lock, from the status thread and from a frame thread that ticks every 125 ms only while a phase shows (and once more to take it away). The status line's script is not rerun per frame: the last status text is kept.
- `EventPrinter` passes each event on; the frame thread draws the change within one frame, so the event thread never draws.
- `ui.waitingLine` (default true) in `UiSettings`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | Terminal output only | Yes |
| III Untrusted | No sandbox change; text is escaped (`TerminalSafe`) | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Display only; can be turned off | Yes |
| VIII Events | Reads existing events; emits none (no new action) | Yes |
| IX Native first | Checked in the native binary | Yes |
| X Tested | `WaitingLineTest` (10); `tui-tmux-check.py` waiting-line check against a slow fake server; `tui-pty-check.py`; on the VPS and the Mac | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Phases and rendering | `jharness-cli/.../WaitingLine.java` |
| Drawing and frames | `jharness-cli/.../TuiScreen.java` |
| Events in | `jharness-cli/.../EventPrinter.java` |
| Setting | `jharness-config/.../UiSettings.java` |
| Manual check | `scripts/tui-tmux-check.py`, `jharness-cli/src/test/resources/slow_model_server.py` |

## Checks

- [x] `WaitingLineTest`, CLI and config tests pass
- [x] `tui-tmux-check.py` (all sizes, waiting row, waiting line) and `tui-pty-check.py` pass on the VPS
- [ ] The same on the Mac (the first run found the waiting line taking the questions' row; fixed: it goes above that row)
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| Flicker or stale rows from 8 redraws a second | Status-area updates only, one lock for all rows; the tmux check captures it |
| JLine reports UTF-8 under `LANG=C` (Java's default charset), so the ASCII frames rarely show | The status line already uses `·`; terminals that can't show braille are rare |
