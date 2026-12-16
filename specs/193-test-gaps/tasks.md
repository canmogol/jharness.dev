# Tasks 193 — Test gaps from an outside analysis

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-15

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Redaction
- [x] T001 Regression tests: a secret across the 1 MiB cut, the tail's cut, the tail buffer's trim, two reads, a background process, a live process's stderr and its 4 KB window; results and `process.completed`; five failed on the old code (AC-01)
- [x] T002 `StreamRedactor` with its split-invariance property test; `Capture`, `Background` and `Live` use it; `CommandExecutionTest#secretsAreRedactedFromOutputAndEvents` checks every event (AC-01)

## Group 2 — Proxy
- [x] T003 Tests: `Host` is the checked authority; duplicate, signed, negative, empty and non-digit `Content-Length`s get 400 and `network.refused`, nothing upstream; a body cut off by the proxy's close logs no `network.refused` (AC-03)
- [x] T004 `EgressProxy.plain` on PR #294's `refuse()` (AC-03)

## Group 3 — Sweeps
- [x] T005 [P] `DenyAllSweepTest`: every exported `api` method, by reflection, against a deny-all gate (AC-04)
- [x] T006 [P] `GitHostileConfigTest`: every git op with hostile keys set directly and through `include.path` and `includeIf`; network-only keys refused; failed on the old code (merge signature check, alternate refs) (AC-02)
- [x] T007 `merge.verifySignatures=false`, `push.gpgSign=false` in the prefix; three risky keys (AC-02)
- [x] T008 [P] `UnattendedDecisionsTest`: every kind in every mode, saved rules, a stricter limit, held questions (AC-05)

## Group 4 — Unit tests
- [x] T009 Coverage of the named classes from the aggregate report; unit tests where nothing reached a class; the rest named in plan.md (AC-06)

## Group 5 — CI
- [x] T010 `scripts/sandbox-skips.py` after the JVM tests on every build job; the bare `assumeTrue` gets its reason (AC-07)
- [x] T011 JaCoCo aggregate in `jharness-testkit`; `coverage-summary.py --floors` with `scripts/coverage-floors.txt` from a measured run (AC-07)
- [x] T012 `scripts/test-gates-test.py` in the lint job (AC-07)
- [x] T013 The four kill-tree tests as `ProcessChaosTest#theTimeoutKillsEveryShapeOfTree` (AC-07)

## Group 6 — Docs and checks
- [x] T014 D-225, Q236, the threat model's tests column (T-09, T-16, T-22, T-23, T-27, T-32, T-34), `CONTRIBUTING.md`, roadmap (AC-08)
- [x] T015 `mvn -Pcoverage verify`, ruff, actionlint, the scripts' cases
- [x] T016 CI green

## Group 7 — Deep review and macOS findings (each with a regression test first)
- [x] T017 R1, R2: no git call runs the repository's signature program, whatever its merge options, formats or sort set (AC-02)
- [x] T018 R3: the proxy refuses a bare CR or LF in the request head and HTTP versions other than 1.0 and 1.1; the test upstream reads raw bytes (AC-03)
- [x] T019 R4: an MCP server's secret variables are redacted from its stderr and start error (AC-01)
- [x] T020 R5: the skip gate fails with no reports or a module without them; `SessionBuildTest` gives the sandbox and npm separate reasons (AC-07)
- [x] T021 macOS: `PortForward.checkFree` finds a program on any local address (AC-06)
- [x] T022 Docs: D-225, Q236, the threat model (T-23, T-27, T-34, T-41), `CONTRIBUTING.md` (AC-08)

## Group 8 — Follow-up review findings (each with a regression test first)
- [x] T023 F1: everything an MCP server answers has its secrets replaced, in `McpClient` (AC-01)
- [x] T024 F2: `branch` lists through `for-each-ref` (no config sort or format; any git): names in order, `* ` current, `+ ` in another worktree, and a detached HEAD as `* (HEAD detached at <short sha>)` from two typed queries (AC-02)
- [x] T025 F3: the proxy refuses control characters and methods that are not tokens (AC-03)
- [x] T026 F4: secrets under 4 characters aren't redacted and are named at start in `secrets.short` (AC-01)
- [x] T027 Docs: D-225, the threat model (T-23, T-27, T-34, T-41) (AC-08)
- [x] T028 Fourth review R1, R2: every error leaving `McpClient` (the HTTP client's text about a bad `Content-Length`, status line or header name, on initialize, its notification and a call) is redacted and has no cause (AC-01)
- [x] T029 Fourth review R3: a secret in a float or exponent is replaced (AC-01)
- [x] T030 Fourth review R4: header values are trimmed of OWS in one pass (AC-03)
- [x] T031 Fourth review R6: a call the JDK reports as broken still emits `mcp.called` with its error (AC-01)
- [x] T032 Fourth review R5: D-225, Q236 and T-41 say what the MCP redaction covers (AC-08)
- [x] T033 Fifth review R1: a stdio MCP server's answers have the proxy password it is given replaced (AC-01)
- [x] T034 Fifth review R2: the proxy reads a Content-Length without a regex (AC-03)
- [x] T035 Fifth review R3: a number too large for a double doesn't fail a call with secrets set (AC-01)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T019, T023, T026, T028, T029, T031, T033, T035 |
| AC-02 | T006, T007, T017, T024 |
| AC-03 | T003, T004, T018, T025, T030, T034 |
| AC-04 | T005 |
| AC-05 | T008 |
| AC-06 | T009, T021 |
| AC-07 | T010, T011, T012, T013, T020 |
| AC-08 | T014, T016, T022, T027, T032 |
