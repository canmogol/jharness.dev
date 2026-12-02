# Plan 078 — TUI output fixes

Spec: `spec.md`

## Approach

- **The cut reply (AC-01).** `Tui.backgroundEvent` called `flushPending()`, which printed the main reply's partial line on the subagent's thread. `AboveWriter` keeps a partial line per thread, so the text waited in the subagent thread's buffer, and was written straight to the terminal (onto the input line) once no turn ran. The call goes: the background line is printed above the prompt or on its own line, and the reply's partial stays in `pending` until its newline.
- **Partial lines at a turn's end (AC-02).** `AboveWriter.endLines()` ends every thread's partial line (dead threads' buffers are dropped); `finishWork` calls it instead of `endLine()`. A new `lines()` is true during a main turn or whenever the reader reads, so text from other threads goes through `printAbove` whenever the prompt is on the screen.
- **Waiting and working (AC-03).** `StatusState` keeps `busySince` (set at `turn.started`) and `waitingSince` (set at the main agent's `model.request` during a turn; cleared at its first `model.delta` or `model.thinking_delta`, at `model.completed` and at `turn.completed`). Only the first chunk of a request refreshes the line. The turn item renders `waiting for the model Ns` or `working Ns` with `elapsed()`. A clock field lets tests set the time. `StatusLine` schedules a once-a-second tick that requests a refresh while `busy()`, and `paint()` renders and paints under one `paintLock`. Before, a refresh on the prompt thread could render before `turn.started` and paint after the timer's newer line, which is how `turn 17` showed without `working`.
- **A cleared start (AC-04).** `Tui.clearScreen()` runs before the banner on live terminals: `terminal.puts(Capability.clear_screen)`, so terminals without it are left alone. `startAtBottom` (D-091) then line-feeds to the row above the status line, as before. The tmux check found that JLine's first status draw reserves the last row with a line feed there, which scrolled the banner's top line away; so the status line starts before the clear and draws once right after it, on the empty screen. A status script's load error is kept and printed with the other start-up lines.
- **Checks.** `scripts/tui-tmux-check.py` checks that row 1 starts with `JHarness in ` and that `Session log: ` follows within three rows.
- **Docs.** User guide (layout and status line), extensions (snapshot fields), D-111, Q120, a note on D-091, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | Terminal output only | Yes |
| III Untrusted | Isolates unchanged; the status script gets two more values | Yes |
| IV No shell | No new process | Yes |
| V Proxy | No network | Yes |
| VI Strings | Nothing new crosses the isolate boundary but two JSON values in the snapshot | Yes |
| VII Safe by default | No permission changes; questions still hold other output (spec 067) | Yes |
| VIII Events | No new action; existing events drive the line | Yes |
| IX Native first | No dependency; JLine's capability table | Yes |
| X Tested | Each AC has a test that failed before the change (AC-01) or checks the new output | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [x] `scripts/tui-tmux-check.py` on Linux and macOS
- [ ] CI on all targets

## Risks

| Risk | Response |
| --- | --- |
| `printAbove` while reading, from threads that wrote straight before | Those writes landed on the input line; above the prompt is where JLine expects them |
| A status script runs once a second during a turn | It already runs on each event, throttled; a slow script is turned off (spec 042) |
| Clearing loses what the terminal showed | Only the visible screen; most terminals keep it in their scrollback; the user asked for it |
