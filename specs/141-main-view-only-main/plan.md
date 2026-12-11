# Plan 141 — The main view shows only the main agent

Spec: `spec.md` · Status: Draft · Created: 2026-12-11

## Approach

- `EventPrinter.onEvent`: every event of a subagent that isn't `tui.following` goes to `subagentOnMain` (was: only background ones, to `backgroundEvent`). It prints the start or follow-up line with `(/follow sub-N to watch)`, the end and reply of an `/a-NAME` subagent, `waitingLine`, and the git token notice; it clears `TerminalPrompter.shownPath` for a hidden `file.changed`; at `/events all` it prints the event line. Lines go above the prompt while the user types (spec 078), as background lines did.
- `Talking.follow`: running subagents come from `session.subagents()` (status `running` or `waiting`, foreground included); the watch loop also ends when `Tui.questionWaiting()`.
- `CommandRouter.command`: `/follow` of a running foreground subagent skips `waitsForTurn`.
- `/help`: the `/follow` line says it watches steps and diffs and that the main view shows only main's.
- `app.js`: `onMain(node)` marks a line to show on **main** too; `filterOne` honours it. `subagent.started`, `subagent.continued` (new), `subagent.waiting` (new), a `subagent.wait_ended` timeout (new) and `permission.asked` use it.
- Docs: the user guide (main view, `/follow`, commands that wait, the browser's filter), manual checks, D-176 (amends D-065, D-069), Q187, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | Display only; no new action | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | Nothing new crosses the isolate boundary | Yes |
| VII Safe by default | Nothing the user must act on is hidden: questions, timeouts and the git token notice stay on main; text still escaped (`TerminalSafe`, `textContent`) | Yes |
| VIII Events | No new event; every event still in the log, `/agents` and `/events all` | Yes |
| IX Native first | No reflection or resources; the native binary runs both scripts | Yes |
| X Tested | `TuiTest`, `tui-tmux-check.py`, `viewer-check.mjs` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Terminal | `jharness-cli/.../EventPrinter.java`, `Talking.java`, `CommandRouter.java`, `Tui.java` |
| Browser | `jharness-web/.../app.js` |
| Tests | `TuiTest`; `scripts/tui-tmux-check.py`, `scripts/viewer-check.mjs` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify`
- [x] `tui-tmux-check.py` and `viewer-check.mjs` on the native binary on Linux
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| The screen is silent while main waits on a foreground subagent | Its start line names `/follow sub-N`; the waiting line still animates |
| `/follow` during a main turn holds the reader while a question waits | The watch ends when a question waits, so the prompt asks it |
| A hidden subagent diff leaves `shownPath` set and hides main's next diff of that file | The hidden `file.changed` still clears it |
