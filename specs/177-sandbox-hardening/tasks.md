# Tasks 177 — Sandbox hardening

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-13

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 [P] `ChildSandboxTest`: the widened home list in both profiles and a Linux child that reads none of it; deny-listed workspace files hidden, git's exception, `.git` kept, the cap; `reads` given back read-only (AC-01, AC-02, AC-03, AC-06)
- [x] T002 [P] `ToolDefinitionTest` and `BuildOperationsTest`: `reads` checks and the hint (AC-03, AC-04, AC-06)
- [x] T003 [P] `AgentsTest`/`CustomAgentTest`, `SkillsTest`, `FunctionsTest`: others-writable or foreign files and folders refused, a `chmod` reloads (AC-05, AC-06)
- [x] T004 [P] Canaries in the security world and `ESC-07` (AC-06)
- [x] T005 Run them and see each fail (AC-06)

## Group 2 — Fixes
- [x] T006 `ChildSandbox`: `HOME_HIDDEN`, the deny list in `Policy`, `Reads`, per-run hidden paths in bubblewrap and Seatbelt; `Session` passes `files.deny` (AC-01, AC-02, AC-03)
- [x] T007 `ToolDefinition` `reads`, `BuildOperations` grants and hint, git's grants (AC-02, AC-03, AC-04)
- [x] T008 `UserFiles` and the three loaders (AC-05)
- [x] T009 The tests pass; native smoke `--security` on Linux (AC-06)

## Group 3 — Docs
- [x] T010 `docs/threat-model.md` and `ThreatModelTest` (fixed follow-ups); `docs/security-suites.md` (AC-07)
- [x] T011 `docs/user-guide.md`, `docs/extensions.md` (AC-04, AC-07)
- [x] T012 D-213, Q224, roadmap (AC-07)

## Group 4 — Checks
- [x] T013 `mvn test` on the changed modules and lint
- [x] T014 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T006 |
| AC-02 | T001, T006, T007 |
| AC-03 | T001, T002, T006, T007 |
| AC-04 | T002, T007, T011 |
| AC-05 | T003, T008 |
| AC-06 | T001–T005, T009 |
| AC-07 | T010, T011, T012, T014 |
