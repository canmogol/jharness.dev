# Tasks 127 — Syntax highlighting in the TUI and the browser view

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-09

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests first
- [x] T001 `highlight-vectors.json`; `HighlighterTest`: vectors in Java and GraalJS, line by line, hostile and oversized input, spans in the browser (AC-01, AC-02, AC-03)
- [x] T002 `ThemesTest`: syntax contrast of every built-in theme, user-theme fallbacks; `ThemeStyleTest`: stylesheet values, default pair contrast, TUI colors, hostile text, the cap (AC-03, AC-04, AC-05, AC-06)

## Group 2 — Scanner and themes
- [x] T003 `Highlighter.java` and `highlight.js` (AC-01, AC-02, AC-03)
- [x] T004 [P] Syntax roles in `Theme` and the built-in theme files, with sources (AC-05, AC-06)

## Group 3 — Views
- [x] T005 [P] TUI: `Styler` codes and highlighted lines (AC-04)
- [x] T006 [P] Browser view: `highlight.js` served and registered, `markdown.js` call, stylesheet, `app.js` for user themes; `SessionViewerTest` (AC-04, AC-06)

## Group 4 — Docs and checks
- [x] T007 User guide, manual checks, `viewer-check.mjs`, D-162, Q173, roadmap (AC-07)
- [x] T008 `viewer-check.mjs` in Chromium, Firefox and WebKit; `tui-tmux-check.py` and a highlighted reply in tmux (AC-04)

## Group 5 — Check
- [ ] T009 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003 |
| AC-02 | T001, T003 |
| AC-03 | T001, T002, T003 |
| AC-04 | T002, T005, T006, T008 |
| AC-05 | T002, T004 |
| AC-06 | T002, T004, T006 |
| AC-07 | T007 |
