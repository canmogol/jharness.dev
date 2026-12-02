# Spec 081 — Extension tables

Status: Done · Phase: After v0.1 · Created: 2026-12-02

## Summary

`/extensions` printed each kind as loose lines (`  fn.show(path, from, to) — numbered lines …  (.jharness/functions/show.js)`), hard to scan once a description runs long. This spec prints each kind as a Markdown table, with the name or signature in yellow, and cuts long descriptions so the table fits the terminal. `/extensions KIND NAME` shows one extension whole, so a cut description and the code are one command away.

## Roadmap items

- `/extensions` as tables, the names in color (D-114)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | See my functions and other extensions as a table, the signature in yellow | User request, 2026-12-02 |
| — | See one function's whole description and code | User request, 2026-12-02 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `/extensions` and `/extensions KIND` print each kind under its title as a Markdown table with three columns: agents (Agent, Description, Where), commands (Command, Description, Where), functions (Function, Description, File), hooks (Hook, Runs on, Where), MCP servers (Server, Tools, Kind). The session's running agent says `running now` in Where. |
| AC-02 | With colors on, the first column's cells are yellow; the header isn't. With `NO_COLOR` the table is plain. |
| AC-03 | The table fits the terminal width: the description column is cut with "…" first, down to 20 characters, then the others. Cells are escaped (D-060), whitespace runs become one space, and `\|` is escaped. |
| AC-04 | Files and folders that didn't load stay below the table in red, one per line; a kind with none says how to add one, as before. |
| AC-06 | `/extensions KIND NAME` shows one extension whole: its name or signature in yellow, its whole description, its path, and each file (a function's or hook's `.js`, a command's `.md` or `.js`, an agent's `agent.json`, `prompt.md` and `helpers.js`) as a numbered code block that `/copy N` copies, fenced so the file's own backticks can't end it. An MCP server shows its tools as a table. Names take their prefixes (`fn.show`, `/c-hi`); Tab completes them; an unknown name lists the known ones. |
| AC-05 | Tests cover AC-01 to AC-04 and AC-06; the full build and the tmux check pass on Linux and macOS; the user guide says so; D-114, Q124, roadmap. |

## Out of scope

- **Wrapping long descriptions over several lines.** A cut keeps one row per extension; `api.functions()` and the files have the whole text.
- **Tables elsewhere** (`/agents`, `/help`). They are lists of another shape.
- **Running shell commands from the input with `!`.** The user decided against it (Q125); the constitution allows no command strings (Article IV).

## Dependencies and assumptions

- D-060, D-102, D-112; specs 069, 079.

## Open questions

None. The user asked for the tables on 2026-12-02.
