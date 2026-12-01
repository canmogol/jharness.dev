# Spec 071 — No /plan, no [plan] in the prompt

Status: In progress · Phase: P4 · Created: 2026-12-01

## Summary

`/plan` duplicated `/mode plan` in the `/` menu, and only plan mode had a label on the input line. `/plan` goes, and the input line shows no mode; the status line shows it by name.

Decision D-104; it changes D-075.

## Roadmap items

- No `/plan`, no `[plan]` in the prompt (user request, 2026-12-01)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | One command for the mode, and one place that shows it | User request, 2026-12-01 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `/plan` is not a command: not in `/help`, Tab or the capabilities guide, and typing it says it's unknown. `/mode plan` and Shift+Tab switch plan mode; an approved plan still turns it off. |
| AC-02 | The prompt is `> `, or `sub-2> ` while talking to a subagent, in every mode. The status line's `mode` item shows `plan` by name, like the other modes. |
| AC-03 | User guide, D-104, note on D-075, Q113, roadmap. |

## Out of scope

- The mode's name before the input line (the user chose the status line).

## Dependencies and assumptions

- Specs 036 (plan mode), 069 (modes), 070.

## Open questions

None. The user chose on 2026-12-01 to remove `[plan]`.
