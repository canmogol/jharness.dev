# Plan 091 — Todo lists the user can change

Spec: `spec.md`

## Approach

- **Changes (AC-02, AC-04).** `PlanState.userTodo(agent, action, arg)` copies the list, applies the change and stores it with `todo.updated` `by: "user"`; `api.todos` stores with `by: "agent"`, and `/clear` with `by: "user"`.
- **Notes (AC-03).** `PlanState` keeps a queue of notes per agent. `AgentLoop.useStepNotes` adds them to the next code result; the turn-start notes take what is left. The main loop and each subagent loop drain their own agent's queue.
- **Command (AC-01).** `Session.changeTodos` checks the agent (`main` or a subagent of the session). `Tui.todos` parses `[AGENT] [ACTION ARG]`, prints what changed and the numbered list. `argChoices` offers agents, then actions.
- **Docs.** User guide, README; D-124; Q135; roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | The list is host state; only the user's command changes another agent's list | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | The note is text in the conversation | Yes |
| VII Safe by default | A todo list grants nothing; the agent still asks for every change | Yes |
| VIII Events | `todo.updated` gains `by` | Yes |
| IX Native first | No dependency | Yes |
| X Tested | `UserTodosTest`, `TuiTest.todosChangeTheList` | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [ ] `mvn install` on macOS
- [ ] CI on all targets
