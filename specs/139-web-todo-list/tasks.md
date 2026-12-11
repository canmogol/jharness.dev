# Tasks 139 — Todos as a list in the browser view

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-11

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [ ] T001 `ViewerTodoListTest`: the header and rows of `jharnessTodoRows`, odd input, the stream and the panel built from it with textContent, the hanging indent and theme roles in `app.css` (AC-01, AC-02, AC-03, AC-04)

## Group 2 — Browser view
- [ ] T002 `jharnessTodoRows`, `todoRow` and `todoList` in `app.js`; the Todos panel's rows (AC-01, AC-02, AC-03)
- [ ] T003 The rows' grid, hanging indent and colors in `app.css` (AC-04)

## Group 3 — Docs and checks
- [ ] T004 The todo check in `viewer-check.mjs` (AC-05)
- [ ] T005 Manual checks, the user guide, D-174, Q185, roadmap (AC-05)

## Group 4 — Check
- [ ] T006 `mvn -o verify`; `viewer-check.mjs` twice and `tui-tmux-check.py` on the native binary on Linux (AC-05)
- [ ] T007 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002 |
| AC-02 | T001, T002 |
| AC-03 | T001, T002 |
| AC-04 | T001, T003 |
| AC-05 | T004, T005, T006, T007 |
