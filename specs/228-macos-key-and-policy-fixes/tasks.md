# Tasks 228 — macOS: keys out of a build's sight, and protected names in every spelling

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-23

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests first
- [x] T001 What macOS can block, and which names APFS, HFS+ and exFAT take for one, measured (AC-01, AC-04)
- [x] T002 [P] `ProcessBlockTest`, `MainProcessBlockTest`, `OutsideProcessesTest`, `ESC-10` (AC-01, AC-02, AC-03)
- [x] T003 [P] `SpellingPolicyTest`, `SpellingApiTest`, cases in `HostApiCodeTest` and `GitSwitchUpdateTest` (AC-04, AC-05, AC-06)
- [x] T004 [P] The keychain and key folders in `HomeCredentialsPolicyTest`, `ToolDefinitionTest` and `MountsTest` (AC-07)
- [x] T005 [P] `SessionTempTest`, `MainEndingTest`, `PathSwapApiTest` (AC-08, AC-10)

## Group 2 — The fixes
- [x] T006 `ProcessBlock`, called first in `main` (AC-01)
- [x] T007 `Spelling` in the file policy, deny list, tools, instruction files and git (AC-04, AC-05, AC-06)
- [x] T008 `.jharness` made at the start on HFS+ and exFAT (AC-04)
- [x] T009 Hidden places and mounts (AC-07)
- [x] T010 `Ending`, `Opening`, `SessionTemp`, `deleteTree` (AC-08, AC-10)

## Group 3 — Docs and checks
- [x] T011 Threat model, security suites, user guide, roadmap row (AC-09)
- [x] T012 Test suites on Linux and macOS (AC-01–AC-10)
- [x] T013 The native binary on macOS (AC-01, AC-04, AC-08)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T006, T012, T013 |
| AC-02 | T002, T012 |
| AC-03 | T002, T012 |
| AC-04 | T001, T003, T007, T008, T012, T013 |
| AC-05 | T003, T007, T012 |
| AC-06 | T003, T007, T012 |
| AC-07 | T004, T009, T012 |
| AC-08 | T005, T010, T012, T013 |
| AC-09 | T011 |
| AC-10 | T005, T010, T012 |
