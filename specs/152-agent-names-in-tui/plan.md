# Plan 152 — Agent names in the terminal

Spec: `spec.md` · Status: Draft · Created: 2026-12-12

## Approach

- `Talking.nameOf(customAgent)`: the name or null, cleaned and cut to `NAME_CAP` (20); `nameOf(session, sub)` looks one up. `Completion.ownName` (spec 094) decides what isn't a name.
- `/switch`: `Tui.talkingName` beside `Tui.talking`; `promptText()` prints `NAME (sub-N)> `; the `Talking to …` line drops the task for a named one; `showAgent(name, label)` sets `StatusState.agentLabel`, which the `agent` item shows instead of `agent`.
- `EventPrinter.subagentOnMain`: the start line takes the name from the event's `customAgent`; the done line from the session (`Completion.current`).
- The bug: `Talking.lastReplyLine(reply, status, columns)` reads `session.subagentReply(name)` instead of printing the status.
- Docs: user guide (status line, main view, `/switch`), manual checks, D-188, Q199, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | Display only | Yes |
| III Untrusted | Isolates unchanged | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No `api` change | Yes |
| VII Safe by default | Names and reply text lose control and bidi characters before they reach the terminal | Yes |
| VIII Events | No new action, no new event | Yes |
| IX Native first | No reflection; the tmux check runs the native binary | Yes |
| X Tested | `TuiTest` (a failing regression test first for the reply line), `tui-tmux-check.py` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Names, `/switch`, the reply line | `jharness-cli/src/main/java/dev/jharness/cli/Talking.java`, `Completion.java` |
| Prompt, status line | `Tui.java`, `StatusState.java` |
| Start and done lines | `EventPrinter.java` |
| Tests | `TuiTest`; `scripts/tui-tmux-check.py` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -q -pl jharness-cli -am test`
- [x] `tui-tmux-check.py` on the native binary on Linux
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| Two subagents run as `tester` | The prompt keeps `sub-N`; the start and done lines' hints name `sub-N` |
| A long name widens the prompt | Cut to 20 characters |
| A name or reply with escape sequences | Control, format and bidi characters are dropped |
