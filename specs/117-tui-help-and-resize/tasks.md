# Tasks 117 — `/help` wraps at word boundaries; a narrower window leaves no stale prompt lines

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-08

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Code
- [x] T001 `Tui.wrapHelp` and `help()`; `/help` and Tab on `/` use it; `TuiTest.helpWrapsAtWordBoundaries` (AC-01)
- [x] T002 `TuiReader` erases below the prompt before JLine redraws on a resize; `keepRoomForStatus` without the line feed (AC-02, AC-03)
- [x] T003 `Tui.lineOpen`; `TuiTest.noBlankLineAfterAReplyWithoutANewline`, failing before the fix (AC-04)

## Group 2 — Checks
- [x] T004 `tui-tmux-check.py`: one prompt and one thin line after each resize, a width-only shrink, `/help` at the narrow width (AC-01, AC-02, AC-05)
- [ ] T005 `tui-tmux-check.py` and the F-10 steps with the native binary on the VPS and the Mac (AC-01 to AC-03)

## Group 3 — Docs
- [x] T006 Roadmap, D-151, Q162, findings F-08 and F-10 (AC-05)

## Group 4 — Check
- [ ] T007 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T004, T005 |
| AC-02 | T002, T004, T005 |
| AC-03 | T002, T005 |
| AC-04 | T003 |
| AC-05 | T004, T006 |
