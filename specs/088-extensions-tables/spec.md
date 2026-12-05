# Spec 088 — Readable /extensions

Status: Done · Phase: After v0.1 · Created: 2026-12-05

## Summary

`/extensions` printed each kind's title right under the last table ("Commands (type /c-NAME):"), each table only as wide as its longest description, so the tables had different widths, and the custom agents didn't say which model each runs on. Now each kind starts after a blank line with a heading, every table is as wide as the terminal, and the agents table has a Model column.

## Roadmap items

- `/extensions` with headings, tables as wide as the terminal, and each custom agent's model (D-121)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | `/extensions` tables are as wide as my terminal | User, 2026-12-05 |
| — | `/extensions` shows the model of each custom agent | User, 2026-12-05 |
| — | Each kind in `/extensions` starts after an empty line, so the output reads easily | User, 2026-12-05 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Every `/extensions` table, and the tables of `/extensions mcp NAME` and `/mount`, is as wide as the terminal less one column: a narrower table's description column is widened; a wider one is cut as before (spec 081). |
| AC-02 | The custom agents table has a Model column after Description: the agent's `model` profile, or "the session's (NAME)" for one without, which runs on the session's profile. The built-in agent shows the session's profile. |
| AC-03 | Each kind starts after a blank line, with its name as a heading (bold blue, as Markdown headings) and how it is used after it, dim: `Custom agents · start one with jharness --agent NAME, or /a-NAME TASK`. "none: …" lines are dim. Without colors the text is the same. |
| AC-04 | Tests cover AC-01 to AC-03; the full build passes on Linux and macOS; docs: user guide, D-121, Q132, roadmap. |

## Out of scope

- **Wrapping descriptions.** A long description is still cut with "…" on one line; `/extensions KIND NAME` shows it whole (spec 081).

## Dependencies and assumptions

- D-114 (extension tables), D-113 (agents with a model).

## Open questions

None.
