# Differential tests

The same input twice; the outputs must match (spec 170, D-206). The Java version compared its JVM build with the native
binary; there is one kind of build now.

| Test | Compares | Where |
| --- | --- | --- |
| Twice the same | Two runs of the built program on the same recorded sessions | `build.yml`'s `programs` job, every target, every pull request |
| Linux vs macOS | The built program's stream on linux-amd64 and macos-aarch64 | `nightly.yml`, jobs `soak` and `differential-os` |
| Old session logs | Logs written by earlier releases, read by today's `jharness log` and viewer, against golden files | `SessionLogGoldenTest` in `test/cli/subcommands.test.ts` |
| With 0.0.6 | 0.0.6's own classes or program and ours, on random input | by hand, [below](#comparison-with-006) |

"Twice the same" finds what a run leaves to chance: the order of events, a time or an id that isn't normalised. Without it a
difference between two systems would say nothing.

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
| This run's folders, the session folder's name, the session's temporary folder (`jharness-` and six characters) | `<OUT>`, `<JTMP>`, `<DIR>`, `jharness-<N>` |
| The local server's port | `<PORT>` |
| Commit hashes | `<HASH>` |
| `durationMs` and other `*Ms` fields, `pid`, `port` | `<N>` |
| `rg --json` timings, what a sandbox limit measured | `<N>` (the limit itself stays) |
| On screen text (stdout, `jharness log`): times, dates, durations | `<HH:MM>`, `<DATE>`, `<DUR>` |
| A line that `jharness log` cut (it ends in `…`) and that names a folder | Kept up to that name, as its length decides where the cut falls. The event is compared whole. A false alarm is left where a line is cut on one machine only, or within a folder's name: then compare the events |

Each agent's events keep their order. Agents (subagents, plugins) run side by side, so how their events interleave isn't
compared. In the TUI run each turn's events are compared as a set: its status line, branch watch and input all log as
`main`.

## Expected differences

`scripts/differential-allow.json` lists what may differ, each entry with a reason:

| Field | Meaning |
| --- | --- |
| `type` | the event type; a trailing `*` is a prefix |
| `where` | field values the event must have, such as `{"executable": "rg"}` |
| `match` | a regular expression the event's JSON must contain |
| `agent`, `run` | only this agent's or run's events |
| `field` | the field to mask (dotted for nested), or `*` to drop the event |
| `pairs` | `os` (Linux vs macOS), `repeat` (the same build twice) |
| `reason` | why it differs; required |

An entry is for a difference that is right: a sandbox backend's name, a tool's folder, a race the product allows. A bug
gets fixed, with a regression test first.

## Timing in the sessions (spec 202)

The sessions wait on events, never on time, so a fast machine and a slow one log the same events. Found in the Java version:

| Was flaky | Cause | Now |
| --- | --- | --- |
| tui: one `plugins.display` fewer on one side | Plugin displays are held to one a second; a turn sent before the last display was shown merged it into the next | Each turn waits for its own display before the next prompt |
| limits: `sandbox.MaxCPUTime` on one side, `sandbox.MaxHeapMemory` on the other | The heap step grew by 64 KB strings, so slowly that on a slow runner the 2 s CPU limit came first | It fills 4 MB arrays and passes 64 MB in a few steps |
| Linux vs macOS: the git filter check found `filter.lfs.*` on macOS only | git reads the runner's global config, and the macOS image sets git-lfs's filter there | The nightly removes the runners' global filters before the streams |
| Linux vs macOS: "no differential stream from linux-amd64" when the macOS one was missing | A pattern download with one match unpacks into the path itself | One download per stream, each into its own folder |

## Run it locally

1. Build the programs: `./build.sh`.
2. One run: `python3 -I scripts/differential.py run --binary bin/here/jharness --out work/diff-a` (about 15 seconds; the folder
   must be new or empty). `--no-tui` skips the TUI run.
3. The same again with `--out work/diff-b`.
4. `python3 -I scripts/differential.py compare work/diff-a/stream.jsonl work/diff-b/stream.jsonl --pair repeat`. Exit code 0 is a
   match.
5. Before adding a scenario, do the same: anything that differs needs a normalising rule or an allow-list entry first.

Keep the checkout outside `/tmp` on Linux: the OS sandbox gives children a private `/tmp`, so the MCP server's proxy
bridge (the program itself) isn't found there.

## Read a difference

```
First difference: run files, agent main, event 1 (sandbox.os).
- `tmp`: A "/tmp/jharness-nTDnsA/tmp", B "/tmp/jharness-Ok5Cto/tmp"
```

1. The run is the scenario; the agent and position point at the record in both `stream.jsonl` files (the
   `differential-TARGET` artifact in CI, `differential-stream-TARGET` in the nightly).
2. Read the session logs under `--out` (homes `home*/.jharness/sessions/`) for the raw events.
3. A time, id or random name that differs between two runs of one build, as in the example, is a normalising gap: fix
   `Normaliser` in `scripts/differential.py` and add a case to `scripts/differential-test.py`.
4. An event that comes only at times, or in another order, is a fault of the program or of the scenario. Find which.

## Old session logs

`test/cli/golden/session-logs/` holds a log written by each of the releases 0.0.1, 0.0.2 and 0.0.3, one by the Java code
after them (`v0.1.0-dev`), and `edge.jsonl` by hand (escape codes, markup, a future event
type, a line that isn't JSON, a missing envelope, a torn last line). `SessionLogGoldenTest` reads each through:

| Reader | Golden file |
| --- | --- |
| `jharness log FILE` | `NAME.log.txt` (and `edge.full.txt` for `--full`) |
| the viewer: the log's events, then `index.html` and its scripts on a stand-in page (`test/cli/golden/viewer-dom.js`) | `NAME.viewer.txt`: the page's element tree, with classes and text |

When a reader changes on purpose:

1. `JHARNESS_GOLDEN_UPDATE=1 bun test ./test/cli/subcommands.test.ts -t SessionLogGoldenTest`.
2. Review the golden files' diff: an old log must still read sensibly.
3. Commit them with the change.

To add a release's log: `python3 -I scripts/differential.py fixture --binary PATH/TO/jharness --out
test/cli/golden/session-logs/vX.Y.Z.jsonl`, add its name
to the test's list, and write its goldens as above.

## Comparison with 0.0.6

`compare/` asks 0.0.6, the last Java version, and this one the same random questions, and shows where the answers differ. It
was how the port was checked (D-304). Now it is for a change that touches what a part covers and shouldn't alter behaviour;
the specs say what is right, and what they changed on purpose since the move differs (D-310).

| Part | Asks about |
| --- | --- |
| `events` | Text, JSON, events, their levels, the browser view |
| `config` | Settings, themes, prices, units, credentials, secrets |
| `security` | Globs, the deny list, permissions and rules |
| `net` | Addresses, network rules, URLs, pages, git hosts' answers, reviews |
| `process` | Sandbox arguments, git, patterns, tool definitions, searches, git calls that run out of time |
| `llm`, `mcplsp` | Requests, streams and errors of models; messages and sessions of MCP and language servers |
| `host`, `api` | Diffs, reads, charsets, checkpoints; whole sessions of `api` calls with `/undo` |
| `agent`, `subagents` | Code blocks, definitions, plans, prompts; sessions with subagents and plugins |
| `session`, `commands`, `tui`, `hidden` | The whole programs: runs without a terminal, subcommands, the line editor and screens, what is told of hidden files |

1. `scripts/setup.sh` fetches 0.0.6's source into `third_party/jharness`. Most parts need a JDK 25 and the Java libraries that
   building 0.0.6 puts into `~/.m2`; some need 0.0.6's program, which `scripts/build-jharness.sh` builds. The head of each
   `run.sh` says which.
2. `scripts/capped.sh compare/security/run.sh work/compare-security 7 1`: a folder for the answers, a seed and a size. `security`
   takes three minutes.
3. Read each difference. `product/differences.md` has those that were meant when the port ended. `security` always shows a
   few names with letters that Bun's newer Unicode version folds and Java's doesn't.
4. **Prove that the comparison can fail** before you trust a zero: plant a mistake and see it reported. Several parts have some ready
   (`PLANT=NAME`, `JH_PLANT=1`).

0.0.6 with `--replay` reads the keys in the real home whatever `--home` says. So a comparison of whole programs uses a made-up
home and models on 127.0.0.1 only, and refuses a case that names anything else (`test/cli/compareguard.test.ts` checks that
for `compare/tui`).
