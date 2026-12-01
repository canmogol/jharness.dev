# Plan 071 — No /plan, no [plan] in the prompt

Spec: `spec.md` · Status: In progress · Created: 2026-12-01

## Approach

- **`/plan`.** Out of `HELP`, the command switch and the commands that wait; out of `guide.md` and the README.
- **Prompt.** `Tui.promptText()` drops the `[plan] ` prefix. `StatusState` shows `plan` rather than `[plan]`.
- **Tests.**
  - `TuiTest`: `/mode plan` in the plan and `/clear` tests, `/plan` unknown, no `[plan]`.
  - `StatusLineTest`.
  - The tmux check waits for `· plan ·` in the status line.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency | Yes |
| II Host owns side effects | No change | Yes |
| III Untrusted | No change | Yes |
| IV No shell | No change | Yes |
| V Proxy | No change | Yes |
| VI Strings | No change | Yes |
| VII Safe by default | Plan mode works as before; the status line shows it | Yes |
| VIII Events | No change | Yes |
| IX Native first | tmux check with the native binary on Linux and macOS | Yes |
| X Tested | `TuiTest`, `StatusLineTest` | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [ ] `mvn install` on Linux
- [ ] `mvn install` on macOS
- [ ] `scripts/tui-tmux-check.py` with the native binary on Linux and macOS
- [ ] CI on all targets

## Risks

| Risk | Response |
| --- | --- |
| With the status line off, nothing shows plan mode | Switching prints `▸ plan mode on`, and `/mode` says the mode |
