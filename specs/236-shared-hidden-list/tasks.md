# Tasks 236 — One list of linked files, and small fixes

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-26

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — What holds today
- [x] T001 The agreement test: one set of files, six places, a reason for each difference (AC-05)

## Group 2 — The list
- [x] T002 `LinkedFiles` and its tests: entries, folders, spellings, use from several threads (AC-01)
- [x] T003 `FilePolicy` asks it: calls by name, results, folders to delete (AC-01, AC-04)
- [x] T004 `ChildSandbox.Policy` carries it and `WorkspaceHides` hides it (AC-02, AC-04)
- [x] T005 One list for a session, shared with its subagents (AC-03)
- [x] T006 The agreement test again, with the linked files on the list (AC-05)

## Group 3 — Instruction files and mentions
- [x] T007 Tests first: a file, and a folder on the way, swapped for a link after the check; the links that work today (AC-07, AC-08)
- [x] T008 The open without following a link, for `HostApi`, instruction files and mentions (AC-07, AC-08)
- [x] T009 The session's policy for instruction files, at a start, a reload, a profile switch, in subfolders and for subagents (AC-06)

## Group 4 — The other fixes
- [x] T010 Test first, then the fix: a denied link to the workspace or above it (AC-09)
- [x] T011 Tests first, then the fix: a mount of the home in the settings, its notice, `/mount` with the same check (AC-10)

## Group 5 — Docs and checks
- [x] T012 User guide, threat model, `docs/testing`, roadmap (AC-11)
- [x] T013 Full verify and the static checks on Linux (AC-01 to AC-11)
- [ ] T014 CI green; the Mac checks in `plan.md` (AC-02, AC-05, AC-09, AC-10)

## Group 6 — Review findings
- [x] T015 A listed path that can't be looked at counts as there (AC-02)
- [x] T016 The agreement test's second round has only the list to go by (AC-05)
- [x] T017 A folder that can't be read is named as that, by `api.readFile` too (AC-07)
- [x] T018 A test for an instruction file that links into a mounted folder: refused, as before (AC-08)
- [x] T019 A listed link to a name that can't be leads nowhere, rather than to a closed folder (AC-02)
- [x] T020 Writes, moves and deletes name a folder that can't be read, with and without checkpoints (AC-07)
- [x] T021 D-248's "Not covered" row (AC-11)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T003 |
| AC-02 | T004, T014, T015, T019 |
| AC-03 | T005 |
| AC-04 | T003, T004, T013 |
| AC-05 | T001, T006, T014, T016 |
| AC-06 | T009 |
| AC-07 | T007, T008, T017, T020 |
| AC-08 | T007, T008, T018 |
| AC-09 | T010, T014 |
| AC-10 | T011, T014 |
| AC-11 | T012, T021 |
