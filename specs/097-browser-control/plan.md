# Plan 097 — Control the session from the browser

Spec: `spec.md`

## Approach

- **Web (AC-01, AC-02).** `jharness-web` gains a `Control` interface. `SessionViewer.start(feed, port, control)` makes a second token when it has one. `refused` checks control requests: header token, `Origin` for `POST`, JSON, the four actions and state. The page gets `data-control="1"` only with the control token.
- **Questions (AC-04).** `TerminalPrompter` numbers every question and lists the waiting ones. `answer(id, a)` hands a held question the answer directly, or ends the terminal's read of the question asked now (a JLine widget interrupts that thread) so it returns the browser's answer.
- **TUI (AC-03, AC-05, AC-06).** `Tui.BrowserControl` implements `Control` with the TUI's own queue, worker, Esc path and `session.mode`, notes each action above the prompt, and publishes `web.control`.
- **Page.** A sticky footer: waiting questions with their diff and buttons, a message box (Ctrl+Enter), Stop and a mode list. It polls `/control/state` every 2 s and after each event. Text is set with `textContent` only.
- **Docs (AC-06).** D-130, Q141, notes on D-053 and D-083, mission, roadmap, user guide, `/help`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Same binary; embedded files | Yes |
| II Host owns side effects | The browser only asks the TUI, which uses its own paths; every approval still goes through the gate | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process starts; no browser launch | Yes |
| V Proxy | The viewer's loopback listener only (D-083); no outbound connection | Yes |
| VI Strings | JSON only | Yes |
| VII Safe by default | The control link is separate and never in a shared link; header token, `Origin`, JSON; loopback only; no auto mode or commands | Yes |
| VIII Events | `web.control` for each action | Yes |
| IX Native first | JDK `HttpServer`, as before | Yes |
| X Tested | `SessionViewerTest` (every refusal), `TerminalPrompterWebTest`, `TuiBrowserControlTest` (live TUI), browser check | Yes |
| XI Spec first | This spec | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [x] Control page in real browsers: Chromium, Firefox and WebKit on Linux; Chromium and WebKit on macOS (watch link read-only, message, answer with the diff, mode)
- [ ] CI on all targets
