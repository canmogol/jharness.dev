# Tasks 152 — Agent names in the terminal

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-12

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [x] T001 `TuiTest.switchShowsTheEndOfTheLastReply`: the regression test, failing first: `Its last reply ended with: done` instead of the reply's last line (AC-06)
- [x] T002 [P] `TuiTest`: the named prompt, `/switch` line, status line, start and done lines; `agentNamesAndLastReplyLines` for names and cuts; the spec 026 and 072 tests updated (AC-01, AC-02, AC-03, AC-04, AC-05, AC-06)

## Group 2 — Terminal
- [x] T003 `Talking.nameOf`, `lastReplyLine`; `/switch` sets `Tui.talkingName` and the status line's label (AC-01, AC-02, AC-03, AC-04, AC-06)
- [x] T004 `Tui.promptText`, `StatusState.agentLabel` (AC-02, AC-03)
- [x] T005 `EventPrinter`: the start and done lines (AC-05)

## Group 3 — Docs and checks
- [x] T006 `tui-tmux-check.py`: `/a-tester Hi`, `/switch tester` (AC-07)
- [x] T007 User guide, manual checks, D-188, Q199, roadmap (AC-07)

## Group 4 — Check
- [x] T008 `mvn -q -pl jharness-cli -am test`; native build and `tui-tmux-check.py` on Linux (AC-07)
- [ ] T009 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T003 |
| AC-02 | T002, T003, T004 |
| AC-03 | T002, T003, T004 |
| AC-04 | T002, T003 |
| AC-05 | T002, T005 |
| AC-06 | T001, T002, T003 |
| AC-07 | T006, T007, T008, T009 |
