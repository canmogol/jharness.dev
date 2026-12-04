# Tasks 085 — The context window follows /model

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 `contextWindow` in `session.model_changed` and `LogFormat`; `SwitchModelTest` (AC-01)
- [x] T002 `StatusState` takes the window from the event; `StatusLineTest.aModelSwitchShowsTheNewWindow` (AC-02)
- [x] T003 Full build on Linux and macOS; user guide, D-118, Q129, roadmap (AC-03)
- [x] T004 `TuiEscapeTest.aSessionsOutputIsEscaped` waits for the question on the screen, not for the brief hold that spec 084's strict key waits showed it could miss on macOS (AC-03)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T002 |
| AC-03 | T003, T004 |
