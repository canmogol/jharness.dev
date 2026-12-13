# Tasks 163 — Chaos tests

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-13

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Fakes
- [x] T001 `ChaosServer` and `LogCheck` in `jharness-events`' test jar (AC-01)

## Group 2 — Faults, failing tests first, then fixes
- [x] T002 `ModelChaosTest`: refused, reset, dropped before and mid-reply, early end, malformed, truncated, not HTTP, silent, stalled, endless line; fix bugs 1–3 (`IdleWatch`, retryable early end, `Sse.Lines`); `SseTest` (AC-02)
- [x] T003 `SessionChaosTest` through the proxy; fix bug 4 in the proxy and the CONNECT hint (AC-02, AC-05)
- [x] T004 [P] `EgressProxyChaosTest`; fix bug 5 (AC-05)
- [x] T005 [P] `ProcessChaosTest`; fix bug 6 (AC-03)
- [x] T006 [P] `McpChaosTest`; fix bugs 7–9 and the stdio race; `LinesTest` (AC-04)
- [x] T007 [P] `SessionLogChaosTest`; fix bug 10; `session.log_notice` registered, published by `Session`, in `LogFormat` (AC-06)
- [x] T008 [P] `FileChaosTest`: read-only workspace and file, deleted files and folders, blocked checkpoint and state (AC-06)
- [x] T009 `SubagentChaosTest`; fix bug 11 (AC-07)
- [x] T010 `TuiChaosTest`: retry line, error and prompt back, log and state notices on screen (AC-02, AC-06)

## Group 3 — Native
- [x] T011 `scripts/chaos-check.py` and the `Chaos check` step in `build.yml`; fails on the binary built before this spec (AC-08)
- [x] T012 `ProcessChaosTest` on macOS (AC-03)

## Group 4 — Docs and checks
- [x] T013 User guide, `CONTRIBUTING.md`, D-199, Q210, roadmap (AC-09)
- [ ] T014 `mvn verify`; ruff, actionlint, action pins
- [ ] T015 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T002, T003, T010 |
| AC-03 | T005, T012 |
| AC-04 | T006 |
| AC-05 | T003, T004 |
| AC-06 | T007, T008, T010 |
| AC-07 | T009 |
| AC-08 | T011, T015 |
| AC-09 | T013 |
