# Spec 095 — The same subagent names for /todos and /answer

Status: Done · Phase: After v0.1 · Created: 2026-12-06

## Summary

Spec 094 made Tab offer one name per subagent after `/follow`, `/agents`, `/stop` and `/switch`: the custom agent's name when it's unique, else `sub-N`. `/todos` and `/answer` still offered `sub-N` only, and `/todos` didn't take a custom agent's name. Now they offer the same names, and `/todos code-reviewer` shows that subagent's list.

## Roadmap items

- The same subagent names for /todos and /answer (D-128)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Every command that names a subagent offers and takes the same names | Follow-up to spec 094, user go-ahead 2026-12-06 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Tab after `/todos` offers `main`, then the subagents as spec 094 names them, then the actions. |
| AC-02 | Tab after `/answer` offers the subagents holding a question, oldest first, by the same names; `main` first when it holds one. |
| AC-03 | `/todos NAME [ACTION]` takes a custom agent's name as `/follow` does (D-105): the subagent running as it, else the latest; with two running, it lists their `sub-N` names and does nothing. |
| AC-04 | D-128, Q139, notes on D-124 and D-127, the roadmap and the user guide say so. |
