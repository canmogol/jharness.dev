# Plan 068 — TUI polish 2

Spec: `spec.md` · Status: In progress · Created: 2026-12-01

## Approach

- **Deltas.**
  - `Tui.backgroundEvent` and the main event path skip `model.delta` and `model.thinking_delta`.
  - `ModelEvents.completed` adds `thinkingChars`.
  - `Tui.eventLine` writes `· [AGENT] TYPE BODY`, leaving out `thinking` from `model.completed`.
- **The waiting row.**
  - `StatusState.waiting` keeps agent → summary from `question.waiting`, `subagent.waiting`, their `wait_ended`, and `subagent.completed`.
  - `StatusState.waitingRow(width)` writes the row, leaving out the agent the prompt talks to.
  - `paintStatus` draws the row and the status line together in JLine's status area.
  - A status line with no items still starts, so the row shows with `ui.statusLine` off.
  - The one-off notices print only when there is no status area.
- **Code blocks.**
  - `Styler` gets the width and a session-wide block counter.
  - The opening and closing fences become dim lines.
  - Each block's text is kept (the last 200, at most 1 MB in all), with or without color.
- **`/copy`.**
  - The last reply comes from `TurnResult.reply`.
  - OSC 52 (`ESC ] 52 ; c ; BASE64 BEL`) goes straight to the terminal.
  - Tab choices come from the kept blocks.
- **Tests.**
  - `StatusStateTest` for the waiting row.
  - `StylerTest` for fences, numbers and kept blocks.
  - `TuiTest` for event lines, `/copy` output and the OSC 52 bytes.
  - The tmux check on Linux and macOS.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency | Yes |
| II Host owns side effects | `/copy` writes only an escape sequence to the user's own terminal, on the user's command | Yes |
| III Untrusted | Model text in fence labels and summaries is escaped like other output (`TerminalSafe`) | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No change | Yes |
| VII Safe by default | Waiting questions are easier to see; nothing is approved without an answer | Yes |
| VIII Events | `model.completed` gains `thinkingChars`; no new event | Yes |
| IX Native first | tmux check with the native binary on Linux and macOS | Yes |
| X Tested | Event lines, waiting row, fences, copy | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [ ] `mvn install` on Linux
- [ ] `mvn install` on macOS
- [ ] `scripts/tui-tmux-check.py` with the native binary on Linux and macOS
- [ ] CI on all targets

## Risks

| Risk | Response |
| --- | --- |
| The model writes a fence label with escape sequences | The label is escaped like any reply text |
| A terminal ignores OSC 52 | The message says it was sent; the user guide lists terminals that accept it and the tmux setting |
| The row's extra line pushes output up | It shows only while questions wait |
