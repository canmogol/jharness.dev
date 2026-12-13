# Tasks 174 — Collapsible menu sections in the browser view

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-13

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Page
- [x] T001 View and Session as `<details data-section>`, every section named; `#busy` in the header (AC-01, AC-04)
- [x] T002 `jharnessSections`, `section()`, the plugins pane's sections, `closeSections()` on Reset to defaults; the waiting count on Agents (AC-02, AC-03)
- [x] T003 The dictation key's field in Settings' Dictation section; its key and `jharness.sections` in `jharnessResetKeys('prefs')` (AC-05)
- [x] T004 [P] The cog icon (AC-06)
- [x] T011 The Todos panel: `jharnessTodoGroups`, a collapsible list per running agent, the Agent filter, icon buttons (AC-09)

## Group 2 — Tests
- [x] T005 `ViewerMenuSectionsTest`; `ViewerSettingsTest`, `ViewerDictationTest` and `ViewerTodoListTest` updated (AC-01–AC-06, AC-09)
- [x] T006 viewer-check: sections opened before use; the `menu` check; the dictation and plugins checks for the moves (AC-01–AC-07)
- [x] T013 Text width in Settings: `jharnessTextStyle`'s width, `--text-width`, `jharness.width` in the reset; unit tests and viewer-check's text and settings checks (AC-10)
- [x] T012 viewer-check: the Todos panel in the agents check, with screenshots in both themes (AC-09)
- [x] T007 viewer-check on Linux in Chromium, Firefox and WebKit; screenshots closed and open in Dracula and Solarized Light (AC-07)

## Group 3 — Docs and checks
- [x] T008 User guide, `docs/manual-checks.md` (checks and a results row), D-210, Q221, roadmap (AC-08)
- [x] T009 `mvn test` on the changed modules
- [x] T010 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005, T006, T007 |
| AC-02 | T002, T005, T006, T007 |
| AC-03 | T002, T005, T006, T007 |
| AC-04 | T001, T005, T006 |
| AC-05 | T003, T005, T006, T007 |
| AC-06 | T004, T005, T007 |
| AC-07 | T006, T007 |
| AC-08 | T008, T010 |
| AC-09 | T011, T005, T012, T007 |
| AC-10 | T013, T007 |
