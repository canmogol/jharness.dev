# Spec 105 — Split Tui.java

Status: Draft · Phase: After v0.1 · Created: 2026-12-07

## Summary

`Tui.java` is 3,361 lines: tab completion, the trust questions, the status line and screen layout, the prompt loop and turns, a dozen slash commands, the browser control, questions and subagents, and how events print. Every change to the terminal UI reads and touches this one file, and the release test's TUI findings (F-08, F-10) wait on it.

This spec moves each of those parts into its own class in `dev.jharness.cli`, with no change in behaviour. The fourth of four testing specs: the split makes the UI testable in parts and gives the code-quality reports that follow (spec 106) a fair picture.

## Roadmap items

- Split `Tui.java` into parts by concern, with no behaviour change (D-138, spec 105)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A change to one part of the terminal UI reads and touches only that part | User, 2026-12-06 ("I want all four specs"; split Tui.java with no behaviour change) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `Tui.java` keeps the prompt loop, turns and the state they share; tab completion, the key widgets, the trust questions, the status line and screen layout, reading a slash command, the built-in commands, the browser control, questions and subagents, and event printing each live in their own class. No file in `jharness-cli` is over 1,000 lines. |
| AC-02 | No behaviour changes: every existing test in `jharness-cli` passes without being edited, and `tui-pty-check.py` and `tui-tmux-check.py` pass on Linux and macOS. |
| AC-03 | What the terminal shows is the same: the tmux check's screens, with temporary paths, times and session ids masked, are identical before and after the split, and every pty check passes. |
| AC-04 | The moved code keeps its threads, locks and order of output; nothing that ran on one thread runs on another, and every `synchronized` block guards the same state as before. |
| AC-05 | D-138, Q149 and the roadmap say so. |

## Out of scope

- New behaviour, and the fixes for F-08 and F-10 (a later spec, on the split code).
- Moving code out of `jharness-cli`, or a new module.
- Splitting `HostApi.java` and `Session.java` (each just over 1,000 lines, in other modules).

## Dependencies and assumptions

- Based on spec 104's branch (it changes `Tui.java` for F-01, F-02 and F-07); `master` merges in after #189.
- Tests in `jharness-cli` call `Tui` methods (`prompter()`, `idle()`, `reading()`, `onEvent`, `askTrust`); those stay on `Tui`.

## Open questions

None. Scope, approach and order were chosen by the developer while the user was away ("Accept the recommended changes"); the PR lists them for the user to confirm.
