# Tasks 198 — More built-in themes

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-15

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Licenses and colors
- [x] T001 Each theme's LICENSE read in its repository and package; the plan's licenses table; FlatUI held back (AC-01)
- [x] T002 Ten theme files from the published theme JSON, contrast adjusted and noted in `source` (AC-02, AC-03)

## Group 2 — Wiring
- [x] T003 `UiSettings.THEMES` (AC-04)
- [x] T004 [P] Stylesheet rules and the Theme select's options (AC-05)

## Group 3 — Tests
- [x] T005 `ThemesTest`: kinds, roles, contrast and a value from each new theme (AC-02, AC-03, AC-06)
- [x] T006 `ThemeStyleTest` and `TuiTest`: stylesheet, picker, `/theme`'s list and Tab (AC-04, AC-05, AC-06)
- [x] T007 `viewer-check.mjs` picks every built-in theme; screenshots of two dark and two light (AC-05, AC-06)

## Group 4 — Docs and checks
- [x] T008 User guide (table, syntax changes, contrast, credits, not affiliated), README if it lists themes, `docs/manual-checks.md`, roadmap (AC-07)
- [x] T009 `mvn verify` on the touched modules; `/theme` and Tab in tmux (AC-04, AC-06)
- [x] T010 `viewer-check.mjs` on Linux and macOS (AC-05, AC-06)
- [x] T011 CI green (AC-06)

## Group 5 — Review fixes
- [x] T012 R1 to R3: the makers' own themes credited as theirs, Darcula Darker not affiliated with JetBrains; `ThemesTest` (AC-07)
- [x] T013 R4: text 4.5:1 on the card in every theme; the Solarized texts moved; `ThemesTest`, `viewer-check.mjs` (AC-08)
- [x] T014 R5: `THIRD-PARTY-NOTICES.md`, the guide's link, `package.sh` and `release-check.sh` (AC-08)
- [x] T015 CI green after the fixes (AC-06, AC-08)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T002, T005 |
| AC-03 | T002, T005 |
| AC-04 | T003, T006, T009 |
| AC-05 | T004, T006, T007, T010 |
| AC-06 | T005, T006, T007, T009, T010, T011 |
| AC-07 | T008, T012 |
| AC-08 | T013, T014, T015 |
