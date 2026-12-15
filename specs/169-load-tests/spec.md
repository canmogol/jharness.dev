# Spec 169 — Load tests

Status: Draft · Phase: After v0.1 · Created: 2026-12-14

## Summary

The soak test (spec 159) runs one thing at a time for a long time. No test ran many things at once or one thing at its largest: the most background subagents the settings allow, a process that prints tens of MB, a 10 MB file, a reply of megabytes, eight browsers watching a burst, an MCP server with hundreds of tools. This spec adds a load test: `scripts/load.py` drives the native binary's TUI through a pseudo-terminal against a local model server, runs each of those, measures latency, memory, threads, file descriptors and how fast a typed key shows, and fails when a cap gives, something hangs, or a measurement passes its bound. It runs nightly on linux-amd64 and macos-aarch64, and longer by hand or by `workflow_dispatch`. The bugs it found are fixed, each with a JVM test first.

## Roadmap items

- Load tests: the most background subagents at once and more, large outputs, 8 viewers during a burst, an MCP server with 500 tools and several plugins; native TUI, measured against bounds; nightly on Linux and macOS (D-205, spec 169)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Running the most subagents the settings allow keeps the prompt responsive, refuses the extra ones and leaves nothing behind | User, 2026-12-14 |
| — | A huge output, file or reply is cut at its cap, never hangs the session and never takes all the memory | User, 2026-12-14 |
| — | Watching a session in several browsers doesn't slow it, and a tab that stops reading doesn't keep others out | User, 2026-12-14 |

## Design

| Part | Choice |
| --- | --- |
| Driver | `scripts/load.py run BINARY`: the TUI in a pseudo-terminal, sampling and leftover checks from `scripts/soak.py`; `--mode auto`, a trusted git workspace, its own home; Ctrl-D at the end |
| Model | A local OpenAI-compatible server (a model profile's `baseUrl`), not `--replay`: a recording is one queue, and agents running at once would take each other's replies. Each request's reply is chosen by the `[[load:ID]]` marker in its prompt and the steps since; the server keeps each step's result for the checks. HTTP/1.1 keep-alive, as model servers do |
| Bursts | `agent.subagentsRunning` 16 (its maximum), `subagentsPerTurn` 24: a main turn spawns 16 + `--extra` (2) background subagents. Each runs 3 steps: `writeFile`/`readFile`/`grep`, `git status` and `api.http` to a local server through the proxy, an MCP tool. Their first reply waits 2 s, so the extra spawns come while all 16 run and the limit must refuse them. Round 0 is warm-up; `--rounds` (default 3) more, plus two with viewers |
| Echo | During each burst, six letters are typed at the main prompt; the time until each shows on the screen is the echo latency |
| Large outputs | `rg` over 2,000 files; `git diff` of a 19 MB rewrite; a 9.5 MB `writeFile`, a 19 MB one that must be refused, a `readFile` of it refused and read in parts; a process printing 10 MB; a 2 MB model reply. Each result must stay under the result cap and each log line under its bound |
| Viewers | `/view`; seven sockets on 127.0.0.1 with the printed token read the event stream, one never reads (a stuck tab), a ninth must get 503. Two bursts run with them; every reading viewer must get every `turn.*` and `subagent.*` event in the log; the stuck one must be cut and its slot freed |
| MCP and plugins | A second stdio server with 500 tools (`fake_mcp_server.py --tools 500`), listed and called; 5 plugins on every event, none failed or turned off |
| Verdict | Bounds per measurement (`BOUNDS` in `load.py`, table in `docs/load-test.md`) and checks: every phase ran, the limit started 16 and refused the rest, every step succeeded, no failed model call, exit 0, no child process or temporary file left |
| Output | `samples.jsonl`, `result.json`, `summary.md`, `transcript.txt`; `load.py analyze DIR` redoes the verdict |
| CI | `nightly.yml` job `load`, linux-amd64 and macos-aarch64; `workflow_dispatch` input `load-rounds`; summary and `load-<target>` artifact. PR CI runs only the analysis tests (`scripts/load-test.py`, `lint` job): a run takes about 2 minutes on top of a native build |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `scripts/load.py run` drives the native binary's TUI against a local model server whose replies don't depend on the order of calls, samples RSS, threads and file descriptors, and quits with Ctrl-D. |
| AC-02 | Each burst asks for 16 + 2 background subagents with `agent.subagentsRunning` 16: 16 start, 2 are refused by the limit, every step succeeds; round time, subagent turn time and the echo latency of keys typed during it are measured. |
| AC-03 | `rg` over a big tree, a 19 MB `git diff`, a 9.5 MB write and a refused 19 MB write, a refused large read and parts read, a 10 MB print and a 2 MB reply each finish within their bound, with the model's result and every log line under their caps. |
| AC-04 | With 8 viewers (one stuck) a ninth is refused; every reading viewer gets every checked event; the stuck viewer is cut and its slot freed; rounds with viewers take at most a bounded ratio of rounds without. |
| AC-05 | An MCP server with 500 tools is listed and called; 5 plugins run on every event and none fails or is turned off. |
| AC-06 | Each bug found has a JVM regression test: a large diff, a long diff line, a late viewer's backlog, a line lost after a full batch, a stuck viewer's slot, events shown twice after a reconnect, `LiveFeed` memory per event, HTTP clients left open. |
| AC-07 | The verdict, checks, summary and `analyze` are tested by `scripts/load-test.py` in the `lint` job. |
| AC-08 | `nightly.yml` runs the load test on linux-amd64 and macos-aarch64 with a `load-rounds` input, writes the summary and keeps the results 30 days. |
| AC-09 | Bounds are set from measured runs with margin; Findings lists the measurements and what each bound catches. |
| AC-10 | `docs/load-test.md` says how to run it, what it does and the bounds; `CONTRIBUTING.md` points to it; D-205 and the roadmap row are added. |

## Out of scope

- Many sessions at once, or a session over SSH; one TUI is what users run.
- A real model: load is about JHarness, not the model's speed.
- Windows (after v0.1).

## Findings

Bugs the load test found, each fixed with its test first:

| # | Bug | Fix | Test |
| --- | --- | --- | --- |
| 1 | A large rewrite's diff (Myers, `java-diff-utils`) took minutes of CPU; it ran even for a write over the 10 MB limit, before the size check | Past 10,000 changed lines, the changed middle is one hunk | `DiffsTest.aRewrittenLargeFileDiffsQuickly` |
| 2 | One long line put a whole 9.5 MB file into `file.changed`, the approval and the session log | Diff lines are cut at 2,000 characters | `DiffsTest.aLongLineIsCut` |
| 3 | A viewer that opened after 20,000 events was cut at once: its queue was the live allowance, not the backlog plus it | The queue holds the backlog and the allowance | `SessionViewerTest.aLateViewerGetsTheWholeBacklog` |
| 4 | The line that ended a full 256 KB batch was dropped | The batch loop keeps it | the same test |
| 5 | A viewer that stopped reading held one of the 8 slots forever (its write blocked) | Cut after a 15 s stalled write or a full queue, freeing the slot | `SessionViewerTest.aViewerThatStopsReadingIsCutAndFreesItsSlot` |
| 6 | After a reconnect the page showed the resent backlog twice | The page skips ids it has shown and says it caught up | `ViewerReconnectTest` |
| 7 | `LiveFeed`'s `seen` set grew by one id per event for the session's life | It keeps only the ids read from the log at the start | `ViewTest.theLiveFeedKeepsNothingPerEvent` |
| 8 | Each `api.http` request and each subagent with its own model client left a JDK `HttpClient` (a selector thread, file descriptors) until a garbage collection: hundreds after a few bursts | A request's client is shut down after it; a closed subagent's provider closes its client | `HttpOperationsTest.eachRequestsClientIsShutDown`, `SubagentModelTest.aClosedSubagentsModelClientIsShutDown` |

The viewer issues raised before the spec: the overflow cut-off without notice (3, and the page now says when it reconnected), a never-reading viewer holding a slot (5) and `LiveFeed`'s `seen` set (7) were all real.

Not fixed:

| # | Finding | Why not fixed | Covered by |
| --- | --- | --- | --- |
| 9 | About 1 in 100 subagents' first model call fails at once with "HTTP/1.1 header parser received no bytes": always a fresh client's first request through the egress proxy (its 407 challenge), only under a burst in the native binary. The profile's retries recover it | Not reproduced in the JVM (960 fresh clients' first POSTs through the proxy, 48 at once, all passed), so there is no failing test to fix it against | `model_retries_pct` bound; with `retries: 0` every one fails the run |
| 10 | 16 subagents peak at 2.0–2.8 GB RSS: each has its own `Engine` (D-071) | By design; the bound catches an engine kept after close | `burst_rss_mb` |

Measurements and the bounds set from them: `docs/load-test.md`. The bounds come from Linux runs; the macOS runs (nightly, and by hand on arm64) may move the time bounds.
