# Spec 091 — Todo lists the user can change

Status: Done · Phase: After v0.1 · Created: 2026-12-05

## Summary

`/todos` showed the todo list of the agent the user talks to, and only the model could change a list, always as a whole. Now `/todos AGENT` shows any agent's list, and `/todos [AGENT] add TEXT`, `done N` and `remove N` change it. The agent is told what changed with its next code result, or at its next turn if it isn't running, so it keeps the change when it next sends its whole list.

## Roadmap items

- `/todos` for any agent, with add, done and remove; the agent is told (D-124)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I can see and change any agent's todo list from the main chat | User, 2026-12-05 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `/todos [AGENT]` shows the agent's list, numbered; the default is the agent the user talks to. An unknown agent is named in the error. Tab offers `main`, the subagents and the actions. |
| AC-02 | `/todos [AGENT] add TEXT` adds a pending item; `done N` marks item N done; `remove N` removes it. A bad number, missing text or unknown action says why and changes nothing. |
| AC-03 | The agent gets one note: `[The user changed your todo list: WHAT. Keep this change when you update the list. It is now: …]`, after its next code result if a turn is running, else before its next turn's prompt. Subagents, running or finished, get theirs the same way; no other agent is told. |
| AC-04 | `todo.updated` carries `by`: `agent` or `user`. |
| AC-05 | Tests cover AC-01 to AC-04; the full build passes on Linux and macOS; docs: user guide, README, D-124, Q135, roadmap. |

## Out of scope

- **Editing an item's text or status other than done.** Remove and add instead.
- **Changes from the agent's code to another agent's list.** Each agent's `api.todos` is still its own.

## Dependencies and assumptions

- D-075 (todo lists), D-113 (continuing subagents).

## Open questions

None.
