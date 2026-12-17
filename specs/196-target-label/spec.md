# Spec 196 — The message box names a custom agent as the Agent select does

Status: Done · Phase: After v0.1 · Created: 2026-12-15

## Summary

A custom agent `adversarial-reviewer` runs as `sub-1`. In the browser view's control link the View's Agent select shows `adversarial-reviewer (sub-1)` (spec 176), but the message box's To select shows only `sub-1` and its placeholder says `Message sub-1 (⌘+Enter sends)`. This spec names the subagent the same way in all three places, through one label function, and keeps each option's value the agent's name, so sending is unchanged.

## Roadmap items

- Browser view: the message box's To select and placeholder name a custom agent's subagent as the Agent select does, `adversarial-reviewer (sub-1)`; the terminal's `/switch` lines name it as its prompt does (spec 196)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When I message a subagent from the browser, the box says which custom agent it is, as the View's Agent select does | User report, 2026-12-15 |

## Design

| Part | Choice |
| --- | --- |
| Label | `jharnessAgentLabel(a)` in `app.js`: `customAgent (name)` when the agent runs a custom agent, else its name. The custom agent's name follows the terminal's rule (`Talking.nameOf`): control, format and space characters go, it is cut to 20 with `…`, and `default`, `main`, `all` or `sub-N` count as no name. The Agent select (`jharnessAgentChoices`), the Todos panel (`jharnessTodoGroups`) and the To select use it; the two copies in those functions go |
| To select | `jharnessTargetChoices(agents, talking)`: `main`, then each open subagent but the one the terminal talks to, as `{ value: name, label }`. The page's `options` helper takes such pairs; a value stays the name the host takes |
| Placeholder | `jharnessMessageHint(choices, to, keys)`: `Message the main agent (KEYS sends)` for main, else the picked choice's label, `Message adversarial-reviewer (sub-1) (⌘+Enter sends)`; a target not listed yet goes by its name |
| Redraw | The To select redraws when an open agent's label or the talked-to agent changes |
| Terminal | Its prompt (`tester (sub-1)> `) and `/switch`'s `Talking to tester (sub-1).` already name it so. Three lines still used the bare `sub-1`: `/switch main`'s `Back to the main agent; sub-1 keeps …`, `/switch`'s usage line and `/follow all`'s refusal. Each is a one-line change to a shared `talkingLabel()`; the `/switch sub-1` they suggest keeps the name, which the command takes |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | For a subagent running the custom agent `adversarial-reviewer` as `sub-1`, the To select's option reads `adversarial-reviewer (sub-1)` and, picked, the placeholder reads `Message adversarial-reviewer (sub-1) (⌘+Enter sends)` (Ctrl+Enter off a Mac). |
| AC-02 | Option values stay `main`, `sub-1`, `sub-2`; a default subagent reads `sub-2`, main `main`, and main's placeholder `Message the main agent (…)`. Sending is unchanged. |
| AC-03 | The placeholder follows the picked option, and a target not in the list goes by its name. |
| AC-04 | The To select, the Agent select and the Todos panel use one label function in `app.js`; no copy of it is left. It names a subagent as the terminal does: a custom agent named `main` or `sub-3` shows as plain `sub-1`. |
| AC-05 | The terminal's `/switch main`, `/switch` usage and `/follow all` refusal lines name a custom agent's subagent as the prompt does, `tester (sub-1)`. |
| AC-06 | The viewer's browser check has a `target` check for AC-01 and AC-02, run on Linux and macOS (chromium, firefox, webkit); `docs/manual-checks.md` and the user guide say so. |

## Out of scope

- The Todos panel's Agent select for adding an item (`todoAgent`) still lists bare names; a follow-up can label it the same way.
- The terminal's `/agents`, `/follow` and `/close` lines, which name subagents by `sub-N` as the commands take them.

## Dependencies and assumptions

- The control state's `agents` carry `customAgent` (`BrowserControl`), as the Todos panel already uses.
- No decision entry: a display change that follows D-212's naming.
