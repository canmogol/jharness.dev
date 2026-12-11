# Tasks 146 — A Settings panel in the browser view

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-11

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [x] T001 `ViewerSettingsTest`: the menu/panel split, the gear and dialog markup and wiring, notes and sections, `jharnessResetKeys`, styles and safety; `ViewerTextStyleTest` and `ThemeStyleTest` find the selects in the panel (AC-01, AC-02, AC-03, AC-04, AC-05)

## Group 2 — Browser view
- [x] T002 The gear in the header and the Settings dialog with its sections, notes and reset buttons in `index.html` (AC-01, AC-02, AC-03)
- [x] T003 Opening, focus, the Tab round, Esc, Close and the backdrop; `jharnessResetKeys` and the two resets in `app.js` (AC-02, AC-04, AC-05)
- [x] T004 The panel's styles from the theme, phone width and scrolling in `app.css` (AC-05)

## Group 3 — Docs and checks
- [x] T005 `pickSetting` for the older checks and the settings check in `viewer-check.mjs` (AC-06)
- [x] T006 Manual checks, the user guide, D-181, Q192, roadmap (AC-06)

## Group 4 — Check
- [x] T007 `mvn -o verify`; `viewer-check.mjs` twice and `tui-tmux-check.py` on the native binary on Linux (AC-06)
- [ ] T008 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002 |
| AC-02 | T001, T002, T003, T005 |
| AC-03 | T001, T002 |
| AC-04 | T001, T003, T005 |
| AC-05 | T001, T003, T004, T005 |
| AC-06 | T005, T006, T007, T008 |
