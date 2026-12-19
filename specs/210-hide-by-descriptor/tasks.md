# Tasks 210 — Hidden workspace files that a child can't move out of sight

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-19

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.
The user chose P (D-247).

## Group 1 — Regression tests first
- [x] T001 `HideRaceTest`: the review's swap from a background child while runs start (Linux); fails on master (AC-01)
- [x] T002 `HideRaceTest`: the folder moved back and forth, and its mode flipped, during the walk; fails on master (AC-02)
- [x] T003 [P] `HideRaceTest`, `ChildSandboxTest`: a child renames the hidden file's folder on macOS; fails on master (AC-03)

## Group 2 — Pins and the walk
- [x] T004 `ChildSandbox.hidden` and `deniedInWorkspace`: the folders on the way, an unreadable folder hidden whole, the shared cap (AC-05, AC-06)
- [x] T005 `bubblewrapArgs`: the self-binds, read-only where the workspace is (AC-01, AC-02, AC-04)
- [x] T006 [P] `seatbeltProfile`: the literal write denies (AC-03, AC-04)

## Group 3 — Docs and checks
- [x] T007 `docs/testing/threat-model.md` (T-20, F-15 fixed, F-16 to F-18, the late-file note), the user guide's deny list, roadmap row (AC-07)
- [ ] T008 `mvn verify` on `jharness-process`, `jharness-testkit`; SpotBugs; the race tests on macOS (AC-01–AC-07)
- [ ] T009 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005, T008 |
| AC-02 | T002, T004, T005, T008 |
| AC-03 | T003, T006, T008 |
| AC-04 | T005, T006 |
| AC-05 | T004 |
| AC-06 | T004 |
| AC-07 | T007, T008 |
