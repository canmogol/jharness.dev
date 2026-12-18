# Spec 202 — Flaky tests fixed at the cause

Status: Done · Phase: After v0.1 · Created: 2026-12-18

## Summary

Some tests failed on CI and passed when the job ran again. A pass on a rerun hides the fault: three of them were real
bugs in the code under test (the egress proxy answering a connection it was closing, a port forward still listening
after close, a language server start outliving the session), the others were tests that leaned on thread lifetimes,
sleeps or a runner's global git config. This spec finds each cause, fixes it, and proves the fix with a repeated run.
Tests are never retried; instead CI names every test that failed and then passed in the same run, so a new flake shows.

Found from CI's history (`gh run list`, the jobs of every run with more than one attempt or a failure, 2026-12-14 to
2026-12-18, the last 1,000 runs):

| Test | Seen | Run again |
| --- | --- | --- |
| `EgressProxyTest.closingEndsOpenConnectionsAndLogsNothingAfter` ("expected -1 but was 72") | macos-aarch64, linux-amd64 | passed |
| `PortForwardTest.closeStopsListening` (BindException: Address already in use) | linux-aarch64 | — |
| `BackgroundProcessesTest.aServedPortReachesTheServer` ("the port closes with the process") | linux-aarch64, twice | passed |
| `LanguageServersTest.aServerThatNeverAnswersFailsItsStart` ("Failed to close extension context") | linux-aarch64, 5 times | passed |
| `ModelHelperTest.theStartingThreadLivesAsLongAsTheHelper` | linux-amd64 | passed |
| `ModelHelperTest.tellsHowLongAReviewWaitedForTheOneBefore` ("Pipe closed") | macos-aarch64 | passed |
| `ModelHelperTest.tellsHowLongAReviewWaitedForTheLoad` ("786 < 795") | macos-aarch64 | passed |
| Differential JVM vs native, `tui` run: `plugins.display` against `plugins.ran` | macos-aarch64, linux-aarch64 | passed |
| Differential JVM vs native, `limits` run: `sandbox.MaxHeapMemory` against `sandbox.MaxCPUTime` | macos-aarch64 | passed |
| Nightly differential Linux vs macOS: "no differential stream from linux-amd64"; `filter.lfs.*` in the `files` run | nightly, 3 nights | — (never passed) |
| `TuiEventLevelsTest.followAllShowsEveryAgentTagged` | every target | passed; fixed before this spec (ec34532c, 80ab9f1e) |
| `SessionChaosTest.refusedConnection` | linux-amd64 | passed; fixed before this spec (de43973c) |

## Roadmap items

- Flaky tests fixed at the cause, not retried: `ModelHelperTest`'s timing tests, spec 170's differential test, `LanguageServersTest.aServerThatNeverAnswersFailsItsStart` ("Failed to close extension context" in teardown) and any other test that failed on CI and passed on a rerun; waits on events or a controllable clock instead of sleeps; a CI report of tests that failed and then passed in the same run (spec 202)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A red run means a fault: a test that fails on CI fails for a reason someone can fix, not for a slow runner | Roadmap, 2026-12-16 |
| — | When a job is run again and a test passes, the run still says which test failed first, so it gets fixed | Roadmap, 2026-12-16 |

## Design

| Flake | Cause | Fix |
| --- | --- | --- |
| Egress proxy close | `close()` closed the open sockets in no set order. When an upstream socket closed first, the relay's read failed while the client's socket was still open, and it wrote a 502 to the client (72 is `H`). A production bug: a client of a closing proxy got an answer the proxy never meant | No 502 or refusal is written once the proxy is closing; upstream sockets are kept apart and closed before the clients'. Regression test orders the close with a hook |
| Port forward close | `PortForward` accepts on a virtual thread. The JDK closes a socket that a virtual thread is blocked on only when that thread runs again, so `close()` returned with the port still listening: a connection still got in, and binding the port failed. A production bug: stopping a served process and serving the port again could fail | `close()` waits (up to 5 s) for the accepting thread to end. Regression test keeps every carrier thread busy until close waits |
| Language server close | The test's server never answers `initialize`, so its start fails and the server is started again. That start was still running when `LanguageServers.close()` returned: it made the server's cache folder in the test's home while JUnit deleted it, and the process it started outlived the close. A production bug: a language server could outlive the session | `close()` waits (up to 10 s) for a start that is running; a start after close does nothing; a server stopped while its process started kills that process at once. Regression test holds the start until close has stopped the server |
| Model helper fake | The fake process used `PipedInputStream`, which fails a read once the thread that last wrote to it has ended. A request written by a short-lived thread (a test's asking thread, the calibration thread) killed the fake | The fake uses OS pipes (`java.nio.channels.Pipe`) |
| Model helper timing | Bounds compared the test's clock with the fake's sleeps (800 ms measured as 786) or used millisecond limits | The fake stamps when the load line, each request and each answer went; bounds come from those stamps and from the order of requests; a review in flight is seen through `pendingRequests()` |
| Differential `tui` | Plugin displays are held to one a second. The driver sent the next turn before the last display was shown, so a faster build merged two displays into one | Each turn waits for its own `plugins.display` before the next prompt |
| Differential `limits` | The heap step pushed 64 KB strings and grew so slowly that on a slow runner the 2 s CPU limit tripped first | It pushes 4 MB arrays, past 64 MB in a few steps |
| Nightly Linux vs macOS | git reads the runner's global config, and the macOS image sets git-lfs's filter driver there; with one stream missing, a pattern download unpacked the other into the path itself and the check named the wrong target | The soak job removes the runners' global `filter.*` sections before the stream; one download per stream into its own folder |
| CI report | Surefire reports flakes only when it reruns tests, which this spec forbids | Each JVM tests attempt uploads its Surefire XML reports; a later attempt of the same run downloads the earlier ones (`actions: read`) and `scripts/flaky-report.py report` lists, in the job summary and as warnings, each test that failed or erred before and passes now. `no-retries` in lint fails when a pom, `.mvn/` or `.github/` file names Surefire's reruns at all |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Closing the egress proxy never writes a response to a connection it cuts. A regression test closes the upstream socket first, waits for the relay, then closes the client: it fails without the fix (CI's "expected -1 but was 72") and passes with it. `closingEndsOpenConnectionsAndLogsNothingAfter` waits for the connections' threads instead of sleeping. Proof: repeated runs, under load, recorded in the plan. |
| AC-02 | `PortForward.close()` returns only once the port is free. A regression test keeps every virtual-thread carrier busy until close waits: without the fix it fails with CI's BindException; with it, it passes. Proof: `PortForwardTest` and `BackgroundProcessesTest.aServedPortReachesTheServer` repeated under load, recorded in the plan (the latter failed 2 of 30 before). |
| AC-03 | `LanguageServers.close()` leaves no start running and no server process behind. A regression test holds a start until close has stopped its server: without the fix the start runs after close; with it every started process has ended when close returns. Proof: `aServerThatNeverAnswersFailsItsStart` and the regression test repeated under load, recorded in the plan. |
| AC-04 | `ModelHelperTest`'s fake runs on OS pipes, and its timing checks use the fake's stamps and the order of requests, not its sleeps or millisecond limits. No sleep is added. Proof: the whole class repeated under load, recorded in the plan (two failures in 40 runs before). |
| AC-05 | The differential sessions wait for each turn's plugin display; the `limits` heap step can't lose to the CPU limit; the nightly removes the runners' global git filters and downloads each stream into its own folder. `scripts/differential-test.py` passes; CI's `native jharness` job passes on every target. |
| AC-06 | A JVM tests job run again lists in its summary each test that failed in an earlier attempt of the run and passes now, with a warning each; nothing is retried to find them. `scripts/flaky-report-test.py` covers the report and `no-retries`; lint runs both. |
| AC-07 | No retry and no new sleep: no pom, `.mvn/` or `.github/` file names Surefire's `rerunFailingTestsCount` at all (`no-retries`), `ArchitectureTest`'s sleep rule passes, and every wait added is on an event, a latch or a thread's state. |
| AC-08 | `docs/testing/README.md` has the flaky test report row, the CI jobs' updates and a "Flaky tests" section with each cause; `docs/testing/differential-tests.md` says how the sessions wait; the roadmap row is ticked. |

## Out of scope

- The benchmarks' bounds: the macOS replayed turn was about 3.3× its baseline on some hosted runners (six times) and
  the linux-aarch64 isolate creation 20× once. Those are performance gates on shared hardware, set by D-194; see the
  open questions.
- The nightly load test's typed-key echo bound (3.8 s against 2.5 s on macOS, once).
- A controllable clock for the session and TUI tests: spec 183.

## Open questions

| ID | Question | Default meanwhile |
| --- | --- | --- |
| Q-1 | Should the macOS benchmark baseline or its bound change, since some hosted macOS runners are about 3.3× slower on the replayed turn? | Unchanged; it stays a gate and the job is run again |
| Q-2 | These failed once, with no rerun to tell a flake from a fault, and didn't fail in 3 days since: `TuiModelErrorsTest.aBadNameIsSaidAtOnceAndNothingIsQueued` and `aQueuedModelAppliesAfterEsc` ("Failed to close extension context": a session file written after the test; spec 185's branch, linux-aarch64, four times on 2026-12-15), `TuiModelErrorsTest.retriesShowInPlaceThenTheFailureSaysWhatToDoAndKeepsTheMessage` (macOS), `HostApiCodeTest.actionsAndACommandWithItsApplyEdit` (macOS, spec 180's branch), `ProcessChaosTest.aLiveChildThatIgnoresSigtermIsKilledOnClose` (linux-aarch64). Should each get its own look? | Listed here; the CI report names them if they fail and pass again |
| Q-3 | Should the CI report and the no-retries rule be a decision (`D-NNN`)? | Not recorded until the user confirms |

## Dependencies and assumptions

- No new dependency. The CI report uses `actions/upload-artifact` and `actions/download-artifact`, already pinned.
- The JVM tests job gets `actions: read` to list its run's artifacts; its callers in `ci.yml` and `ci-macos.yml` grant it.
- Production changes in `jharness-net` (`EgressProxy`), `jharness-process` (`PortForward`, a test accessor in
  `ModelHelper`) and `jharness-lsp` (`LanguageServers`, `LspServer`): each has its regression test first.
