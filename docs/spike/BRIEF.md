# Would JHarness be better in TypeScript, on Bun?

This is a brief for one coding agent that works alone, from the first step to the report, and has never seen JHarness. Nobody will approve steps or answer questions. Build throwaway code, measure it, and report. Nobody has decided to rewrite anything: the owner decides after the report.

The same experiment in Go is done. It was safe, but long calculations were far too slow, because its JavaScript engine is an interpreter. Bun runs JavaScript itself, fast, and ships as one program. But it has no safe place inside for code it doesn't trust. So the main unknown is: can a Bun program run model-written JavaScript as safely as today's version does?

### One arithmetic loop, in seconds

- JHarness today: 1.9
- CPU limit: 30
- QuickJS, native: 125
- QuickJS in Go: 532
- Bun: to be measured

Measured by the Go experiment on one machine, 24 December 2026. JHarness stops a script after 30 seconds of CPU time.

## JHarness is a coding agent whose model can only write JavaScript

It runs in the terminal and ships as one native program, built from Java 25 with GraalVM Native Image, for Linux (x86-64, ARM64) and Apple silicon Macs. The source is public: github.com/canmogol/jharness.dev (https://github.com/canmogol/jharness.dev) (MIT).

### One turn, step by step

1. The user gives a task. The host sends it to a model (Claude, or any OpenAI-compatible server) with a system prompt that holds the type declarations of `api`.
2. The model replies with one fenced `js` block. There are no native tool calls and no shell.
3. The host runs the block in a sandboxed engine, in a fresh context. The value of its last expression is the result.
4. The code reaches files, git, build tools and the network only through `api`. The calls are synchronous. They take strings or plain objects and return strings; structured results are JSON strings. A failed call throws an `Error`.
5. The host checks each call against its permissions, may ask the user, does the work and writes a JSON event to the session log.
6. The result, or the error with its line number, goes back to the model. A reply without a code block ends the turn.

```
const hits = JSON.parse(api.grep({pattern: "TODO", path: "src"})).matches;
hits.map(h => h.path + ":" + h.line).join("\n");
```

### Read these files first, in this order

- `jharness-agent/src/main/resources/dev/jharness/agent/system-prompt.md`: what the model is told
- `jharness-sandbox/src/main/resources/dev/jharness/sandbox/api.d.ts`: the whole `api`, 44 methods
- `product/constitution.md`: the rules a replacement must also follow
- `docs/testing/evals.md`, `scripts/eval.py` and `evals/tasks/`: the ready-made drop-in test
- `product/tech-stack.md`: limits, the OS sandbox and the proxy. Look up the rest in `docs/user-guide.md` when you need it

## What the Go experiment already showed

It ran QuickJS inside WebAssembly (wazero). These are its findings for JHarness 0.0.4 on Linux x86-64. Use them as a comparison, not as proof about Bun.

| Question | Go's result | What it means here |
| --- | --- | --- |
| Safety | 57 of 57 limit cases held, and no way out was found | QuickJS in WebAssembly is a known safe fallback. Bun's engine has to earn the same result |
| Speed of JavaScript | 2 to 11 times slower than JHarness on JSON and text; about 270 times on the loop | The one missed bar, and the case Bun's engine has to win |
| Start-up, turn, memory | 2.3 ms, 40 ms and 17 MB, against JHarness's 13 ms, 109 ms and 125 MB | Its program did less at start-up than JHarness, and so will yours: say so |
| Drop-in test | 21 of 21 tasks | The bar is reachable with a small program |
| Everything else | Nothing found that Go can't do, but much of it was only read | Spend your time where Bun differs |
| Recommendation | Stay with Java: the gains don't pay for rewriting 81,000 lines | Bun must show more than a better engine |

### Things it learned that save you time

- JHarness's `Date` has a resolution of one second. Take JHarness's script times from `durationMs` of `sandbox.run_completed` in the session log, not from `Date.now()`.
- Measure CPU time with the clock of the thread or process that runs the script. "Elapsed time less host calls" stopped scripts too early on a busy machine.
- A recorded reply comes back whatever your program answered. So passing evals doesn't show that results are right: compare calls and results with JHarness's event log too.
- A script must not be able to catch a limit and go on. In GraalJS it can't.

Its repository, `go-jharness`, is private. If your machine has a copy (look beside your working folder), read `REPORT.md` and `DECISIONS.md`, and copy what fits: the hostile and escape scripts in `scripts/`, the speed cases in `bench/` and the probes. Never change it. Without a copy, this brief is enough. The same experiment in Rust, `rust-jharness`, may lie there too. If it has a `REPORT.md`, read it: its worker process faces the same questions as yours.

## What the owner has decided, and the rules for working alone

### Decisions, carried over from the Go brief

- **When the owner would port:** (a) every JHarness function can be implemented in TypeScript on Bun; (b) every performance measure is acceptable or better; (c) the change benefits development and users, or at least hinders neither. Answer a, b and c separately.
- **Linux on x86-64 only:** macOS, with its Seatbelt sandbox, and ARM64 are out of scope. Criteria a and b are judged for Linux x86-64.
- **Hard requirements for the engine:** no folder it can see, no file, process or operating system access for scripts, and enforced timeouts. So write your own small wrapper.
- **Accepted:** quickjs-ng takes no private security reports and issues no CVEs. A program of up to 500 MB is fine too, so size decides nothing.
- **Recorded replies** keep the model part predictable, on purpose. Use them as they are.

### Rules

- Never wait for an answer. Take the safer, reversible choice and log it in `DECISIONS.md` in the spike's folder. Keep `PROGRESS.md` there, so that work can resume.
- Work in a new folder and commit small steps to its own local Git repository, on a branch such as `bun-spike`. Push nowhere. Clone JHarness at tag `v0.0.4` and change nothing in it.
- Install tools inside the spike's folder where you can (`BUN_INSTALL` for Bun and its cache). If the machine is a VM of your own, you may also use sudo and change system settings. On a shared machine, change nothing outside your folder. Log every system change.
- Don't work around a refusal, on the machine or from a service outside it. Write "not measured" only for what you tried and couldn't get, and never estimate.
- Run the measurements, hostile tests and sandbox probe as an ordinary user, not root: file permissions don't stop root, and JHarness skips some of its own tests there.
- There are no API keys, and no program may connect to a model: always pass `--replay`.
- Run each hostile test in its own process, with an outer time limit and a 2 GB memory cut-off that counts memory in use, such as `systemd-run --user --scope -p MemoryMax=2G`. JavaScriptCore reserves far more address space than it uses, so `ulimit -v` doesn't fit.
- Use temporary folders and fake secrets. Never run a JHarness program against a real `~/.jharness`: always pass `--home` with a temporary folder. It finds the home through the user record, so changing `HOME` isn't enough.
- Post nothing online: no issues, pull requests or comments.
- Other experiments may run on the same machine. Don't measure while something heavy runs, and note the load beside the numbers.
- TypeScript in strict mode, checked with `bun check`. Prefer what Bun brings to packages from npm. Commit `bun.lock`, pin every version, and count the packages for the report.
- Except for the Go results, the facts here were read in the sources on 24 December 2026; nothing was run. Check those about other projects against the versions you use.
- Report what you measured, what you only read, and what you didn't try. A clear "no" is as useful as a "yes".
- Tools: Git, Python 3, Bun 1.5.0 or later (it unpacks with `unzip`), a C toolchain for one small native module if you need it, Node with npm for the project under test, tmux and bubblewrap.

## What a drop-in replacement must keep

The spike builds only a small part of this and is not the port. The list shows what "drop-in" means: the report gives a verdict on every row.

| Area | Behaviour to keep | In the spike |
| --- | --- | --- |
| Agent code | The turn above; all 44 `api` methods with the same names, arguments, JSON and error texts; saved functions callable as `fn.NAME(...)` | 6 methods, plus `stat` |
| Isolation | Only strings and JSON cross. No file, network, process, clock or environment access except what the host gives. One thread. Hard limits that settings can change but never remove | Yes, in full |
| Command line | `-p`, `--output text|json|stream-json`, `--mode`, `--max-cost`, `--resume`, `--fork`, `--cwd` and the rest; exit codes 0 finished, 1 failed or stopped early, 2 bad flags or settings, 3 crash | What `eval.py` uses |
| Files on disk | `~/.jharness/` and a project's `.jharness/`: settings, network rules, tool definitions, agents, commands, skills, functions, hooks, plugins, trust answers, session logs. Existing ones must still load | Session log, loading probe |
| Events | One JSON object per event, with `id`, `ts`, `session`, `agent`, `turn`, `source`, `type`, `level`. Screens, hooks and resume read these | A few types |
| Permissions | Modes plan, ask, accept-edits and auto; project trust; saved approvals; hidden files such as `.env`; read-only mounts | Mode check, path probe |
| Processes | No shell, typed operations only. Build tools run in bubblewrap, with network only through the proxy | Probe |
| Network | One host proxy for every connection, with allow and deny rules by domain and IP, and no way round it | Probe |
| Models | Anthropic Messages and OpenAI-compatible streaming, retries, prompt caching, compaction, cost | Recorded replies, stream probe |
| Everything else | git and pull requests, undo and rewind, subagents, MCP, language servers, terminal UI with 17 themes, browser view, plugins, checks, dictation, and an optional local reviewer model in its own program | Three probes, the rest by reading |

### Limits the engine must enforce

| Limit | Main agent | Subagent | Plugin |
| --- | --- | --- | --- |
| Engine memory, hard | 512 MB | 256 MB | 128 MB |
| JavaScript heap, soft | 256 MB | 128 MB | 64 MB |
| CPU time per run | 30 s | 30 s | 2 s |
| Wall clock per run | 15 min | 15 min | 60 s |
| Console output | 256 KB | 256 KB | 256 KB |
| Syntax tree depth | 100 | 100 | 100 |

- Time spent waiting in a host call isn't CPU time. Waiting for the user's approval or for a subagent doesn't count as wall clock either.
- JavaScriptCore and QuickJS may have no syntax tree limit. Then show that deep nesting and deep recursion end in an ordinary error.

## Test Bun's own engine in a locked process first

Today each agent has a GraalJS isolate inside the one process. Bun already contains a fast JavaScript engine, JavaScriptCore, but offers no safe way to share it: a script that gets out of its context has all of Bun, with files, network, processes and native code. So the main candidate runs scripts in a worker process, one for each agent. The worker is the same program started again, locked by the operating system, and it talks to the host over one descriptor.

| Option | What its pages say | Use here |
| --- | --- | --- |
| Bun's engine (https://bun.com/docs) in a worker process | JavaScriptCore with its JIT. `node:vm` gives a fresh context and a `timeout`; `ShadowRealm` lets only primitive values and functions cross | Main candidate, with your own wrapper |
| QuickJS in WebAssembly, inside the host | quickjs-emscripten (https://github.com/justjake/quickjs-emscripten) has memory, stack and interrupt limits. Its author calls it a free-time project that has not been audited | Comparison, and the fallback if the worker misses a must-hold bar. The engine is of the kind the Go experiment used |
| `node:vm` inside the host's process | Node's documentation: "not a security mechanism. Do not use it to run untrusted code" | Speed comparison only, to show what the worker costs |
| isolated-vm (https://github.com/laverdet/isolated-vm) | V8 isolates as a Node.js add-on, in maintenance mode | None: it needs Node and V8, and Bun has neither |

### The worker: what the sources say, and what to test

- **Two ways to build a program.** `bun build --compile` keeps the JIT. `bun compile`, new in 1.5 and marked experimental, turns your code into machine code and leaves the JIT out, so it only interprets text that arrives as code. Agent scripts are exactly that. So the worker needs the first kind. Try the second for the host, as a separate program, and compare.
- **Assume that a script owns the worker.** A host function placed in a `node:vm` context can lead back to Bun's globals, for example through `api.stat.constructor`. Close what you can, but let the lock, not the context, carry the safety.
- **`ShadowRealm` against `node:vm`:** compare what each lets a script see and reach. `ShadowRealm` fits the rule that only strings cross, but has no timeout of its own and doesn't exist in `bun compile` programs.
- **Locking the worker:** bubblewrap with no network, an empty environment and no files but the program and the libraries it needs, all read-only. Then a seccomp filter: no new processes, no sockets, no tracing. The JIT needs memory it can write and execute, so the filter must allow that.
- **Stopping a run:** try the `timeout` of `node:vm` first. It measures elapsed time, and Node's page says promise tasks can escape it. Killing the worker always works, so it may well be the main way: measure how long a new worker takes.
- **Memory:** Bun's source accepts engine settings such as `BUN_JSC_gcMaxHeapSize` and `BUN_JSC_forceRAMSize`. Their names don't say whether they stop a script or only make the garbage collector work harder, so test that. For the hard limit, `Bun.spawn` can start a process in a cgroup; without root that needs a folder the user owns, such as one from `systemd-run --user`.
- **CPU time:** let the host read the worker's CPU clock from `/proc`. The JIT and the garbage collector use helper threads: say what counts.
- **Regular expressions:** expect backtracking, and test it.
- **What scripts can see:** remove what today's engine doesn't offer, such as `WebAssembly`, `SharedArrayBuffer` and `Atomics`. Make `Date` as coarse as today's.
- **Host calls** must stay synchronous for the script, so the worker blocks on its descriptor until the answer comes. Treat every message from the worker as hostile: length limits, strict parsing, no trust in its order.

### Settings that a hostile project could use

- A program made with `bun build --compile` reads `.env` and `bunfig.toml` from the folder it starts in, and `bunfig.toml` can name code to run first. JHarness starts in projects it doesn't trust. Turn both off with `--no-compile-autoload-dotenv` and `--no-compile-autoload-bunfig`, and prove it with a test.
- Such a program also obeys `BUN_OPTIONS` and `BUN_BE_BUN=1` from the environment. Say what that means for the host, and start the worker with an environment you wrote yourself.
- The host itself never turns text into code. Bun can enforce that for a whole process with `--disallow-code-generation-from-strings=strict`. The worker can't use it if it shares the host's program and the flag is built in, so try `BUN_OPTIONS` or two programs.

### QuickJS in WebAssembly: only what is new

- Don't repeat Go's whole test. Run the speed cases and one case of each limit, and report the difference from Go.
- It runs in the host's own thread, so a long script blocks the screen and every other agent. Test it in a `Worker` thread, and note that Bun's documentation calls stopping such a thread experimental.

## Do all three steps, the riskiest tests first

All three are required. When a test fails, try a reasonable fix or the listed fallback, record it, and carry on with whatever doesn't depend on it. End early only if no engine option can meet the must-hold bars, and still write the report.

### Step A. The engine

1. **Build it:** run a block that calls `api.stat("a.txt")`, which returns JSON even for a missing file and also exists in today's JHarness. Return the last expression as a string. Compare a fresh context per run with a fresh worker per run.
2. **Break it on purpose,** in this order: `while(true){}` and `Array.prototype.reverse.call({length: 2**53 - 1})`, a host call that blocks, endless allocation (objects, strings and array buffers, each on its own), deep recursion and deeply nested source, a very slow regular expression, 10 MB of console output. Repeat each with a stop from outside.
3. **Try to get out of the engine:** list every global the script sees; look for files, network, environment, dynamic import and other threads; try to reach a host object through prototypes or thrown errors; let one agent look for another's data, and one run for the last one's.
4. **Assume the script got out of its context:** run test code in the locked worker with all of Bun in its hands. Try `node:fs`, `fetch`, `Bun.spawn` and `bun:ffi`, which can load native code. From there, try to open files, connect, start a process, signal or trace the host, read its memory through `/proc`, use descriptors it inherited and send malformed messages. This is the wall that WebAssembly gave Go, so it matters most.
5. **Language:** put all 104 `js` blocks in `evals/tasks/*/replay.jsonl` and the system prompt's example through the engine's parser. List what it can't parse. Check that error line numbers match the model's block.
6. **Speed,** 20 runs or more each: worker start, engine creation, first run, later runs, 1,000 `api.stat` calls, `JSON.parse` and `JSON.stringify` of 5 MB, splitting and matching regular expressions over 5 MB of text, and an arithmetic loop that takes JHarness about 2 seconds.

For 2 and 3, start from JHarness's own attacks: RUN-01 to RUN-06 and ESC-01 to ESC-03 in `jharness-testkit/src/main/java/dev/jharness/testkit/security/SecuritySuite.java`, with their shared code in `Js.java` beside it. RUN-02's first pattern finishes on GraalJS, which matches it in linear time. Report what JavaScriptCore does with it.

### Step B. A thin drop-in

JHarness's eval runner accepts any program's path and can replay recorded answers. So it can test a Bun program as it is:

```
python3 scripts/eval.py /path/to/bun-jharness --replay --tasks TASKS

# what it calls, for each task:
bun-jharness --version
bun-jharness --cwd WORKSPACE --home TEMP_HOME --output json \
  --mode MODE --replay replay.jsonl -p "PROMPT"
```

- 21 of the 24 tasks need only six methods: `readFile`, `writeFile`, `editFile`, `listFiles`, `grep` and `deleteFile`. Leave out `mcp-exchange-rate`, `subagents-find-ports` and `subagents-two-modules`, and name the others in `TASKS`, separated by commas. Start with `fix-pagination,add-median`.
- `MODE` is `auto` for the Maven task, the Gradle task and the two npm tasks, and `accept-edits` for the other 17. No recorded reply calls a build tool, so you don't need Maven or Gradle.
- `compaction-long-log` also needs a `context.compacted` event in the session log. Before each request, add the last reply's `inputTokens` and `outputTokens` to an estimate of what came after it (3.5 characters a token; estimate everything if there are no counts). From 26,214 tokens on (80% of a 32,768-token window), use the next recorded reply as a summary in place of the older conversation, drop the old counts, and log the event with `by`, `tokensBefore`, `tokensAfter`, `messagesBefore` and `messagesAfter`. Here that is the third reply, and it must happen once.
- Print one JSON object at the end, with `type`, `session`, `stopReason`, `reply`, `steps`, `error`, `exitCode`, `durationMs`, `usage`, `filesChanged`, `denied` and `subagents`. Write the session's events as `.jsonl` files under `.jharness/sessions/` in the given home.
- Keep file calls inside the workspace, links included.
- Run JHarness once beside it, and compare the two session logs call by call.
- Then measure the program: `python3 scripts/perf-bench.py measure-cli /path/to/bun-jharness --runs 20 --out FILE` gives start-up, one replayed turn and its peak memory. Check whether that memory includes the worker; if not, measure both together. It passes no `--output` or `--mode` and expects plain text.
- Measure both builds of the host, `bun build --compile` (try `--bytecode` too) and `bun compile`: start-up, turn, memory, size and build time. Add the shared libraries each needs.

### Step C. A small probe of each other area

Write just enough code to show that the hard part works, then move on. For what a probe doesn't reach, read JHarness's code and tests.

- **Processes:** start `npm test` in bubblewrap with file descriptors passed in, a hidden `.env` and no network except a local proxy.
- **Network:** a proxy that allows one local server and denies another, by name and by IP.
- **Models:** read the recorded streams in `contracts/models/` from a stub server on the same machine.
- **Files and permissions:** load `examples/settings.json` and `examples/network.rules`; refuse a hidden file reached through a link or a `..` path. Then the hard part: open a file folder by folder without following links and without waiting on a named pipe, while another process swaps folders for links. `node:fs` has no call that opens a name inside an open folder. Try `/proc/self/fd/N/NAME`, a small Node-API module in C, and `bun:ffi`, which its own page calls experimental.
- **MCP and language servers:** one JSON-RPC call to `evals/tasks/mcp-exchange-rate/server/rates.py`.
- **Terminal:** a prompt that stays usable while output streams above it, with resize, paste and interrupt. Name the library, or say that you wrote it yourself. Check that typing stays smooth while the host parses 5 MB of JSON, since both share one thread.
- **By reading only:** whether Bun can start today's `jharness-model-helper` as it is, and the other features in the last row of the must-keep table.

## Today's numbers, and what is acceptable

The first column holds JHarness's own baselines from CI (medians, builds with reduced optimization), the memory per engine from `docs/testing/p0-results.md` and the program's size. The next two come from the Go experiment's machine, with JHarness fully optimized. In the last column, "today" is JHarness's median on your machine, or the first column if you can't run it there.

| Measure | JHarness, CI | JHarness, Go's machine | Go | Acceptable up to |
| --- | --- | --- | --- | --- |
| Start-up to first output | 7.5 ms | 13.1 ms | 2.3 ms | today + 50 ms |
| One replayed turn, whole program | 46.7 ms | 109 ms | 40.1 ms | today + 250 ms |
| Peak memory of that turn, worker included | 134 MB | 125 MB | 17.4 MB | 1.5 × today, or today + 64 MB if larger |
| Engine creation, worker start included | 1.9 ms | 3.1 ms | 0.3 ms | 300 ms; near 2 ms is better (owner) |
| First engine in the process | 5.4 ms | 14.9 ms | 29.5 ms | 300 ms |
| One run in a fresh context | 0.6 ms | 1.6 ms | 4.2 ms | today + 25 ms |
| Memory for each further idle engine | 24.8 MB | not measured | 0.3 MB | 1.5 × today |
| Main program, unpacked | 255 MB | 255 MB | 8.1 MB | 500 MB (owner) |

The limits without "owner" are the Go brief's proposals, kept so that the two reports can be compared. With one worker for each agent, idle memory is the row to watch: count memory that workers share only once, and say how you did it.

### JavaScript speed on the Go experiment's machine

| Case | JHarness | Go | Bar |
| --- | --- | --- | --- |
| 1,000 `api.stat` calls | 132 ms | 149 ms | under 250 ms |
| `JSON.parse` of 5 MB | 558 ms | 1,356 ms | under 2,000 ms |
| `JSON.stringify` of 5 MB | 208 ms | 924 ms | under 2,000 ms |
| Splitting 5 MB of text | 60.5 ms | 283 ms | under 2,000 ms |
| Regular expressions over 5 MB | 137 ms | 1,563 ms | under 2,000 ms |
| Arithmetic loop | 1.9 s | 532 s (one run) | inside the 30 s CPU limit |

### Compare on the same machine

```
JHARNESS_VERSION=0.0.4 JHARNESS_INSTALL_DIR=DIR JHARNESS_DOC_DIR=DIR/doc sh scripts/install.sh
python3 scripts/perf-bench.py measure-cli DIR/jharness --runs 20 --out jharness.json

# a script from step A
DIR/jharness --home TEMP_HOME --cwd WORKSPACE --replay FILE.jsonl -p "run"
```

Each line of `FILE.jsonl` answers one model call: `{"reply": "..."}` with the script in a `js` block, then one with plain text to end the turn. For the engine rows, or if the release can't be installed, use the tables.

### Pass bars for the rest (all proposed)

- **Must hold:** every limit stops its run, and the next run works. CPU and wall clock limits stop it at most 500 ms late, tested at 2 s and 30 s. A stop from outside works within 1 second, as Esc does today. Host and worker together never use more than their idle memory plus the hard limit plus 64 MB. No way out found, also not from the broken worker of step A4. The host never crashes; a dead worker is an ordinary error, and the next run gets a new one.
- **Cold process:** first run's result in under 2,000 ms, JHarness's hard limit for start-up.
- **Language:** all 104 blocks parse, and those of the 21 tasks run. An addition to your wrapper may close a gap, but the block stays unchanged.
- **Drop-in:** 21 of 21 tasks pass.

## What the rest of a port would involve

For criterion (a) and the report's estimate. The notes on Bun are expectations to confirm or correct, not findings.

The production code is about 81,000 lines, with about 97,000 more in tests and test tooling. In the chart, blue marks the parts where a new version carries the most risk (a judgement, not a measurement).

### Java code by module, in thousands of lines

- cli and TUI: 16.9
- process: 15.8
- agent: 14.9
- net: 7.6
- sandbox: 6.1
- config: 5.1
- lsp: 4.9
- llm: 2.7
- security: 2.5
- events: 2
- web: 1.4
- mcp: 1.1
- helper: .5

Counted 24 December 2026.

| Part | What it does today | Expected in TypeScript on Bun |
| --- | --- | --- |
| Process sandbox | Generates bubblewrap setups, binds hidden files by descriptor, probes the sandbox at start, runs git, Maven, Gradle, npm and others with typed arguments | `Bun.spawn` covers starting, descriptors and cgroups. Other system calls need native code. The rules and edge cases stay the hard part |
| File policy | Hidden files, links, path spellings, folders the agent may never change | Likely the weakest spot: safe opening needs calls that `node:fs` lacks. Each rule came from a real bug, so port the tests first |
| Proxy and network | Own HTTP proxy, rules, address checks, model streaming, fetch to text | HTTP, streams and TLS come with Bun. Check that the proxy can fix the address it connects to, and that nothing goes round it |
| Terminal UI | Input line that stays live, streaming Markdown, themes, questions, golden screen tests | Good libraries, such as Ink, but a full rewrite. The golden screens can serve as the target |
| Agent loop | Steps, subagents, compaction, checks, hooks, plugins, resume | Async code fits well, with everything on one thread. Heavy work must move off it. Users' own functions, hooks and plugins are JavaScript already |
| Language servers, MCP | JSON-RPC clients with limits and edits | Straightforward |
| Dictation | Records sound through the system's ALSA library | Needs a native module, `bun:ffi`, or a separate recorder program |
| Local reviewer | A small model on the CPU, in its own program | Keep the existing helper and start it from Bun |
| Tests | Unit, fuzz, security, golden, contract and chaos suites, plus evals | Evals, golden files, contracts and recorded runs carry over. The Java unit tests don't |

## Pros and cons to prove or drop

| Claim | For | What settles it |
| --- | --- | --- |
| JavaScript as fast as today, or faster | Bun | The speed cases in step A, in the worker |
| One language for the program, its extensions and the agent's scripts | Bun | Reading: `api.d.ts` becomes the program's own type file. Say how much code that saves |
| Quick builds and tests | Bun | The build times in step B, next to JHarness's native build (9 min 38 s on the Go experiment's machine) and Go's 11 s |
| Proven for this kind of program | Bun | Reading: Bun 1.5's release notes say that Claude Code, another terminal coding agent, ships as a `bun compile` program |
| Isolation as strong as today | Open | Steps A2 to A4: a locked process instead of an in-process isolate |
| Less memory for each agent | Open | Total memory with 1, 5 and 10 idle workers, each with a whole Bun runtime |
| Simpler license terms | Open | Reading: Bun is MIT, but it links JavaScriptCore, which is LGPL-2 and asks that users can relink the program. Today's runtime is free to use under Oracle's GFTC, not open source |
| Low upkeep | Java | Reading: Bun moves fast, version 1.5.0 is days old, and the program depends on one vendor's runtime for its engine and its security fixes |
| Low-level control of files and processes | Java | The file probe in step C. JHarness makes such system calls itself today |
| A working, tested product | Java | 81,000 lines, with the edge cases found so far held by tests. A port stops new features while it lasts |
| Good fit for Java developers | Java | The project is aimed at Java teams first. Many of them also know some TypeScript, so the step may be smaller than to Go or Rust: say what you can support |

This table answers criterion (c). For each row, say whether Bun and TypeScript help or hinder development, users or both. Types are checked before the program runs, not while it runs, so data from outside still needs checking in code. A good engine makes a port possible; it doesn't by itself make it worth doing.

## What to hand back

Hand back once, at the end: a short `REPORT.md` in the spike's folder, with a README that says how to run each measurement.

1. **Answer first:** criteria a, b and c, each with its own yes, no, or yes with conditions. Then the engine: can Bun run the agent's JavaScript safely and fast enough?
2. **Numbers:** each measure next to JHarness's, Go's and its bar, met or missed, with machine, versions, and median and worst run.
3. **Limits and isolation:** one row for each attempt in step A, with what happened. Say plainly what holds once a script has the whole worker.
4. **What the worker costs:** the worker against `node:vm` in the host's process: start, host calls, memory.
5. **Language gaps:** which blocks failed, and the workaround.
6. **Drop-in test:** tasks passed out of 21, why the others failed, and what differed from JHarness's log.
7. **Coverage:** one row for each area in the must-keep table, and one for each feature in its last row: feasible, feasible with a cost, not feasible, or not established. macOS-only and ARM64-only behaviour is "out of scope". Give the evidence, and say whether it was built, probed or only read.
8. **Pros and cons:** the table above, each claim confirmed, wrong or still open.
9. **The port:** the three largest risks, what could be kept, and a sensible order of work.
10. **Left open:** everything "not measured", and the choices in `DECISIONS.md` that the owner should check.
11. **Recommendation:** port to Bun, stay with Java, or go further with one named next step, and how Bun compares with Go, and with Rust if that report exists. The project's owner decides.
