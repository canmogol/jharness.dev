# Plan 099 — Subagents, commands, rewind and auto mode in the browser

Spec: `spec.md`

## Approach

- **Held subagent questions (AC-01).** `SubagentRunner` keeps the held `Operation` and a browser answer per run. `answerWith(name, a)` wakes the wait, which returns that answer without asking the terminal, as held main questions do since spec 097 (`subagent.wait_ended` outcome `answered`). `Session.answerSubagent` and `heldQuestions` expose them.
- **TUI (AC-01 to AC-05).** `Tui.BrowserControl` adds the held subagent questions to `questions` with an `agent` field. It also adds `talking`, `turns` and `commands` to the state. New actions: `agent.answer`, `agent.talk` (a daemon thread per talk, tracked so it isn't started twice), `rewind`, `command` (through `CommandRunner.run`, then the worker or the queue). `auto` joins `BROWSER_MODES`.
- **No waiting on a turn (AC-06).** `AgentLoop.turnsNow()` returns a copy of the turn list updated after each change, so `state()` doesn't take the lock `turn()` holds. Last diff refuses while busy.
- **Page.** A "to" list beside Send; a Commands panel with Run and a Rewind row; subagent questions answer through `act`; auto asks with `confirm()`.
- **Docs (AC-07).** D-132, Q143, roadmap, user guide.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Same binary; embedded files | Yes |
| II Host owns side effects | Every action calls the session method its command uses; tool runs still go through the gate | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process starts from the browser; commands expand to prompts or text | Yes |
| V Proxy | The viewer's loopback listener only | Yes |
| VI Strings | JSON only | Yes |
| VII Safe by default | Control link only (D-130 checks); rewind never forced; auto and rewind ask first; the terminal says when auto is on | Yes |
| VIII Events | `web.control` for each action; `subagent.wait_ended` with `answered` | Yes |
| IX Native first | No new dependency | Yes |
| X Tested | `TuiBrowserControlTest` (live TUI: held question, talk, command, rewind, auto, and a state poll during a waiting turn), browser check | Yes |
| XI Spec first | This spec | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [x] Control page in real browsers: Chromium, Firefox and WebKit on Linux; Chromium and WebKit on macOS (a custom agent's held question answered in the page, a message to it, `/c-hello world`, a rewind, auto mode, plus the 097 and 098 steps)
- [ ] CI on all targets
