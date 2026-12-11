# Tasks 142 — Font, size and line spacing in the browser view

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-11

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [x] T001 `ViewerTextStyleTest`: `jharnessTextStyle`'s defaults, values and fallbacks, the menu's options, rem sizes and monospace code in `app.css`, storage and safe setting in `app.js` (AC-01, AC-02, AC-03, AC-04, AC-05)

## Group 2 — Browser view
- [x] T002 The Font, Size and Line spacing selects in `index.html` (AC-01, AC-02, AC-03)
- [x] T003 `jharnessTextStyle`, the stored choices and the root properties in `app.js` (AC-04, AC-05)
- [x] T004 Root size, body font and line height from the properties; rem font sizes; code's own stack and line height in `app.css` (AC-01, AC-02, AC-03, AC-04)

## Group 3 — Docs and checks
- [x] T005 The text check in `viewer-check.mjs`, and the plugins check at Largest (AC-06)
- [x] T006 Manual checks, the user guide, D-177, Q188, roadmap (AC-06)

## Group 4 — Check
- [x] T007 `mvn -o verify`; `viewer-check.mjs` twice and `tui-tmux-check.py` on the native binary on Linux (AC-06)
- [ ] T008 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T004 |
| AC-02 | T001, T002, T004, T005 |
| AC-03 | T001, T002, T004 |
| AC-04 | T001, T003, T004 |
| AC-05 | T001, T003 |
| AC-06 | T005, T006, T007, T008 |
