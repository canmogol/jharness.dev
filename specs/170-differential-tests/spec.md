# Spec 170 — Differential tests

Status: Draft · Phase: After v0.1 · Created: 2026-12-14

## Summary

JHarness ships as a Native Image binary but is developed and unit-tested on the JVM, and it ships for Linux and macOS. A
reflection, resource or configuration gap in the native image shows only at run time, in the code path that needs it;
a platform difference shows only on the platform. Session logs also outlive the release that wrote them, so a reader
change can make an old log unreadable without any test noticing. This spec adds differential tests: the same recorded
sessions run through two implementations whose normalised event streams must match (the JVM build against the native
binary in every PR's native job; the Linux binary against the macOS one nightly, with an allow-list of expected
differences), and a golden test that reads session logs written by earlier releases through today's `jharness log` and
viewer.

## Roadmap items

- Differential tests: the same recorded sessions through the JVM build and the native binary in every PR, and through the Linux and macOS binaries nightly, with an allow-list of expected differences; session logs of earlier releases read through today's `jharness log` and viewer against golden output (D-206, spec 170)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A native-image gap (a class kept only for reflection, a resource, a charset) fails the PR that caused it, naming the first event that differs | User, 2026-12-14 |
| — | What differs between Linux and macOS on purpose is written down once, with a reason, and anything else fails the nightly | User, 2026-12-14 |
| — | A session log from an earlier release still reads the same in `jharness log` and the browser view after a format or reader change | User, 2026-12-14 |

## Design

| Part | Choice |
| --- | --- |
| Driver | `scripts/differential.py run (--binary B \| --jvm CLASSPATH) --out DIR`: a fixed git workspace (fixed author date), homes per scenario, a local HTTP server; each scenario a headless `-p` run with `--replay`, then a TUI session in a pseudo-terminal (plugins load only there) |
| Scenarios | files (write, edit, move, delete, list, `rg` grep, stat, `readBytes` in windows-1252 and hex), git (add, commit, status, log, diff), `api.http` through the proxy (allowed and blocked), a foreground subagent, an MCP tool, the example hook blocking a write, the example custom agent refused a write, JS errors (throw, syntax, type, JSON, unknown api, bad arguments, outside the workspace), sandbox limits (CPU time, heap, output size, deep nesting), `api.models`/`tools`/`help`, `--resume`, `--output json`; then `--version`, `log`, `usage --json`, `tools`, and `jharness view` (the page and its files by digest, the first events it streams); the TUI turns with the example plugin. Step results go into the log with `api.emit` (`custom.result`) |
| Stream | Every run's session-log events, normalised, grouped by run and agent (each agent's order kept; agents run on their own threads); each run's exit code and stdout; `jharness log last` lines for five runs; in the TUI run a turn's events are compared as a set (its status line, git watch and input threads all log as `main`) |
| Normalising | Dropped: event `id`, `ts`. Replaced: this run's folders, session ids (numbered in order), the session folder's name, temporary folder names, the server's port, commit hashes, durations and pids (`*Ms`, `pid`), `rg --json` timings, what a sandbox limit measured (the limit stays), and on screen text times, dates and durations |
| Compare | `differential.py compare A B --pair runtime\|os\|repeat`: masks the allow-list's fields for the pair, matches records by run, agent and position, and names the first difference: run, agent, position, type and each differing field (a diff for multi-line values). Exit 1 on a difference |
| Allow-list | `scripts/differential-allow.json`: entries of `type` (a trailing `*` is a prefix), optional `where` (field values), `match` (a regex on the event), `agent`, `run`, the `field` to mask (`*` drops the event), `pairs` and a `reason`, which is required |
| JVM vs native | `differential.py jvm-vs-native BINARY`: both builds, then `compare --pair runtime`; the class path from `--deps-file` (Maven's `dependency:build-classpath`, written by the native build's own Maven run in CI) or from Maven. In `build.yml`'s `native jharness` job on every target, after the chaos check; both streams as the `differential-TARGET` artifact (14 days) |
| Linux vs macOS | `nightly.yml`: the `soak` job's native binary also writes its stream (`differential-stream-TARGET`, 30 days); job `differential-os` downloads both and runs `compare --pair os` into the job summary |
| Old logs | `SessionLogGoldenTest` (jharness-cli, JVM): logs under `session-logs/` written by 0.0.1, 0.0.2, 0.0.3 and this branch (`differential.py fixture`, paths neutral), and `edge.jsonl` by hand (escape codes, markup, a future event type, a line that isn't JSON, a missing envelope, a torn last line). Each goes through `jharness log FILE` (and `--full` for `edge`) and through the viewer: `LogTail` into an `EventFeed`, then `index.html`, `highlight.js`, `markdown.js` and `app.js` in GraalJS on a stand-in page (`viewer-dom.js`) whose element tree is printed. Each output must equal its golden file; `-Djharness.golden.update=true` rewrites them |
| Script tests | `scripts/differential-test.py` (normalising, grouping, allow-list, comparison, the command's exit codes), in the `lint` job |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `differential.py run` drives a build (the native binary or the JVM class path) through recorded sessions covering file operations, `rg`, git, `api.http` through the proxy, a subagent, an MCP tool, a hook, a custom agent, a plugin in the TUI, JS errors, sandbox limits, resume, JSON output, the log, usage and tools commands and the browser view, and writes the normalised stream. |
| AC-02 | The stream normalises what legitimately differs (times, durations, pids, ids, paths, ports, hashes, temporary folders); two runs of the same build match. |
| AC-03 | `differential.py compare` names the first differing event (run, agent, position, type) and its fields; expected differences are in one allow-list file, each with a reason, per pair. |
| AC-04 | The JVM vs native comparison runs in `build.yml`'s `native jharness` job on every target, reusing its binary, at a cost under about 2 minutes; both streams are an artifact. |
| AC-05 | `nightly.yml` compares the Linux and macOS native streams with the `os` allow-list, into the job summary. |
| AC-06 | Session logs of 0.0.1, 0.0.2, 0.0.3 and this branch, and a hand-written edge log, render in `jharness log` and the viewer as their checked-in golden files say, in a JVM test. |
| AC-07 | Real differences found are fixed with a regression test first, or listed below. |
| AC-08 | `scripts/differential-test.py` runs in the `lint` job; the scripts pass `ruff`, the workflows `actionlint` and the action pin check. |
| AC-09 | `docs/differential-tests.md` says what each test compares, how to run it and how to read and resolve a difference; `CONTRIBUTING.md`, D-206, Q217 and the roadmap say so. |

## Findings

| Finding | What | Done |
| --- | --- | --- |
| JVM and native match | On Linux (this branch's binary and the JVM build), every scenario's normalised stream matched: no reflection, resource or charset gap in what the scenarios reach | — |
| The check works | A binary of an earlier branch differs at the first `api.call` whose `folders` field it lacks; the script tests plant each kind of difference | — |
| Example plugin's branch | `examples/.jharness/plugins/changes` read `On branch NAME` from `api.git({op: "status"})`, whose output is porcelain (`## main`), so it showed "detached" on every branch | Fixed; `PluginRunnerTest.theExampleShowsTheBranch` first |
| MCP server's exit | At the end of a session the MCP server either exits on its closed stdin (0) or is killed (137), whichever comes first | Allow-listed (`repeat`, `runtime`, `os`) |
| TUI event order | In the TUI, the status line, the git branch watch and the input thread all log as agent `main`; their order at start varies between runs | Compared per turn as a set |
| Context size by platform | `turn.completed`'s `contextTokens` differs by one between linux-amd64 and linux-aarch64: the system prompt names the architecture | Allow-listed (`os`) |
| JVM vs native cost | The CI step takes 45 s on linux-amd64 and 44 s on linux-aarch64, so it runs in every PR | — |
| Old logs read | 0.0.1 to 0.0.3 logs read without errors in `jharness log` and the viewer; their goldens are recorded | — |
| Events without an envelope | A line without `turn` (only possible by hand) shows as `tundefined` and `turn undefined done` in the viewer; `jharness log` shows `t0` and `--:--:--` | Listed: cosmetic, recorded in `edge`'s golden |

## Out of scope

- A real browser for the viewer's golden: `viewer-dom.js` models elements, text and classes, not layout or CSS (the real-browser checks stay manual, D-086).
- Fixing the clock or ids inside JHarness for tests: the normaliser replaces them instead.
- linux-aarch64 in the Linux vs macOS comparison (its PR stream is an artifact too).
- Background subagents in the scenarios (their replies race the main agent's in a recording).

## Dependencies and assumptions

- `--replay`, `--home`, the TUI in a pseudo-terminal and `jharness view` as the native jobs use them; the JVM build runs `dev.jharness.cli.Main` with the same arguments.
- The nightly `soak` job's native binary on linux-amd64 and macos-aarch64.
- Release binaries 0.0.1–0.0.3 wrote the checked-in old logs once; the test needs only the logs.
