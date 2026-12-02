# Tasks 078 — TUI output fixes

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 `backgroundEvent` leaves the main reply's partial line pending; `TuiTest.aBackgroundLineDoesNotCutTheMainReply` (AC-01)
- [x] T002 `AboveWriter.endLines()` and `lines()`; `finishWork` ends every thread's line; `AboveWriterTest` (AC-02)
- [x] T003 `StatusState` waiting and working seconds, snapshot `waiting` and `busySeconds`; `StatusLine` tick and ordered paints; `StatusLineTest` (AC-03)
- [x] T004 `Tui.clearScreen()` before the banner; `TuiTest.aLiveTerminalStartsOnAClearedScreen`; tmux check (AC-04, AC-05)
- [x] T005 Full build and tmux check on Linux and macOS (AC-05)
- [x] T006 User guide, extensions, D-111, Q120, D-091 note, roadmap (AC-06)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T002 |
| AC-03 | T003 |
| AC-04 | T004 |
| AC-05 | T004, T005 |
| AC-06 | T006 |
