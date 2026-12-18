# Plan 202 — Flaky tests fixed at the cause

Spec: `spec.md` · Status: Done · Created: 2026-12-18

## Approach

- Read every failed attempt's job log since 2026-12-14 (`gh api .../attempts/N/jobs`, the jobs' logs) and list each test
  that failed where the same run passed later, or on one target only.
- For each: read the test and the code under test, reproduce it (a loop of the test, with every CPU busy), find the
  cause, write a regression test that fails without the fix, then fix it. Where the cause is in production code, the
  production code is fixed, not the test.
- Waits are on events, latches, thread states or the fake's own timestamps. No retry, no new sleep.
- The CI report reads the run's own attempts, since Surefire reports flakes only when it reruns tests.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary or dependency | Yes |
| II Host owns side effects | The proxy, the port forward and the language servers stop their sockets and processes before close returns | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process started differently; the workflow steps are CI only | Yes |
| V Proxy | The proxy stops answering connections it is closing; nothing else goes around it | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No limit removed or raised; close waits are bounded (5 s, 10 s) | Yes |
| VIII Events | No new action; the proxy logs nothing after close, as before | Yes |
| IX Native first | No library added | Yes |
| X Tested | A regression test before each production fix; repeated runs under load recorded below | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Proxy close | `jharness-net/.../EgressProxy.java` (upstream sockets apart, closed first; no answer once closing); `EgressProxyTest` |
| Port forward close | `jharness-process/.../PortForward.java` (close waits for the accepting thread); `PortForwardTest` |
| Language server close | `jharness-lsp/.../LanguageServers.java` (close waits for a running start; `beforeStart` hook for tests), `LspServer.java` (attach after stop kills the process); `LanguageServersTest` |
| Model helper tests | `ModelHelperTest` (OS pipes, timestamps); `ModelHelper.pendingRequests()` for tests |
| Differential | `scripts/differential.py` (`tui` waits for displays, `limits` heap step); `.github/workflows/nightly.yml` (global git filters, one download per stream) |
| CI report | `scripts/flaky-report.py`, `scripts/flaky-report-test.py`; `.github/workflows/build.yml` (reports per attempt, the report on a later attempt), `ci.yml` (`actions: read`, lint step), `ci-macos.yml` (`actions: read`) |
| Docs | `docs/testing/README.md`, `docs/testing/differential-tests.md`, `product/roadmap.md` |

## Proof runs

Linux x86-64, 8 CPUs, Java 25. "Under load": every CPU busy with a shell loop for the whole run. A loop runs the
selected tests in one JVM N times with the JUnit launcher.

| Test | Before the fix | After the fix |
| --- | --- | --- |
| `PortForwardTest#closeReturnsOnlyOnceThePortIsFree` (regression) | 10 of 10 failed: BindException, Address already in use (CI's message) | 50 of 50 passed |
| `PortForwardTest` (whole class), under load | `closeStopsListening` 0 of 300 failed here (it failed on CI's linux-aarch64) | 200 of 200 passed |
| `BackgroundProcessesTest#aServedPortReachesTheServer`, under load | 2 of 30 failed: the port closes with the process | 30 of 30 passed |
| `EgressProxyTest#closingNeverAnswersTheConnectionsItCuts` (regression) | 10 of 10 failed: expected -1 but was 72 (CI's message) | 50 of 50 passed |
| `EgressProxyTest#closingEnds…` and `#closingNeverAnswers…`, under load | — | 100 of 100 passed |
| `LanguageServersTest#aStartStillRunningWhenTheSessionClosesLeavesNothing` (regression) | 5 of 5 failed: the start ran after close | 10 of 10 passed |
| `LanguageServersTest#aServerThatNeverAnswersFailsItsStart` and the regression test, under load | — | 30 of 30 passed |
| `ModelHelperTest` (whole class, 20 tests), under load | 2 of 40 failed: `theStartingThreadLivesAsLongAsTheHelper` | 40 of 40 passed |
| Differential `limits` heap step on the JVM, 5 runs each, under load | 64 KB strings: 0.76 to 1.65 s to the heap limit, against a 2 s CPU limit | 4 MB arrays: 0.58 to 0.88 s |

"Before" for a regression test means the production fix taken out and the test kept. The differential and nightly
changes are proved by CI's `native jharness` job on every target and by the nightly.

## Checks

- [x] `mvn -B -ntp verify -pl jharness-net,jharness-process,jharness-lsp -am` (Checkstyle, Error Prone, tests)
- [x] SpotBugs on the touched modules
- [x] `ArchitectureTest`
- [x] `python3 -I scripts/flaky-report-test.py`, `flaky-report.py no-retries .`, `differential-test.py`, `testing-docs-check.py`
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A close that waits hangs a session's end | Every wait is bounded (port forward 5 s, language server start 10 s) |
| The report's download finds no earlier reports (artifacts expired, a job cancelled before upload) | It says so and passes; the run's result doesn't depend on it |
| A rerun's own reports are taken for an earlier attempt's | Folders are named by attempt; only lower numbers count |
| Removing the runners' global git filters hides a real difference | Only `filter.*` sections, only on CI runners, before the stream; the filter check's own tests stay in `GitOperationsTest` |
