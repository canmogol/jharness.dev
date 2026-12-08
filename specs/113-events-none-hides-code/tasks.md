# Tasks 113 — `/events none` shows only the replies

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-08

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Code
- [x] T001 `Styler.replyLine` and `hideRunCode` (AC-01 to AC-03)
- [x] T002 `Tui.events(level)`, `stream`, `flushPending`; `/events` says what `none` hides (AC-01, AC-04)
- [x] T003 `StylerTest.hiddenRunCode`; `TuiTest.eventLevels` extended (AC-01 to AC-04)

- [x] T007 `Tui.flushPending` ends the reply's last line; `TuiTest.aReplyEndingWithoutANewlineEndsItsLine` (AC-06)

## Group 2 — Checks
- [x] T004 The native binary at `/events none` on the VPS and the Mac (AC-01, AC-02)

## Group 3 — Docs
- [x] T005 `/help`, README, user guide, D-147, Q158, roadmap (AC-05)

## Group 4 — Check
- [ ] T006 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003, T004 |
| AC-02 | T001, T003, T004 |
| AC-03 | T001, T003 |
| AC-04 | T002, T003 |
| AC-05 | T005 |
| AC-06 | T007 |
