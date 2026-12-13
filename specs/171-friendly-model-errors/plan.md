# Plan 171 — Friendly model errors, retries and stops

Spec: `spec.md` · Status: Draft · Created: 2026-12-13

## Approach

- `jharness-llm`, kept small (spec 163 works there): `server` on `model.retry` and `model.error`, `profile`, `reason` and `attempts` on `model.error`, `fromServer` on `model.retry` when `retry-after` set the wait; `ModelProvider.retrying()` and `abandonRetry()` (defaults false), which end only the wait between attempts.
- `jharness-agent`: `ModelTrouble` words a cause (one place for the terminal, the browser and `-p`); `TurnStop` follows the main agent's events and words where a stopped turn stood; `AgentLoop` takes an unanswered message back, keeps a partial reply, continues with a switched provider, and puts the notice on `turn.completed` and `TurnResult`; `Session.switchModelNow` switches and abandons the retry wait.
- `jharness-cli`: `WaitingLine` shows the retry in place; `EventPrinter` prints a retry line only without it; `Tui` prints the notice, puts a taken-back message in the history, queues `/model` and applies it when the turn ends; `BrowserControl` uses the same; `Main` prints retries and the notice to stderr in `-p`.
- `jharness-web`: the timeline shows `notice`.
- Tests: wording per cause, the waiting line's retry render, the loop's take-back, partial reply and switch, the TUI against a real HTTP server returning 502s; `scripts/tui-tmux-check.py --only model-errors`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new module or dependency | Yes |
| II Host owns side effects | The host switches the provider; the agent's code isn't involved | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process change | Yes |
| V Proxy | Requests go through the same client and proxy | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No limit changed; the retry policy is untouched | Yes |
| VIII Events | Fields on `model.retry`, `model.error` and `turn.completed`; a switch publishes `session.model_changed` with `during: "retry"` | Yes |
| IX Native first | Plain Java; no reflection | Yes |
| X Tested | Unit and terminal tests per state; the tmux check | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Event fields, abandon | `jharness-llm/.../HttpProvider.java`, `ModelProvider.java` |
| Wording | `jharness-agent/.../ModelTrouble.java`, `TurnStop.java` |
| Loop | `AgentLoop.java`, `TurnResult.java`, `Session.java` |
| Terminal | `WaitingLine.java`, `EventPrinter.java`, `Tui.java`, `CommandRouter.java`, `BrowserControl.java`, `Main.java` |
| Browser | `jharness-web/.../app.js` |
| Check | `scripts/tui-tmux-check.py`, `jharness-cli/src/test/resources/failing_model_server.py` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [ ] `mvn -B -ntp -pl jharness-llm,jharness-agent,jharness-cli,jharness-web -am test`
- [x] `ruff check scripts`
- [x] `scripts/tui-tmux-check.py jharness-cli/target/jharness --only model-errors` at 80x24, 120x40, 50x16
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A switch lands as the wait ends and the attempt is in flight | `abandonRetry` checks the wait under its lock; then the switch applies from the next request and says so |
| Taking a message back loses notes sent during the turn | Only when the turn had no notes, no step and no reply text |
| Spec 163 changes `HttpProvider` | Small, separate hunks; `origin/master` merged often |
