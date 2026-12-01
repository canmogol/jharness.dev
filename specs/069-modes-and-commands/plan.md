# Plan 069 — Modes and commands

Spec: `spec.md` · Status: In progress · Created: 2026-12-01

## Approach

- **`auto`.** `PermissionMode.AUTO` replaces `BYPASS` in the enum, settings, `--mode`, docs and tests. `wire()`, `looseness()` and `stricter()` order the modes.
- **Switching.**
  - `PlanState.mode(m, by)` switches and publishes `permission.mode`, plus `plan.mode` when plan mode turns on or off.
  - `Session.mode(name, by)` exposes it.
  - The TUI's `/mode` (with a `[y/n]` for `auto`) and a `jharness-mode` widget bound to `ESC [ Z` call it.
  - The widget redraws the prompt and refreshes the status line.
- **Note and `api.mode`.**
  - `PlanState.note()` returns the plan note while plan mode is on, else a change note once.
  - `Planning.mode(agent)` → `PermissionEngine.mode(agent)`.
- **Subagent modes.**
  - `PermissionEngine.limit(agent, m)` keeps a per-agent mode; `decide` uses the stricter of it and the session's mode for `Caller.current()`.
  - `SubagentRunner` takes `mode` from the request or the custom agent's `mode`, keeps the plan gate for `plan`, and sets the limit.
  - `subagent.started`, `api.agents()` and `/agents` show the mode.
  - `AgentDefinition` gets `mode`; `plan()` is derived from it.
- **Commands.**
  - `CommandStore` checks a request (name, kind, scope, text, a JS load), then writes atomically or deletes, refusing links. It reloads the session's `CommandRunner` and publishes `command.changed`.
  - `HostApi.saveCommand` and `deleteCommand` check first, outside the run clock, then go through the gate as `Operation.Kind.CONFIG`.
  - `PermissionEngine` always asks for `CONFIG`; "always" saves no rule.
  - `TerminalPrompter` shows the file and offers only yes or no.
- **`/c-NAME` and `/extensions`.**
  - The `BUILT_IN` clash rule goes.
  - The TUI, Tab completion and `-p` take `/c-NAME`.
  - `/extensions [KIND]` prints the four lists.
- **Tests.**
  - `PermissionEngineTest`: limits and `CONFIG`.
  - `ModesAndCommandsTest`: switching, note, lock, subagent modes, saving, listing and deleting commands, refusals.
  - `CommandTest`, `TuiTest` (`/mode`, Shift+Tab, the `CONFIG` question, `/c-`, `/extensions`) and `MainTest` (`bypass`, `-p /c-`).
  - The tmux check (Shift+Tab) on Linux and macOS.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency; four host methods added to the reachability metadata | Yes |
| II Host owns side effects | Command files are written by the host after the user's yes; the agent still can't write `.jharness/` | Yes |
| III Untrusted | Saving is always asked with the whole file shown; no mode, rule or "always" skips it; plan mode and `-p` refuse it; untrusted projects refuse project commands | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | `api.mode`, `commands`, `saveCommand` and `deleteCommand` take and return JSON strings | Yes |
| VII Safe by default | Subagent modes only tighten; `auto` stays out of Shift+Tab and is confirmed | Yes |
| VIII Events | `permission.mode` and `command.changed` are new host events; `subagent.started` gains `mode` | Yes |
| IX Native first | Native build and tmux check on Linux and macOS | Yes |
| X Tested | Engine, session, TUI, headless | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [ ] `mvn install` on Linux
- [ ] `mvn install` on macOS
- [ ] `scripts/tui-tmux-check.py` with the native binary on Linux and macOS
- [ ] CI on all targets

## Risks

| Risk | Response |
| --- | --- |
| A model-written JS command does something the user didn't expect | The whole file is shown before saving; it runs in the sandbox with the same gate as agent code |
| A command file is swapped between the question and the write | The request is checked again before the write; links are refused; the write is atomic |
| Shift+Tab changes the mode by accident | `auto` isn't in the cycle; the status line shows the mode at once |
