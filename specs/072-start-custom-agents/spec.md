# Spec 072 — /a-NAME TASK: start a custom agent

Status: In progress · Phase: P4 · Created: 2026-12-01

## Summary

A custom agent could start only as the whole session (`jharness --agent NAME`) or when the model spawned it. `/a-NAME TASK` lets the user start one on a task in the background, as `/c-NAME` runs their commands. Its reply goes to the user. `/follow jack`, `/switch jack` and the like name it by its agent.

Decision D-105.

## Roadmap items

- `/a-NAME TASK` starts a custom agent in the background (user request, 2026-12-01)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Start an agent I wrote on a task, without asking the model to | User request, 2026-12-01 |
| — | Follow and talk to it by its name | User request, 2026-12-01 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `/a-NAME TASK` starts the custom agent NAME on TASK as a background subagent with its own prompt, tools, model and mode. `subagent.started` has `by: user`. The running limit applies, the per-turn limit doesn't. Without a task it prints a usage line; an unknown agent is named, with the known ones. |
| AC-02 | When it finishes, its reply shows to the user under the finish line, as Markdown. The main agent never gets it, and no main turn starts for it. |
| AC-03 | `/follow`, `/switch`, `/stop`, `/answer` and `/agents` take a custom agent's name: the subagent running as it, else the latest one that ran as it. With two or more running, the command lists them and does nothing. Tab offers the names. |
| AC-04 | `/a-` and Tab list the custom agents with their descriptions; `/help` lists them under "Your agents". |
| AC-05 | User guide, extension guide, capabilities guide, D-105, Q114, roadmap. |
| AC-06 | `/agents NAME` colors its event lines: time and turn dim, the agent cyan, the rest in the terminal's own color; the date line dim. Without color, and in `jharness log`, they stay plain. |

## Out of scope

- `/a-NAME` with no task, and switching the main agent to a custom agent (the user chose to skip them).

## Dependencies and assumptions

- Specs 025 (custom agents), 027 (background subagents), 030 (`/follow`), 032 (`/switch`), 069.

## Open questions

None. The user chose on 2026-12-01: the reply to the user only, always in the background, and names in `/follow` and the others.
