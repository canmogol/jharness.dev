# Tasks 230 — One folder at two paths, one name in two spellings

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-24

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests first
- [x] T001 `RealPathTest`, `SecondPathPolicyTest`, `SecondPathApiTest`, `SecondPathSandboxTest`; `MountsTest`, `ExecutablesTest`, `SessionLogTest` (AC-01, AC-02, AC-03, AC-04, AC-05)
- [x] T002 `OtherSpellingsTest`, `GitNetworkTest#aPullLosesNothingToAnotherSpelling` (AC-06, AC-07, AC-08, AC-09)
- [x] T003 `REPO-17` and `ESC-11` in the security suite (AC-01, AC-02, AC-06, AC-07)

## Group 2 — The fixes
- [x] T004 `RealPath`, in the workspace, the file policy, trust, session logs and mounts (AC-01, AC-02, AC-03, AC-05)
- [x] T005 The same for processes and programs (AC-04)
- [x] T006 Names the disk takes for one, before `switch`, `update` and `pull` (AC-06, AC-07, AC-08)

## Group 3 — Docs and checks
- [x] T007 User guide, threat model, security suites, roadmap (AC-10)
- [x] T008 Tests of every module on Linux, the touched ones on macOS (AC-01, AC-02, AC-03, AC-04, AC-05, AC-06, AC-07, AC-08, AC-09)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003, T004, T008 |
| AC-02 | T001, T003, T004, T008 |
| AC-03 | T001, T004, T008 |
| AC-04 | T001, T005, T008 |
| AC-05 | T001, T004, T008 |
| AC-06 | T002, T003, T006, T008 |
| AC-07 | T002, T003, T006, T008 |
| AC-08 | T002, T006, T008 |
| AC-09 | T002, T008 |
| AC-10 | T007 |
