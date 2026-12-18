# Tasks 202 — Flaky tests fixed at the cause

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-18

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Find them
- [x] T001 List every test that failed on CI and passed in the same run or on another target, from the runs' attempts and job logs (AC-01–AC-05)

## Group 2 — Production causes, regression test first
- [x] T002 [P] `EgressProxyTest#closingNeverAnswersTheConnectionsItCuts`, then `EgressProxy`: no answer once closing, upstream sockets closed first; the old test's sleep replaced by a wait for the connections' threads (AC-01, AC-07)
- [x] T003 [P] `PortForwardTest#closeReturnsOnlyOnceThePortIsFree`, then `PortForward.close()` waits for the accepting thread (AC-02)
- [x] T004 [P] `LanguageServersTest#aStartStillRunningWhenTheSessionClosesLeavesNothing`, then `LanguageServers.close()` waits for a running start and `LspServer.attach` kills a stopped server's process (AC-03)

## Group 3 — Test causes
- [x] T005 `ModelHelperTest`: the fake on OS pipes; the timing checks from the fake's stamps and the request order; `ModelHelper.pendingRequests()`; the starting-thread check waits on the calibration instead of a sleep (AC-04, AC-07)
- [x] T006 [P] `scripts/differential.py`: the `tui` run waits for each turn's display; the `limits` heap step fills 4 MB arrays (AC-05)
- [x] T007 [P] `nightly.yml`: the runners' global git filters removed before the stream; one download per stream (AC-05)

## Group 4 — CI report
- [x] T008 `scripts/flaky-report.py` (`report`, `no-retries`) and `scripts/flaky-report-test.py` (AC-06, AC-07)
- [x] T009 `build.yml`: reports uploaded per attempt, the earlier attempts' read and reported on a later attempt; `actions: read` in `build.yml`, `ci.yml`, `ci-macos.yml`; lint runs the cases and `no-retries` (AC-06)

## Group 5 — Proof, docs and checks
- [x] T010 Repeated runs before and after each fix, under load, recorded in `plan.md` (AC-01–AC-04)
- [x] T011 `docs/testing/README.md` (row, CI jobs, "Flaky tests"), `docs/testing/differential-tests.md`, roadmap (AC-08)
- [x] T012 `mvn verify` on the touched modules with SpotBugs; the scripts' checks (AC-07)
- [ ] T013 CI green (AC-05, AC-06)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T010 |
| AC-02 | T001, T003, T010 |
| AC-03 | T001, T004, T010 |
| AC-04 | T001, T005, T010 |
| AC-05 | T001, T006, T007, T013 |
| AC-06 | T008, T009, T013 |
| AC-07 | T002, T005, T008, T012 |
| AC-08 | T011 |
