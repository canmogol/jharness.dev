# Soak test

`scripts/soak.py` runs one long JHarness session and fails when something grows that shouldn't (spec 159, D-195). It
runs every night on linux-amd64 and macos-aarch64 (`nightly.yml`, job `soak`), and by hand.

## What it runs

The built program's TUI in a pseudo-terminal, with recorded model replies (`--replay`), `--mode auto`, a trusted git
workspace and its own home. It sends turn after turn, cycling through:

| Turn | What it does |
| --- | --- |
| files | `writeFile`, `readFile`, `listFiles` and `grep` (both through `rg`) |
| git | `add`, `commit`, `status`, `log` |
| http | `api.http` to a local server, through the egress proxy (`allow 127.0.0.1:PORT` in the home's `network.rules`) |
| subagent | a foreground `api.spawnAgent` that reads a file in its own engine |
| mcp | `api.mcp` list and a tool call on a stdio MCP server (the test server, in the OS sandbox) |
| compute | a JS run that builds a string and an array |
| text | a reply with no code |

Every 25 turns `/clear` empties the conversation, so the conversation's expected growth doesn't hide a leak. At the
end it quits with Ctrl-D. `TMPDIR` is a new private folder, which JHarness uses on macOS; on Linux its folder is in `/tmp`, and the
test takes its name from the session's log.

## What it measures

Every 5 seconds:

| Metric | Linux | macOS |
| --- | --- | --- |
| `live_kb`: what full collections leave in use, JavaScript's objects, texts and buffers | the collector's log (`BUN_JSC_logGC`), the lowest since the last look, empty when there was none | the same |
| `memory_kb`: what the program holds itself | `/proc/PID/status` `RssAnon`, `RssShmem`, `VmSwap` | its physical footprint, by `proc_pid_rusage` |
| `rss_kb`: resident memory, to read only | `/proc/PID/status` `VmRSS` | `ps -o rss=` |
| `fds`: open file descriptors | `/proc/PID/fd` | `lsof -p PID` |
| `threads` | `/proc/PID/status` `Threads` | `ps -M` |
| `engines_kb`: the same as `memory_kb`, for the engines, the processes that run agent code | each one's | each one's |
| `children`: child processes, all levels | `/proc/*/stat` | `ps -A -o pid,ppid` |
| `log_bytes`: the session log | file size | file size |
| `tmp_bytes`, `tmp_entries`: JHarness's temporary folder | walk | walk |

`memory_kb`, `fds` and `threads` are the host's only. On macOS `engines_kb` counts too little of what an engine takes again, as they start without the setting
below; how much all of them hold at once has a bound in the [load test](load-test.md).

`live_kb` finds a leak in JavaScript, in the same way on every system. The many collections of young objects only don't count, as dead old ones are still in
what they leave. `memory_kb` moves by megabytes for other reasons and is there for the rest: a leak
outside JavaScript, or an allocator that breaks memory into pieces.

On macOS the footprint hardly counts memory that Bun's allocator gave back and uses again: of 200 MB that a program took for the second time it had 24.
So the test starts the program there with an allocator that gives nothing back (`MIMALLOC_PURGE_DELAY=-1`), and `memory_kb` is the most that was ever in use.

## The verdict

1. The first half of the turns, and 300 at least, are warm-up (the heap, caches, the first subagents); what follows is the window. A run by minutes goes on
   until it has 600 turns, for twice its time at most.
2. A least-squares slope per 100 turns is fitted to each metric over the window; for `live_kb` and `memory_kb` to the lowest value of each 25 turns, as
   what the collector hasn't freed yet is no growth.
3. A metric fails when its slope is over its bound **and** it grew by more than its floor over the window, so noise in a short run doesn't fail it:

| Metric | Bound per 100 turns | Floor |
| --- | --- | --- |
| `live_kb` | 2,048 KB | 4,096 KB |
| `memory_kb` | 6,144 KB, on macOS 16,384 KB | 16,384 KB, on macOS 32,768 KB |
| `engines_kb` | 1,024 KB | 16,384 KB |
| `fds` | 2 | 10 |
| `threads` | 1 | 8 |
| `children` | 0.5 | 2 |
| `tmp_bytes` | 64 KB | 1 MB |
| `tmp_entries` | 1 | 4 |

4. The session log grows by design; it fails when the last quarter of the turns writes more than 1.5 times as many bytes per turn as the third quarter (and more than 4 KB a turn).
5. The run also fails on: fewer than 6 samples, 200 turns or 8 samples with a full collection in the window, a value that a sample lacks, a turn that didn't finish in 120 s, a failed JS step or model call, an `http` turn that didn't reach the server, an exit code other than 0, a child process still running after exit, or anything left in the temporary folder.

The bounds and floors are in `BOUNDS` at the top of `scripts/soak.py`. `scripts/soak-test.py` checks the analysis (CI's lint job runs it).

The bound for `live_kb` lies between healthy sessions and one that keeps 32 KB a turn, five minutes each, side by side (2026-12-29), in MB per 100 turns.
"Cut short" is the verdict if the run had ended at any of its samples from 500 turns on:

| Session | Turns | `live_kb` | Cut short | `memory_kb` |
| --- | --- | --- | --- | --- |
| Linux x86-64, healthy, two | 712, 709 | 0.0, -0.1 | -1.4 to 0.8, none of 37 fails | 0.4, -0.7 |
| Linux x86-64, healthy, two on one processor each | 681, 669 | 0.4, -0.2 | -0.8 to 1.4, none of 33 fails | 1.7, 1.0 |
| Linux x86-64, with the leak | 708 | 3.5 | 3.2 to 4.3, all 18 fail | 5.5 |
| macOS ARM64, healthy, two | 611, 611 | 0.1, 0.1 | -0.4 to 1.0, none of 24 fails | 8.6, 5.8 |
| macOS ARM64, with the leak | 625 | 3.7 | 3.6 to 5.5, all 13 fail | 12.5 |

Later runs, on GitHub's machines too, gave up to 1.2 for a healthy one.

By `memory_kb` alone the two can hardly be told apart; its bound is about twice the most of a healthy session or more. The leaking one is the program with a
recorded model that keeps 16 KB for each call; the bounds of the Java version let it pass. The recorded model itself (`--replay`) keeps nothing: it once kept
every request, which was most of the growth here.

## Run it locally

1. Build the programs: `./build.sh`.
2. Run: `python3 -I scripts/soak.py run bin/here/jharness --minutes 5 --out work/soak-1` (`--turns N` instead of minutes; `--out` must be new or empty).
3. Read `summary.md` in the folder; the exit code is 0 for a pass, 1 for a fail.
4. `python3 -I scripts/soak.py analyze work/soak-1` prints the verdict again from the saved samples.

On Linux keep the programs outside `/tmp`: the OS sandbox gives children a private `/tmp`, so the MCP server's proxy
bridge (the program itself) isn't found there. A manual nightly run takes `soak-minutes` (30 to 60 for a long run):
`gh workflow run nightly.yml -f soak-minutes=45`.

## Read a failure

The `soak-<target>` artifact holds the run's folder:

| File | What's in it |
| --- | --- |
| `summary.md` | the table in the job summary: each metric's window start and end, slope, bound, result; then the checks |
| `samples.jsonl` | one sample per line: `t` (seconds), `turns`, and each metric |
| `result.json` | turns sent and done, failed steps and model calls with their errors, approvals answered, http hits, exit code, leftover processes and files, the verdict |
| `transcript.txt` | the terminal's last output, and what the program wrote to its standard error |
| `gc.log` | the collector's log, only of a run that failed |

| Failed | Look at |
| --- | --- |
| `live_kb` | Something is kept for each turn, subagent or process run. Rerun longer to see if it levels off; then compare heap snapshots (`Bun.generateHeapSnapshot`, `bun:jsc`'s `heapStats`) of the sources, early and late in a session |
| `memory_kb`, with `live_kb` level | A leak outside JavaScript: a native buffer or handle; or an allocator that can't use its pieces again |
| `engines_kb` | An engine that isn't ended after its run, or one that needs more from run to run |
| `enough full collections` | `gc.log`: no lines, or lines in another form after an update of Bun (`Collections.LINE` in `scripts/soak.py`) |
| `fds` | A stream, socket or file not closed: compare `ls -l /proc/PID/fd` (or `lsof -p PID`) early and late in a run |
| `threads` | Bun's own helper threads come and go. More than that is a native library's: the names are in `/proc/PID/task/*/comm` |
| `children` | A process not waited for or killed, an engine or its bubblewrap among them: `ps -ef --forest` under the jharness process |
| `tmp_*` | A temporary file or folder not deleted; the names are in the folder while it runs |
| `log bytes per turn` | An event that grows with the session (a whole history written each turn) |
| a check | `result.json`'s `errors` and `stuck`, and `transcript.txt` |
