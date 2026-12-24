# Tasks 231 — Undo names every change of yours

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-24

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 Tests for a change before a move, by the api and by a code rename, run red (AC-01, AC-02)
- [x] T002 Tests for a change between turns, run red (AC-03, AC-04, AC-05, AC-06)
- [x] T003 Test for a change to a file created and deleted in one turn, run red (AC-07)

## Group 2 — Fixes
- [x] T004 The mark goes with a move (AC-01, AC-02)
- [x] T005 The comparison between turns and the hint (AC-03, AC-04, AC-05, AC-06)
- [x] T006 The note (AC-07)

## Group 3 — Docs and checks
- [x] T007 User guide, roadmap (AC-08)
- [x] T008 Tests of the touched modules and those above them, SpotBugs, lint on Linux (AC-01 to AC-07)
- [x] T009 CI green

## Group 4 — Review findings
Each with its test first, run red.
- [x] T010 Text is followed through moves of later turns; the file that holds it is named (AC-01, AC-03)
- [x] T011 A later turn's missing copy stops no undo (AC-03, AC-06)
- [x] T012 The hint only where it can hold, worded as "may" (AC-05)
- [x] T013 Changed permission bits don't go along with a move (AC-02, AC-04)
- [x] T014 The note says "wasn't saved"; a copy by write and delete is under "What remains" (AC-07)
- [x] T015 A change lost in one turn holds no later turn back (AC-07)
- [x] T016 The user guide says when a saved copy goes unnamed (AC-08)
- [x] T017 `UndoModelTest`: random sequences; an undo that runs loses no text of the user's (AC-01 to AC-04)
- [x] T018 A move that can't remove the old file is taken back; when it can't be, both files hold the text, for a code rename too (AC-02)
- [x] T019 Tests that name a saved text after the first one came back, and an older file both changed and the agent deleted; failed moves in `UndoModelTest` (AC-02, AC-03)
- [x] T020 The guide and the spec say how a forced undo that stopped part way is finished (AC-04, AC-08)
- [x] T021 A move never overwrites a file that appeared at the new name; one taken back leaves no record and says why (AC-02)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T004, T010, T017 |
| AC-02 | T001, T004, T013, T017, T018, T019, T021 |
| AC-03 | T002, T005, T010, T011, T017, T019 |
| AC-04 | T002, T005, T013, T017, T020 |
| AC-05 | T002, T005, T012 |
| AC-06 | T002, T005, T011 |
| AC-07 | T003, T006, T014, T015 |
| AC-08 | T007, T016, T020 |
