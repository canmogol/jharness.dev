# Plan 139 — Todos as a list in the browser view

Spec: `spec.md` · Status: Draft · Created: 2026-12-11

## Approach

- `app.js`: a top-level `jharnessTodoRows(items)` returns `{header, rows: [{mark, cls, text}]}` with the marks of `EventPrinter.todoLines` (`✓` done, `▸` in progress, `☐` otherwise) and the classes `done`, `doing`, `pending`.
- `app.js`: `todoList(ev)` replaces the one-line step for `todo.updated`: a `div.step.todos` (plus `detail` when `jharnessDetail` says so, as `step()` does) holding a `div.todo-head` with `▸ todos (N/M done)` and `who()`'s agent prefix, and a `ul.todo-rows` of `li.todo` rows. `todoRow(r, tag, text)` builds a row as a mark span and a text span; the Todos panel uses it too, with `N. ` before the text and its buttons after.
- `app.css`: rows are a grid with a fixed mark column, so the text column (and its wrapped lines) starts at the same left edge on every row; the panel's flex row keeps the mark fixed and lets the text wrap within its span. Colors: `--dim`, `--accent`, `--fg`.
- Checks: `ViewerTodoListTest` (GraalJS runs `jharnessTodoRows`; string checks on `app.js` and `app.css`); `viewer-check.mjs` gets a todo check on a replayed session of its own and its own `jharness view` (the agents and follow checks keep their sessions).
- Docs: manual checks (table and run log), the user guide's browser view bullets, D-174, Q185, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; two page files change | Yes |
| II Host owns side effects | Page only; no host change | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | The event's JSON as before | Yes |
| VII Safe by default | Item text only through `textContent`; no `innerHTML`, no `setAttribute`; the CSP unchanged | Yes |
| VIII Events | No new action; `todo.updated` as before | Yes |
| IX Native first | Resources already in the image; the native binary runs both manual checks | Yes |
| X Tested | `ViewerTodoListTest`, `viewer-check.mjs` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Page | `jharness-web/src/main/resources/dev/jharness/web/app.js`, `app.css` |
| Tests | `jharness-cli/src/test/java/dev/jharness/cli/ViewerTodoListTest.java`; `scripts/viewer-check.mjs` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify`
- [x] `viewer-check.mjs` (twice) and `tui-tmux-check.py` on the native binary on Linux
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| `☐` is wider than `✓` in some fonts, so text edges differ per row | A fixed 1.3em mark column; the browser check measures every row's text edge |
| A wrapper element breaks the agent filter or details | The list is one node with `data-agent`, filtered by `add()` like any step |
