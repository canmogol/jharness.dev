# Spec 131 — Agent cards in the browser view

Status: Draft · Phase: After v0.1 · Created: 2026-12-10

## Summary

The control link's **Agents** panel shows each subagent as one run-on line: its name, then "custom agent · status · N steps · the whole task", then Show and Stop. It becomes one card per agent: the name and a status pill on top; the custom agent, steps and elapsed time under it; the task clamped to two lines with **more**/**less**; for a running agent what it's doing now, for a finished one its reply's first line; Show and Stop at the bottom. Running and waiting agents come first.

## Roadmap items

- Browser view: agent cards with a status pill, elapsed time, the current step and a reply preview (D-165, spec 131)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I see at a glance which subagents are working, on what, for how long, and what the finished ones said | User, 2026-12-10 ("The agents' view is just text and not very user-friendly. Let's make it more human friendly/readable.") |

## Card

| Row | Shows |
| --- | --- |
| Top | The name (`sub-3`); a status pill with an icon and a label, colored from the theme's roles |
| Second | The custom agent (left out when `default`) · steps · elapsed time |
| Task | Two lines at most; **more** shows it whole and **less** clamps it again (the toggle shows only when the task is longer) |
| Now | Running: `Now: ` and its latest api call's summary; waiting: `Asks: ` and the question it waits on |
| Reply | Finished: the first line of its last reply, on one line |
| Buttons | Show; Stop while it runs or waits |

| Status (host) | Pill | Icon | Color role |
| --- | --- | --- | --- |
| `running` | running | ● | `--accent` |
| `waiting` | waiting | ? | `--warn` |
| `done` | done | ✓ | `--add` |
| `stopped`, `interrupted` | stopped, interrupted | ■ | `--dim` |
| `error`, `max_steps` | failed, out of steps | ✕ | `--del` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The Agents panel shows one card per subagent with the rows and pills above; each pill has an icon and a label, so color isn't the only sign. The start form (custom agent, task, Start) doesn't change. |
| AC-02 | Running and waiting agents come first, then the rest; newest first in each group. |
| AC-03 | The elapsed time reads `45s`, `2m`, `1h 5m`: how long the agent's latest run took, or has taken so far; a running agent's clock counts each second between polls. |
| AC-04 | The task is clamped to two lines; **more** shows it whole and **less** clamps it again; an open card stays open across polls. |
| AC-05 | Every string reaches the page through `textContent`; colors come from the theme's CSS variables, in every built-in theme, light and dark, and a user theme; the CSP doesn't change. |
| AC-06 | The control state's `agents` rows add `current`: for a running agent its latest `api.call` summary, for a waiting one its question, otherwise empty. The host derives it from the `api.call` events it already emits. |
| AC-07 | The rows add `reply`: the first line with text of the agent's last reply (a heading's `#`s and code fences skipped), empty while it has none. |
| AC-08 | `current` and `reply` are one line, without control or format characters, at most 200 characters (and `…`). |
| AC-09 | Events, the session log, `api.agents` and the TUI don't change. |
| AC-10 | `ViewerAgentCardsTest`, `BackgroundSubagentTest` and `TuiBrowserControlTest` cover AC-01 to AC-08; `viewer-check.mjs` checks a live session's cards in Chromium, Firefox and WebKit. The user guide, manual checks, D-165, Q176 and the roadmap say so. |

## Out of scope

- The menu's width and its resize edge (spec 130).
- Switching to, answering or talking to an agent from its card (the question shows in the footer; **To** picks who to talk to).
- A live view of a subagent's steps in the card.

## Dependencies and assumptions

- The control link's panels (specs 098, 099), the menu (spec 115, D-150), the themes (spec 121).

## Open questions

None.
