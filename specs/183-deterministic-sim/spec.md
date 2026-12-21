# Spec 183 — Deterministic simulation: a controllable clock

Status: Done · Phase: After v0.1 · Created: 2026-12-20

## Summary

Some session and TUI tests depend on how fast the machine is. Whether an Esc is a lone Esc or the start of an arrow
depends on whether the next byte arrives within 10 ms. A retry's wait ends after 0.5–1 s of real time, and the test must
see the waiting line before then. A plugin's display waits out a one-second gap, so its test sleeps 1.1 s. Spec 181's
seeded runs found three Esc races, and each one turned on such a window.

This spec adds a clock that the host's timed waits read: `HostClock`. The product always uses the real clock. Tests pass
`SimClock`, a simulated clock whose time stands still until the test moves it. Every thread that waits on it is
*parked*, so the test can see which threads wait, move time to the next deadline, and wake one waiter at a time.
A seeded test then sets the order of events, and the same seed gives the same run on any machine.

## Roadmap items

- Deterministic simulation: a controllable clock and scheduler for the session and TUI tests (D-219, spec 183)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | As a maintainer, I want a session or TUI test to run the same way every time, on a fast laptop and on a loaded runner, so a red run means a fault | Testing plan 158–183, 2026-12-15 |
| — | As a maintainer, I want to test a timing bound to the millisecond (the Esc window, a pause's drain bound, a display gap), which real time can't do | Spec 181's Esc races |

## Design

| Piece | What it is |
| --- | --- |
| `HostClock` (`jharness-events`) | `nanoTime`, `millis`, `sleep`, `waitOn(lock, nanos)` and `join(thread, ms)`. `HostClock.SYSTEM` calls `System.nanoTime`, `System.currentTimeMillis`, `Thread.sleep`, `Object.wait` and `Thread.join`, the same calls the code made before |
| `SimClock` (the `jharness-events` test jar) | Time starts at 2026-01-01T00:00:00Z and moves only on `advance(d)`, `advanceToNext()` (to the earliest deadline, waking only that waiter, so ties wake in the order they started), `stepTo(t)` (each deadline on the way, one at a time) and `runUntil(condition)` (moves to the next deadline only when every given thread waits on the clock and the test's `quiet` condition holds). `isParked`, `parked`, `awaitQuiet` and `describe` show who waits. A wait still ends early on a notify or an interrupt |
| `SimReader` (cli tests) | A terminal reader whose read timeouts wait on a `SimClock`. Keys typed by the test go to a waiting read at once |
| Esc watcher | `EscWatcher` takes a clock for its pause bound, its idle poll and close's join. The terminal UI passes `SYSTEM` |
| Retry back-off | `HttpProvider`'s default retry wait and a server's `retry-after` date read the session's clock. `ModelProviders.create(…, clock)` sets it |
| Plugin displays | `PluginRunner` reads the session's clock for the one-a-second display gap and the runs' minimum interval |
| Waiting line and status line | Their seconds read the session's clock (`TuiScreen`). On a simulated clock the screen says `retry 2 of 3 in 1s` every time |
| Session | `Session.Access.clock(c)`, default `SYSTEM`; `Session.clock()` |

### Tests built on it

| Test | What it proves |
| --- | --- |
| `EscWatcherSimTest.seededScriptsMatchTheModel` | 200 seeded key scripts by default: text, control keys, lone Escs, arrows, SS3 keys, Alt keys and bracketed paste starts, some split around the 10 ms window. Each run of the real watcher is compared with a model of when each Esc acts and which keys are kept. `-Djharness.sim.seed=S` reruns one script; `-Djharness.sim.runs` sets how many |
| `theSameScriptRunsTheSameWayEveryTime` | 21 runs of one script give the same Escs at the same simulated milliseconds |
| `aByteRightBehindAnEscIsASequenceUpToTheWindowExactly` | A byte 9 ms after an Esc makes an arrow. At 10 ms the Esc is a lone Esc |
| `aPauseAgainstAKeyHeldDownEndsAtItsBound` | With a key held down, a pause returns within its 200 ms drain bound plus one poll. The keys typed after that go to the question |
| `anEscWhileStoppingActsOnlyWhenAsked` | An Esc after close acts only for an answer's watcher (spec 181) |
| `anEscTheDrainTakesDoesNotAct` | Spec 181's Q-1 pinned down: a lone Esc that a pause drains doesn't act |
| `TuiModelErrorsTest` | On a simulated clock: the retry waits end only when the test moves time, by exactly 2 s. The 30 s `retry-after` wait ends on `/model` with no time passing. A slow server is held by a latch, not a 30 s sleep. The `Keys.settled` waits (a 300 ms or 3 s grace) are replaced by "the turn ended and the prompt reads" |
| `PluginRunnerTest` | The two 1.1 s sleeps are gone. `aDisplayWithinTheGapIsShownWhenTheGapEnds`: a display is not shown 1 ms before the gap ends, and is shown at exactly 1000 ms |
| `SimClockTest` | Time stands still until moved. Sleeps, waits on a lock and joins end at their deadline or on a notify, interrupt or the thread's end. Equal deadlines wake in the order they started, in 20 of 20 runs. `stepTo` and `runUntil` work as described, and `SYSTEM` is the real clock |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `HostClock` with `SYSTEM` is in `jharness-events`, and `SimClock` is in its test jar. `SimClockTest` covers sleeps, lock waits, joins, interrupts, wake order for equal deadlines, `advance`, `advanceToNext`, `stepTo`, `runUntil` and the real clock |
| AC-02 | `EscWatcher`, the retry back-off in `HttpProvider`, `PluginRunner`'s display gap and run interval, and the waiting line and status line seconds read a `HostClock`. The product passes `SYSTEM` everywhere, and each call `SYSTEM` makes is the one the code made before. `Session.Access.clock` sets it for a session. No new runtime dependency |
| AC-03 | `EscWatcherSimTest` runs seeded key scripts against a model of the watcher, and a failure names the seed and `-Djharness.sim.seed=S`. The same script runs the same way 21 times. The 10 ms window, the pause's 200 ms bound, Esc while stopping and Esc in a drain are each checked to the simulated millisecond. A watcher with the paused check removed fails the test |
| AC-04 | `TuiModelErrorsTest` and `PluginRunnerTest` run on a simulated clock with no real sleep: the retry waits and the display gap end when the test moves time. The plan records before and after: the real sleeps in tests, and each touched class's time |
| AC-05 | `docs/testing/deterministic-sim.md` describes the clock, the simulated clock, how to write a test with it and what still runs on real time. `docs/testing/README.md` has its row. `testing-docs-check.py` passes. D-219 and Q230 are recorded and the roadmap row is ticked |

## Out of scope

| Left out | Why |
| --- | --- |
| The terminal UI's own polls (`Tui.subagentFinished`'s 2 s wait for the prompt to read, the `jharness-ask` loop, `CommandRouter`'s web answer) | They wait for JLine's reader, not for time; a simulated clock would have to be moved in every TUI test. Next candidates, together with `Keys.settled` |
| The frame timer of the waiting line (`TuiScreen.frames`) and the status line's redraw timer | They are `ScheduledExecutorService`s. A simulated scheduler for them is a separate piece; the frames only animate the spinner, and the seconds shown already read the clock |
| Subagents' model providers, MCP and language server timeouts, the sandbox's CPU and wall-clock limits, `IdleWatch` | Not on the paths spec 181's runs drive; the sandbox is another spec's area |
| The event bus's timestamps (`EventBus` has a `java.time.Clock`) | Event times aren't asserted on; a test can pass a fixed `Clock` already |
| Running `SessionFlowModelTest` on a simulated clock | Its fake model answers only when the test says, so no wait in it is timed; it gains nothing until the TUI's polls read the clock |

## Open questions

| ID | Question | Default meanwhile |
| --- | --- | --- |
| Q-1 | Should the TUI's polls for the prompt (`Tui.subagentFinished`, the `jharness-ask` loop) wait on a condition the reader signals, so a TUI test needs no grace time at all? | Unchanged; tests touched here wait for `idle() && reading()` instead of `Keys.settled` |
| Q-2 | Should `ArchitectureTest` require that the clocked classes call no `System.nanoTime`, `Thread.sleep` or `Object.wait(ms)` directly? | Not added; each class's tests on the simulated clock would hang if a wait bypassed it |

## Dependencies and assumptions

- No new dependency in any module. `HostClock` is plain Java in `jharness-events`, which every module already uses.
- Production changes: `jharness-events` (`HostClock`), `jharness-llm` (`HttpProvider`, `ModelProviders`),
  `jharness-agent` (`Session`, `PluginRunner`), `jharness-cli` (`EscWatcher`, `TuiScreen`, `WaitingLine`,
  `StatusState`). None changes behaviour with `SYSTEM`.
