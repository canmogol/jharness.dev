# Decisions

Choices made alone, newest last. **Check** marks those the owner should look at.

## System and tools

| # | Choice | Why |
| --- | --- | --- |
| S1 | Nothing was changed on the system. Every tool lives in `tools/` | `sudo` asks for a password I don't have, and nothing needed it: bubblewrap 0.11.1, systemd's user session, tmux, a C compiler and Node were there |
| S2 | The machine was treated as shared, although the task says it is mine | Other sessions were working on it (the Go and Rust experiments among them). I stopped none of their programs, and `scripts/quiet.py` waits for a quiet machine before each measurement |
| S3 | Bun 1.5.0 from its GitHub release, checksum pinned in `scripts/bun.sha256` | `install.sh` would write to the home folder |
| S4 | JHarness 0.0.4 is the Go experiment's build of the same commit, copied into `tools/jharness`; its folder was only read | GitHub has no 0.0.4 release. `scripts/build-jharness.sh` builds it from the tag for a machine without a copy |
| S5 | Pushed to `github.com/canmogol/bun-jharness` | The first instruction said to push nothing. The owner then asked for it, for this repository only |
| S6 | Tools, builds, downloads, JHarness's clone and scratch files are not in the repository | The owner asked to leave out what isn't needed. `scripts/setup.sh` and `build.sh` make them again |

## Engine

| # | Choice | Why |
| --- | --- | --- |
| E1 | **Check.** A fresh process for every run, with the next one started while the model thinks | A fresh context alone leaves the last run's text in the process's memory (`results/escape.json`). And a script that owned the worker would own every later run of that agent |
| E2 | A run is always stopped by killing the process, never by `node:vm`'s `timeout` | A script that owns the worker could switch a timeout off. Killing works in every case tested, and nothing of the run stays |
| E3 | Two programs: the host, and `jharness-engine` beside it, as `jharness-model-helper` is today | The host is built so that it can't turn text into code; the engine must. `bun compile` has no JIT, so only the host can be built with it |
| E4 | Two seccomp filters, written as BPF in TypeScript | bubblewrap's has to allow starting the program and opening its libraries. The worker sets a second one on all its threads before it reads any agent code; that one has no `open`, no `execve`, no sockets |
| E5 | `bun:ffi` in the worker, to set that second filter | Its page calls it experimental, so a Bun update could break it. Then the worker doesn't report "locked" and the host refuses to use it |
| E6 | **Check.** The hard memory limit is a cgroup, made by `systemd-run --user --scope` for each worker | It works without root, also from an SSH session. It needs a systemd user session: without one (many containers) only the 10 ms watch in the host is left. It also writes a line to the user's journal for each run |
| E7 | The soft heap limit is the worker's own resident memory above idle, looked at every 10 ms by the host | JavaScriptCore has no limit that stops a script: its settings only make the collector work harder. This counts garbage that isn't collected yet, so `BUN_JSC_forceRAMSize` is set to keep that small |
| E8 | CPU time is that of all the worker's threads, the JIT's and the collector's included | A script that owns the worker can start threads. Ordinary scripts lose little by it |
| E9 | Built-ins are bound a second time as lexical names in each context | Bun's `node:vm` finds globals such as `Math` through a slow path the JIT can't optimize: the loop took 6.1 s for 100 rounds and takes 0.23 s with it. A script that declares such a name itself (`const Map = ...`) gets a context without that binding |
| E10 | `node:vm` rather than `ShadowRealm` | In Bun a new `ShadowRealm` holds all of Bun: `Bun`, `process` and `fetch` are there. It is removed from the agent's context for that reason |
| E11 | `Date` has whole seconds, and there is no `performance`, `WebAssembly`, `SharedArrayBuffer`, `Atomics` or `Temporal` | As in JHarness's sandbox |

## Drop-in and probes

| # | Choice | Why |
| --- | --- | --- |
| B1 | The program refuses to run without `--home` and `--replay` | So it can never touch a real `~/.jharness` or a model |
| B2 | Agent patterns (`api.grep`) run in a second locked engine; globs have a matcher of their own that takes linear time | JavaScript patterns backtrack, and the host has one thread: a slow pattern there would stop the screen and every agent. JHarness uses `rg` |
| B3 | Files are opened through `/proc/self/fd/N/NAME` with `node:fs` | It is as safe as `openat2` in the race test, needs no native code, and costs about 18 µs a file |
| B4 | JHarness runs beside each check as a control | A recorded reply comes back whatever the program answered |
| B5 | Diffs have one hunk, and `.gitignore` isn't read | As in the Go experiment: work, not a question |
| C1 | The terminal probe uses no library | About 170 lines were enough to answer the question. Ink wasn't tried |
| C2 | quickjs-emscripten-core 0.32.0 with the quickjs-ng variant, for the comparison only | The same engine as the Go experiment's |

## Mistakes worth knowing

| # | What happened | What I did |
| --- | --- | --- |
| M1 | `import()` in a script was refused with an error object from the worker's own realm, whose constructor led to all of Bun; `Error.prepareStackTrace` was handed the worker's functions | Closed both; each is a test now. The lock would have held, but it shows that the context alone is no wall |
| M2 | My first search of the engine's memory for the last run's text could read nothing and so found nothing | It now runs in the host, which may read it, and a control finds the text in the process that held it |
| M3 | The host queued answers without waiting, so a worker that never reads could have filled its memory | It waits for each answer to be taken; tested with 1 MB answers |
| M4 | `**/*.txt` missed files at the top | Found by comparing `api` calls with JHarness's, not by the evals. Fixed, with a test |
| M5 | After a SIGKILL of the host its engine went on: bubblewrap 0.11.1 doesn't pass `--die-with-parent` on with `--as-pid-1`. A script in a loop would have used a core for ever | Found by comparing exit codes. The option is gone, the kernel limits the engine's CPU time as well, and both are tested (`results/exit-codes.json`) |
| M6 | My comparison of the ported policy with Java's classes reported no differences, because it compared nothing: `awk` here doesn't split on the separator I chose | Found by planting bugs, which it didn't notice. It now counts what it compares and fails when there is nothing. The real comparison then found a bug in the port |
| M7 | On macOS, "System V memory is refused" was wrong: the object was there from the run before, and only opening it was refused, not making it | Refused by system call now, tested from a clean state. My leftover objects are removed |

## Differences between the brief and what I found

| Brief | Found |
| --- | --- |
| `ShadowRealm` "fits the rule that only strings cross" | It does, but its global object holds `Bun`, `process` and `fetch` |
| `node:fs` "has no call that opens a name inside an open folder" | True, but `/proc/self/fd/N/NAME` with `O_NOFOLLOW` does it, for opening, renaming, deleting and making folders |
| RUN-02: "expect backtracking" | It backtracks for about a second, then gives up and says **no match** without an error. For a pattern that does match, that answer is wrong (`results/language.json`) |
| Install 0.0.4 with `scripts/install.sh` | No such release is published |
| A `.env` and `bunfig.toml` in the project are read by compiled programs | True for `bun build --compile` without the two flags: the control ran the project's code. `bun compile` has both off by default |
| `Bun.spawn` can start a process in a cgroup | Yes, but only where the user owns a common parent group. That isn't so from an SSH session, so `systemd-run` is used |

## The port and the other systems (asked for after the report)

| # | Choice | Why |
| --- | --- | --- |
| P1 | Decisions of the permission gate are promises, and the caller's mark follows each chain of calls (`AsyncLocalStorage`) | One thread serves all agents here; Java gives each its own. A new test runs four agents that wait for the user at the same time |
| P2 | Who answered a question is part of the answer | Java keeps it in a variable of the thread |
| P3 | A name with half a Unicode character in it is refused | Bun would open a file of another name than the one checked |
| P4 | Users are compared by number, not by name | Bun has no call that turns a number into a name; `id` is asked only for the message |
| P5 | `EventBus` is only the part the gate needs | The checks of each event type belong to another module |
| P6 | On macOS the worker shuts itself in (`sandbox_init`), not through `sandbox-exec` | It can then deny everything, the program's own files included, as all is loaded by then |
| P7 | The escape suite leaves out "kill every process" on macOS | There is no process namespace, so a hole would end everything the user runs. A process group of its own was tried instead, and it survived |
| P8 | Results of other systems have their own files, such as `results/hostile-macos-arm64.json`, with user and host names replaced | They are not this machine's numbers |

## The owner's decisions after the report (25 December 2026)

| # | Decision | What follows |
| --- | --- | --- |
| O1 | No interest in `bun compile` at the moment | The report's numbers for the program are those of `bun build --compile --bytecode`. One Linux machine can then build everything |
| O2 | Intel Macs are out of scope | Three systems: Linux x86-64, Linux ARM64 and macOS on Apple silicon |
| O3 | If JHarness is migrated, its development stops meanwhile | The port has a fixed target. Whether to migrate isn't decided |
