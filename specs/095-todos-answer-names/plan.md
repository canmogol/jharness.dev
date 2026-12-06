# Plan 095 — The same subagent names for /todos and /answer

Spec: `spec.md`

## Approach

- **Choices (AC-01, AC-02).** `/todos` uses `Tui.subagentChoices`. `Tui.offered(subagents, names)` maps `sub-N` names to the names Tab offers; `/answer` maps the held subagents through it.
- **Resolution (AC-03).** `/todos` resolves its agent word with `subagentFor`, as the other commands do; a null (two running) stops after the message.
- **Docs (AC-04).** D-128, Q139, notes on D-124 and D-127, roadmap, user guide.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No change | Yes |
| II Host owns side effects | TUI names only | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process change | Yes |
| V Proxy | No network change | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Names only | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency | Yes |
| X Tested | `TuiTest.answerAndTodosOfferTheSameNames`, `anAgentsNameMeansItsSubagent` | Yes |
| XI Spec first | This spec | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets
