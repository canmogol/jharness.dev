# Spec 139 — Todos as a list in the browser view

Status: Draft · Phase: After v0.1 · Created: 2026-12-11

## Summary

The terminal shows an agent's todo list as a header, `▸ todos (1/4 done)`, and one line per item with its mark. The browser view put the whole list on one wrapped step line, where the in-progress mark `▸` read as a new step. The page now shows the same header and one row per item, with the terminal's marks; a long item wraps under its own text, not under the mark. The menu's Todos panel uses the same marks and colors.

## Roadmap items

- Browser view: todo lists as the terminal shows them, a header with the done count and one row per item with its mark (D-174, spec 139)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I read the agent's todo list in the browser as easily as in the terminal | User, 2026-12-11 ("The todos in the TUI are nicely shown, but in the Web UI they are not.") |

## Rows

| Status | Mark | Color (theme role) |
| --- | --- | --- |
| `done` | `✓` | dim (`--dim`), as the terminal dims it |
| `in_progress` | `▸` | heading (`--accent`), the browser's closest role to the terminal's step color |
| `pending` (and anything else) | `☐` | text (`--fg`) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A `todo.updated` event shows in the conversation as a step header, `▸ todos (N/M done)`, with `[sub-N]` before it for a subagent as other steps have, then a list with one row per item; no one-line `todos: …` step. |
| AC-02 | Each row has the mark of the table above and the item's text; a top-level `jharnessTodoRows(items)` gives the header and the rows (`mark`, `cls`, `text`) as plain strings, and odd input (none, not a list, an item without text) gives an empty list or empty text, never an error. |
| AC-03 | The menu's Todos panel builds its rows from `jharnessTodoRows` too, with the same marks and classes, keeping its numbers and its Done and Remove buttons. Text goes only through `textContent`; no `innerHTML`, no `setAttribute`; the CSP is unchanged. The list takes `detail` exactly when `step()` would. |
| AC-04 | A long item wraps with a hanging indent: its wrapped lines start where its first line's text starts, right of the mark, and every row's text starts at the same left edge. Colors come from the theme's roles as in the table, no hard-coded colors. |
| AC-05 | `ViewerTodoListTest` covers AC-01 to AC-04; `viewer-check.mjs` replays a session whose reply calls `api.todos` with done, in-progress and pending items (one long) and checks the header, the rows, the marks, the hanging indent, the colors and a clean console in Chromium, Firefox and WebKit, in Dracula and Solarized Light, with screenshots. Manual checks, the user guide, D-174, Q185 and the roadmap say so. |

## Out of scope

- Changing the terminal's todo lines.
- Editing items in the stream (the Todos panel and `/todos` do that).
- Collapsing older lists when a newer one arrives.

## Dependencies and assumptions

- Todo lists (spec 036), the browser view (spec 048), its control panels (spec 098), details (spec 126), themes (spec 121).

## Open questions

None.
