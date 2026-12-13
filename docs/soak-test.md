# Soak test

`scripts/soak.py` runs one long JHarness session and fails when something grows that shouldn't (spec 159, D-195). It
runs every night on linux-amd64 and macos-aarch64 (`nightly.yml`, job `soak`), and by hand.

## What it runs

The native binary's TUI in a pseudo-terminal, with recorded model replies (`--replay`), `--mode auto`, a trusted git
workspace and its own home. It sends turn after turn, cycling through:

| Turn | What it does |
| --- | --- |
| files | `writeFile`, `readFile`, `listFiles` and `grep` (both through `rg`) |
| git | `add`, `commit`, `status`, `log` |
| http | `api.http` to a local server, through the egress proxy (`allow 127.0.0.1:PORT` in the home's `network.rules`) |
| subagent | a foreground `api.spawnAgent` that reads a file in its own isolate |
| mcp | `api.mcp` list and a tool call on a stdio MCP server (the test server, in the OS sandbox) |
| compute | a JS run that builds a string and an array |
| text | a reply with no code |

Every 25 turns `/clear` empties the conversation, so the conversation's expected growth doesn't hide a leak. At the
end it quits with Ctrl-D. JHarness's `java.io.tmpdir` is a new private folder, so anything left there is JHarness's.

## What it measures

Every 5 seconds:

| Metric | Linux | macOS |
| --- | --- | --- |
| `rss_kb`: resident memory | `/proc/PID/status` `VmRSS` | `ps -o rss=` |
| `fds`: open file descriptors | `/proc/PID/fd` | `lsof -p PID` |
| `threads` | `/proc/PID/status` `Threads` | `ps -M` |
| `children`: child processes, all levels | `/proc/*/stat` | `ps -A -o pid,ppid` |
| `log_bytes`: the session log | file size | file size |
| `tmp_bytes`, `tmp_entries`: JHarness's temporary folder | walk | walk |

## The verdict

1. The first half of the turns is warm-up (heap growth, caches, the first subagents); the second half is the window.
2. A least-squares slope per 100 turns is fitted to each metric over the window.
3. A metric fails when its slope is over its bound **and** it grew by more than its floor over the window, so noise in a short run doesn't fail it:

| Metric | Bound per 100 turns | Floor |
| --- | --- | --- |
| `rss_kb` | 4,096 KB | 65,536 KB |
| `fds` | 2 | 10 |
| `threads` | 1 | 8 |
| `children` | 0.5 | 2 |
| `tmp_bytes` | 64 KB | 1 MB |
| `tmp_entries` | 1 | 4 |

4. The session log grows by design; it fails when the last quarter of the turns writes more than 1.5 times as many bytes per turn as the third quarter (and more than 4 KB a turn).
5. The run also fails on: fewer than 6 samples or 30 turns in the window, a turn that didn't finish in 120 s, a failed JS step or model call, an `http` turn that didn't reach the server, an exit code other than 0, a child process still running after exit, or anything left in the temporary folder.

The floors are about twice the worst growth of any 450-turn window of a healthy 30-minute run on Linux (RSS 34 MB, fds 7, threads 2). On the nightly's 5 minutes (about 900 turns) a leak of about 150 KB a turn, 2 fds or 2 threads per 100 turns, or a child per 200 turns fails it; on 30 minutes, about 40 KB a turn. The bounds are in `BOUNDS` at the top of `scripts/soak.py`; `scripts/soak-test.py` checks the analysis (CI's lint job runs it).

## Run it locally

1. Build the binary: `mvn -B -ntp -Pnative -pl jharness-cli -am package -DskipTests`.
2. Run: `python3 -I scripts/soak.py run jharness-cli/target/jharness --minutes 5 --out /tmp/soak-1` (`--turns N` instead of minutes; `--out` must be new or empty).
3. Read `summary.md` in the folder; the exit code is 0 for a pass, 1 for a fail.
4. `python3 -I scripts/soak.py analyze /tmp/soak-1` prints the verdict again from the saved samples.

On Linux keep the binary outside `/tmp`: the OS sandbox gives children a private `/tmp`, so the MCP server's proxy
bridge (the binary itself) isn't found there. A manual nightly run takes `soak-minutes` (30 to 60 for a long run):
`gh workflow run nightly.yml -f soak-minutes=45`.

## Read a failure

The `soak-<target>` artifact holds the run's folder:

| File | What's in it |
| --- | --- |
| `summary.md` | the table in the job summary: each metric's window start and end, slope, bound, result; then the checks |
| `samples.jsonl` | one sample per line: `t` (seconds), `turns`, and each metric |
| `result.json` | turns sent and done, failed steps and model calls with their errors, approvals answered, http hits, exit code, leftover processes and files, the verdict |
| `transcript.txt` | the terminal's last output |

| Failed | Look at |
| --- | --- |
| `rss_kb` | Memory that keeps growing after warm-up: something kept per turn, per subagent or per process run. Rerun longer to see if it levels off; then a heap dump of a JVM run of the same turns |
| `fds` | A stream, socket or file not closed: compare `ls -l /proc/PID/fd` (or `lsof -p PID`) early and late in a run |
| `threads` | An executor or thread not shut down: a thread dump (`jcmd` on a JVM run) shows their names |
| `children` | A process not waited for or killed: `ps -ef --forest` under the jharness process |
| `tmp_*` | A temporary file or folder not deleted; the names are in the folder while it runs |
| `log bytes per turn` | An event that grows with the session (a whole history written each turn) |
| a check | `result.json`'s `errors` and `stuck`, and `transcript.txt` |
