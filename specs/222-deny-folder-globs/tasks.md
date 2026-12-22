# Tasks 222 — A denied folder denies what it holds

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-22

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests first
- [ ] T001 `DenyListFolderTest` and `FilePolicyTest`: paths in a denied folder, neighbours, `a/*`, mounts, links; seen failing (AC-01, AC-02)
- [ ] T002 [P] Agreement test: calls by name, Java search, rg, the sandbox's walk, git output (AC-03)
- [ ] T003 [P] `ChildSandboxTest`: a `reads` glob gives back no more than before (AC-04)

## Group 2 — The fix
- [ ] T004 `DenyList.denied` tests the folders above; `only` keeps the exact match (AC-01, AC-02, AC-04, AC-05)
- [ ] T005 Spellings, as Q-1 is answered (AC-03)

## Group 3 — Docs and checks
- [ ] T006 D-255, Q266, threat model T-10, user guide, roadmap row (AC-07)
- [ ] T007 `mvn verify` on the four modules and the docs tests (AC-01–AC-05, AC-07)
- [ ] T008 macOS run (AC-03, AC-06)
- [ ] T009 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T004 |
| AC-02 | T001, T004 |
| AC-03 | T002, T005, T008 |
| AC-04 | T003, T004 |
| AC-05 | T004, T007 |
| AC-06 | T008 |
| AC-07 | T006, T007 |
