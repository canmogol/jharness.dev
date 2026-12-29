# Load test

`scripts/load.py` runs one JHarness session under heavy load and fails when a cap gives, something hangs, or a
measurement passes its bound (spec 169, D-205). It runs every night on linux-amd64 and macos-aarch64 (`nightly.yml`,
job `load`), and by hand.

## What it runs

The built program's TUI in a pseudo-terminal, `--mode auto`, a trusted git workspace and its own home, as the soak test
([soak-test.md](soak-test.md)). The model is a local OpenAI-compatible server (the profile's `baseUrl`), not
`--replay`: a recording is one queue that agents running at once would race for. Each reply is picked by the
`[[load:ID]]` marker in the request's first prompt and the number of steps since, so every agent gets its own replies.

| Phase | What it does |
| --- | --- |
| mcp | `api.mcp` lists both servers' tools (one has 500, `fake_mcp_server.py --tools 500`) and calls the last one |
| outputs | `api.grep` over 2,000 generated files; a 9.5 MB file rewritten and `api.git` `diff` (about 19 MB of output); `writeFile` of 9.5 MB and of 19 MB (refused: over 10 MB), `readFile` of the big file (refused) and in parts; a JS run printing 10 MB; a 2 MB streamed reply |
| bursts | `agent.subagentsRunning` 16 (its maximum): a main turn asks for 16 + 2 background subagents; 16 start and the limit refuses 2. Each subagent writes, reads and greps a file, runs `git status` and `api.http` to a local server (through the egress proxy), and calls an MCP tool. While they run, letters are typed at the main prompt and timed until they show. Round 0 is warm-up |
| viewers | `/view`; 7 sockets read `/events` with the printed token (127.0.0.1 only), 1 never reads, a ninth must get 503. Two bursts run with them; every reading viewer must get every `turn.*` and `subagent.*` event of the log; the stuck one must be cut (15 s) and its slot freed |
| plugins | 5 plugins on every event all the way; none may fail or be turned off |

At the end it quits with Ctrl-D and checks the exit code, child processes and JHarness's temporary folder.

## Bounds

The bounds are `BOUNDS` at the top of `scripts/load.py`; `scripts/load-test.py` checks the analysis (CI's `lint` job runs it).
They are set from the Bun program's runs, two to five times the slowest for times and about twice the most for memory and counts (spec 251).

| Measurement | Measured | Bound | Catches |
| --- | --- | --- | --- |
| `startup_s`: start to the prompt with 500 MCP tools and 5 plugins | 0.61–1.25 s | 5 s | a slow start |
| `mcp_turn_s`: list every tool, call the last | 0.53–0.59 s | 2.5 s | a tool list that got quadratic |
| `main_request_kb`: largest main request (system prompt, tools) | 31–34 KB | 55 KB | every MCP tool's schema in the prompt |
| `grep_s`: `rg` over the tree | 0.83–1.38 s | 5 s | output read without its cap |
| `diff_s`: 19 MB `git diff` | 0.84–1.57 s | 6 s | an exact diff of a big rewrite again (minutes) |
| `write_s`: 9.5 MB write, refused 19 MB write and read, parts | 0.67–1.05 s | 4 s | the size checked after the diff |
| `print_s`: 10 MB printed | 0.51–0.60 s | 2.5 s | output kept in full |
| `long_reply_s`: 2 MB reply | 0.30–0.43 s | 1.75 s | a quadratic stream parser |
| `result_chars`: largest result sent to the model | 30,045 | 32,000 | the result cap (30,000) gone |
| `log_line_kb`: largest session-log line (`rg`'s `process.completed`) | 1,188 KB | 1,536 KB | a whole file in a log line (it was 9.7 MB) |
| `outputs_memory_mb`: most memory of the host in the outputs phase | 131–159 MB, macOS 248–308 | 350 MB, macOS 620 | a large output held several times |
| `round_s`: median burst, spawn to the last delivery | 4.3–6.5 s | 20 s | subagents running one at a time (16 × 2 s) |
| `sub_turn_p95_s`: a subagent's run | 4.1–11.1 s | 25 s | the same, per subagent |
| `echo_p95_ms`, `echo_max_ms`: a typed key during a burst | 40–171, 45–282 ms | 600, 1,200 ms | the prompt blocked by the burst |
| `model_retries_pct`: model calls retried per 100 subagents | 0 | 3 | the proxy failing new clients more often |
| `burst_memory_mb`: most memory of the host in the bursts | 157–197 MB, macOS 314–342 | 350 MB, macOS 680 | something kept for each subagent |
| `burst_engines_mb`: most memory of all engines in the bursts | 66–113 MB, macOS 156–160 | 200 MB, macOS 290 | engines that stay, or need more |
| `burst_threads`: peak threads | 10–19 | 40 | a thread per request or subagent |
| `viewer_round_ratio`: rounds with 8 viewers over without | 0.94–1.16 | 1.75 | viewers slowing the session |
| `viewer_lag_s`: a reading viewer behind an event | 0.03–0.23 s | 1.5 s | a viewer falling behind the burst |
| `threads_left`, `fds_left`: at the end over after the first round | -3–0, 1–8 | 8, 16 | one thread or descriptor left per subagent (16 a round) |

- Measured from 27 to 29 December 2026: six runs on the Linux VPS, two on GitHub's Linux x86-64 and one on its macOS ARM64; memory in three runs
  on the VPS and two on a Mac, as it was counted in another way before.
- Memory is what a process holds itself, as in the [soak test](soak-test.md#what-it-measures), the engines' too: each is a process of its own.
- macOS checks a new binary the first time it runs (about 5 s), so the driver runs `BINARY --version` once before it times start-up.

Each check must pass too: every phase ran; the limit started 16 and refused the rest; every subagent step and model
call succeeded; every `api.http` reached the server; keys echoed in every burst; the outputs' caps held; 8 viewers
and a ninth refused; every reading viewer got every event; the stuck viewer was cut and its slot freed; every plugin
ran; exit code 0; no child process or temporary file left.

## Run it locally

1. Build the programs: `./build.sh`.
2. Run: `python3 -I scripts/load.py run bin/here/jharness --out work/load-1` (`--out` must be new or empty).
3. Read `summary.md` in the folder; the exit code is 0 for a pass, 1 for a fail.
4. `python3 -I scripts/load.py analyze work/load-1` prints the verdict again from the saved results.

| Option | Default | What |
| --- | --- | --- |
| `--rounds N`, at least 2 | 3 | burst rounds after the warm-up (the viewers add two) |
| `--running N` | 16 | `agent.subagentsRunning`; lower it on a small machine |
| `--extra N` | 2 | subagents asked for over the limit |
| `--tools N` | 500 | tools of the second MCP server |
| `--plugins N` | 5 | plugins |

A run takes about 65 s (3 rounds) and under 1 GB of memory with 16 subagents. A manual nightly run takes
`load-rounds`: `gh workflow run nightly.yml -f load-rounds=10`. Keep the programs outside `/tmp` on Linux, as for the
soak test.

## Read a failure

The `load-<target>` artifact holds the run's folder:

| File | What's in it |
| --- | --- |
| `summary.md` | the job summary: each measurement with its bound, then the checks and the first errors |
| `result.json` | every phase's raw data: rounds (started, refused, times, echoes), viewers, slow echoes with the screen, thread names when idle, errors |
| `samples.jsonl` | The host's memory, threads and descriptors, the engines' memory and the children every 0.5 s, with the phase |
| `transcript.txt` | the terminal's last output |

| Failed | Look at |
| --- | --- |
| a time bound | `samples.jsonl` around the phase: CPU-bound (RSS steady) or waiting |
| `burst_threads`, `threads_left` | `result.json` `thread_names` (Linux): the names that grew |
| the limit check | `rounds[].started`: more than 16 means a subagent ended early (a failed step or model call, in `errors`) |
| a viewer check | `viewers`: lines and events per reader, what each missed, the stuck viewer's status |
