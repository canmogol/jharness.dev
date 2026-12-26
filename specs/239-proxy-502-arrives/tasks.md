# Tasks 239 — The egress proxy's 502 always arrives

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-26

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 `EgressProxyAnswerTest`: a failed connection, a server that breaks off, a stalled body, tunnels and refusals, with a client that is still sending; run red (AC-01, AC-02, AC-03)

## Group 2 — Fix
- [x] T002 `EgressProxy.Body` counts what is left, and one place drains after every answer of the proxy's own (AC-01, AC-02, AC-03, AC-04)
- [x] T003 Tests of the count, the limits, a close during the drain and the events (AC-04, AC-05, AC-06)

## Group 3 — Docs and checks
- [x] T004 `docs/testing/README.md`, roadmap (AC-07)
- [x] T005 `SessionChaosTest` repeated under load, before and after (AC-07)
- [x] T006 Full verify and the static checks on Linux (AC-01 to AC-07)
- [ ] T007 CI green

## Group 4 — Review findings
- [x] T008 A tunnel still connecting when the proxy closes gets no answer: a test for the guard, run red without it (AC-05, AC-06)
- [x] T009 The limits a new proxy starts with are checked; run red with others (AC-05)
- [x] T010 The answer arrives through the Unix socket too, run red on the old code; the plan says that its relay has no time limit (AC-01, AC-05)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T010 |
| AC-02 | T001, T002 |
| AC-03 | T001, T002 |
| AC-04 | T002, T003 |
| AC-05 | T003, T008, T009, T010 |
| AC-06 | T003, T008 |
| AC-07 | T004, T005 |
