# Plan 080 — Agents the model writes, and continuing subagents

Spec: `spec.md`

## Approach

- **Custom agents (AC-01 to AC-03).** `AgentStore` (`jharness-agent`):
  - `list()` reads `AgentDefinition.find` and `read`, and lists ignored or invalid folders as errors.
  - `check(json, delete, caller)` validates the fields, name, scope and trust. It writes `agent.json` (pretty JSON of the given fields), `prompt.md` and `helpers.js` into a temporary folder and reads them with `AgentDefinition.read`.
  - It checks the model with the session's profiles, and the tools against the caller's, which come from `toolsOf`: for main, the session's custom agent; for a subagent, `SubagentRunner.tools(name)`.
  - `apply` writes the files atomically, removes the ones the request left out, refuses links, deletes an empty folder on delete, and publishes `agent.changed`.
  - The `Planning` methods `customAgents`, `agentChange` and `applyAgentChange` go through `PlanState`. `HostApi.saveAgent` and `deleteAgent` send a `CONFIG` operation with the caller's name.
- **Follow-ups (AC-04, AC-05).** `SubagentRunner.message(req)` checks the fields and refuses:
  - an unknown subagent;
  - one the user started (`Run.byUser`, new);
  - the one the user is attended to;
  - a closed or running one;
  - one past the running or per-turn limits (`perTurn`, as for spawns).

  It marks the run as running under the runner's lock, which `closeExtra` also takes. It resets `done`, `t0` and `durationMs`, sets `collected` for a foreground run, and publishes `subagent.continued`. Then it runs `loop.turn(FROM_AGENT + message)`, on the caller's thread for a foreground run (with `parent.child`) or a new thread for a background one, and finishes with `finish`, adding the steps to the earlier ones.

  `Run` gains `byUser`, `tools` and `turns`. `Info` and `api.agents()` gain `open`, `idle`, `by` and `contextTokens` (from `AgentLoop.context()` for idle runs). `HostApi.messageAgent` is an `AGENT` operation like `spawnAgent`.
- **The api.** Shim, `api.d.ts` (`MessageRequest`, `AgentRequest`, `AgentRef`, `CustomAgentsJson`, `AgentResultJson`; `AgentsJson` updated), metadata, `AgentDefinition.API`, contract counts.
- **Prompt and UI (AC-06).** A rule in `system-prompt.md`. `EventTypes` and `LogFormat` register `agent.changed` and `subagent.continued`. The TUI prints `▸ [sub-N] continued: …`, or `continued in the background: …`. `StatusState` counts a continued background subagent as running.
- **Docs (AC-08).** Extensions (custom agents), user guide (follow-ups), `docs/api.md`, D-113 with notes on D-102 and D-064's rejections, Q123, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | The host writes agent files after the user's yes; follow-ups run in the subagent's own isolate | Yes |
| III Untrusted | Saved helpers run in the agent's isolate as before; the check reads files and runs no code | Yes |
| IV No shell | No new process | Yes |
| V Proxy | No network | Yes |
| VI Strings | The new methods take and return strings | Yes |
| VII Safe by default | Agent changes always ask; tools only narrow; the mode is already the stricter one; project agents only in trusted projects; follow-ups use the subagent's own gate and limits | Yes |
| VIII Events | New `agent.changed` and `subagent.continued` | Yes |
| IX Native first | No dependency; four host methods in the reachability metadata | Yes |
| X Tested | Saves, lists, spawns, replaces, deletes, refusals, narrowing, foreground and background follow-ups, refused follow-ups, TUI and status line | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets

## Risks

| Risk | Response |
| --- | --- |
| A saved agent steers later spawns | Every save asks and shows the files; project agents load only in trusted projects |
| A follow-up runs while the runner closes idle subagents | The run is marked running under the same lock `closeExtra` takes |
| The system prompt grows with each api method | The new declarations are kept short; `api.d.ts` is about 21 KB, up from 16 KB before spec 079 |
