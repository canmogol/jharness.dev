# Tasks 141 — The main view shows only the main agent

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-11

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [x] T001 [P] `TuiTest`: a foreground subagent's start line on main, its steps and end only when followed; a subagent's diff only when followed, main's always; its question, timeout and git token notice on main; a background one's end hidden (AC-01, AC-02, AC-03, AC-04)
- [x] T002 [P] `TuiTest`: `/follow sub-1` during the main turn shows a foreground subagent's steps and diff (AC-05)

## Group 2 — Terminal
- [x] T003 `EventPrinter.subagentOnMain` replaces `backgroundEvent` for every subagent that isn't followed (AC-01, AC-03, AC-04)
- [x] T004 `/follow` of a foreground subagent during the main turn; the watch ends for a waiting question; `/help` (AC-05)

## Group 3 — Browser view
- [x] T005 `onMain` in `app.js`: start, follow-up, waiting, timeout and asked lines on **main** (AC-04, AC-06)

## Group 4 — Docs and checks
- [x] T006 The main-view check in `tui-tmux-check.py`; the **main** filter check in `viewer-check.mjs` (AC-07)
- [x] T007 User guide, manual checks, D-176, Q187, roadmap (AC-07)

## Group 5 — Check
- [x] T008 `mvn -o verify`; both scripts on the native binary on Linux (AC-07)
- [ ] T009 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003 |
| AC-02 | T001 |
| AC-03 | T001, T003 |
| AC-04 | T001, T003, T005 |
| AC-05 | T002, T004 |
| AC-06 | T005, T006 |
| AC-07 | T006, T007, T008, T009 |
