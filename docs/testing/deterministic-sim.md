# Deterministic simulation: the host clock and the simulated clock

Spec 183 (D-219) adds a clock that the host's timed waits read, so a test can make simulated time stand still and
move it itself. A test on it runs the same way on every machine. A timing bound (the Esc window, a drain bound, a display
gap) can be checked to the millisecond, which real time can't do.

| Piece | Where | What it does |
| --- | --- | --- |
| `HostClock` | `jharness-events`, `dev.jharness.events` | `nanoTime`, `millis`, `sleep`, `waitOn(lock, nanos)`, `join(thread, ms)` |
| `HostClock.SYSTEM` | the same | The real clock: the same `System`, `Thread` and `Object.wait` calls as before. The product always uses it |
| `SimClock` | the events test jar, `dev.jharness.testing` | A simulated clock; time moves only when the test moves it |
| `SimReader` | `jharness-cli` tests | A terminal reader whose read timeouts wait on a `SimClock` |

## What reads the clock

| Code | Waits that read it | How a test passes a clock |
| --- | --- | --- |
| `EscWatcher` | The pause's 200 ms drain bound, the paused poll, close's join. Its reads' timeouts are the reader's, so with `SimReader` they are simulated too | The constructor's last argument |
| `HttpProvider` | The retry back-off and a `retry-after` date | `Session.Access.clock(c)`, or `ModelProviders.create(…, clock)` |
| `PluginRunner` | The one-a-second display gap and the runs' `minInterval` | `Session.Access.clock(c)` |
| `WaitingLine`, `StatusState` | The seconds shown | `Session.Access.clock(c)`; `TuiScreen` wires them |

Everything else runs on real time (see [Still on real time](#still-on-real-time)).

## The simulated clock

A thread that sleeps, waits on a lock or joins through the clock is *parked*. Its wait ends at its deadline, which comes
only when the test moves time. It also ends on a notify, an interrupt or, for a join, the thread's end, as a real wait
does.

| Call | What it does |
| --- | --- |
| `advance(d)` | Moves time by `d` and wakes every waiter whose deadline it reaches |
| `advanceToNext()` | Moves to the earliest deadline and wakes that waiter only. Waits that end at the same time wake one after the other, in the order they started |
| `stepTo(t, quiet, threads…)` | Goes to `t` after the start one deadline at a time, letting the threads settle after each. A wait that ends exactly at `t` ends before what the test does next |
| `runUntil(what, done, quiet, threads…)` | Whenever every thread has ended or is parked and `quiet` holds, moves to the next deadline; stops when `done` holds |
| `awaitQuiet(quiet, threads…)` | Waits (real time, 30 s at most) until every thread has ended or is parked and `quiet` holds |
| `isParked(t)`, `parked()`, `describe()` | Who waits, and for how long; `describe()` goes into failure messages |
| `elapsed()`, `nanoTime()`, `millis()` | Time since the start; the wall clock starts at 2026-01-01T00:00:00Z |

`quiet` says that nothing is on its way to a parked thread: for the Esc watcher, no key is typed and unread
(`SimReader::settled`). The clock checks it before it checks the threads. A thread seen parked after that can't have a
wake already on its way.

## Writing a test

1. Make a `SimClock` and pass it in: `Session.Access.prompter(p).clock(clock)`, or the component's constructor.
2. Get the threads that wait on it (`EscWatcher.thread()`, `PluginRunner.threads()`), or run the call that waits on a
   thread of the test's own (a pause, a close).
3. Do each step, then move time: `stepTo` for events at set times, `advance` for "this much later", `runUntil` for
   "until this happens".
4. Assert on what happened and when (`clock.elapsed()`). A step that never settles fails after 30 s and prints
   `describe()`.

For example (`EscWatcherSimTest`):

```java
SimClock clock = new SimClock();
SimReader in = new SimReader(clock);
EscWatcher w = new EscWatcher(in, onEsc, handed::add, false, clock);
clock.stepTo(Duration.ofMillis(0), in::settled, w.thread());
in.type("\u001b");
clock.stepTo(Duration.ofMillis(9), in::settled, w.thread());
in.type("[A");                      // 9 ms after the Esc: an arrow, not an Esc
```

## The seeded Esc watcher runs

`EscWatcherSimTest.seededScriptsMatchTheModel` makes key scripts from seeds. A script holds text, control keys, lone
Escs, arrows, SS3 keys, Alt keys and bracketed paste starts, with gaps of 0, 1, 5, 9, 10, 11, 50 and 150 ms. Some
sequences are split around the 10 ms window. Each script runs against the real watcher on a simulated clock and against
a model of it: which Escs act, at which millisecond, and which keys it keeps.

```sh
mvn -B -ntp -pl jharness-cli -am test -Dtest=EscWatcherSimTest -Dsurefire.failIfNoSpecifiedTests=false
```

| Property | Default | What it sets |
| --- | --- | --- |
| `jharness.seed` | `Tries.DEFAULT_SEED` | The base seed |
| `jharness.sim.runs` | 200 | Scripts per run, about 6 ms each |
| `jharness.sim.seed` | none | Runs only this script: the seed a failure printed |

The fixed cases check the window exactly (9 ms is an arrow, 10 ms a lone Esc). They also check that a pause against a
key held down returns within its 200 ms bound plus one poll, that an Esc after close acts only for an answer's watcher,
and that a lone Esc in a pause's drain doesn't act (spec 181's Q-1). The same script run 21 times gives the same result.

## Converted tests

| Test | Before | After |
| --- | --- | --- |
| `TuiModelErrorsTest` | Real back-off (0.5–1 s per retry) that the screen had to show in time; a 30 s sleeping server; `Keys.settled` grace waits; "cut short" meant under 20 s of real time | Retry waits end when the test moves time (exactly 2 s for two retries); the switch during a 30 s wait passes no time at all; a latch holds the slow server; waits for "turn ended and the prompt reads". 19.0 s → 5.7 s |
| `PluginRunnerTest` | Two 1.1 s sleeps for the display gap | Time moves a gap at a time while the plugins wait; `aDisplayWithinTheGapIsShownWhenTheGapEnds` checks 999 ms (not shown) and 1000 ms (shown). 11.6 s → 6.9 s |

## Still on real time

| Wait | Why |
| --- | --- |
| The TUI's polls for the prompt (`Tui.subagentFinished`, the `jharness-ask` loop, `CommandRouter`'s web answer) and `Keys.settled` | They wait for JLine's reader, not for time; next candidates (spec 183, Q-1) |
| The waiting line's frame timer and the status line's redraw timer | `ScheduledExecutorService`s; they only animate. The seconds shown read the clock |
| Subagents' providers, MCP and language server timeouts, `IdleWatch`, the sandbox's CPU and wall-clock limits | Not on the session paths spec 181 drives; the sandbox is its own area |
| The event bus's timestamps | Not asserted on; `EventBus` already takes a `java.time.Clock` |
| `SessionFlowModelTest` | Its fake model answers only when the test says, so none of its waits is timed |
