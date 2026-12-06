# Spec 094 — One name per subagent in Tab

Status: Done · Phase: After v0.1 · Created: 2026-12-06

## Summary

After `/a-code-reviewer TASK`, `/follow ` and Tab offered both `sub-1` and `code-reviewer`, two names for one subagent. Now Tab offers one name per subagent: its custom agent's name when no other subagent ran as that agent, else `sub-N`. Typing `sub-N` still works.

## Roadmap items

- One name per subagent in Tab (D-127)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I start `/a-code-reviewer`, then `/follow` and Tab shows `code-reviewer` only | User, 2026-12-05 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Tab after `/follow`, `/agents`, `/stop` and `/switch` offers one name per subagent, in start order: the custom agent's name when exactly one subagent ran as it, else `sub-N`. `/stop` adds `all` and `/switch` puts `main` first, as before. |
| AC-02 | A subagent with no custom agent (`default`), or one whose custom agent is named `main`, `all` or `sub-N`, is offered as `sub-N`. |
| AC-03 | The offered name resolves to that subagent; `sub-N` and custom names typed by hand resolve as before (D-105). |
| AC-04 | D-127, Q138, a note on D-105, the roadmap and the user guide say so. |

## Out of scope

- `/todos` and `/answer` choices: they list `sub-N` and held subagents as before.
