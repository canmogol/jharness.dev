# Tasks 129 — Prompt history per project

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-10

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [x] T001 `ProjectHistoryTest`: two workspaces get their own 0600 history under `projects/<folder>/`, new folders 0700, a line from one isn't in the other, the trust answer isn't history, `~/.jharness/history` isn't created, read or changed; an existing loose file is tightened (AC-01, AC-02, AC-03, AC-04)

## Group 2 — TUI
- [x] T002 `Tui.historyFile`, private folders in the `Tui` constructor, `Main.interactive` passes the project's file (AC-01, AC-02, AC-03, AC-04)

## Group 3 — Docs
- [x] T003 User guide (TUI history bullet, troubleshooting row, `~/.jharness` table), manual checks, D-163, Q174, roadmap (AC-05)

## Group 4 — Check
- [x] T004 `mvn -o verify -DskipNative`; `tui-tmux-check.py` with the native binary; Up in tmux across two projects (AC-03, AC-05)
- [ ] T005 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002 |
| AC-02 | T001, T002 |
| AC-03 | T001, T002, T004 |
| AC-04 | T001, T002 |
| AC-05 | T003, T004, T005 |
