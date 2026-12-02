# Spec 080 — Agents the model writes, and continuing subagents

Status: Done · Phase: After v0.1 · Created: 2026-12-02

## Summary

Two kinds of reuse are missing. First, the model can't keep a role it worked out: a custom agent (a description, a prompt, helpers, a model, a narrower `api`) can only be written by the user, since D-102 rejected model-written agents. Second, when the main agent spawns subagents, it always starts fresh ones, though finished ones stay open with their conversation (D-071) and the user can `/switch` to them; the model has no call to do the same. This spec adds `api.customAgents`, `api.saveAgent` and `api.deleteAgent`, which always ask, as commands do, and can only narrow; and `api.messageAgent`, which gives an idle subagent a follow-up in its own conversation, so it keeps what it read.

## Roadmap items

- Agents the model writes, and continuing a finished subagent instead of spawning a new one (D-113)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The model creates, reads, updates and deletes the project's custom agents through an api, as for commands | User request, 2026-12-02 |
| — | When I ask for subagents, the main model reuses finished ones instead of always creating new ones | User request, 2026-12-02 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `api.customAgents()` returns `{agents, errors}`: each loaded custom agent's `name`, `scope`, `description`, `model`, `tools` (or null for all), `maxSteps`, `mode`, `path`, and whether it has a prompt and helpers; `errors` lists folders that don't load, and a project agent of an untrusted project as ignored. |
| AC-02 | `api.saveAgent({name, description, prompt?, helpers?, model?, tools?, maxSteps?, mode?, scope?})` creates or replaces `.jharness/agents/NAME/` (the default, only in a trusted project) or `~/.jharness/agents/NAME/` (`scope: "user"`): `agent.json`, and `prompt.md` and `helpers.js` when given; the request is the whole agent, so a file it leaves out is removed. It is checked as loading would (`AgentDefinition.read` on a staged copy); `model` must be a profile; `tools` can't be wider than the saving agent's own, and an agent limited to some methods can't save one with all. It always asks, as a `CONFIG` change, showing the files; no mode or saved rule allows it, there is no "always", plan mode refuses it, `-p` denies it. The saved agent works at once with `api.spawnAgent({agent})`. |
| AC-03 | `api.deleteAgent(name \| {name, scope})` removes the agent's `agent.json`, `prompt.md` and `helpers.js`, and the folder when nothing else is in it; without a scope it finds the agent in the project, then in the user's folder. It asks as `saveAgent` does. Each change publishes `agent.changed` (`name`, `scope`, `change`). |
| AC-04 | `api.messageAgent({agent, message})` gives an open, idle subagent a new turn in its own conversation, marked as a message from the agent that started it. A foreground subagent's turn runs now and returns `{agent, status, reply, stopReason, steps}`, as `spawnAgent` does; a background one returns `{agent, status: "running"}`, and its reply arrives like any background reply. It counts toward the per-turn limit and, in the background, the running limit. It refuses an unknown or closed subagent, a running one, one the user started (`/a-NAME`) and the one the user is talking to (`/switch`). It publishes `subagent.continued` (`message`, `background`), then `subagent.completed`. |
| AC-05 | `api.agents()` rows gain `open`, `idle` (open and not running), `by` (`agent` or `user`) and, for an idle one, `contextTokens`. |
| AC-06 | The system prompt says to check `api.agents()` before spawning and to continue an idle subagent that worked on related files with `api.messageAgent`, and to save a role worth reusing with `api.saveAgent`. The terminal UI prints `▸ [sub-2] continued: MESSAGE`; the status line counts a continued background subagent as running. `jharness log` shows `agent.changed` and `subagent.continued`. A file call that writes under `.jharness/agents/`, `commands/` or `functions/` is still refused, and the error names `api.saveAgent`, `saveCommand` or `saveFunction`. |
| AC-07 | Tests cover AC-01 to AC-06; the full build passes on Linux and macOS, and a native run uses the new calls. |
| AC-08 | Docs are updated: extensions (custom agents), api reference, user guide, D-113 (it reverses D-102's rejection of model-written agents), Q123, roadmap. |

## Out of scope

- **Changing a subagent's background or foreground nature on continuation.** It continues the way it started, since its questions are decided by how it started.
- **Model-written hooks, tool definitions, MCP servers and settings.** They widen what JHarness lets the agent do (D-102).
- **Reopening a closed subagent.** Its isolate and conversation are gone; the model spawns a new one.

## Dependencies and assumptions

- D-064, D-065, D-071, D-087, D-102, D-112; specs 025, 027, 032, 069, 072, 079.
- A subagent's mode is already the stricter of its own and the session's (D-102), so an agent file can't loosen the mode.

## Open questions

None. The user asked for agent CRUD and for reusing finished subagents on 2026-12-02, chose to split them from spec 079, and accepted the recommended options while away: always ask for agent changes, tools that only narrow, continuation in the way the subagent started.
