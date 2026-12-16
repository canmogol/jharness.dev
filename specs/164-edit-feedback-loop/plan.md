# Plan 164 — Checks after edits and before done

Spec: `spec.md` · Status: Draft · Created: 2026-12-13

## Approach

- `CheckSettings` in `jharness-config`: the `checks` section, parsed and checked per layer; `Settings` gets the field and the top-level key. `Settings.untrusted` already drops every key an untrusted project sets but `files.deny`, plan mode and `offline`, so `checks` is ignored there without new code; a test proves it.
- `Checks` in `jharness-agent`: subscribes once to the bus and keeps, per agent, the paths changed since the last step (`file.changed`, with `to` for moves, and `folder.deleted`). `afterStep` and `beforeDone` pick the checks, run each as `api.tool(NAME, REQUEST)` in the agent's isolate (the request as a JSON literal, the name a JSON string; nothing else in the code), and return the text for the model. It keeps each check's last result for `/checks`, and the on/off switch.
- `AgentLoop.useChecks`: after a step, before its result is added, runs `afterEdit` through spec 166's `AgentLoop.StepFeedback` seam (`Checks.feedback`, joined with the language servers by `StepFeedback.all`); the step result is the code result, the ignored note, folder instructions, check results, LSP diagnostics, then hook notes, each its own block; before stop hooks, runs `beforeDone` and continues at most `maxContinues` times. Session wires it for the main loop, `SubagentRunner` for subagents when `subagents` is on.
- `HookRunner.postTool` keeps a `{message}` per agent; `AgentLoop.StopHook.messages(agent)` drains it into the step's result.
- TUI: `EventPrinter` lines for `check.finished` and `checks.still_failing`; `/checks [on|off]` in `CommandRouter` and `TuiCommands`, not waiting for the turn; the help line. Browser: `app.js` step lines.
- Docs, example settings, tmux check `checks` with a recorded reply that writes a file, so the stand-in check runs.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new process kind, server or dependency | Yes |
| II Host owns side effects | A check is an `api.tool` call through the gate, in the agent's isolate | Yes |
| III Untrusted | The agent's isolate, a fresh context per run, its limits; nothing changes in the sandbox | Yes |
| IV No shell | Only tool operations through `ProcessRunner`, typed fields checked by the definition; no command strings | Yes |
| V Proxy | Tools run as before, through the proxy | Yes |
| VI Strings | The request and the result cross as JSON strings | Yes |
| VII Safe by default | Every check asks like any tool call; an untrusted project can't set checks; hook messages only add text | Yes |
| VIII Events | `check.started`, `check.finished`, `checks.still_failing`, `checks.toggled`; `hook.ran` outcome `message` | Yes |
| IX Native first | No reflection or new dependency; the tmux check runs the native binary | Yes |
| X Tested | `CheckSettingsTest`, `ChecksTest`, `HookRunnerTest`, the settings trust test | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Setting | `jharness-config/.../CheckSettings.java`, `Settings.java` |
| Runs | `jharness-agent/.../Checks.java`, `AgentLoop.java`, `Session.java`, `SubagentRunner.java`, `HookRunner.java` |
| TUI | `jharness-cli/.../EventPrinter.java`, `CommandRouter.java`, `TuiCommands.java`, `Tui.java` |
| Browser | `jharness-web/.../app.js` |
| Tests | `CheckSettingsTest`, `SettingsLayersTest`, `ChecksTest`, `HookRunnerTest`, `TuiTest`; `scripts/tui-tmux-check.py` |
| Docs | `docs/user-guide.md`, `docs/extensions.md`, `docs/manual-checks.md`, `examples/checks/`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -B -ntp -pl jharness-config,jharness-agent,jharness-cli,jharness-web -am test`
- [x] `tui-tmux-check.py --only checks` on the native binary on Linux
