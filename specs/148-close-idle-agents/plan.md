# Plan 148 — Closing idle subagents

Spec: `spec.md` · Status: Draft · Created: 2026-12-11

## Approach

- `SubagentRunner`: `Run.endedAt` is set when a turn ends (`finish`, `talk`); `Info` gets `idleMs`; `agents()` adds it for idle rows. `stopAgent` stops a running one as before; otherwise it refuses a user-started or attended open one and closes it through a synchronized `close(run, by, reason)` that frees the isolate, sets `open = false` and emits `subagent.closed`, or returns "already closed". `closeByUser` and `closeIdleByUser` serve `/close` and the browser. `closeExtra` closes through the same path (`by: host`). `talk` checks and sets running under the same lock, so a close can't race a turn.
- `Session`: `closeSubagent(name, reason)` and `closeIdleSubagents(reason)`.
- Events: `subagent.closed` in `EventTypes` and `LogFormat`; `EventPrinter` prints nothing for it on main; the browser log shows it under the subagent.
- TUI: `/close NAME|idle` in `CommandRouter`, `TuiCommands.close`, `/help`, `Completion` (idle names, then `idle`); `/agents` gets an OPEN column.
- Browser: `BrowserControl` action `agent.close`; `jharnessAgentCard` gives `closable` and a `closed` meta item; the card adds Close.
- Sandbox: `api.d.ts` doc and `AgentsJson`; `docs/api.md` regenerated. The system prompt's subagent line rewritten; it and two nearby lines trimmed so the prompt stays under 25,000 characters.
- Docs: user guide subagents section, manual checks, D-183, Q194, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | The host closes isolates; the agent only asks through `api.stopAgent` | Yes |
| III Untrusted | Isolates unchanged; closing frees one, never widens a limit | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | `stopAgent` still takes a string and returns JSON | Yes |
| VII Safe by default | The agent can't close the user's subagents; plugins still can't call `stopAgent`; the card's text through textContent | Yes |
| VIII Events | `subagent.closed {by, reason}` with the host's envelope; browser actions logged as `web.control` | Yes |
| IX Native first | No new reflection: `stopAgent` was already exported; the native binary runs both checks | Yes |
| X Tested | `CloseAgentsTest`, `TuiTest`, `ViewerAgentCardsTest`, `TuiBrowserControlTest`, viewer and tmux checks | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Runner | `jharness-agent/src/main/java/dev/jharness/agent/SubagentRunner.java`, `Session.java`, `system-prompt.md` |
| Sandbox | `jharness-sandbox/src/main/resources/dev/jharness/sandbox/api.d.ts`, `HostApi.java`, `Subagents.java` |
| Events | `jharness-events/.../EventTypes.java`, `jharness-cli/.../LogFormat.java`, `EventPrinter.java` |
| TUI | `CommandRouter.java`, `TuiCommands.java`, `Tui.java`, `Completion.java` |
| Browser | `BrowserControl.java`, `jharness-web/src/main/resources/dev/jharness/web/app.js` |
| Tests | `CloseAgentsTest`, `TuiTest`, `ViewerAgentCardsTest`, `TuiBrowserControlTest`; `scripts/viewer-check.mjs`, `scripts/tui-tmux-check.py` |
| Docs | `docs/user-guide.md`, `docs/api.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify -DskipNative`
- [x] `viewer-check.mjs` and `tui-tmux-check.py` on the native binary on Linux
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A close races a follow-up or the user's turn | `close`, `message` and `talk` check and change state under the runner's lock |
| The model closes an agent the user is using | Refused for the attended and user-started ones |
| The prompt grows past its cap | Shortened the line and two nearby ones; `SystemPromptTest` guards the cap |
| Several browsers in the viewer check share one session | The check accepts a card a previous browser closed |
