# Tasks 115 — The browser view's menu and header

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-08

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Code
- [x] T001 `index.html` and `app.css`: header, menu, content, composer with icon buttons (AC-01, AC-02, AC-03, AC-05)
- [x] T002 `app.js`: menu toggle, the watch link's status from events, the control link's status, the shortcut hint (AC-02, AC-03, AC-04)
- [x] T003 `BrowserControl.state()` and `StatusLine.plain`: `status` (AC-04)

## Group 2 — Tests
- [x] T004 `SessionViewerTest` (sinks, no inline script); `TuiBrowserControlTest.theStateCarriesTheStatusItems` (AC-04, AC-05)
- [x] T005 `viewer-check.mjs` with the native binary; the control link in Chromium at wide and narrow sizes (AC-01 to AC-04)
- [x] T006 WebKit on macOS with the native binary (`viewer-check.mjs --browsers webkit`) (AC-01 to AC-03)
- [x] T009 Safari on the Mac, by the user: safaridriver needs the desktop session (AC-01 to AC-03): verified by the user, 2026-12-09

## Group 3 — Docs
- [x] T007 User guide, D-150, Q161, roadmap (AC-06)

## Group 4 — Check
- [x] T008 CI green

## Coverage

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005, T006, T009 |
| AC-02 | T001, T002, T005, T006, T009 |
| AC-03 | T001, T002, T005, T006, T009 |
| AC-04 | T002, T003, T004, T005 |
| AC-05 | T001, T004 |
| AC-06 | T007 |
