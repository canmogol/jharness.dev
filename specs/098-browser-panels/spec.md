# Spec 098 — Panels and commands in the browser

Status: Done · Phase: After v0.1 · Created: 2026-12-06

## Summary

Spec 097 gave the control link messages, answers, stop and mode. This spec adds what the terminal shows and does around them. Panels list the subagents, the todo lists and the background processes, and act on them. A model list switches the model. Buttons show the last turn's diff, undo the last turn, compact and clear the conversation. It's the second of three steps toward a web UI equal to the TUI; remote access over Tailscale comes next (spec C).

## Roadmap items

- Panels and commands in the browser: agents, todos, processes, model, diff, undo, compact, clear (D-131)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | From the control link I see and run what the terminal's commands do: start and stop agents, change todo lists, watch and stop background processes, switch the model | User, 2026-12-06 ("functionally equal to TUI"; "Do the Spec B") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `GET /control/state` also lists the model and the model profiles, the custom agents with their descriptions, the subagents (name, custom agent, task, status, steps, time, model), each agent's todo list, and the background processes (id, tool, operation, agent, status, the last 4,000 characters of output, and the server's address while one serves). |
| AC-02 | `POST /control/act` with an `action` runs one of: `agent.start` (a custom agent on a task, as `/a-NAME`), `agent.stop` (one subagent or `all`), `todo` (`add`, `done` or `remove` on any agent's list), `process.stop` (one id or `all`), `model` (a profile, only between turns), `diff`, `undo` (never forced), `compact` and `clear` (both only between turns). `compact` runs on the TUI's worker like a turn: messages queue behind it, and Stop ends it. It has the same checks as the other control requests (D-130). |
| AC-03 | An unknown action or a bad field is refused with 400; something that can't be done now, such as stopping when nothing runs, with 409. Nothing refused changes the session. |
| AC-04 | Each action that changes something prints `▸ from the browser: …` in the terminal, as the matching command would be typed, and logs `web.control`. `diff` only reads and is logged without a note. |
| AC-05 | The page shows Agents, Todos and Processes panels and a Model list above the message box. It rebuilds a panel only when its data changed, so open sections and typing survive the polling. Show filters the timeline to one subagent. Undo, Compact and Clear ask for a confirmation first. |
| AC-06 | D-131, Q142, the roadmap, the user guide and `/help` say so. |

## Out of scope

- Talking to a subagent (`/switch`), `/answer`, `/rewind`, custom `/c-` commands and the other slash commands; they stay in the terminal for now.
- Remote access (spec C, Tailscale).
