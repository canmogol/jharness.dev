# Tasks 154 — No keys lost when a question appears

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-12

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Cause and failing tests
- [x] T001 Find the cause: the `/answer` watcher dropped keys the prompt hadn't read, and keys typed after the answer (AC-01, AC-02)
- [x] T002 `TerminalPrompter.beforeAsk` hook; `TuiLiveTest` tests for keys typed as the question takes the prompt and right after the answer, failing on the old code (AC-01, AC-02)
- [x] T003 `TuiLiveTest` test for keys typed during a `/switch` subagent's turn around its question, failing on the old code (AC-04)

## Group 2 — Fix
- [x] T004 `EscWatcher` keeps keys, takes pending keys on pause, skips escape sequences, hands them on at its end (AC-02, AC-03)
- [x] T005 `Tui.typedAhead` and `readPrompt`'s `runMacro`; `Talking` passes it to every watcher; `/switch` starts its watcher before `attend()` (AC-01, AC-04)
- [x] T006 [P] `EscWatcherTest` (AC-02, AC-03)

## Group 2b — Typed-ahead Enter doesn't send (user, 2026-12-12)
- [x] T010 Test first: `now fix the tests` and Enter during a switched-to subagent's turn send nothing, the prompt holds the text, one Enter sends it once; the after-answer test presses Enter itself (AC-06)
- [x] T011 `Tui.typedAheadText`, the restored text and the dim line; the watcher takes waiting keys when it stops (AC-02, AC-06)

## Group 3 — Docs and checks
- [x] T007 User guide, manual checks run log, D-190, Q201, roadmap (AC-05)
- [x] T008 The old test 200 times, also under CPU load; full `mvn -q -pl jharness-cli -am test`; `tui-tmux-check.py` on the native binary (AC-05)
- [x] T009 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T005 |
| AC-02 | T001, T002, T004, T006, T011 |
| AC-03 | T004, T006 |
| AC-04 | T003, T005 |
| AC-05 | T007, T008, T009 |
| AC-06 | T010, T011 |
