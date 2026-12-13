# Plan 103 — Property tests, fuzzing, mutation testing and coverage

Spec: `spec.md` · Status: Draft · Created: 2026-12-07

## Approach

> Note, 2026-12-12: spec 157 (D-193) replaced jqwik with plain JUnit tests over `dev.jharness.testing.Tries`; this plan is kept as written.

- **Tools.**
  - jqwik and Jazzer's JUnit integration join JUnit Jupiter as test dependencies of every module, in the root pom.
  - Both run under surefire's JUnit Platform, so `mvn test` runs them with everything else.
  - PIT (with its JUnit 5 plugin) and JaCoCo are plugins in the `mutation` and `coverage` profiles. The root pom sets an empty `argLine`, and `jharness-model-helper` prepends `@{argLine}`, so JaCoCo's agent reaches every test JVM.
- **Properties (AC-01).** Each property names an invariant, not an example:
  - `PathPropertiesTest`: `Workspace` and `FilePolicy`. A tree under `target/` with links into and out of the workspace, a dangling link, denied files and `.git`. Denied files are compared with `Files.isSameFile`, so a spelling that reaches the same file on a case-insensitive file system counts.
  - `RangePropertiesTest`: `Range` against a `BigInteger` reference.
  - `TerminalSafePropertiesTest`.
  - `UnitsPropertiesTest`: exact or refused, against `BigInteger`.
  - `ToolArgsPropertiesTest`: every string field of every shipped tool, in every operation that uses it.
- **Fuzzing (AC-02).**
  - `@FuzzTest` methods take `byte[]`, decoded as UTF-8, so the seed files are plain text: the shipped tool definitions, a full settings file, a rules file, replies with code blocks.
  - Without `JAZZER_FUZZ` they replay the seeds; with it they fuzz for `maxDuration`.
- **Nightly (AC-03).**
  - `nightly.yml` has a fuzz matrix, one job per test, and a mutation job.
  - `scripts/mutation-summary.py` turns PIT's CSVs into the job summary.
  - `jharness-process` limits PIT to `ToolDefinition*`, `BuildOperations*` and `ChildSandbox*` and their tests; its other tests start real processes.
  - Thresholds come from the first measured run.
- **Coverage (AC-04).** The `JVM tests` step adds `-Pcoverage` on linux-amd64; `scripts/coverage-summary.py` sums the per-module CSVs.
- **Findings (AC-05).** `Units.bytes` refuses a shift past 63 bits, and `Units.size` returns no canonical form for such a size, so the settings refuse it with the key's name. `SettingsTest` has the case.
- **Environment (AC-07).** New `ArchitectureTest` rule "environment": `System\s*(\.|::)\s*getenv`, allowed in `jharness-config`'s `Environment` (`get`, `all`). Passing the environment down from `Main` instead would change every caller of `Session.open` and `ModelProviders.create` for no gain in what the rule protects.
- **Thread names (AC-08).** New rule "thread name", allowed nowhere: `new Thread(`, `Thread.startVirtualThread`, a `Thread.ofVirtual()`/`ofPlatform()` chain that reaches `start`, `unstarted` or `factory` without `.name(`, and an executor without a thread factory. A regex can't tell whether a multi-line `new Thread(() -> {…}, "name")` has a name, so threads come from the builder. Unnamed today: `ViewCommand` (2), `PortForward`, `EgressProxy` (2), `ProcessRunner`, `ProxyBridge` (5); `StatusLine`, `StatusScript`, `LogTail` and `SessionViewer` move from `new Thread(r, "name")` to the builder.
- **Test timing (AC-09).** `Await.until(String what, Duration limit, BooleanSupplier ok)` in `jharness-testkit` polls every 10 ms and fails naming `what`. Each `Thread.sleep` in a test becomes one of: an `Await.until`; an injected `Clock` (the code under test gets a `Clock` parameter where it reads the time); or, where real time must pass (a process timeout), a kept sleep on the allowed list. A third `ArchitectureTest` rule scans `src/test` for `Thread.sleep` against that list.
- **Slow terminal (AC-10).** Events, the main reply's stream, command output and JLine's redraws all write to the terminal, several on the agent's thread. Queueing inside `Tui` would reorder them, so `BufferedTerminal` wraps JLine's `Terminal` instead: `writer()`, `output()`, `puts` and `flush` go into a buffer that the `jharness-terminal` thread writes out in order; input, size, signals and attributes go straight through (JLine's raw mode leaves output processing on, so a late write renders the same). Cursor queries and mouse or focus tracking wait for the buffer first. Past 8 MiB, whole writes are dropped until one notice is printed. `Main` wraps the real terminal. Test: a terminal whose output blocks until released; a turn finishes while it is blocked (it timed out without the buffer), and the lines arrive in order after release. *Spec 125 (D-160): the JLine 4.7.1 upgrade made the system terminal an `FfmUnixSysTerminal`, which `around` skipped, so the buffer was off; it now wraps JLine's flattened system terminal, and a test on a real pty builds the terminal as `Main` does.*
- **Esc (AC-10).** Esc already kills the tree of a process the block waits on, but logged nothing. `ProcessRunner` now publishes `process.completed` with `cancelled: true`, exit code -1 and the output so far. Tests: Esc during `api.tool` on a process that keeps running (gone, children included, within 5 s; logged); closing the session stops a background process. Background subagents and processes outliving Esc is an existing decision, tested in `BackgroundSubagentTest`.
- **Docs (AC-06).** D-136, Q147, roadmap, `CONTRIBUTING.md` (a "Code conventions" section for AC-07 to AC-09).

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | The binary gains a terminal writer thread and names for its threads; nothing new to ship | Yes |
| II Host owns side effects | The environment is read in one host class; Esc stops and logs the process a block waits on | Yes |
| III Untrusted | Limit values that overflowed are now refused; no limit removed | Yes |
| IV No shell | No process change; a property proves pattern checks hold for every shipped string field | Yes |
| V Proxy | No network change; the nightly jobs fetch dependencies like CI | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | Properties prove the deny list and `.jharness/` hold for any path spelling | Yes |
| VIII Events | A process stopped by Esc now emits `process.completed` (`cancelled: true`), which it didn't before | Yes |
| IX Native first | Test dependencies and build plugins only; nothing in the binary | Yes |
| X Tested | This spec adds tests; the overflow has a regression test that failed first | Yes |
| XI Spec first | This spec | Yes |

## Checks

- [x] `mvn install` on Linux and macOS, with the property tests and the seed replays
- [x] Each fuzz test fuzzed locally for 5 minutes
- [x] Mutation testing locally; thresholds set from it
- [x] `mvn -Pcoverage install` and the summary script
- [ ] CI on all targets; the nightly workflow run by hand

## Risks

| Risk | Response |
| --- | --- |
| A property test is slow and lengthens every build | Tries are capped per property (at most 5,000); the whole set adds seconds |
| A stalled terminal fills memory | 8 MiB limit; whole writes dropped after it, with one notice; the log on disk is complete |
| A random property fails rarely, so CI flakes | jqwik prints the seed; a failure is a bug to fix with that seed, not a retry |
| PIT takes too long | Limited modules and classes; four threads; a 120-minute job limit |
| Jazzer doesn't load on a target | Replay mode is checked on all three targets in CI before merging |
