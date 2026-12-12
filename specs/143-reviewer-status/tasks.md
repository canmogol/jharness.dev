# Tasks 143 — Reviewer timing and /reviewer

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-11

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [x] T001 [P] `LocalReviewerTest`: a slow link's verdict, a queued review's `waitedMs`, a timeout's fields (AC-01, AC-02)
- [x] T002 [P] `SystemOneReviewerTest`: a slow server's verdict and a timeout carry `durationMs` and `inputChars`, no `waitedMs` (AC-01)
- [x] T003 [P] `ModelHelperTest`: the load's wait, the previous request's wait, a failure still tells the wait (AC-02)
- [x] T004 [P] `ReviewerStatusTest`: server and Laya lines, Laya's states, counts from the last start, median, hints (AC-03)
- [x] T005 [P] `TuiTest`: `/reviewer` off, and with a local reviewer before and after a failed review; the command list (AC-04, AC-05)

## Group 2 — Host
- [x] T006 Timing in `DecisionReviewer`, `LocalReviewer`, `SystemOneReviewer`, `ModelHelper`, `Session`; `EventTypes`, `LogFormat` (AC-01, AC-02)
- [x] T007 `ReviewerStatus`, `/reviewer` in `TuiCommands`, `CommandRouter` and the help (AC-03, AC-04, AC-05)

## Group 3 — Docs and checks
- [x] T008 The reviewer check in `tui-tmux-check.py`; manual checks (AC-06)
- [x] T009 User guide, D-178, Q189, roadmap (AC-06)

## Group 4 — Check
- [x] T010 `mvn -o verify`; `tui-tmux-check.py` and `viewer-check.mjs` on the native binary on Linux (AC-06)
- [x] T011 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T006 |
| AC-02 | T001, T003, T006 |
| AC-03 | T004, T007 |
| AC-04 | T005, T007 |
| AC-05 | T005, T007 |
| AC-06 | T008, T009, T010 |
