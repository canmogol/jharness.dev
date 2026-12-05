# Spec 087 — Clearer command help and download progress

Status: Done · Phase: After v0.1 · Created: 2026-12-05

## Summary

`jharness models --help` ran its actions together in one paragraph ("list (default): … pull NAME: … remove NAME: delete it."), and `jharness tools --help` did the same. Picocli also split words at a dot or slash when it wrapped: `~/.` and `cache/jharness/models/` in `jharness --help`, `a .` and `jsonl` in `jharness view --help`. And `jharness models pull laya` printed its progress as one long line, `0 of 449 MB  25 of 449 MB  50 of 449 MB …`, because the escaping stream (spec 022) dropped the carriage return meant to redraw it.

Now each section of a command's help starts after a blank line with a heading, `models` and `tools` list their actions one per line, the long texts are reworded so nothing splits, and the download's progress is one line redrawn in place on a terminal.

## Roadmap items

- Command help with an "Actions:" section and headings; the download's progress redrawn in place (D-120)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | `jharness models --help` shows each action on a line of its own | User, 2026-12-05 |
| — | `jharness models pull laya` shows its progress on one line that updates | User, 2026-12-05 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `jharness models --help` and `jharness tools --help` have an "Actions:" section in place of the argument list: one action per line, its arguments beside it (`pull NAME`, `reset [NAME]`), what it does in a second column, wrapped under itself. With colors on, the action is bold and its arguments yellow, as commands and parameters are. The usage line reads `[ACTION] [NAME]`. The commands behave as before. |
| AC-02 | Every command's help has a blank line after the usage, then the description, then "Arguments:", "Actions:", "Options:" and "Commands:" sections, each after a blank line. A command's first description line, which `jharness --help` lists, is one short sentence. |
| AC-03 | No help line is wider than 80 columns, and no path, file name or option in a help text is split across two lines. |
| AC-04 | On a terminal, a download's progress is one line, `125 of 449 MB (27%)`, redrawn in place each MB or percent and ended once, at 100% or when the download fails. Elsewhere (a pipe or a log file) it prints a line at each tenth. |
| AC-05 | Tests cover AC-01 to AC-04; the full build passes on Linux and macOS; docs: user guide, D-120, Q131, roadmap. |

## Out of scope

- **Other progress.** No other command shows progress.
- **Help for slash commands.** `/help` in the terminal UI is unchanged.

## Dependencies and assumptions

- D-060 (escaped output), D-108 (the model download); spec 044 (help colors).

## Open questions

None.
