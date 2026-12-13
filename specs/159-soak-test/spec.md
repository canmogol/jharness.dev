# Spec 159 — Soak test

Status: Draft · Phase: After v0.1 · Created: 2026-12-13

## Summary

JHarness is a long-running process: one TUI session runs many turns, each with a fresh isolate `Context`, subagents with their own `Engine`, processes through `ProcessRunner`, traffic through the egress proxy, MCP servers and an ever-longer session log. No check ran more than a few turns in one process, so a leak per turn (memory, a file descriptor, a thread, a child process, a temporary file) would only show in a user's long session. This spec adds a soak test: `scripts/soak.py` drives the native binary's TUI through a pseudo-terminal with recorded replies for hundreds of turns that exercise each of those parts, samples the process over time, and fails on sustained growth after warm-up or on anything left behind at exit. It runs nightly on linux-amd64 and macos-aarch64 for 5 minutes, and for longer by hand.

## Roadmap items

- Soak test: a long native TUI session with recorded replies, sampled for memory, file descriptors, threads, child processes, session log and temporary files; fails on growth after warm-up or leftovers at exit; nightly on Linux and macOS (D-195, spec 159)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A leak that adds up over a long session is found by a nightly run, not by a user whose session slowed down after hours | User, 2026-12-13 |
| — | A failed soak says which metric grew, by how much per 100 turns, and leaves the samples to read | User, 2026-12-13 |

## Design

| Part | Choice |
| --- | --- |
| Driver | `scripts/soak.py run BINARY`: the TUI in a pseudo-terminal (as `scripts/tui-pty-check.py`), `--replay` with a recording generated for the run, `--mode auto`, a trusted git workspace, its own home. A turn is sent once the last one's `turn.completed` (agent `main`) is in the session log. A reader thread drains the terminal and answers any approval with `y` |
| Turns | A cycle of seven: files (`writeFile`, `readFile`, `listFiles`, `grep`), git (`add`, `commit`, `status`, `log`), http (`api.http` to a local server through the proxy, allowed by a `network.rules` line), a foreground subagent, MCP (`list` and a tool call on the test stdio server), a JS computation, a reply with no code. `/clear` every 25 turns, so the conversation's own growth doesn't count |
| Length | `--minutes M` (default 3) or `--turns N`. Nightly: 5 minutes; `workflow_dispatch` input `soak-minutes` for a long run (30–60) |
| Samples | Every 5 s: RSS, open file descriptors, threads, child processes at every level (Linux `/proc`; macOS `ps`, `lsof`), the session log's size, the size and entries of JHarness's temporary folder (a private `java.io.tmpdir`), and the turns done. Appended to `samples.jsonl` as they're taken |
| Verdict | The second half of the turns is the window (the first is warm-up). A least-squares slope per 100 turns per metric; a metric fails when the slope is over its bound and it grew by more than its floor over the window. The session log fails when its bytes per turn in the last quarter exceed 1.5 times the third quarter's (and 4 KB). Bounds in `docs/soak-test.md` |
| Exit checks | Every turn finished (120 s each); no failed JS step or model call; every http turn reached the server; exit code 0 after Ctrl-D; no child process seen during the run still alive; nothing left in the temporary folder |
| Output | `samples.jsonl`, `result.json`, `summary.md` (for `$GITHUB_STEP_SUMMARY`), `transcript.txt`; `soak.py analyze DIR` redoes the verdict from them |
| CI | `nightly.yml` job `soak`, matrix linux-amd64 (`ubuntu-24.04`) and macos-aarch64 (`macos-26`): `host-setup`, the native binary, the soak, the summary, the `soak-<target>` artifact (30 days). No watchdog: scheduled runs wait for a macOS runner |
| Analysis tests | `scripts/soak-test.py` (as `scripts/action-pins-test.py`): slope, window, each bound and floor, the log rate, each exit check, the summary, the `analyze` command; in the `lint` job |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `scripts/soak.py run` drives the native binary's TUI with recorded replies for hundreds of turns of JS runs, file writes and reads, `rg`, git, `api.http` through the proxy to a local server, foreground subagents and an MCP tool, with `/clear` every 25 turns, and quits with Ctrl-D. |
| AC-02 | It samples RSS, file descriptors, threads and child processes (Linux `/proc`, macOS `ps`/`lsof`), the session log's size and JHarness's temporary folder over time, into `samples.jsonl`. |
| AC-03 | It fails on a metric whose least-squares slope over the second half is over its documented bound and floor, on a session log that writes more per turn as it goes, and on a turn that failed or didn't finish, a non-zero exit, a child process left running or a file left in the temporary folder; `summary.md` is a table of each. |
| AC-04 | `scripts/soak-test.py` tests the analysis and runs in the `lint` job; the scripts pass `ruff`, the workflows `actionlint` and the action pin check. |
| AC-05 | `nightly.yml` runs it on linux-amd64 and macos-aarch64: 5 minutes a night, `soak-minutes` by hand; the summary goes to `$GITHUB_STEP_SUMMARY` and the samples to an artifact. |
| AC-06 | It passes on this repository's binary on Linux in a short and a longer run, and what it found is written up (below). |
| AC-07 | `docs/soak-test.md` says what it measures, how to run it and how to read a failure; `CONTRIBUTING.md`, D-195, Q206 and the roadmap say so. |

## Findings

Filled in from the runs in `plan.md`'s checks.

## Out of scope

- Background subagents (their replies race the main agent's in a recording), build tools (Maven, npm, Go) and the browser view.
- Heap dumps or profiling: the soak finds the growth; a JVM run finds the cause.
- A soak on linux-aarch64.

## Dependencies and assumptions

- `--replay`, the TUI in a pseudo-terminal and the native binary as `build.yml`'s `native jharness` job and `tui-pty-check.py` use them.
- Python 3.9 or later and git on the runners.
