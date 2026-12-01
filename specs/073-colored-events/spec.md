# Spec 073 — Colored event lines

Status: Done · Phase: P4 · Created: 2026-12-01

## Summary

`/agents NAME` got colors in spec 072. The other event views follow: `/events all` in the TUI, and `jharness log` and `jharness view` on a terminal. Failures are red, so they stand out in a long run.

Decision D-106.

## Roadmap items

- Colored event lines, failures in red (user request, 2026-12-01)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Scan a long event list and see the errors at once | User request, 2026-12-01 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A failure is: a type ending in `.error`, `_failed` or `.blocked`; `status` error, denied or blocked; `outcome` deny, block, error or timeout; `stopReason` error; or `permission.decided` with `allowed: false`. Its type is red wherever event lines are colored. |
| AC-02 | `/events all` lines show `·` dim, the agent cyan, the type plain or red, and the details dim. Without color they are dim as before. |
| AC-03 | `jharness log SESSION` and `jharness view` color their lines as `/agents NAME` does when standard output is a terminal and `NO_COLOR` is unset; otherwise they are plain. `--json` is never colored. |
| AC-04 | Every colored part is escaped first; a control character in an event can't reach the terminal. |
| AC-05 | User guide, D-106, Q115, roadmap. |

## Out of scope

- A color per event type.

## Dependencies and assumptions

- Specs 022 (escaping), 026 (event lines), 045 (`jharness log`), 048 (`jharness view`), 072.

## Open questions

None. The user accepted the proposal on 2026-12-01.
