# Tasks 130 — Resizable menu in the browser view

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-10

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [x] T001 `ViewerResizeTest`: the clamp, the stored width or the default, the handle's ARIA, keys, storage and reset, the CSS and the narrow layout (AC-01 to AC-06)
- [x] T002 `viewer-check.mjs`: drag with the mouse, the limits, no selection, reload, keys, a smaller window, double-click (AC-01 to AC-04, AC-07)

## Group 2 — Browser view
- [x] T003 `jharnessPaneWidth` and `resizable(pane, edge, key, options)` in `app.js`; the menu uses it (AC-01 to AC-05)
- [x] T004 `--pane-width`, `.resizer`, `body.resizing`, the closed and narrow menu in `app.css` (AC-01, AC-06)

## Group 3 — Docs
- [x] T005 User guide, manual checks, D-164, Q175, roadmap (AC-07)

## Group 4 — Check
- [x] T006 `mvn -o verify`; `viewer-check.mjs` in Chromium, Firefox and WebKit (AC-07)
- [x] T007 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003, T004 |
| AC-02 | T001, T002, T003 |
| AC-03 | T001, T002, T003 |
| AC-04 | T001, T002, T003 |
| AC-05 | T001, T003 |
| AC-06 | T001, T004 |
| AC-07 | T002, T005, T006, T007 |
