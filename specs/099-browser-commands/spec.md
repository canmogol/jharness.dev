# Spec 099 — Subagents, commands, rewind and auto mode in the browser

Status: Done · Phase: After v0.1 · Created: 2026-12-06

## Summary

After spec 098, a few things were still terminal-only: talking to a subagent, answering a background subagent's question, `/rewind`, custom `/c-` commands and auto mode. The control link now does them too, so the browser can do everything the TUI's session commands do. Remote access over Tailscale comes next (spec C).

## Roadmap items

- Subagents, commands, rewind and auto mode in the browser (D-132)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | From the control link I talk to a subagent, answer its questions, run my `/c-` commands, rewind turns and turn on auto mode | User, 2026-12-06 ("move the terminal-only functionalities to the web UI as well") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A background subagent's held question shows in the browser with the subagent's name, its diff and its answers. `agent.answer` hands it the answer without the terminal; an answer it doesn't take is refused (400), and one already answered too (409). The terminal prints `▸ from the browser: answered sub-1: …`. |
| AC-02 | The message box has a "to" list of the open subagents. `agent.talk` sends a message to one on its own thread, as `/switch NAME` would. It's refused while that subagent runs, while the terminal talks to it, or when it's closed or unknown. Its reply shows in the timeline. |
| AC-03 | A Commands panel lists the `/c-` commands. `command` runs one with arguments: a prompt goes to the main agent (or the queue), printed text shows in the page. An unknown command is refused. |
| AC-04 | `rewind` with turn N does what `/rewind N` does, never forced, only between turns and with no background subagent running. The page offers "Back to before turn T" and asks first. |
| AC-05 | The mode list has `auto`. The page asks for a confirmation first; the terminal prints `▸ from the browser: mode auto: every change now runs without asking`. |
| AC-06 | The state the page polls never waits for a running turn: the turn list is read without the loop's lock, and Last diff is refused while a turn runs. |
| AC-07 | Each action logs `web.control`. D-132, Q143, the roadmap and the user guide say so. |

## Out of scope

- Terminal-only commands that are about the terminal or the setup: `/copy`, `/mount`, `/network`, `/extensions`, `/follow`, `/view`, `/exit`.
- Remote access (spec C, Tailscale).
