# Spec 069 — Modes and commands: /mode, Shift+Tab, auto, subagent modes, commands the model can write, /extensions

Status: In progress · Phase: P4 · Created: 2026-12-01

## Summary

From the user's requests (2026-12-01):

- **Switching modes.** `/mode NAME` switches to any permission mode, and Shift+Tab cycles `ask` → `accept-edits` → `plan`.
- **`bypass` is now `auto`.**
- **The model knows the mode.** A note on the next message after a change, and `api.mode()`.
- **A subagent's mode.** `api.spawnAgent({mode})` and a custom agent's `mode` make a subagent stricter than the session, never looser.
- **Commands the model can write.** `api.commands()` lists the slash commands; `api.saveCommand` and `api.deleteCommand` change them, always after the user's yes.
- **The `c-` prefix.** Custom commands are `/c-NAME`, so they never mix with the built-in commands.
- **`/extensions`.** It replaces `/agent`, `/commands`, `/hooks` and `/mcp`.

Decision D-102; it changes D-041 (the mode's name) and D-074 (command names).

## Roadmap items

- Modes and commands (user request, 2026-12-01)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Switch the permission mode without restarting | User request, 2026-12-01 |
| — | Send read-only subagents out while the main agent edits | User request, 2026-12-01 |
| — | Have the model write my slash commands | User request, 2026-12-01 |
| — | Keep the `/` menu short | User request, 2026-12-01 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The modes are `ask`, `accept-edits`, `plan` and `auto` (was `bypass`) in settings, `--mode`, events, the status line and the docs. `bypass` is an unknown mode. |
| AC-02 | `/mode` shows the mode; `/mode NAME` switches to it at once, also during a turn, and Tab completes the names. `/mode auto` asks `[y/n]` first. A custom agent with `plan: true` or `"mode"` can't leave it. `/plan` works as before. Each change publishes `permission.mode` (`mode`, `before`, `by`). |
| AC-03 | Shift+Tab on the prompt cycles `ask` → `accept-edits` → `plan` → `ask`; from `auto` it goes to `ask`. What is typed stays, and the status line shows the new mode at once. |
| AC-04 | After a change, the next message to the main agent starts with one note naming the mode and what runs without asking. The plan-mode note stays on every message while plan mode is on. `api.mode()` returns `{"mode": M}`, the calling agent's mode. |
| AC-05 | `api.spawnAgent({mode})` and a custom agent's `"mode"` give a subagent a mode. It runs in the stricter of its mode and the session's (`plan` → `ask` → `accept-edits` → `auto`) at each decision, so a stricter session mode reins it in. A looser mode is no error. `subagent.started` records `mode`. `api.agents()` and `/agents` show each subagent's mode. `plan: true` means `"mode": "plan"`. |
| AC-06 | `api.commands()` lists the commands: `name`, `kind`, `source`, `description`. `api.saveCommand({name, text, kind?, scope?})` writes `NAME.md` (default) or `NAME.js` to the project's `.jharness/commands/` (default, only in a trusted project) or `~/.jharness/commands/` (`scope: "user"`). `api.deleteCommand({name, scope?})` removes one. Each always asks, showing the path and the whole text. No mode or saved rule allows it, the question has no "always", plan mode refuses it, and `-p` denies it. Names follow the command name rule; texts are at most 64 KB; a JS command that doesn't load isn't saved. The list reloads at once. |
| AC-07 | A command file `NAME.md` or `NAME.js` is `/c-NAME` in the TUI, Tab completion and `-p`. A name may match a built-in command. |
| AC-08 | `/extensions` lists custom agents, commands, hooks and MCP servers; `/extensions agents|commands|hooks|mcp` lists one kind, and Tab completes them. `/agent`, `/commands`, `/hooks` and `/mcp` are gone. |
| AC-09 | User guide, extension guide, api reference, capabilities guide, D-102, notes on D-041 and D-074, Q111, roadmap. |

## Out of scope

- A subagent looser than the session (`/mode sub-2 auto`).
- `auto` in the Shift+Tab cycle.
- Model-written hooks, tool definitions, custom agents or settings: they stay out of the model's reach.
- Undo for saved commands: the question shows the whole text first.

## Dependencies and assumptions

- Specs 025 (custom agents), 026 (subagents), 035 (slash commands), 036 (plan mode), 041 (aliases), 068.

## Open questions

None. The user chose on 2026-12-01: `/mode` and Shift+Tab, `auto` as the name with no alias, stricter-only subagent modes, the project as the default scope, the `c-` prefix, and `/extensions` with the old commands removed.
