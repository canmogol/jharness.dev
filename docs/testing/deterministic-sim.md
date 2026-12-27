# Deterministic simulation: the host clock and the simulated clock

Spec 183 (D-219): the host's timed waits read a clock, so a test can make simulated time stand still and move it itself.
A test on it runs the same way on every machine. A timing bound (the Esc window, a drain bound, a display gap) can be
checked to the millisecond, which real time can't do.

| Piece | Where | What it does |
| --- | --- | --- |
| `HostClock` | `src/events/clock.ts` | `now()` in monotonic milliseconds, `millis()` for the wall clock, `after(ms, f)` for a timer |
| `sleep`, `within`, `Bell` | the same | A wait that a signal can end; a bound on a promise; a wait for the next ring. Each takes a clock |
| `SYSTEM` | the same | The real clock. The product always uses it |
| `SimClock` | `test/support/simclock.ts` | A simulated clock; time moves only when the test moves it |

## What reads the clock

| Code | Waits that read it | How a test passes a clock | Test on a `SimClock` |
| --- | --- | --- | --- |
| Keys and the Esc watcher (`src/cli/keys.ts`, `src/cli/escwatcher.ts`) | The 10 ms after an Esc, a pause's 200 ms drain bound | `new KeyInput(clock)`, `new EscWatcher(…, { clock })` | `EscWatcherSimTest` in `test/cli/terminal.test.ts` |
| Model requests (`src/llm/httpprovider.ts`) | The retry back-off and a `retry-after` date | The session's `clock` | `TuiModelErrorsTest` in `test/cli/tuilive.test.ts` |
| Plugins (`src/agent/pluginrun.ts`) | The one-a-second display gap and the runs' `minInterval` | The session's `clock` | `PluginRunnerTest` in `test/agent/plugins.test.ts` |
| The browser view (`src/web/viewer.ts`) | The ping every 15 s, the cut of a stuck viewer, a pairing code's ten minutes | `clock` in its options | `test/web/viewer.test.ts` |
| Dictation in the browser (`src/cli/browserdictation.ts`) | Audio that runs ahead, a recording nobody goes on with | The constructor | `BrowserDictationTest` in `test/cli/dictation.test.ts` |
| Waiting line and status line | The seconds shown | A field, `clock`, which `src/cli/screen.ts` takes from the session | with `TuiModelErrorsTest`; `WaitingLineTest` sets a time of its own |
| The event bus | Timestamps | The constructor | `test/events/bus.test.ts` |

Everything else runs on real time (see [Still on real time](#still-on-real-time)).

## The simulated clock

Everything runs on one thread here, so what was a thread in the Java version is a *task*: something that the test starts
with `clock.task(name, body)`. It is *parked* while one of its waits is on the clock. A wait ends when the test moves time
to its deadline, or when the code cancels it.

| Call | What it does |
| --- | --- |
| `advance(ms)` | Moves time and wakes every waiter whose deadline it reaches, earliest first |
| `advanceToNext()` | Moves to the earliest deadline and wakes that waiter only. Waits that end at the same time wake one after the other, in the order they started |
| `stepTo(ms, quiet, ...tasks)` | Goes to `ms` after the start one deadline at a time, letting the tasks settle after each. A wait that ends exactly then ends before what the test does next |
| `runUntil(what, done, quiet, ...tasks)` | Whenever every task has ended or is parked and `quiet` holds, moves to the next deadline; stops when `done` holds |
| `awaitQuiet(quiet, ...tasks)` | Waits (real time, 30 s at most) until every task has ended or is parked and `quiet` holds |
| `isParked(task)`, `parked`, `describe()` | Who waits, and for how long; `describe()` goes into failure messages |
| `elapsed`, `now()`, `millis()` | Time since the start; the wall clock starts at 2026-01-01T00:00:00Z |

`quiet` says that nothing is on its way to a parked task, such as a request that a real server is still answering.

## Writing a test

1. Make a `SimClock` and pass it in: `clock` among the session's options, or the component's constructor.
2. Start what waits on it as a task, or wait with `until` for `clock.parked` to be what you expect.
3. Do each step, then move time: `stepTo` for events at set times, `advance` for "this much later", `runUntil` for
   "until this happens".
4. Assert on what happened and when (`clock.elapsed`). A step that never settles fails after 30 s and prints
   `describe()`.

For example, as `EscWatcherSimTest` does:

```ts
const clock = new SimClock(), input = new KeyInput(clock);
const w = new EscWatcher(input, onEsc, keep, { clock });
await clock.stepTo(0);
input.type("\x1b");
await clock.stepTo(9);
input.type("[A");                   // 9 ms after the Esc: an arrow, not an Esc
```

## The seeded Esc watcher runs

`seededScriptsMatchTheModel` makes 120 key scripts from seeds. A script holds text, control keys, lone Escs, arrows, SS3
keys, Alt keys and an overlong sequence, with gaps of 0, 1, 5, 9, 10, 11, 50 and 150 ms, some sequences split around the 10 ms
window. Each script runs against the real watcher on a simulated clock and against a model of it: which Escs act, at which
millisecond, and which keys it keeps. The fixed cases check the window exactly (9 ms is an arrow, 10 ms a lone Esc), that a
pause against a key held down returns within its bound, and that an Esc after close acts only when asked to.

```sh
bun test ./test/cli/terminal.test.ts -t EscWatcherSimTest       # other scripts: JHARNESS_SEED=N
```

A failure prints the seed, the script's number and its keys.

## Still on real time

| Wait | Why |
| --- | --- |
| The frame timer of the waiting line and the redraw timer of the status line | They only animate. The seconds shown read the clock |
| Subagents, MCP and language server timeouts, closing a session, the engine's CPU and wall-clock limits | They wait for other processes, which don't know the simulated time |
| Races and orders (`test/host/races.test.ts`, `test/agent/orders.test.ts`) | They try many real orders on purpose |
| `SessionFlowModelTest` | Its fake model answers only when the test says, so none of its waits is timed |
