# Tasks 112 — A rule under each sent message

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-08

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Code
- [x] T001 `AboveWriter`: the waiting rule, spent by the next text on either path (AC-01, AC-02)
- [x] T002 `Tui`: set it after each sent line on a live terminal; drop it after a command (AC-01 to AC-03)
- [x] T003 `AboveWriterTest`: once, before the first text; above the prompt; dropped and replaced (AC-01, AC-02)

- [x] T008 `TuiReader.statusDrawn`: no stale copy of the prompt's line when the status area changes size (AC-05)

## Group 2 — Checks
- [x] T004 `tui-tmux-check.py`: the line under the sent message after the reply, one line while waiting with typing; passes on the VPS (AC-01, AC-02, AC-05)
- [ ] T005 The tmux and PTY checks on the Mac (AC-01 to AC-03)

## Group 3 — Docs
- [x] T006 User guide, manual checks, D-146, Q157, roadmap (AC-04)

## Group 4 — Check
- [ ] T007 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003, T004, T005 |
| AC-02 | T001, T002, T003, T004 |
| AC-03 | T002, T005 |
| AC-04 | T006 |
| AC-05 | T004, T005, T008 |
