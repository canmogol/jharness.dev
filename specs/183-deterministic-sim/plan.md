# Plan 183 — Deterministic simulation: a controllable clock

Spec: `spec.md` · Status: Done · Created: 2026-12-20

## Approach

- One small interface in the lowest module (`jharness-events`), with the real clock as a constant, so every module can
  take it and the product changes only in where it reads the time.
- The simulated clock lives in the events test jar, next to `Await` and `Tries`, so every module's tests can use it.
- Simulated time moves only on the test's thread. A waiter wakes alone, and the test waits until the other threads wait
  again before it moves time on. A wait can therefore never end "while the machine was busy".
- Start where spec 181's races were, the Esc watcher. Its reads, drains and pauses all become simulated time, so a
  seeded script of keys at given milliseconds decides everything. Check it against a model of the watcher, the way spec
  181 checks the session.
- Then the two touched test classes with real sleeps on these paths: the retry tests (real back-off, a 30 s sleeping
  server, grace waits) and the plugin display tests (1.1 s sleeps).
- `SYSTEM` makes the same calls the code made, so nothing changes outside tests.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new process or runtime; `HostClock` is plain Java | Yes |
| II Host owns side effects | No change to where side effects happen | Yes |
| III Untrusted | No isolate, policy or limit change; the sandbox's own time limits are untouched | Yes |
| IV No shell | No process started | Yes |
| V Proxy | No network change | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No approval, trust or secret change. The real clock is the default, and only tests pass another | Yes |
| VIII Events | No new action; the same events, at the same points | Yes |
| IX Native first | No dependency added; an interface and a final class, no reflection | Yes |
| X Tested | `SimClockTest`, `EscWatcherSimTest` with a model, and the converted tests. A watcher with the paused check removed fails | Yes |
| XI Spec first | This spec; every task names its AC | Yes |

## Design

| Piece | Where |
| --- | --- |
| `HostClock`, `HostClock.SYSTEM` | `jharness-events/src/main/java/dev/jharness/events/HostClock.java` |
| `SimClock`, `SimClockTest` | `jharness-events/src/test/java/dev/jharness/testing/` |
| Esc watcher | `jharness-cli/src/main/java/dev/jharness/cli/EscWatcher.java` (a clock argument, `thread()` for tests) |
| `SimReader`, `EscWatcherSimTest` | `jharness-cli/src/test/java/dev/jharness/cli/` |
| Retry back-off | `jharness-llm/src/main/java/dev/jharness/llm/HttpProvider.java` (`clock`, `defaultPause`), `ModelProviders.java` |
| Session | `jharness-agent/src/main/java/dev/jharness/agent/Session.java` (`Access.clock`, `clock()`, passed to the main provider, `/model`'s provider and the plugins) |
| Plugins | `jharness-agent/src/main/java/dev/jharness/agent/PluginRunner.java` (the loop's time and wait, `apply`'s display gap; `idle()`, `threads()` for tests) |
| Seconds on screen | `jharness-cli/src/main/java/dev/jharness/cli/TuiScreen.java`, `WaitingLine.java`, `StatusState.java` (the clock fields made volatile) |
| Converted tests | `TuiModelErrorsTest`, `PluginRunnerTest` |
| Docs | `docs/testing/deterministic-sim.md`, `docs/testing/README.md`, `product/decisions.md` (D-219, Q230), `product/roadmap.md` |

## Measurements

Linux x86-64, 8 CPUs, Java 25 (Oracle GraalVM 25.0.5.1). The machine ran two other builds at the same time (load
average about 5).

Real sleeps in tests (lines with `// real time:` and a sleep, `ArchitectureTest` aside):

| Where | Before | After |
| --- | --- | --- |
| All modules | 43 | 40 |
| `jharness-cli` and `jharness-agent` tests | 15 | 12 |
| Gone | — | `TuiModelErrorsTest` (a 30 s sleeping server, now a latch), `PluginRunnerTest` (two 1.1 s sleeps) |
| Grace waits gone | — | 4 `Keys.settled` waits in `TuiModelErrorsTest` (300 ms, or 3 s when no turn was seen) |

Time per class (Surefire's time, one run each, same machine):

| Class | Before | After |
| --- | --- | --- |
| `TuiModelErrorsTest` | 19.0 s | 5.7 s |
| `PluginRunnerTest` | 11.6 s (10 tests) | 6.9 s (11 tests) |
| `EscWatcherTest` | 0.6 s | 0.7 s (unchanged) |
| `EscWatcherSimTest` (new) | — | 1.4 s (200 scripts and 5 fixed cases) |
| `SimClockTest` (new) | — | 0.2 s |
| Together | 31.2 s | 14.9 s |

The sleep-free part is also exact. `TuiModelErrorsTest`'s screen shows `retry 2 of 3 in 1s` and `retry 2 of 5 in 30s`,
where before it accepted any count. Its clock moves exactly 2 s for two retries, and 0 s for the switch during a 30 s
wait.

## Proof runs

| Run | Result |
| --- | --- |
| `EscWatcherSimTest`, 3,000 scripts, base seeds 1 and 2 | 6,000 of 6,000 match the model, 12.7 s a run |
| The first run of the seeded test | Failed on seed -7371463685344172897: the harness read a thread as waiting while its key was on the way. The fix was in `SimClock` (check the test's condition before the threads), not in the watcher |
| `EscWatcherSimTest` with `!paused` removed from the watcher's Esc check | `anEscTheDrainTakesDoesNotAct` fails |
| The five touched classes, 8 runs in a row (base seeds 1–8), under the same load | 8 of 8 passed; `TuiModelErrorsTest` 4.2–4.5 s, `PluginRunnerTest` 6.6–7.0 s, `EscWatcherSimTest` 1.0–1.1 s |

## Checks

- [x] `mvn -B -ntp verify -pl jharness-events,jharness-llm,jharness-agent,jharness-cli -am` (Checkstyle, Error Prone, tests)
- [x] `ArchitectureTest`
- [x] `testing-docs-check.py`
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A wait that bypasses the clock in a test that uses `SimClock` | The test hangs at a 30 s real-time limit and fails with `describe()`, which names who waits and for how long |
| The harness misreads a thread as waiting while a wake is on the way | The test's `quiet` condition (no key typed and unread) is checked before the threads. `SimReader.settled` counts the reads that wait |
| `SYSTEM` behaving differently from the old calls | It makes the same calls: `Thread.sleep`, `Object.wait(ms)` through `TimeUnit.timedWait`, `Thread.join(ms)`, `System.nanoTime`, `System.currentTimeMillis` |
