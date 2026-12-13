# Tasks 161 — Threat model

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-13

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Survey
- [x] T001 Read the constitution, the security decisions, `SECURITY.md`, `docs/security-suites.md` and `SecuritySuite`; list every module's test methods (AC-01)

## Group 2 — Gap tests
- [x] T002 [P] `HookTest#aUserHookOthersCanWriteIsRefused` and `CommandTest#aUserCommandOthersCanWriteIsRefused`, failing with the check removed (AC-04)
- [x] T003 [P] `SessionViewerTest#theCspRunsOnlyThePagesOwnFiles` and `#itListensOnTheLoopbackAddressOnly`, the latter failing when bound to all addresses (AC-04)
- [x] T004 [P] `ArchitectureTest`'s `TLS checks` rule with its cases in `rulesCatchViolations` (AC-04)
- [x] T005 [P] `WorkflowSafetyTest`: permissions, no `pull_request_target`, no `github.*` in `run:` blocks, and its own scan case (AC-04)

## Group 3 — Document and check
- [x] T006 `docs/threat-model.md`: assets, boundaries, attackers, threats with tests, gaps and follow-ups (AC-01, AC-02)
- [x] T007 `ThreatModelTest`, with cases for each kind of rotted reference (AC-03)
- [x] T008 Links from `SECURITY.md` and `docs/security-suites.md`; D-197, Q208, roadmap (AC-05)

## Group 4 — Checks
- [x] T009 `mvn test` on the changed modules
- [ ] T010 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T006 |
| AC-02 | T006 |
| AC-03 | T007 |
| AC-04 | T002, T003, T004, T005 |
| AC-05 | T008, T010 |
