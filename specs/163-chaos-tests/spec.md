# Spec 163 — Chaos tests

Status: Draft · Phase: After v0.1 · Created: 2026-12-13

## Summary

JHarness talks to model servers, MCP servers, the network through its egress proxy, child processes and the disk; each of them fails in the field. This spec adds fault-injection ("chaos") tests that make each one fail the way real ones do, at the socket, the pipe, the process and the file, and checks that JHarness recovers cleanly: the documented retry happens, the user sees what went wrong, the turn ends or retries without a hang, the session log stays valid, the prompt comes back, and nothing is left running. The tests are deterministic JVM tests over local fakes in every PR build, plus a native pass in the `native jharness` job. The faults found eleven bugs; each got its failing test first and a fix.

## Roadmap items

- Chaos tests: model, MCP, proxy, process, file system and subagent faults, in every build and in the native binary, with the bugs they found fixed (D-199, spec 163)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When the model server, an MCP server, the network, a tool or the disk fails, my session tells me what failed and goes on; it never hangs, loses its log or leaves processes behind | User, 2026-12-13 |
| — | A background subagent that crashes or hangs never blocks the main chat | Product rule (main chat never blocks) |

## Design

| Part | Choice |
| --- | --- |
| Fake server | `ChaosServer` in `jharness-events`' test jar: a raw socket on 127.0.0.1 that gives each connection the next queued fault (`Respond`, `DropAfter` a prefix then a TCP reset, `StallAfter` a prefix, `Silent`, `Garbage`, `Flood` without a newline, `Reset`), answers the context probes 404, and `refusedUrl()` names a port where nothing listens |
| Log check | `LogCheck.valid(path)` in the same jar: every line one JSON object with the whole envelope, ids rising, each agent's `turn.started` matched by a `turn.completed` (per agent, since a background subagent's turns follow the main turn number) |
| Model | `ModelChaosTest` (provider level) and `SessionChaosTest` (a session through the egress proxy) in `jharness-testkit`; `TuiChaosTest` in `jharness-cli` (the screen and the prompt) |
| MCP | `McpChaosTest` in `jharness-testkit`: stdio pipes and streamable HTTP |
| Proxy | `EgressProxyChaosTest` in `jharness-net` |
| Processes | `ProcessChaosTest` in `jharness-process`, with the real OS sandbox |
| Files | `SessionLogChaosTest` in `jharness-events` (an injected failing stream), `FileChaosTest` in `jharness-agent` (permissions, deletions, blocked paths) |
| Subagents | `SubagentChaosTest` in `jharness-agent`: a provider that throws and one that never answers, next to one that works |
| Native | `scripts/chaos-check.py` in the `native jharness` job on every target: the binary against a Python fault server, one `-p` run per case |

### Faults and what must hold

| Area | Fault | Must hold |
| --- | --- | --- |
| Model | 5xx, 429 with and without `retry-after` | Retried as the user guide says (already `ModelRetryTest`); the TUI shows the retry line, then the reply |
| Model | Connection refused, reset before the response, garbage instead of HTTP | Retried with back-off; the error names the server; through the proxy, the 502 says why |
| Model | Stream reset or ended before any text | Retried; the user saw nothing |
| Model | Stream reset mid-reply | Not sent again; the error says the stream broke |
| Model | Malformed SSE chunk, truncated JSON error body | One clear error, no retry |
| Model | Server that accepts and never answers | `responseTimeout`, not retried |
| Model | Stream that stalls after its headers or mid-reply | Ends after `responseTimeout` without data, not retried |
| Model | A line of 64 MiB without a newline | Cut off at 4 MiB with an error, not buffered |
| All model faults | — | One `model.error`; the turn ends with `stopReason` `error` and the message; the next turn works; the log is valid; the TUI prompt comes back |
| Processes | Child killed by a signal, child that ignores SIGTERM, 64 MiB of output, output until the timeout | Exit 128+N or a timeout kill within bounds; nothing outlives the run; output and the full copy keep their caps |
| Processes | A background grandchild, a grandchild holding stdout | On Linux nothing outlives the run (bubblewrap's PID namespace); on every OS the run waits at most 5 s for the output to close |
| Processes | Missing executable, one deleted after it was resolved, working folder deleted | A message from the sandbox, `process.refused`, or `process.completed` with `error` after `process.started` |
| Processes | A stdio child killed from outside, one that ignores SIGTERM | Seen as ended; closed once; killed on close |
| MCP | stdio server that exits mid-call, hangs, or sends garbage, unrelated ids and a 9 MiB line | The call fails at once with "closed the connection", times out with the call's timeout, or reads past the garbage |
| MCP | HTTP 500, a body that isn't JSON, a reset mid-answer, a stall before or inside the answer, an endless event line, a refused port | An `McpException` that names it, within the call's timeout |
| Proxy | Upstream refused (plain and CONNECT), closed without an answer, reset inside its head | 502 with a body naming the target and the reason |
| Proxy | Upstream reset mid-body | The client gets the bytes sent and a cut, never a 502 inside the body |
| Proxy | Slow upstream; a Unix socket that can't be bound | Relayed as it arrives; the TCP listener keeps working |
| Files | Session log write fails (disk full) | No half line stays; other subscribers still get the event; the user is told once, and again when writes work; a torn last line (crash) is cut when the log opens and skipped when it's read |
| Files | Read-only workspace or file, files and folders deleted between turns | The agent's code gets an error naming the path; nothing half-changed; the session goes on |
| Files | Checkpoint can't be saved | The write is refused and the file is unchanged |
| Files | Session state can't be saved | `session.state_failed` each turn, shown on screen; turns go on |
| Subagents | One crashes, one hangs, one works | Main turns go on; the crash reaches the main agent with its error; the hang ends with the session; every turn has its end in the log |

### Bugs found and fixed

| # | Fault | Bug | Fix |
| --- | --- | --- | --- |
| 1 | Model stream stalls after its headers | The call hung until the server closed (the request timeout ends at the headers); Esc was the only way out, and a background subagent hung for ever | `IdleWatch` closes a body that sends nothing for `responseTimeout`; the error says so; not retried, as a timed-out request isn't |
| 2 | 200 with an empty body, or a stream that ends cleanly before any text | Not retried, though the user guide says a dropped connection is | The "ended before the reply was complete" errors are retryable; text already shown is still never sent again |
| 3 | A model stream line without an end | Buffered whole (`BufferedReader.readLine`): memory without bound | `Sse.Lines`: LF, CR or CRLF, at most 4 MiB a line and an event |
| 4 | Model server refused or not HTTP, through the proxy | `HTTP 502:` with nothing after it | The proxy's 502 has `X-JHarness-Proxy: upstream` and a body: `jharness egress proxy: cannot reach HOST:PORT: REASON`; a CONNECT 502 adds "the egress proxy could not connect to the server" |
| 5 | Upstream reset after the proxy relayed the response head | The proxy wrote `HTTP/1.1 502 …` into the middle of the body | No 502 once the head (plain) or `200 Connection Established` (CONNECT) went out |
| 6 | A child's working folder deleted under the agent | `process.started` with no `process.completed` | `process.completed` with `exitCode` -1 and `error` for `run`, `start` and background starts |
| 7 | MCP HTTP answer that isn't JSON | `IllegalArgumentException` escaped `McpClient` (no `mcp.called`, an odd error) | `McpException`: "the server's answer is not JSON: …" |
| 8 | MCP HTTP answer that stalls after its headers | The call ignored its timeout and hung | The body gets what is left of the call's timeout, then "took longer than N s" |
| 9 | MCP lines without an end (stdio and event stream); refused HTTP | Buffered whole; "closed the connection: null" | `Lines`: at most 8 MiB, longer stdio lines dropped as they arrive, an event stream line over it an error; the exception's class when it has no message; HTTP status errors say "the server answered HTTP N" |
| 10 | Session log write fails (disk full) | The exception went up through every `publish`: the caller's operation failed after its side effect, later subscribers (the screen) missed the event, and a half line stayed, so the next line joined it and `SessionLog.read` (resume, `jharness log`) failed on the whole file | Cut back to the last whole line, the event goes on to the others, a `session.log_notice` event and screen line on the first failure and on recovery; open cuts a torn tail; read skips a torn last line |
| 11 | A provider that throws (a bug), in a background subagent | `turn.started` with no `turn.completed`; the main agent got "(error after 0 steps): " with no reason | Any exception below the loop ends the turn as `error` with its class and message; the delivery adds `[error: …]` |

Also found and fixed on the way: `session.state_failed` was logged but never shown; the stdio MCP client's check for a closed server raced with the reader's end (a call could wait its whole timeout).

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `ChaosServer` and `LogCheck` are in `jharness-events`' test jar, with every fault in the design table. |
| AC-02 | Model faults: each row of the table holds at provider level, in a session through the egress proxy and on the TUI screen; bugs 1–4 have their failing tests first and are fixed. |
| AC-03 | Process faults: each row holds with the real OS sandbox on Linux and macOS, but the orphan rows on macOS (out of scope); bug 6 fixed; the macOS run of `ProcessChaosTest` is recorded in the plan. |
| AC-04 | MCP faults: each row holds over stdio and HTTP; bugs 7–9 fixed. |
| AC-05 | Proxy faults: each row holds; bugs 4 and 5 fixed. |
| AC-06 | File faults: each row holds; bug 10 fixed with the `session.log_notice` event registered, logged and shown; `session.state_failed` shown. |
| AC-07 | Subagent faults: the main agent's turns go on while one subagent crashed and one hangs, the session closes within bounds, and bug 11 is fixed. |
| AC-08 | `scripts/chaos-check.py` runs in the `native jharness` job on every target and passes; it fails on a binary without these fixes. |
| AC-09 | The user guide, `CONTRIBUTING.md`, D-199, Q210 and the roadmap say what changed. |

## Out of scope

- A real full disk (an unprivileged tmpfs isn't possible on CI runners or macOS): an injected failing stream instead.
- Writing a file in place versus a temporary file and a rename: a write that fails midway can still leave a cut file; its checkpoint restores it (`/undo`). Left as a candidate change (see plan).
- macOS orphans: sandbox-exec has no PID namespace, so a grandchild a tool leaves in the background (`cmd &`, then exit) outlives its run there. `ProcessChaosTest` checks it on Linux only. Fixing it needs a process group or a supervisor around sandbox-exec: a candidate change.
- An idle limit on the proxy's tunnels and relays: a silent upstream holds its connection until it closes. Left as a candidate change.
- Network faults between JHarness and git, Maven or npm: those run as children through the proxy; the proxy rows cover them.

## Dependencies and assumptions

- No new dependency. The fakes are test code; the fixes use the JDK only, so Native Image (Article IX) is unchanged, and the native pass checks it.
