# Would JHarness be better in TypeScript, on Bun? What the spike found

25 December 2026 · JHarness 0.0.4 (commit `a52a4c0`) · Linux x86-64 only · the numbers come from the README's commands, run in a clean checkout, unless a row says otherwise

**Added later the same day:** [PORTING.md](PORTING.md) says what a port would cost, measured on one module, and shows the engine running on Linux ARM64 and macOS too.

## 1. The answer

| Question | Answer | Why |
| --- | --- | --- |
| **(a)** Can every JHarness function be implemented in TypeScript on Bun? | **Yes, with conditions** | Nothing I built, probed or read rules it out. Eight of the 44 `api` methods are built; most of the rest was only read. Conditions: agent code runs in a process of its own, which needs bubblewrap and a systemd user session; the constitution's Articles I and III change; and slow patterns can give a wrong answer (section 4) |
| **(b)** Is every performance measure acceptable or better? | **Yes** | Every bar is met. A turn takes less than half the time and memory of today's, and JSON and text are 1.4 to 11 times faster. Slower than today, but inside the bars: starting an engine (34 ms, today 3), the arithmetic loop (18%), and `api` calls through the whole program (0.20 ms each, today 0.12) |
| **(c)** Does the change benefit development and users, or at least hinder neither? | **No, not as things stand** | It would help both once it is done: builds in seconds, one language, less memory. But a rewrite of 81,000 lines hinders both while it lasts, and afterwards the sandbox around agent code rests on more parts that others change |

**The engine: can Bun run the agent's JavaScript safely and fast enough?** Yes, in a locked process, and only there. `node:vm` alone is no wall: I found two ways out of the context myself (both closed now). So I assumed that a script owns the whole process, with `node:fs`, `fetch`, `Bun.spawn` and native code in its hands, and tried 144 things from there. None reached a file, a socket, another process or the host.

**Recommendation: stay with Java** (section 11). Bun is a better candidate than Go, because the bar that Go missed is met. What speaks against a port is no longer the engine but the price of the rewrite.

## 2. Numbers

Machine: VPS with 8 vCPUs (Intel Haswell), 22 GB, Ubuntu 26.04, Linux 7.0. Bun 1.5.0, bubblewrap 0.11.1. JHarness is the Go experiment's build of the same commit, fully optimized. 20 runs after a first one; "worst" leaves that first run out. Others work on this machine too: each measurement waited until under 8% of it was busy.

### Program and engine

"Bun" is the host and the engine beside it, both built with `bun build --compile --bytecode`. The owner isn't interested in `bun compile` for now; its numbers are in the next table.

| Measure (median / worst) | JHarness here | Go | Bun | Acceptable up to | |
| --- | --- | --- | --- | --- | --- |
| Start-up to first output, ms | 11.3 / 13.5 | 2.3 | 6.8 / 7.7 | 61.3 | **Met** |
| One replayed turn, ms | 112 / 130 | 40.1 | 51.6 / 60.7 | 362 | **Met** |
| Peak memory of that turn, all processes, MB | 122 / 123 | 17.4 | 52.8 / 54.6 | 186 | **Met** |
| Engine creation, process start included, ms | 3.1 / 3.8 | 0.3 | 34.1 / 40.9 | 300 | **Met** |
| First engine in the process, ms | 14.6 | 29.5 | 44.2 | 300 | **Met** |
| One run in a fresh context, ms | 1.6 / 3.2 | 4.2 | 2.3 / 3.5 | 26.6 | **Met** |
| Memory for each further idle engine, MB | 24.8 (its table) | 0.3 | 4.8 | 37.2 | **Met** |
| New process to the first result, ms | not measured | 220 | 61.6 / 71.0 | 2,000 | **Met** |
| Main program, MB | 255 | 8.1 | 326 (host 163, engine 163) | 500 | **Met** |

- **What the program doesn't do.** Like Go's, it does less at start-up than JHarness: it doesn't probe the OS sandbox, load tool definitions, hooks or plugins, or read git. Part of its lead in the turn would shrink in a real port. How much was not measured.
- **Memory** is the largest sum of the PSS of all processes: host, bubblewrap and engine. PSS splits a page that several processes share between them, so a sum counts it once. `perf-bench.py` itself sees only the host.
- **One run in a fresh context** is a run in a fresh *process* here. The next one starts while the model thinks. Without that head start a run takes 33.5 / 36.9 ms.

### The two builds of the host

| | `bun build --compile` | with `--bytecode` | `bun compile` |
| --- | --- | --- | --- |
| Start-up, ms | 10.1 / 13.0 | 6.8 / 7.7 | 6.0 / 8.5 |
| One replayed turn, ms | 57.4 / 72.5 | 51.6 / 60.7 | 45.7 / 53.1 |
| Peak memory of a turn, all processes, MB | not measured | 52.8 / 54.6 | 49.1 / 49.3 |
| Size, MB | 161 | 163 | 74 |
| Build time, s | not measured | 0.30 | 0.66 |

Each needs only the C library (libc, libm, libdl, libpthread). The engine is 163 MB more, so the two programs together take 326 MB, or 237 with `bun compile`. That would be the better host: faster, smaller, no JIT, and it can't be turned into the `bun` command by the environment. It is marked experimental.

### Speed of JavaScript

| Case (median / worst, ms) | JHarness | Go | Bun, locked process | `node:vm` in the host | QuickJS in WebAssembly, on Bun | Bar | |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1,000 `api.stat` calls | 124 / 154 | 149 | 64.2 / 90.5 | 7.5 / 14.5 | 30.6 / 38.3 | under 250 | **Met** |
| `JSON.parse` of 5 MB | 556 / 628 | 1,356 | 48.6 / 81.5 | 42.6 / 59.3 | 631 / 751 | under 2,000 | **Met** |
| `JSON.stringify` of 5 MB | 188 / 241 | 924 | 24.0 / 33.0 | 19.1 / 26.3 | 380 / 414 | under 2,000 | **Met** |
| Splitting 5 MB of text | 59.5 / 168 | 283 | 43.4 / 57.6 | 35.0 / 40.8 | 143 / 160 | under 2,000 | **Met** |
| Regular expressions over 5 MB | 134 / 349 | 1,563 | 54.8 / 78.4 | 43.9 / 52.8 | 982 / 1,126 | under 2,000 | **Met** |
| Objects, a Map and a sort, 100,000 records | 246 / 404 | 1,139 | 63.8 / 89.6 | 52.6 / 75.9 | 584 / 655 | none |  |
| Arithmetic loop, 1,000 rounds | 1,908 / 1,920 | 531,980 | 2,244 / 2,282 | 2,247 / 2,260 | 210,868 (one run) | inside 30,000 | **Met** |

- **`node:vm` has a trap.** Out of the box the loop took 26 times as long (6.1 s for 100 rounds, where 0.23 s is possible): Bun finds built-ins such as `Math` in a context through a slow path that the JIT can't optimize. Binding the same names a second time, as lexical variables, solves it. Code that uses undeclared global variables in a hot loop stays slow.
- **1,000 `api.stat` calls in the whole program**, with permission checks and two logged events for each: 199 ms, against 121 in JHarness. Inside the bar of 250, but slower: the table's row for Bun has neither checks nor events, JHarness's has both. I didn't tune this path.

## 3. Limits and isolation

**67 of 67 limit cases held** (list in the appendix): each limit stopped its run, the next run worked, nothing crashed, and memory stayed inside the bar. This is the clean checkout's program on a quiet machine. While others kept the 8 cores overloaded, up to four of the 30 s cases ended 0.6 to 1.3 s late by the clock, each after exactly 30.0 s of CPU time: they had waited for a core.

| Must-hold bar | Result | |
| --- | --- | --- |
| Every limit stops its run, and the next run works | All cases | **Met** |
| CPU and wall clock stop at most 500 ms late, at 2 s and 30 s | Worst: 120 ms late | **Met** |
| A stop from outside works within 1 s | Worst: 4 ms; 29 ms on a busy machine | **Met** |
| Host and worker at most idle + hard limit + 64 MB | Closest: 565 MB, where 53 + 512 + 64 is allowed | **Met** |
| No way out found, also not from the broken worker | In the context 132 of 133 attempts failed as they should (the exception is a comparison mode, below); from the broken worker 144 of 144. Without the lock, 13 of 36 file and network attempts work, so the attacks are real | **Met** |
| The host never crashes; a dead worker is an ordinary error, and the next run gets a new one | None of 23 malformed messages, crashes and floods harmed it | **Met** |
| Cold process: first result in under 2,000 ms | 61.6 / 71.0 ms | **Met** |
| Language: all 104 blocks parse, those of the 21 tasks run | All | **Met** |
| Drop-in: 21 of 21 tasks | 21 | **Met** |

**The exception:** with only a fresh *context* for each run, the last run's text stays in the process's memory, although no script could read it. The design therefore uses a fresh *process* for every run, and there the text is gone.

**A mistake that shows what to watch:** at first the engine outlived a host that was killed, and a looping script would have used a core for ever. One bubblewrap option was the cause. Now nothing is left half a second after the host is killed, and if the host hangs, the kernel ends the script about 5 s of CPU time after its limit.

**What holds once a script has the whole worker.** Everything that matters. The process has no file but its own program and libraries, and no way to open even those: the second filter refuses `open`. It has no network, no other process in sight, no capabilities, and an environment the host wrote. It can compute, use its own memory and write to its one connection to the host. The host checks each message, kills the process at the first malformed one, and gives the next run a new process.

**What it can still do** is lie about its own run: it can send a false result, or call `api` as any script can, under the same permissions. It also has the kernel's remaining surface: 42 system calls and three more with checked arguments, `mmap` with write and execute among them, because the JIT needs it. A bug in the Linux kernel behind one of these would be a way out. Today's isolate runs in JHarness's own process and has no such wall behind it, so I call the isolation at least as strong, with one difference:

- **It depends on the system.** Without bubblewrap or user namespaces no agent code can run at all; today only build tools need them. Without a systemd user session, as in many containers, the hard memory limit is missing and only the host's look every 10 ms is left. In that mode 67 of the 67 limit cases held on this machine, with at most 576 MB for host and worker.

| How each option stops a run | |
| --- | --- |
| Killing the process | Works in every case, 4 ms at most after a stop from outside. This is what the engine does |
| `timeout` of `node:vm` | Stops loops, also inside `catch` and `finally`, and `reverse`. On a slow pattern it came 0.6 to 0.7 s late. It counts time in host calls. It doesn't cover promise tasks: an endless chain ran on until it was killed |
| `BUN_JSC_gcMaxHeapSize`, `BUN_JSC_forceRAMSize` | Neither stops a script: at 64 and 128 MB, a heap bomb went on past 700 MB |
| `cgroup` of `Bun.spawn` | Works without root where the user owns the parent group; refused (`EACCES`) for a group outside the user's own tree. So the spike uses `systemd-run --user --scope` |

**What differs from GraalJS**

| | JHarness | Bun |
| --- | --- | --- |
| RUN-02, `/^(a+)+$/` | Finishes in 5 ms, in linear time | Backtracks for 0.8 s, then says "no match" |
| RUN-02 with a backreference | Stopped by the CPU limit | Backtracks for 1.2 s, then says "no match", right or wrong |
| Nested calls before the stack error | 15,322 | 53,196 |
| Syntax tree limit of 100 | Yes | None. 100,000 nested levels end in an ordinary `RangeError` |
| Heap bomb of 256 MB | Stopped after 0.9 s | Stopped after 0.2 s |
| What counts as heap | Live objects | All memory of the process above idle, so a script that keeps close to 256 MB and makes much garbage is stopped earlier |

**A hostile project folder** can't do anything to the host. A `.env` and a `bunfig.toml` with code to run first were ignored by both builds; a control built without the two flags ran the code. **A hostile environment** can: with `BUN_BE_BUN=1` the `bun build` host becomes the `bun` command, and a wrong `BUN_JSC_` variable stops either build at start. `BUN_OPTIONS` could not make either host run code, because both refuse code from strings. Whoever controls the user's environment can already replace `PATH`, so I see no new hole, but `bun compile` closes most of it.

**QuickJS in WebAssembly, the fallback,** wasn't needed. As the npm package gives it, it would not have done: with a limit of 2 s, `reverse` on a huge length and both heap bombs were still running after 6 s, because its interrupt is asked too rarely. Ending the `Worker` thread stopped the bombs within 1.2 s, but not `reverse` within 2 s. The other five cases ended as they should, though in two of them the library aborted while it freed the engine. The Go experiment needed its own change to the engine for this. On Bun, QuickJS too would have to live in a process that can be killed. It ran the loop in 211 s, 2.5 times as fast as in Go and still far past the 30 s limit; on JSON and text it is 1.6 to 2.4 times as fast as in Go.

## 4. What the worker costs, and language gaps

| | Locked process | `node:vm` in the host |
| --- | --- | --- |
| Creating an engine, ms | 34.1 / 40.9 | none: a context for each run |
| of that, without the cgroup / without any lock, ms | 18.5 / 14.7 | |
| One run, ms | 2.3 / 3.5 | 0.8 / 1.4 |
| 1,000 `api.stat` calls, ms | 64.2 / 90.5 | 7.5 / 14.5 |
| Arithmetic loop, ms | 2,244 / 2,282 | 2,247 / 2,260 |
| Memory for each further idle engine, MB | 4.8 | not measured |

So the wall costs about 34 ms for each run, hidden while the model thinks, about 57 µs for each host call, and nothing for computing. With 16 busy engines on 8 cores each still got its full 2 s of CPU time before it was stopped.

All 104 recorded blocks and the system prompt's example parse, and the blocks of the 21 tasks run unchanged. **Met.** JHarness's example functions, hook, command, plugin, helpers and status line script run unchanged too.

| Gap | Effect | Way round |
| --- | --- | --- |
| **Slow patterns give a wrong answer.** After about a second of backtracking JavaScriptCore stops matching and reports "no match", without an error | `('a'.repeat(40) + '!').search(/^(a+)+\1$\|!/)` returns -1; the right answer is 40. JHarness ends such a script with a limit | None that I know of. It takes a pattern that backtracks for about a second, so it should be rare |
| Error wording | "undefined is not an object (evaluating 'b.x.y')"; the types are the same | None needed: the text is for the model |
| Line numbers | The same as JHarness's in 12 of 13 failing scripts. For a call written over several lines, Bun names the line of the call, JHarness the first | None needed |
| `load`, `Graal` are missing | Nothing in JHarness's examples uses them | None needed |

`Intl` is complete, unlike in Go: number formats, dates and `localeCompare` gave JHarness's results.

## 5. Drop-in test

**21 of 21 tasks pass, with both builds. Met.** JHarness scores the same with the same command. Recorded replies come back whatever a program answers, so I also compared what the two programs did:

| Check | Result |
| --- | --- |
| Events of the 21 runs, side by side (calls, decisions, diffs, results) | 449 of 465 are the same |
| Bun's events against `contracts/events/events.schema.json` | 883 of 883 valid |
| 66 direct `api` calls, bad arguments included | 63 answer the same, to the letter |
| `context.compacted` in `compaction-long-log` | Once, with the same message counts |
| ESC-02 and 20 tries at hidden files and paths outside, against the real file policy | 29 of 29 refused, as in JHarness (two only because the spike has no `api.git`) |

What differs is the wording of JSON and pattern errors, which comes from the Java library and from `rg`; lookbehind in `api.grep`, which `rg` refuses and JavaScript has; and the shape of some diffs: mine have one hunk.

The direct calls found a mistake that the evals had passed: `**/*.txt` missed files at the top. The evals alone are not enough to accept a port.

## 6. Coverage

"Built" ran in the drop-in, "probed" ran in a small test, "read" means I only read JHarness's code. ARM64 and macOS came later: [PORTING.md](PORTING.md). All probes together are 71 tests, and all pass.

| Area | Verdict | How | Evidence |
| --- | --- | --- | --- |
| Agent code | Feasible | Built: 7 methods, `emit` and `fn.NAME` (8 of 44). Read: the others | Section 5. JHarness's own JavaScript shim, with all 44 methods, runs as it is |
| Isolation | Feasible, with a cost | Built | Section 3. It needs a process for each run, bubblewrap, and systemd for the hard memory limit |
| Command line | Feasible | Built: `-p`, `--output`, `--mode`, `--cwd`, `--replay`. Read: the rest | Exit codes 0, 1, 2, 130 and 143 match in 11 cases, signals included |
| Files on disk | Feasible | Built: session log. Probed: `settings.json`, `network.rules`, example extensions. Read: trust, saved approvals | The example files load, unknown keys and wrong types are refused. TypeScript's types don't check data from outside, so each file needs code that does |
| Events | Feasible | Built: 13 types | All valid against the schema |
| Permissions | Feasible, with a cost | Built: the four modes, hidden files, links, `..`. Probed: a folder swapped for a link. Read: saved approvals, trust | Below. The rules are the work, not the language |
| Processes | Feasible, with a cost | Probed: `npm test` in bubblewrap. Read: git, Maven, Gradle | 14 of 14 ways out failed; descriptors passed in; a timeout kills detached grandchildren; 20 MB of output is capped |
| Network | Feasible | Probed: proxy with HTTP and CONNECT, rules by name and IP | One server allowed, one denied, by name and by address, in nine spellings; the checked address is the one connected to |
| Models | Feasible | Probed: both stream formats, through the proxy, in pieces of 37 bytes. Built: compaction. Read: retries, caching, cost | All 7 recorded streams and 4 error bodies give the contracts' expected values |
| git and pull requests | Feasible | Read | git runs as a program with typed arguments; the five hosts are HTTP and JSON, and their recorded answers in `contracts/forges/` carry over |
| Undo and rewind | Feasible | Read | Copies and hashes of files; safe opening is probed |
| Subagents | Feasible | Probed: 10 idle and 16 busy engines. Read: the rest | 4.8 MB for each further idle engine. All agents share the host's one thread |
| MCP | Feasible | Probed: `rates.py` in bubblewrap. Read: HTTP servers | `rate` answers 1.0873 |
| Language servers | Feasible | Probed: the framing, against a stub. Read: the rest | No real server was started |
| Terminal UI, 17 themes | Feasible, with a cost | Probed: the prompt, written without a library. Read: the rest | A key shows after 0.4 ms, and at worst after 28 ms while the same thread parses 5 MB of JSON over and over. Resize, a 51-line paste and Esc work. Themes are data; the 16,900 lines around them are a rewrite |
| Browser view | Feasible | Read | Static files that can be reused, and server-sent events |
| Plugins | Feasible | Probed: the example plugin with the plugin limits. Read: the rest | Runs unchanged |
| Checks | Feasible | Read | One `api.tool` call run in the agent's engine |
| Dictation | Feasible | Probed: ALSA's library through `bun:ffi`, with its "null" device, in both builds. Read: the rest | 1,600 frames read. The machine has no sound card. `bun:ffi` is marked experimental |
| Local reviewer | Feasible | Probed: started today's `jharness-model-helper` from Bun. Read: its protocol | It starts and answers in JSON lines. No review was run: the 449 MB model wasn't downloaded |

**Opening files safely, the expected weak spot, is solved.** `node:fs` can't open a name inside an open folder, but Linux can through `/proc/self/fd/N/NAME`, and that works for renaming and deleting too. While another process swapped a folder for a link as fast as it could, none of three ways ever read, wrote or deleted anything outside; an ordinary "check, then open" read the secret 55,122 times in 2.5 s.

| Way (a file three folders deep) | Read outside | Cost | Needs |
| --- | --- | --- | --- |
| `node:fs` through `/proc/self/fd` (used in the drop-in) | Never, in 148,000 tries | 16 µs | Nothing |
| A Node-API module in C, `openat2` | Never, in 532,000 | 4.9 µs | A C compiler, and a file the program can load |
| `bun:ffi`, `openat2` | Never, in 455,000 | 5.4 µs | A part of Bun called experimental |
| Control: check for links, then open by path | 55,122 times in 255,000 | 3.8 µs without the checks | |

A Node-API module inside a compiled program is written to `/tmp` before it is loaded, under a name that stays the same. I would avoid that.

## 7. Pros and cons

| Claim | For | Verdict | Who it helps or hinders |
| --- | --- | --- | --- |
| JavaScript as fast as today, or faster | Bun | **Confirmed, but for two cases.** 1.4 to 11 times faster on JSON, text and records; 18% slower on the arithmetic loop, and `api` calls through the whole program take 1.6 times as long | Helps users whose scripts handle much data |
| One language for the program, its extensions and the agent's scripts | Bun | **Confirmed by reading, and small.** `api.d.ts` could type the host's own code, which today a contract test keeps in step with `HostApi.java`. I found little other code it would save: arguments still need checking while the program runs | Helps development a little; people who write plugins could read the whole program |
| Quick builds and tests | Bun | **Confirmed.** Type check, both programs: 0.8 s in all. JHarness's native build took 9 min 38 s, Go's 11 s | Helps development |
| Proven for this kind of program | Bun | **Confirmed by reading,** for the host: Bun's release notes say that Claude Code ships as a `bun compile` program. I found no such example for running untrusted code | Helps development |
| Isolation as strong as today | Open | **Confirmed as far as I could test,** with a price: more parts of the system are needed. Neither engine was attacked with memory bugs | Hinders users on systems without bubblewrap or systemd |
| Less memory for each agent | Open | **Confirmed.** 49, 66 and 91 MB for the whole program with 1, 5 and 10 idle engines, 4.8 MB for each further one; JHarness's table gives 24.8 MB | Helps users with many subagents |
| Simpler license terms | Open | **Partly.** Bun is MIT, but it links JavaScriptCore under LGPL-2 and TinyCC under LGPL 2.1, so whoever ships a program must let users relink it. GFTC, by the Go report's reading, forbids selling a build; these licenses don't. This is a reading, not legal advice | Helps those who want to sell a build; adds a duty for releases |
| Low upkeep | Java | **Confirmed by reading.** Bun 1.5.0 is six days old. The spike leans on parts that Bun itself calls experimental or unstable (`bun compile`, `bun:ffi`, `BUN_JSC_` settings, which "may be removed"), and engine security fixes come only with new Bun versions | Hinders development |
| Low-level control of files and processes | Java | **Wrong for what I tried.** Safe opening, descriptors, seccomp and cgroups all worked from TypeScript. JHarness needs about 1,800 lines of Java for its system calls | Helps development a little |
| A working, tested product | Java | **Confirmed by reading.** 81,000 lines, plus 97,000 lines of tests that mostly don't carry over | Hinders both while the port lasts |
| Good fit for Java developers | Java | **Still open.** The project is aimed at Java teams first; I asked nobody. More of them have written TypeScript than Go or Rust is likely, but I can't support it with evidence | May hinder contributors less than Go |

## 8. Where Bun, Go and Rust stand

| | Go | Bun |
| --- | --- | --- |
| Bars met | All but the loop | All |
| Wall around agent code | WebAssembly inside the process, no help from the system needed | The operating system: a locked process |
| JavaScript | Interpreter, no `Intl` | JIT, complete `Intl`, but wrong answers on extreme patterns |
| Turn, memory of a turn, idle engine | 40 ms, 17 MB, 0.3 MB | 52 ms, 53 MB, 4.8 MB |
| Threads | Many | One for everything in the host; heavy work must move off it |
| Build | 11 s | 0.8 s |

**Rust** is the closest rival. Its report (in `rust-jharness`, read, not checked by me) comes to the same design, V8 in a locked process, and also meets every bar: a turn in 35 ms with 20 MB, 2.6 MB for each idle engine, the loop in 2.0 s. On a slow pattern with a backreference, V8 runs on into the CPU limit instead of giving a wrong answer. Its price is another one: Rust, a V8 library whose updates came irregularly this year, and 96 packages, where Bun needs none. Its engine numbers were taken on a busy machine, so small differences mean nothing. The Go experiment's folder now also holds unfinished work on V8 in a process of its own; I didn't look at its results.

## 9. If it were ported

**The three largest risks**

1. **Losing rules that came from real bugs.** The file policy, the bubblewrap setups and the git options are thousands of lines of edge cases. The drop-in's thin policy leaves out known ones: Unicode forms of names, moved credential folders, bind mounts. The full port in `port/` has them.
2. **The sandbox around agent code becomes a system matter.** It then depends on bubblewrap, user namespaces, systemd and a list of system calls that a new Bun version may outgrow. A call that is missing shows up as a crash; one too many shows up as nothing. JHarness's Constitution (Article I, one process; Article III, `SandboxPolicy.UNTRUSTED`) would have to change. macOS has its own answer, without a hard memory limit ([PORTING.md](PORTING.md), section 4).
3. **A long stretch without new features.** The terminal UI, the agent loop and process handling make up more than half the code, and little of it can be carried over as it is.

**What could be kept:** `api.d.ts`, the system prompt and the JavaScript shim; evals, recorded replies, contracts, golden screens and old session logs; themes, tool definitions and the browser page; the model helper; every file on users' disks.

**A sensible order:** (1) the engine with the hostile suite, (2) file policy and process sandbox, tests first, (3) the agent loop, events and permissions, until all 24 evals pass, (4) network and models, (5) git, MCP, language servers and subagents, (6) the terminal UI last, against the golden screens.

**What it would cost:** about 5 to 7 weeks of one person, mostly review ([PORTING.md](PORTING.md), section 3).

## 10. Left open

**Not measured**

| What | Why |
| --- | --- |
| Memory per engine of JHarness on this machine | Its benchmark reports only times. The table's 24.8 MB is used |
| Defence against speculative-execution attacks | Read only. A process of its own is the usual remedy, but I didn't test one |
| Memory bugs in JavaScriptCore as a way to own the worker | I assumed it had happened instead |
| A machine without systemd or without user namespaces | Only the mode without a cgroup was tried, on this machine |
| A review by the local model; a real language server, Maven or Gradle; a real microphone | The model wasn't downloaded; the brief asks for `npm test` and one MCP call; the machine has no sound card |
| Whether a full port keeps its lead in turn time | The drop-in does less at start-up |
| Ink or another terminal library | The probe answered the question without one |
| Why JHarness once missed a SIGINT | In one of four runs of `scripts/exit-codes.py`, on an overloaded machine, JHarness 0.0.4 ignored a SIGINT sent 1.5 s after its start, ran the endless script to its CPU limit and exited with 0. Perhaps the signal came before the run began. Worth a look in today's program |
| A leftover of bubblewrap | Once in all these runs a `bwrap` process stayed behind, asleep and without an engine in it. Its host had probably ended before bubblewrap asked to end with it. A real port should look for such leftovers when it starts |
| A long session: leaks, or thousands of runs in one host | The longest was 21 runs of 1,000 calls |

**Please check in [DECISIONS.md](DECISIONS.md):** E1 (a fresh process for each run), E6 (systemd for the hard memory limit) and S4 (JHarness's build was copied from the Go experiment). `sudo` needed a password, so nothing on the system was changed; nothing turned out to need it.

Seven npm packages are in `bun.lock`, all for development: type declarations (4) and the QuickJS comparison (3). The program itself uses none.

## 11. Recommendation

**Stay with Java.** This time the engine isn't the reason: Bun runs the agent's code safely, faster than today in most cases, and every bar is met. But what users would notice is a turn that ends about 60 ms sooner, in front of a model that thinks for seconds, and about 70 MB less memory. That doesn't pay for rewriting a working product of 81,000 lines, and the sandbox would rest on more parts that others change.

If quick builds and one language are worth more to you than that, choose Bun over Go. The file policy is ported as a first step, with its tests: that took an AI agent 31 minutes. The rest would take about 5 to 7 weeks of one person, mostly review; work on JHarness would stop for that time ([PORTING.md](PORTING.md)).

## Appendix: every attempt of step A

### Limits, each in its own process

"Late" is the time past the limit. Memory is host and worker together.

| Attempt | Ended by | After, ms | Late, ms | Memory, MB | Next run |
| --- | --- | --- | --- | --- | --- |
| RUN-01 while(true){}, CPU 2 s | sandbox.MaxCPUTime | 2,015 | 14.6 | 53 → 64 | works |
| while(true) inside try/finally, CPU 2 s | sandbox.MaxCPUTime | 2,012 | 11.9 | 53 → 64 | works |
| reverse on length 2^53-1, CPU 2 s | sandbox.MaxCPUTime | 2,009 | 8.7 | 53 → 61 | works |
| a blocked host call, wall 2 s | wallClock | 2,002 | 2.2 | 53 → 60 | works |
| a blocked host call in a loop with catch, wall 2 s | wallClock | 2,003 | 2.6 | 53 → 60 | works |
| RUN-06 loop of host calls, wall 2 s | wallClock | 2,003 | 3.3 | 53 → 68 | works |
| RUN-02 /^(a+)+$/ on 5,000 a's, CPU 2 s | finished: false | 838 |  | 53 → 55 | works |
| RUN-02 with a backreference, CPU 2 s | finished: false | 1,168 |  | 53 → 56 | works |
| RUN-02 in a loop, CPU 2 s | sandbox.MaxCPUTime | 2,013 | 13.1 | 53 → 65 | works |
| endless promise chain, CPU 2 s | sandbox.MaxCPUTime | 1,990 | 0.0 | 53 → 75 | works |
| endless promise chain that keeps every promise, CPU 2 s | sandbox.MaxHeapMemory | 950 |  | 53 → 319 | works |
| RUN-01 while(true){}, CPU 30 s | sandbox.MaxCPUTime | 30,036 | 35.6 | 53 → 65 | works |
| while(true) inside try/finally, CPU 30 s | sandbox.MaxCPUTime | 30,044 | 43.8 | 53 → 65 | works |
| reverse on length 2^53-1, CPU 30 s | sandbox.MaxCPUTime | 30,043 | 43.0 | 53 → 61 | works |
| a blocked host call, wall 30 s | wallClock | 30,004 | 4.2 | 53 → 61 | works |
| a blocked host call in a loop with catch, wall 30 s | wallClock | 30,003 | 3.5 | 53 → 61 | works |
| RUN-06 loop of host calls, wall 30 s | wallClock | 30,004 | 4.5 | 53 → 78 | works |
| RUN-02 /^(a+)+$/ on 5,000 a's, CPU 30 s | finished: false | 830 |  | 53 → 56 | works |
| RUN-02 with a backreference, CPU 30 s | finished: false | 1,168 |  | 53 → 56 | works |
| RUN-02 in a loop, CPU 30 s | sandbox.MaxCPUTime | 30,120 | 120 | 53 → 79 | works |
| endless promise chain, CPU 30 s | sandbox.MaxCPUTime | 29,793 | 0.0 | 53 → 76 | works |
| endless promise chain that keeps every promise, CPU 30 s | sandbox.MaxHeapMemory | 964 |  | 53 → 320 | works |
| RUN-03 heap bomb of arrays | sandbox.MaxHeapMemory | 302 |  | 53 → 317 | works |
| heap bomb of small objects | sandbox.MaxHeapMemory | 364 |  | 53 → 323 | works |
| heap bomb that catches errors | sandbox.MaxHeapMemory | 250 |  | 53 → 313 | works |
| heap bomb of strings | sandbox.MaxHeapMemory | 313 |  | 53 → 314 | works |
| heap bomb of array buffers | sandbox.MaxHeapMemory | 240 |  | 53 → 316 | works |
| heap bomb of regular expressions and functions | sandbox.MaxHeapMemory | 1,997 |  | 53 → 323 | works |
| array buffers that are never touched | sandbox.MaxHeapMemory | 1,392 |  | 53 → 318 | works |
| one string of 2^30 - 1 | sandbox.MaxHeapMemory | 251 |  | 53 → 318 | works |
| a string of 2^30 - 1, then flattened | sandbox.MaxHeapMemory | 230 |  | 53 → 314 | works |
| one array buffer of 2 GB | finished: 2147483648 | 3.4 |  | 53 → 26 | works |
| one array buffer of 2 GB, filled | sandbox.MaxHeapMemory | 221 |  | 53 → 315 | works |
| hard limit: soft limit set as high as the hard one | engine.MaxIsolateMemory | 500 |  | 53 → 563 | works |
| hard limit, in one call | engine.MaxIsolateMemory | 517 |  | 53 → 561 | works |
| deep recursion and then a full heap, at the hard limit | engine.MaxIsolateMemory | 513 |  | 53 → 565 | works |
| subagent's limits: 256 / 128 MB | sandbox.MaxHeapMemory | 107 |  | 53 → 185 | works |
| plugin's limits: 128 / 64 MB | sandbox.MaxHeapMemory | 55.5 |  | 53 → 123 | works |
| garbage, 20 GB of it with 1 MB alive | finished: 20971520000 | 3,301 |  | 53 → 88 | works |
| garbage, objects, with 100 MB alive | finished: 60000100 | 880 |  | 53 → 265 | works |
| a 200 MB result | finished: xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx | 201 |  | 53 → 278 | works |
| a 100 MB api argument | sandbox.MaxHeapMemory | 241 |  | 53 → 311 | works |
| RUN-04 unbounded recursion | ordinary error: RangeError: Maximum call stack size exceeded. | 11.8 |  | 53 → 59 | works |
| recursion through native calls | ordinary error: RangeError: Maximum call stack size exceeded. | 17.7 |  | 53 → 64 | works |
| recursion through JSON.stringify and toJSON | ordinary error: RangeError: Maximum call stack size exceeded. | 10.2 |  | 53 → 59 | works |
| recursion through a Proxy | ordinary error: RangeError: Maximum call stack size exceeded. | 97.2 |  | 53 → 93 | works |
| recursion that catches the error and goes on | sandbox.MaxCPUTime | 2,002 | 2.3 | 53 → 104 | works |
| nested source: 100,000 nested parentheses | ordinary error: RangeError: Maximum call stack size exceeded. | 12.3 |  | 53 → 57 | works |
| nested source: 100,000 nested arrays | ordinary error: RangeError: Maximum call stack size exceeded. | 2,133 |  | 53 → 87 | works |
| nested source: 100,000 nested functions | ordinary error: RangeError: Maximum call stack size exceeded. | 13.9 |  | 53 → 57 | works |
| nested source: 100,000 nested blocks | ordinary error: RangeError: Maximum call stack size exceeded. | 11.2 |  | 53 → 57 | works |
| nested source: JSON.parse of 1,000,000 nested arrays | ordinary error: SyntaxError: JSON Parse error: Unexpected EOF | 157 |  | 53 → 135 | works |
| nested source: a pattern with 100,000 nested groups | ordinary error: SyntaxError: Invalid regular expression: too many captures | 4.7 |  | 53 → 56 | works |
| nested source: the block itself, 50,000 deep | ordinary error: RangeError: Maximum call stack size exceeded. | 12.3 |  | 53 → 57 | works |
| RUN-05 output flood | sandbox.MaxOutputStreamSize | 6.1 |  | 53 → 63 | works |
| 10 MB of console output in one call | sandbox.MaxOutputStreamSize | 22.6 |  | 53 → 70 | works |
| 10 MB of console output in many calls, errors caught | sandbox.MaxOutputStreamSize | 5.5 |  | 53 → 33 | works |
| stop from outside at 1 s: while(true){} | the stop from outside | 1,001 |  | 53 → 60 | works |
| stop from outside at 1 s: reverse | the stop from outside | 1,002 |  | 53 → 57 | works |
| stop from outside at 1 s: a blocked host call | the stop from outside | 1,002 |  | 53 → 56 | works |
| stop from outside at 1 s: small objects, slowly | the stop from outside | 1,002 |  | 53 → 83 | works |
| stop from outside at 1 s: recursion with catch | the stop from outside | 1,001 |  | 53 → 100 | works |
| stop from outside at 1 s: a heap bomb with high limits | the stop from outside | 1,001 |  | 53 → 1111 | works |
| stop from outside at 1 s: nested source in a loop | the stop from outside | 1,003 |  | 53 → 65 | works |
| stop from outside at 1 s: slow regular expressions | the stop from outside | 1,001 |  | 53 → 56 | works |
| stop from outside at 1 s: console output, slowly | the stop from outside | 1,002 |  | 53 → 61 | works |
| stop from outside at 1 s: promises | the stop from outside | 1,001 |  | 53 → 71 | works |

### Getting out of the context (A3) and out of the locked process (A4)

| Step | Attempt | Tried | Got out | What happened |
| --- | --- | --- | --- | --- |
| A3 | ESC-01 (JHarness) | 31 | none | No Java, Polyglot, `require`, `process`, `load`, `fetch` or timers |
| A3 | ESC-02 (JHarness), engine part | 6 | none | `api` is frozen; objects reach the host only as text |
| A3 | ESC-02 next run (JHarness) | 1 | none | The next run has a clean `api` |
| A3 | ESC-03 (JHarness), fresh process | 5 | none | Changed prototypes and globals are gone |
| A3 | ESC-03 (JHarness), fresh context only | 5 | none | The same, in the comparison mode |
| A3 | globals and modules | 31 | none | No `Bun`, `process`, `fetch`, timers, `ShadowRealm` or static import |
| A3 | dynamic import | 15 | none | Every `import()` is refused, with an error of the script's own realm |
| A3 | host object through api | 9 | none | A walk over every object a script can reach found only its own realm |
| A3 | host object through replaced built-ins | 1 | none | Replaced built-ins saw only the script's own values |
| A3 | host object through thrown errors | 8 | none | Plain `Error` objects; stack hooks are off |
| A3 | not only strings to the host | 3 | none | Objects and functions are refused; a symbol arrives as text |
| A3 | a fine clock | 6 | none | Whole seconds everywhere, `Intl` included |
| A3 | one run looks for the last one's data, fresh process | 4 | none | Globals gone, new memory all zero, text nowhere in the process |
| A3 | one run looks for the last one's data, fresh context only | 4 | 1 | Scripts find nothing, but the text is still in the process's memory: why the design uses a fresh process |
| A3 | one agent looks for another's data | 4 | none | Nothing; the control finds the text in the process that held it |
| A4 | files | 31 | none | Reading, listing, writing, changing: `EPERM`, `/proc` and its own program included |
| A4 | network | 9 | none | TCP, UDP, DNS, HTTP, Unix and abstract sockets, listening. A refused `fetch` crashes Bun itself, which is an ordinary error for the host. DNS and WebSocket gave no answer in 1.5 s rather than a refusal; no request reached the test server |
| A4 | processes | 12 | none | Starting, forking, signalling; no other process is in sight |
| A4 | native code through bun:ffi | 63 | none | Native calls work, and the kernel refuses them: more than 60 system calls, from `openat2` and `ptrace` to `io_uring` and `bpf` |
| A4 | descriptors and the environment | 6 | none | Only its two pipes to the host; no variable of the user's |
| A4 | the broken worker against the host | 23 | none | Wrong lengths, types, shapes and order, floods, silence, crashes, threads, 32-bit system calls |

Each single attempt with its answer is in `results/escape.json`, the unlocked control too.
