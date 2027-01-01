# Architecture

| Folder | Java module | Holds | May import |
| --- | --- | --- | --- |
| `src/engine` | the isolate half of `jharness-sandbox` | Starting, locking, watching and stopping the engine; `worker/` is the engine's own program | `events` |
| `src/events` | `jharness-events` | Events, bus, session log, body log, real paths, clock, JSON, safe file opening, lines in colored pieces, a container's memory limit and the watch over it | nothing |
| `src/reviewer` | `jharness-model-helper` | The local reviewer's model: a process of its own, `jharness __reviewer` (D-311). It reads its input and the weights and nothing else | `events` |
| `src/config` | `jharness-config` | Settings, profiles, themes, secrets | `events` |
| `src/security` | `jharness-security` | File policy, permissions, trust | `config`, `events` |
| `src/net` | `jharness-net` | Egress proxy, rules, HTTP, forges, reviewers | `security`, `config`, `events` |
| `src/process` | `jharness-process` | Child sandbox, process runner, git, build tools, search | `net` and below; of `reviewer` only the mode's name and arguments (`mode.ts`) |
| `src/llm` | `jharness-llm` | Model providers, replay and recording | `net`, `config`, `events` |
| `src/mcp` | `jharness-mcp` | MCP client | `process` and below |
| `src/lsp` | `jharness-lsp` | Language servers, code edits | `process` and below |
| `src/host` | the host half of `jharness-sandbox` | The `api` methods, checkpoints, diffs | `engine`, `mcp`, `lsp` and below |
| `src/agent` | `jharness-agent` | Sessions, the loop, subagents, skills, plugins, hooks | `host`, `llm` and below |
| `src/web` | `jharness-web` | Browser view | `events` |
| `src/cli` | `jharness-cli` | Command line, terminal UI | everything |

What a file may do beside importing (start processes, open sockets, read the environment, call the system's libraries) is listed in `bunfig.toml`, file by file.

`assets/` holds what the programs embed (system prompt, `api.d.ts`, themes, the browser page). `compare/` asks 0.0.6's Java classes the same questions as ours. `third_party/jharness` is 0.0.6, the last Java version, fetched from this repository's tag by `scripts/setup.sh` and never changed.

## One thread

The host has one thread for everything. Only the local reviewer's model, in its own process, computes in several (`src/reviewer/crew.ts`). What blocked a thread in Java is a promise here:

- What Java kept per thread (`Caller`, `Unattended`) follows a chain of calls through `AsyncLocalStorage`.
- `synchronized` around code that awaits becomes `Mutex` (`src/events/mutex.ts`); around code that doesn't, nothing.
- What a session shares and how each part is kept is said at the top of `src/agent/session.ts` and `agentloop.ts`; `test/agent/orders.test.ts` tries prompts, Esc, switches, reloads and the end in random orders (`ORDERS=500` for more of them).
- Anything that can take longer than about 20 ms on 5 MB of input (diffs, pattern search, parsing big files) must yield, stream, or run in a child or the engine, so that the prompt stays live.
- A text that comes in very many small parts is gathered with `src/events/gathered.ts`, not with `text += part`: with some 100,000 parts the garbage collector stops the thread for up to half a second to follow the chain.
- An untrusted regular expression never becomes a `RegExp` in the host, as those can't be stopped. Use `rg`, the engine, or `src/events/javapattern.ts`, which reads Java's patterns and takes linear time.
- Every process starts through `src/process/runner.ts` or `src/engine/engine.ts`, and both tell `src/events/kin.ts`: the guard (`src/process/guard.ts`) finds by its mark what a jharness that is gone left running.
- Both also tell `src/events/memorywatch.ts` of each run. In a container with a memory limit it ends the one that holds the most before the limit is reached; it has to look within milliseconds then, one more reason not to hold the thread.
- Other agents' calls go on whenever a call of `api` waits. So it holds a change to the text it was made from right before it writes, with no wait in between, and a run that ends takes its call along: `Call.live()` before each change, `Cancel` for processes, the signal for requests (`src/host/api/call.ts`).
