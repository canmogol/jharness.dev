# Tasks 234 — Fixes from the 0.0.5 release test

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-26

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Settings
- [x] T001 Tests first: a bad `files.deny` glob in each file, trusted or not, in `-p` and the terminal UI (AC-01)
- [x] T002 The check when settings are read; every form of a valid glob is valid (AC-01, AC-02)
- [x] T003 [P] `languageServers` globs, `files.mounts` with a NUL character (AC-03)

## Group 2 — Stopped git calls
- [x] T004 Tests first: Esc during `switch` and `restore`, in a subagent, after a git call, before git began (AC-04, AC-05)
- [x] T005 What a stopped call left, by its own lookups after git has ended (AC-04)
- [x] T006 The notice, `turn.completed`, the conversation, `-p` (AC-04, AC-05)
- [x] T007 `/diff` in the terminal and the browser (AC-06)

## Group 3 — Esc during a restore
- [x] T008 Tests first: Esc while copies are saved, and after git has begun (AC-07, AC-08)
- [x] T009 The interrupted save; stamps instead of a second read; late hashes (AC-07, AC-08)
- [x] T010 Times before and after with 400 files of 3 MB (AC-07, AC-08)

## Group 4 — The smaller ones
- [x] T011 [P] The hint for each system (AC-09)
- [x] T012 [P] Case renames, with tests that use the disk's own behaviour on macOS (AC-10)
- [x] T013 [P] `install.sh` and its check (AC-11)

## Group 5 — Docs and checks
- [x] T014 User guide, `docs/testing`, roadmap (AC-12)
- [x] T015 Full verify and the static checks on Linux (AC-01 to AC-12); one failure, `SessionChaosTest.refusedConnection`, is in code this spec doesn't touch and didn't come again in 150 runs
- [ ] T016 CI green; the Mac checks in `plan.md` (AC-04, AC-09, AC-10)

## Group 6 — Review findings
- [x] T017 `/undo` after another spelling of a renamed file (AC-10)
- [x] T018 Tests for the stamp's times, the interrupt right before git's start and the question right before a rename (AC-04, AC-08, AC-10)
- [x] T019 Nothing of a failed save stays, and no failure hides a stop (AC-04, AC-07)
- [x] T020 What a stopped `pull` may have fetched (AC-04)
- [x] T021 Undoing several turns that changed a file under both names; words that blame no one (AC-10)

## Measured (T010)

400 files of 3 MB, all changed, `restore` of the workspace, on the same Linux machine:

| Esc comes | Before | After |
| --- | --- | --- |
| 3 s after the first copy | 16.3 s | 0.1 s |
| 0.7 s after git began | 11.7 s | 0.3 s |

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002 |
| AC-02 | T002 |
| AC-03 | T003 |
| AC-04 | T004, T005, T006, T016, T018, T019, T020 |
| AC-05 | T004, T006 |
| AC-06 | T007 |
| AC-07 | T008, T009, T010, T019 |
| AC-08 | T008, T009, T010, T018 |
| AC-09 | T011, T016 |
| AC-10 | T012, T016, T017, T018, T021 |
| AC-11 | T013 |
| AC-12 | T014 |
