# Tasks 156 — Drop SonarCloud and fix its findings

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-12

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Sonar out
- [x] T001 Delete the `sonar` job from `build.yml` and `secrets: inherit` from `ci.yml` and `ci-macos.yml` (AC-01)
- [x] T002 Delete the `sonar.*` properties and `sonar-maven-plugin` from `pom.xml`; keep coverage (AC-01)

## Group 2 — Pinned actions
- [x] T003 `scripts/action-pins-test.py` and `scripts/action-pins.py`; fails on master's `.github` (AC-03)
- [x] T004 Resolve each action's release to its commit and pin every `uses:` with `# vX.Y.Z` (AC-02)
- [x] T005 The `action pins` step in the `lint` job (AC-03)
- [x] T006 Dependabot covers `/.github/actions/*` (AC-04)

## Group 3 — Code findings (each test first)
- [x] T007 [P] `HookTest.aHookThatFailsItsCheckLeavesNoIsolateBehind`, then `HookRunner` closes an isolate it doesn't keep (AC-05)
- [x] T008 [P] `EgressProxyTest.aUnixSocketThatCannotBeBoundIsClosed`, then `serveUnix` closes on a failed bind (AC-06)
- [x] T009 [P] `ContextProbeTest.anInterruptStopsTheWaitAndIsKept`, then the interrupt is restored (AC-07)
- [x] T010 [P] `SystemOneReviewerTest.timeoutsAreKnownByType`, then `instanceof` (AC-08)
- [x] T011 JVM tests of the changed modules; a native build (AC-05 to AC-08)

## Group 4 — Docs and checks
- [x] T012 `CLAUDE.md`, `CONTRIBUTING.md`, D-192, Q203, roadmap (AC-09)
- [x] T013 CI green (AC-01 to AC-08)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T013 |
| AC-02 | T004, T013 |
| AC-03 | T003, T005, T013 |
| AC-04 | T006 |
| AC-05 | T007, T011 |
| AC-06 | T008, T011 |
| AC-07 | T009, T011 |
| AC-08 | T010, T011 |
| AC-09 | T012 |
