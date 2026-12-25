# Tasks 221 — Code without its opening line

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-25

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests first
- [x] T001 [P] What runs, and what doesn't, without an opening line, run red (AC-01, AC-02)
- [x] T002 [P] Two reminders, counted again after a run; `no_action`, in a subagent too, run red (AC-03, AC-04)
- [x] T003 [P] Headless exit code and text in three formats, run red (AC-05)

## Group 2 — Build
- [x] T004 `JsBlocks` (AC-01, AC-02)
- [x] T005 The loop, the stop reason, subagents and automatic turns (AC-03, AC-04)
- [x] T006 Headless output (AC-05)
- [x] T007 Events, schema, terminal, log and viewer (AC-06)

## Group 3 — Docs and checks
- [x] T008 User guide, `docs/api.md`, D-265, roadmap (AC-07)
- [x] T009 Full verify and static checks on Linux (AC-01 to AC-06)
- [ ] T010 macOS, terminal and browser checks (AC-06)
- [ ] T011 CI green

## Group 4 — Review findings
- [x] T012 Only the methods of `api.d.ts` count, in blocks that could be JavaScript, run red (AC-02, AC-03)
- [x] T013 Any call above a lone closing fence runs or gets a reminder; `fn.NAME(` counts, run red (AC-01, AC-04)
- [x] T014 Only lines that read as words are left out above the code, run red (AC-02)
- [x] T015 A hook draft that names an `api` call gets no reminder, run red (AC-03)
- [x] T016 Spec and D-265 say what is built (AC-07)
- [x] T017 Full verify and static checks on Linux (AC-01 to AC-06)
- [ ] T018 Second review: any label but another language's, stray fences, saved functions in blocks, calls in inline code, run red; full verify on Linux (AC-02 to AC-04)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T004, T013 |
| AC-02 | T001, T004, T012, T014, T018 |
| AC-03 | T002, T005, T012, T015, T018 |
| AC-04 | T002, T005, T013, T018 |
| AC-05 | T003, T006 |
| AC-06 | T007, T010 |
| AC-07 | T008, T016 |
