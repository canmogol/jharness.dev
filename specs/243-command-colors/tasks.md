# Tasks 243 — Colors in the rest of the slash commands

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-27

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests first
- [x] T001 Each command's colors, in all its forms, with a theme whose roles all differ (AC-01, AC-02, AC-07)
- [x] T002 [P] All seven with `NO_COLOR`: no color, the same words; the same line breaks in a wide and a narrow window (AC-03, AC-04)
- [x] T003 [P] Hostile names and messages; whole links in a narrow window (AC-05, AC-06)

## Group 2 — Code
- [x] T004 Lines in pieces, their painting, cells of a table (AC-01, AC-03, AC-05)
- [x] T005 `/checks`, `/lsp` (AC-01, AC-02)
- [x] T006 `/network`, `/processes` (AC-01, AC-02)
- [x] T007 `/plugins`, `/reviewer` (AC-01, AC-02)
- [x] T008 `/view` (AC-01, AC-06, AC-07)

## Group 3 — Docs and checks
- [x] T009 The seven commands in tmux with a dark and a light theme, and their words against the build from `master` (AC-01, AC-03, AC-04)
- [x] T010 User guide, architecture, roadmap (AC-08)
- [x] T011 CI green (AC-01 to AC-08)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T004 to T009, T011 |
| AC-02 | T001, T005, T006, T007 |
| AC-03 | T002, T004, T009 |
| AC-04 | T002, T009 |
| AC-05 | T003, T004 |
| AC-06 | T003, T008 |
| AC-07 | T001, T008 |
| AC-08 | T010 |
