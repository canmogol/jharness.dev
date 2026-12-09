# Tasks 125 — The slow-terminal buffer works again with JLine 4

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-09

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Test first
- [x] T001 `BufferedTerminal.system()` with `Main`'s code; `StalledPtyChild` and `theSystemTerminalOnAStalledPtyDoesNotStallTheAgent`, failing on `FfmUnixSysTerminal` (AC-01)

## Group 2 — Fix
- [x] T002 `BufferedTerminal.Sys` over the real `AbstractUnixSysTerminal`; `system()` without native signals on the real one (AC-02)
- [x] T003 `around` fails loudly; `anUnknownKindOfTerminalFailsLoudly` (AC-03)

## Group 3 — Checks
- [x] T004 Native binary on Linux: the `jharness-terminal` thread and `tui-tmux-check.py` (AC-04)
- [ ] T005 CI green on Linux and macOS (AC-01, AC-04)

## Group 4 — Docs
- [x] T006 D-160, Q171, roadmap row, spec 103's plan note (AC-05)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005 |
| AC-02 | T002 |
| AC-03 | T003 |
| AC-04 | T004, T005 |
| AC-05 | T006 |
