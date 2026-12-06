# Plan 098 — Panels and commands in the browser

Spec: `spec.md`

## Approach

- **Web (AC-02, AC-03).** `Control` gains `act(action, args)`, refusing every action by default. `SessionViewer` routes `POST /control/act` through the same checks as the other control requests.
- **TUI (AC-01 to AC-04).** `Tui.BrowserControl.state()` adds the panels' data from `Session`'s existing methods: `subagents`, `customAgents`, `todos`, `backgroundProcesses`, `models`. `act` calls the same methods the commands use: `startAgent`, `stopSubagent(s)`, `changeTodos`, `stopProcess(es)`, `switchModel`, `lastTurnDiff`, `undo(false)`, `clear`, and `compact` on the worker thread, as a turn runs. It notes each change above the prompt and publishes `web.control`.
- **Page (AC-05).** Three `<details>` panels and a Model list in the control footer, plus Last diff, Undo turn, Compact and Clear. Each panel is rebuilt only when its JSON changed. Text is set with `textContent` only; a server's address opens with `noopener noreferrer`.
- **Docs (AC-06).** D-131, Q142, roadmap, user guide, `/help`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Same binary; embedded files | Yes |
| II Host owns side effects | The browser asks the TUI, which calls the same session methods as the commands; tool runs still go through the gate | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process starts from the browser; a custom agent runs as with `/a-NAME` | Yes |
| V Proxy | The viewer's loopback listener only; no outbound connection | Yes |
| VI Strings | JSON only | Yes |
| VII Safe by default | Control link only, with D-130's header token, `Origin` and JSON; undo is never forced; model, compact and clear wait for the turn; Undo, Compact and Clear ask first | Yes |
| VIII Events | `web.control` for each action | Yes |
| IX Native first | No new dependency | Yes |
| X Tested | `SessionViewerTest` (`/control/act` and its refusals), `TuiBrowserControlTest` (live TUI), browser check | Yes |
| XI Spec first | This spec | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [x] Control page in real browsers: Chromium, Firefox and WebKit on Linux; Chromium and WebKit on macOS (Last diff, a todo added and done, Compact, empty panels, plus the 097 steps)
- [ ] CI on all targets
