# Differential tests

The same input through two implementations; the outputs must match (spec 170, D-206).

| Test | Compares | Where |
| --- | --- | --- |
| JVM vs native | The JVM build and the native binary, on the same recorded sessions | `build.yml`'s `native jharness` job, every target, every PR |
| Linux vs macOS | The native binary's stream on linux-amd64 and macos-aarch64 | `nightly.yml`, jobs `soak` and `differential-os` |
| Old session logs | Logs written by earlier releases, read by today's `jharness log` and viewer, against golden files | `SessionLogGoldenTest` in jharness-cli (JVM tests) |

A difference between the JVM and native runs is usually a Native Image gap: a class reached only by reflection, a
resource left out of the image, a charset or a URL handler. Those show only when the code path runs.

## What the sessions do

`scripts/differential.py run` sets up a git workspace, a home per scenario and a local HTTP server, then runs each
scenario as a headless `-p` run with recorded model replies (`--replay`):

| Scenario | What it does |
| --- | --- |
| files | write, edit, move, delete, list, grep (`rg`), stat, `readBytes` in windows-1252 and hex |
| git | add, commit, status, log, diff |
| http | `api.http` to the local server through the egress proxy, and one blocked by the rules |
| subagent | a foreground `api.spawnAgent` that reads a file |
| mcp | `api.mcp` list and a tool call on the test stdio server, in the OS sandbox |
| hooks | the example `guard.js` blocks a write of `package-lock.json` |
| agent | the example `reviewer` custom agent is refused a write |
| errors | a throw, a syntax error, a type error, bad JSON, a missing file, a path outside the workspace, an unknown api, bad arguments |
| limits | CPU time, heap, output size and nesting depth limits hit (small limits in that home's settings) |
| models | `api.models`, `api.tools`, `api.help` |
| resume, output | `--resume`, and `--output json` |
| commands | `--version`, `log`, `usage --json`, `tools` |
| view | `jharness view`: the page and every file it links (by SHA-256), and the first events it streams |
| tui | the TUI in a pseudo-terminal with the example plugin: two turns that write files, the plugin's rows and events |

Each step's result goes into the log as a `custom.result` event (`api.emit`), so a value that differs is caught too.

## The stream

`DIR/stream.jsonl` has one record per event: the run, the agent, its position in that agent's events, and the event.
Before it's written:

| Normalised | How |
| --- | --- |
| Event `id`, `ts` | dropped |
| Session ids | `<S1>`, `<S2>`, … in order of appearance, also inside text |
| This run's folders, the session folder's name, `jharness-NNN` temporary folders | `<OUT>`, `<JTMP>`, `<DIR>`, `jharness-<N>` |
| The local server's port | `<PORT>` |
| Commit hashes | `<HASH>` |
| `durationMs` and other `*Ms` fields, `pid`, `port` | `<N>` |
| `rg --json` timings, what a sandbox limit measured | `<N>` (the limit itself stays) |
| On screen text (stdout, `jharness log`): times, dates, durations | `<HH:MM>`, `<DATE>`, `<DUR>` |

Each agent's events keep their order; agents (subagents, plugins) run on their own threads, so their interleaving
isn't compared. In the TUI run each turn's events are compared as a set: its status line, branch watch and input
threads all log as `main`.

## Expected differences

`scripts/differential-allow.json` lists what may differ, each entry with a reason:

| Field | Meaning |
| --- | --- |
| `type` | the event type; a trailing `*` is a prefix |
| `where` | field values the event must have, such as `{"executable": "rg"}` |
| `match` | a regular expression the event's JSON must contain |
| `agent`, `run` | only this agent's or run's events |
| `field` | the field to mask (dotted for nested), or `*` to drop the event |
| `pairs` | `runtime` (JVM vs native), `os` (Linux vs macOS), `repeat` (the same build twice) |
| `reason` | why it differs; required |

An entry is for a difference that is right: a sandbox backend's name, a tool's folder, a race the product allows. A bug
gets fixed, with a regression test first.

## Timing in the sessions (spec 202)

The sessions wait on events, never on time, so a fast build and a slow one log the same events:

| Was flaky | Cause | Now |
| --- | --- | --- |
| tui: one `plugins.display` fewer on one side | Plugin displays are held to one a second; a turn sent before the last display was shown merged it into the next | Each turn waits for its own display before the next prompt |
| limits: `sandbox.MaxCPUTime` on one side, `sandbox.MaxHeapMemory` on the other | The heap step grew by 64 KB strings, so slowly that on a slow runner the 2 s CPU limit came first | It fills 4 MB arrays and passes 64 MB in a few steps |
| Linux vs macOS: the git filter check found `filter.lfs.*` on macOS only | git reads the runner's global config, and the macOS image sets git-lfs's filter there | The nightly removes the runners' global filters before the streams |
| Linux vs macOS: "no differential stream from linux-amd64" when the macOS one was missing | A pattern download with one match unpacks into the path itself | One download per stream, each into its own folder |

## Run it locally

1. Build the binary: `mvn -B -ntp -Pnative -pl jharness-cli -am package -DskipTests`.
2. JVM vs native: `python3 -I scripts/differential.py jvm-vs-native jharness-cli/target/jharness --out /tmp/jh-diff`
   (the class path comes from Maven; `--deps-file FILE` takes a saved one). Exit code 0 is a match.
3. One build: `python3 -I scripts/differential.py run --binary jharness-cli/target/jharness --out /tmp/jh-a`, or
   `--jvm CLASSPATH`. `--no-tui` skips the TUI run.
4. Two streams: `python3 -I scripts/differential.py compare /tmp/jh-a/stream.jsonl /tmp/jh-b/stream.jsonl --pair repeat`.
5. Before adding a scenario, run the same binary twice and compare with `--pair repeat`: anything that differs needs a
   normalising rule or an allow-list entry first.

Keep the binary outside `/tmp` on Linux: the OS sandbox gives children a private `/tmp`, so the MCP server's proxy
bridge (the binary itself) isn't found there.

## Read a difference

```
First difference: run files, agent main, event 21 (api.call).
- `folders`: JVM "<missing>", native ["notes"]
```

1. The run is the scenario; the agent and position point at the record in both `stream.jsonl` files (the
   `differential-TARGET` artifact in CI, `differential-stream-TARGET` in the nightly).
2. Read the session logs in `DIR/bin/` and `DIR/jvm/` (homes `home*/.jharness/sessions/`) for the raw events.
3. A field missing or empty on the native side, a `ClassNotFoundException`, a missing resource or a charset error is a
   native-image gap: add the reachability metadata (`META-INF/native-image/…/reachability-metadata.json`) or the build
   argument, with a test.
4. A time or id that differs between two runs of one build is a normalising gap: fix `Normaliser` in
   `scripts/differential.py` and add a case to `scripts/differential-test.py`.

## Old session logs

`jharness-cli/src/test/resources/dev/jharness/cli/session-logs/` holds a log written by each earlier release (0.0.1,
0.0.2, 0.0.3), one by the current code (`v0.1.0-dev`), and `edge.jsonl` by hand (escape codes, markup, a future event
type, a line that isn't JSON, a missing envelope, a torn last line). `SessionLogGoldenTest` reads each through:

| Reader | Golden file |
| --- | --- |
| `jharness log FILE` | `NAME.log.txt` (and `edge.full.txt` for `--full`) |
| the viewer: `LogTail` into an `EventFeed`, then `index.html` and its scripts in GraalJS on a stand-in page (`viewer-dom.js`) | `NAME.viewer.txt`: the page's element tree, with classes and text |

When a reader changes on purpose:

1. `mvn -B -ntp -pl jharness-cli -am test -Dtest=SessionLogGoldenTest -Dsurefire.failIfNoSpecifiedTests=false -Djharness.golden.update=true`.
2. Review the golden files' diff: an old log must still read sensibly.
3. Commit them with the change.

To add a release's log: `python3 -I scripts/differential.py fixture --binary PATH/TO/jharness --out
jharness-cli/src/test/resources/dev/jharness/cli/session-logs/vX.Y.Z.jsonl` (`--mode bypass` for 0.0.1), add its name
to the test's list, and write its goldens as above.
