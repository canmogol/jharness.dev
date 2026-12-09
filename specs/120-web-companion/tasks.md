# Tasks 120 — One answer per question across the terminal and the browser

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-09

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests first
- [x] T001 `AnswerOnceTest`: terminal after browser, browser after terminal, two browsers, never blocks; three fail on the old code (AC-01, AC-02, AC-04, AC-05)

## Group 2 — Code
- [x] T002 `TerminalPrompter` claims: tickets, the question the terminal is asking now, the terminal's own answer, late answers told who answered (AC-01, AC-02, AC-04)
- [x] T003 `SubagentRunner.answerWith` and `refusal`; `Session.answerSubagent`, `subagentAnswerRefusal`; `BrowserControl` logs late answers (AC-02, AC-03)
- [x] T004 `AnsweredBy`, `Decision.by`, `by` on `permission.decided` and `plan.decided`, `jharness log` (AC-03)
- [x] T005 `TuiBrowserControlTest`: `by` in the log, the subagent's late answer (AC-02, AC-03)

## Group 3 — Docs
- [x] T006 D-154, Q165, roadmap row, user guide (AC-06)

## Group 4 — Check
- [ ] T007 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002 |
| AC-02 | T001, T002, T003, T005 |
| AC-03 | T003, T004, T005 |
| AC-04 | T001, T002 |
| AC-05 | T001 |
| AC-06 | T006 |
