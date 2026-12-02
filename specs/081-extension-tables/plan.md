# Plan 081 — Extension tables

Spec: `spec.md`

## Approach

- **Rows.** `Session.extensions(kind)` returns `Extensions(rows, errors)`, rows of three cells, for agents, commands, functions, hooks and mcp, from the structures the old `describe…` lines came from. `FunctionLibrary.Function.call()` gives `fn.NAME(params)`.
- **Table.** `Table.render(headers, rows, width, color)` in `jharness-cli`. Each cell is escaped, its whitespace collapsed and its `|` escaped. Column widths come from the widest cell, at least 3. When the line is wider than the terminal less one, the description column shrinks first (to 20), then the last and first columns (to 12). A cut cell ends in "…". With color, data cells in the first column are wrapped in yellow and reset.
- **TUI.** `extensions()` loops over the kinds (title, headers, empty hint), prints the table through the raw writer, and prints the errors in red.
- **One in full (AC-06).** `Session.extension(kind, name)` returns `ExtensionDetail` (title, description, path, files, MCP tools); `extensionNames(kind)` feeds Tab. The TUI prints the title in yellow, the description and the dim path, then each file through the reply styler with a fence one backtick longer than the file's longest run, so blocks are numbered and kept for `/copy`.
- **Docs.** User guide line on `/extensions`; D-114 (with the `!` answer as Q125), Q124, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | Output only | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process; `!` commands stay out | Yes |
| V Proxy | No network | Yes |
| VI Strings | No api change | Yes |
| VII Safe by default | Cells are escaped like every other output (D-060) | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency | Yes |
| X Tested | `TableTest`, `TuiTest` | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [x] `scripts/tui-tmux-check.py` on Linux and macOS
- [ ] CI on all targets
