# Plan 154 — No keys lost when a question appears

Spec: `spec.md` · Status: Done · Created: 2026-12-12

## Approach

- `EscWatcher(reader, onEsc, typed)`: keeps the keys it reads but Esc (`keep(c)`: text, Enter, Tab, Backspace), skips the rest of an `ESC [` or `ESC O` sequence, and hands what it kept to `typed` once, as its thread ends. `pause()` takes the keys already typed (reads with a 10 ms timeout, 200 ms at most) before it goes idle; `resume()` clears `idle`, so a quick second pause waits again.
- `Tui.typedAhead(keys)` collects them; `readPrompt` turns them into text (`typedAheadText`: Enter joins with a space, a last Enter adds nothing, Backspace edits, Tab is a space), appends it to the restored text (`restoreBuffer`) and prints `Typed while it ran; Enter sends it.` dimmed above the prompt. Nothing is replayed as keys, so nothing typed ahead acts.
- The watcher takes the keys still waiting when it stops (bounded like a pause), so none reaches the prompt as a key.
- `Talking`: the four watchers (`/answer`, `/follow`, `talkTurn`, `watch`) pass `tui::typedAhead`; `switchTo` calls `attend()` inside `watch()` once its watcher is set.
- `TerminalPrompter.beforeAsk`: a test hook run as a question starts asking, before the watcher's pause.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | TUI input only | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Control keys that would act in a later prompt (Ctrl-D) are dropped; at most 64 KiB kept; every wait bounded | Yes |
| VIII Events | No new action | Yes |
| IX Native first | JLine API only (`runMacro`, `NonBlockingReader.peek`), no reflection | Yes |
| X Tested | Regression tests first, failing on the old code; a unit test for the watcher | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Keeping keys | `jharness-cli/src/main/java/dev/jharness/cli/EscWatcher.java` |
| The next prompt | `Tui.java` (`typedAhead`, `readPrompt`) |
| Watchers, `/switch` order | `Talking.java` |
| Test hook | `TerminalPrompter.java` (`beforeAsk`) |
| Tests | `TuiLiveTest` (five tests), `EscWatcherTest` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -q -pl jharness-cli -am test`
- [x] The old test 200 times, also under CPU load
- [x] `tui-tmux-check.py` on the native binary on Linux
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A user expects a typed-ahead Enter to send, as in a shell | The dim line says Enter sends it; sending something unseen would be worse (the user chose this) |
| A pause waits for keys on their way and holds the question back | 10 ms per read, 200 ms in all |
| Kept keys land in a later read than meant when the watcher's close times out | The close waits 500 ms; the watcher hands them over as its thread ends |
| A new lock deadlocks with the rows' lock (spec 147) | The kept keys use their own monitor only; `runMacro` runs on the prompt's thread before it reads |
