# Plan 112 — A rule under each sent message

Spec: `spec.md` · Status: Draft · Created: 2026-12-08

## Approach

- `AboveWriter` keeps one waiting rule (`ruleBeforeNext`). The next text from any thread, above the prompt or straight to the terminal, goes out after it, and the rule is spent. `dropRule` throws it away.
- `Tui`'s prompt loop sets the rule after each non-empty line on a live terminal. A command runs on the prompt thread, so its rule is dropped when it returns; a message's rule waits for the turn's first output.
- `Tui.rule()` draws the line for both the prompt and the message, so they match.
- Fix found while checking: when the status area grows or shrinks (the waiting line, spec 110), JLine's next redisplay took it for a scroll, went to the line's start and drew the whole two-line prompt from there, leaving a copy of its thin line. `Status.update` already keeps the cursor on its line, so the status widget now tells the reader the new size (`TuiReader.statusDrawn`).

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | Terminal output only | Yes |
| III Untrusted | No sandbox change; the line is fixed text | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Display only | Yes |
| VIII Events | No new action; emits none | Yes |
| IX Native first | Checked in the native binary | Yes |
| X Tested | `AboveWriterTest` (3 new); `tui-tmux-check.py` checks the line under the sent message, on the VPS and the Mac | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Waiting rule | `jharness-cli/.../AboveWriter.java` |
| Status size after a draw | `jharness-cli/.../TuiReader.java`, `TuiScreen.java` |
| Setting it after a sent line | `jharness-cli/.../Tui.java` |
| Manual check | `scripts/tui-tmux-check.py` |

## Checks

- [x] `AboveWriterTest`, `TuiTest` and the CLI tests pass
- [x] `tui-tmux-check.py` and `tui-pty-check.py` pass on the VPS
- [x] The same on the Mac
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| Unrelated text (a subagent's notice) arriving first takes the line | It still sets the message apart from what follows; the reply comes right after |
| Two lines in a row | One waiting rule at most, and commands drop theirs |
