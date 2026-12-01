# Plan 072 — /a-NAME TASK: start a custom agent

Spec: `spec.md` · Status: In progress · Created: 2026-12-01

## Approach

- **Start.**
  - `SubagentRunner.startForUser` builds a background request and spawns it, skipping the per-turn count.
  - The run is marked collected, so it is never delivered.
  - `subagent.started` gains `by`.
  - `Session.startAgent`, `subagentReply` and `customAgents`.
- **Reply.**
  - `finish` sets the reply and status before `subagent.completed`, so the TUI can read them.
  - The TUI marks runs with `by: user` and prints their reply under the finish line, with a `Styler` of its own and unnumbered code blocks.
- **Names.** `Tui.subagentFor` maps a custom agent's name to its subagent for the five commands; Tab offers the names.
- **Discovery.** Completion candidates `/a-NAME` with descriptions, and a "Your agents" part in `/help`.
- **Colors.** `LogFormat.colored(true)` paints the time and turn dim and the agent cyan; `/agents NAME` prints the lines raw, each part escaped.
- **Tests.**
  - `LogFormatTest`: colored and plain lines.
  - `StartAgentTest`: reply kept, never delivered, `by: user`, unknown agent.
  - `TuiTest`: the live `/a-jack` run, usage, `/agents jack`, `/help`, name resolution.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency | Yes |
| II Host owns side effects | The subagent's calls go through the same gate as any subagent's | Yes |
| III Untrusted | Project agents start only in trusted projects, as before | Yes |
| IV No shell | No change | Yes |
| V Proxy | No change | Yes |
| VI Strings | No change | Yes |
| VII Safe by default | Its mode is only stricter; its questions wait for `/answer` | Yes |
| VIII Events | `subagent.started` gains `by` | Yes |
| IX Native first | tmux check with the native binary on Linux and macOS | Yes |
| X Tested | Session and TUI | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [ ] `mvn install` on Linux
- [ ] `mvn install` on macOS
- [ ] `scripts/tui-tmux-check.py` and `/a-` by hand with the native binary on Linux and macOS
- [ ] CI on all targets

## Risks

| Risk | Response |
| --- | --- |
| A long reply fills the screen | It is cut like any subagent reply (`timeouts.outputChars`); `/switch` reads it again |
