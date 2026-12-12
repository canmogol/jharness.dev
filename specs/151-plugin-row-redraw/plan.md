# Plan 151 — Plugin rows never stay blank

Spec: `spec.md` · Status: Draft · Created: 2026-12-12

## Approach

- Found by playing JLine's output onto a screen: a status area of `[alpha, status]` updated to `[alpha, bravo, status]` leaves the row above bravo's blank (in tmux by hand, and in `StatusAreaTest`); an update with the same rows after `clear_screen` draws nothing.
- `Vt` (test): a small terminal screen that plays `xterm-256color` output (text with autowrap and a pending wrap, CR, LF, cursor moves and addressing, save and restore, the scroll region, erasing, inserting and deleting lines and characters) and gives the rows' text.
- Regression test first: `TuiPluginRowsTest.aRowAddedUnderOneAlreadyDrawnLeavesNoBlankRow` runs a live TUI on an 80x24 `ExternalTerminal`; once the prompt reads it gives the screen plugin rows and alpha's line, waits until `Vt` shows alpha's row, then sends bravo's, and checks that alpha's row is right above bravo's. Before the fix the row above bravo's was empty.
- `StatusArea` (jharness-cli): wraps `Status`. `update(lines)` keeps the rows of the last update; after `cleared()` it first updates with as many blank rows (not flushed), and when `lines` has more rows than before it first updates with the old rows under as many blank rows as are added (not flushed); then the real update. `TuiScreen` sends every update that can grow the area through it (the status widget and the draw between prompts; the last, empty update at the end only shrinks it) and calls `cleared()` after its `clear_screen`.
- No change to which thread draws, or to any lock: every update already runs under the line reader's lock (the widget inside JLine, `whenNotReading`, `toTerminal`), and `StatusArea` is only touched there.
- `StatusAreaTest`: JLine alone leaves the row blank (pinned); growth under unchanged rows, the waiting line coming and going; rows drawn again after a clear; 400 seeded random updates with clears, the screen's bottom rows equal to the rows drawn after each.
- `tui-tmux-check.py`: `--only` (check names) and `--repeat N` (each run in its own folder; a summary of failed runs).
- Docs: `docs/manual-checks.md` (the options, a run-record row with the stress numbers), D-187, Q198, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | Terminal drawing only | Yes |
| III Untrusted | No isolate change; no `api` method | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change; plugin text is escaped as before | Yes |
| VII Safe by default | No limit changed; no new lock or wait, so the prompt can't be held | Yes |
| VIII Events | No new action, no event change | Yes |
| IX Native first | No library, reflection or resource; JLine's public `Status` API only | Yes |
| X Tested | A live TUI test that failed before the fix, `StatusAreaTest`, the tmux check under load | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Fix | `jharness-cli/src/main/java/dev/jharness/cli/StatusArea.java`, `TuiScreen.java` |
| Tests | `jharness-cli/src/test/java/dev/jharness/cli/Vt.java`, `StatusAreaTest.java`, `TuiPluginRowsTest.java` |
| Check | `scripts/tui-tmux-check.py` |
| Docs | `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -q -pl jharness-cli -am test`
- [x] Native build; full `tui-tmux-check.py` on Linux; `--only plugins --repeat 30` under CPU load on Linux x86-64
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A JLine upgrade fixes or changes `Status.update` | `StatusAreaTest` pins today's behaviour and says the first update may go; the random-mix test checks the screen either way |
| The first update writes more to the terminal | Only when the area grows or after a clear, not for each frame; one flush for both |
| A redraw between the two updates | Both run under the line reader's lock, which every terminal write takes |
| Merging with spec 147's `redrawRows()` change | Different methods; neither adds a lock the other takes |
