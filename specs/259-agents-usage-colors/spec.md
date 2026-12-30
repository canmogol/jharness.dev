# Spec 259 — Colors in `/agents` and `/usage`

Status: Done · Phase: Bun · Created: 2026-12-30

## Summary

Spec 243 painted the states of seven commands and left `/agents`, `/copy` and `/usage` out. `/agents` is where most states meet: who runs, who waits for an answer, who failed. From this spec on `/agents` and `/usage` use the same roles, and TASK uses the room that the window has. `/copy` stays as it is.

## Roadmap items

- Colors in `/agents` and `/usage`, and tasks as long as the window allows (user, 2026-12-30)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I see at a glance which subagent waits for me and which one failed | User, 2026-12-30 |
| — | In a wide window I read more of a subagent's task | User, 2026-12-30 |

## Design

| Part of `/agents` | Role |
| --- | --- |
| Column titles | heading |
| NAME | code |
| STATUS `running` | step |
| `waiting` (for the user's answer) | warning |
| `done`, `stopped`, `interrupted` | dim |
| `error`, `no_action` (its code didn't run), `max_steps` (out of steps), and any that isn't known | error, as on the browser's cards |
| OPEN `idle`, `closed` | dim |
| The other cells | plain |
| The explanation at the end | dim, its commands code |
| `No subagents in this session.` | dim |
| `No subagent NAME in this session. …` | error |
| The first line of `/agents NAME` | heading, the name and the command code, the note dim |

| Part of `/usage` | Role |
| --- | --- |
| `Usage this session:` and the column titles | heading |
| An agent's name | code |
| Numbers, and the row `total` | plain |
| Notes, `No model requests yet.` | dim |

- **The layout stays:** columns as wide as they were, the same words and order. The table of `/processes` has bars and other widths, so it would change the text.
- **TASK** takes what the row leaves of the window, one column less than the window is wide, and at least 8 columns. It counts columns as the terminal draws them, so a task in Chinese fits too. Without a window's width it is cut at 60 columns. In a window under 97 columns the other cells leave less than 8, so rows wrap, as they did before.
- **`jharness usage`** prints as before.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Each part of both commands has the role of the tables, for every status that a subagent can have |
| AC-02 | Without color, and without a window's width, both print what they printed before, byte for byte, when the tasks are ASCII. One with wide characters is cut at 60 columns, not at 60 characters |
| AC-03 | Colored and plain output have the same words and line breaks, in a wide and a narrow window |
| AC-04 | In a window of 97 columns or more a row fills the window at most, whatever is in its task and however long its other cells are, as long as they leave the task 8 columns; a task that fits isn't cut |
| AC-05 | A task, a model's or an agent's name is escaped and can't take a state's color |
| AC-06 | The guide says which role colors what |

## Out of scope

- `/copy`, `jharness usage` and the browser view.
- The events under `/agents NAME`, which have their colors.
