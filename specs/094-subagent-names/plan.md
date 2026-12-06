# Plan 094 — One name per subagent in Tab

Spec: `spec.md`

## Approach

- **Choices (AC-01, AC-02).** `Tui.subagentChoices(subagents)` counts the subagents per custom agent and maps each subagent to its custom agent's name when that count is one and the name means nothing else, else to `sub-N`. `subagentNames(session)` uses it, so `/follow`, `/agents`, `/stop` and `/switch` all change.
- **Resolution (AC-03).** `subagentFor` is unchanged: a custom name with one subagent resolves to it.
- **Docs (AC-04).** D-127, Q138, a note on D-105, roadmap, user guide.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No change | Yes |
| II Host owns side effects | TUI completion only | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process change | Yes |
| V Proxy | No network change | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Names only; nothing new is reachable | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency | Yes |
| X Tested | `TuiTest.tabOffersOneNamePerSubagent` | Yes |
| XI Spec first | This spec | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets
