# Tasks 121 — Themes for the TUI and the browser view

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-09

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Themes and settings
- [x] T001 Built-in theme files from the published palettes; licenses checked (AC-01)
- [x] T002 `Theme`, `Themes`; `ThemesTest` for parsing, refusals, fallback and contrast (AC-08, AC-09, AC-10)
- [x] T003 `ui.theme`; `Settings.setUserValue` keeps the other keys and the permissions (AC-03, AC-04)

## Group 2 — TUI
- [x] T004 `Styler` codes per theme, `TermColors`, status rows, `/events all`, tables; `ThemeStyleTest` (AC-02, AC-05)
- [x] T005 `/theme`, Tab, `/help`; start notice; `TuiTest.themeCommand` (AC-04, AC-10)

## Group 3 — Browser view
- [x] T006 `session.started` `theme`/`themeColors`, `ui.theme` event (AC-07)
- [x] T007 Stylesheet rules, menu picker, `app.js` following the terminal; `ThemeStyleTest.stylesheetMatchesThePalettes`, `SessionViewerTest` (AC-06, AC-07, AC-08)
- [x] T008 `viewer-check.mjs` follows a user theme and picks Dracula; run in Chromium, Firefox and WebKit (AC-06, AC-07)

## Group 4 — Docs
- [x] T009 User guide, README and the agent's guide, manual checks, D-155, Q166, roadmap (AC-11)

## Group 5 — Check
- [ ] T010 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T004 |
| AC-03 | T003 |
| AC-04 | T003, T005 |
| AC-05 | T004 |
| AC-06 | T007, T008 |
| AC-07 | T006, T007, T008 |
| AC-08 | T002, T007 |
| AC-09 | T002 |
| AC-10 | T002, T005 |
| AC-11 | T009 |
