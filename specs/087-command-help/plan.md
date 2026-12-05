# Plan 087 — Clearer command help and download progress

Spec: `spec.md`

## Approach

- **Layout (AC-01, AC-02).** `HelpLayout.apply` runs on the command line once, after the color scheme, and on each subcommand: description, "Arguments:", "Options:" and "Commands:" headings, each after a blank line. A command that implements `HelpLayout.Actions` gets an "Actions:" section in the argument list's place, rendered with picocli's `TextTable` in two columns like the command list, the action as command text and its arguments as parameter text.
- **Commands (AC-01).** `models` and `tools` take two positional arguments, `ACTION` and `NAME`, instead of a list of up to two, and list their actions in `ACTIONS`. Their first description line is short; the folder moves to a second line.
- **Wording (AC-02, AC-03).** `view`'s description is three short lines. `log`, `usage` and `view` explain `SESSION` in the argument's own description, as "the path of a session's log file", so no `.jsonl` is split.
- **Progress (AC-04).** `Progress` draws `N of M MB (P%)` to `Main.rawErr`, the unescaped standard error, since it is only numbers: with a carriage return on a terminal, a line per tenth elsewhere. `done()` ends a drawn line, after success or failure.
- **Docs.** User guide (`--help`, the progress line); D-120; Q131; roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | No change to what runs | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process | Yes |
| V Proxy | The download still goes through the egress proxy | Yes |
| VI Strings | No api change | Yes |
| VII Safe by default | Help text is fixed in code; the progress line on the unescaped stream is only numbers this code formats | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency; picocli's own API | Yes |
| X Tested | `HelpLayoutTest`, `ProgressTest` | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets
