# Tasks 084 — Questions that wait for Enter, and CI runs once

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 `wakeForQuestion` keeps trying; `TerminalPrompter.waitingToAsk` (AC-01)
- [x] T002 `Keys` fails a wait that gives up; `Tui.beforeRead`; `TuiLiveTest.aQuestionWakesAPromptThatStartsLate`, fails before T001; `aMessageDuringATurnIsQueued` waits for its real reply (AC-02)
- [x] T003 `ci.yml` pushes run only on `master` (AC-03)
- [x] T004 Full build on Linux and macOS; D-117, Q128, roadmap, `docs/p3-gate.md` (AC-04)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T002 |
| AC-03 | T003 |
| AC-04 | T004 |
