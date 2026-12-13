# Plan 163 — Chaos tests

Spec: `spec.md` · Status: Draft · Created: 2026-12-13

## Approach

- Read what fails today before building fakes: `StubModelServer` (whole HTTP replies only), `ModelRetryTest` (status rules), `InterruptTest` (Esc on a hanging stream), the proxy's test upstream, `McpClientTest`'s pipes, `ProcessRunnerTest`'s fixtures, `BackgroundSubagentTest`'s `testProviders`.
- One raw-socket fake (`ChaosServer`) for everything that speaks HTTP, in `jharness-events`' test jar, so `jharness-testkit` and `jharness-cli` share it without a new module dependency (a test dependency of `jharness-cli` on `jharness-testkit` would build the smoke image in the `-Pnative -pl jharness-cli -am` job too).
- For each area: write the chaos test, run it, keep the passing rows as regression tests, and for each failing row confirm the bug, keep the test and fix the code.
- Faults that need privileges (a full tmpfs) are injected instead: a `FileOutputStream` whose writes fail halfway, a file where a folder must be, a folder where a file must be, `chmod`.
- Bounds: every test that could hang runs its call under a deadline (`CompletableFuture.get`, an elapsed-time assert) so a regression fails instead of hanging CI.
- The native pass reuses the JVM cases that depend on native code (HTTP client, sockets, timers, the proxy) through `jharness -p`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency; the fixes are JDK code | Yes |
| II Host owns side effects | No new side effect; a failed child start and a failed log write are now reported | Yes |
| III Untrusted | Untrusted servers get stricter limits: lines and events capped, MCP answers parsed or refused, stalls bounded | Yes |
| IV No shell | Fixtures are test scripts run through `ProcessRunner` as before; nothing new runs a shell | Yes |
| V Proxy | The proxy's 502 gains a body; no new path around it; the fakes are loopback test servers | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Limits added (4 MiB model lines, 8 MiB MCP lines, an idle limit equal to `responseTimeout`, MCP bodies inside the call's timeout); none removed | Yes |
| VIII Events | New `session.log_notice`; `process.completed` now also ends a failed start, with `error` | Yes |
| IX Native first | JDK only; `scripts/chaos-check.py` runs the faults in the native binary on every target | Yes |
| X Tested | Each fix has its failing test first; the chaos tests run in every PR build | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Fakes | `jharness-events/src/test/java/dev/jharness/testing/ChaosServer.java`, `LogCheck.java` |
| Model | `jharness-llm`: `IdleWatch` (new), `HttpProvider` (idle watch, the CONNECT 502 hint), `Sse` (`Lines`, caps), `AnthropicProvider` and `OpenAiCompatibleProvider` (retryable early end) |
| Proxy | `jharness-net`: `EgressProxy.badGateway`, no 502 after the head or the tunnel's 200 |
| Processes | `jharness-process`: `ProcessRunner.startFailed` |
| MCP | `jharness-mcp`: `Lines` (new), `McpClient` (`BadAnswer`, the HTTP body deadline, the stdio race) |
| Session log | `jharness-events`: `SessionLog` (cut back, notices, torn tail on open and read), `EventTypes` (`session.log_notice`) |
| Loop | `jharness-agent`: `AgentLoop.turn` ends a turn on any exception; `SubagentRunner` keeps a subagent's error for the delivery; `Session` publishes log notices off the bus thread |
| Screen | `jharness-cli`: `EventPrinter` shows `session.log_notice` and `session.state_failed`; `LogFormat` knows the new event |
| Tests | `ModelChaosTest`, `SessionChaosTest`, `McpChaosTest` (testkit); `TuiChaosTest` (cli); `EgressProxyChaosTest` (net); `ProcessChaosTest` (process); `SessionLogChaosTest` (events); `FileChaosTest`, `SubagentChaosTest` (agent); `SseTest` (llm); `LinesTest` (mcp) |
| Native | `scripts/chaos-check.py`; a `Chaos check` step in `build.yml`'s `native jharness` job |
| Docs | `docs/user-guide.md`, `CONTRIBUTING.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -pl jharness-cli,jharness-testkit -am test` with the chaos tests
- [x] `scripts/chaos-check.py` against the binary built before this spec (2026-12-08): `stalled-stream`, `endless-line`, `refused` and `dropped-before-text` fail, the other five pass, so the pass detects the bugs
- [x] `ProcessChaosTest` on macOS (sandbox-exec, no PID namespace): see below
- [ ] `mvn verify` on all modules
- [ ] CI green, with `Chaos check` on linux-amd64, linux-aarch64 and macos-aarch64

macOS run of `ProcessChaosTest` (`mvn -pl jharness-process -am test -Dtest=ProcessChaosTest`, macOS on Apple Silicon, 2026-12-13): the first run failed the two orphan checks (a background grandchild's file appeared after its run ended); they are now Linux-only, and the second run passed 10 of 12 with those 2 skipped. A grandchild that holds the output open holds the run at most the reader's 5 s there too.

## Risks

| Risk | Response |
| --- | --- |
| A slow local model that sends its headers, then nothing while it reads a long prompt, now hits `responseTimeout` | The same setting the user guide already says to raise for a slow local model; the error names it |
| Retrying a stream that ended before any text sends the request twice | Only when nothing reached the user, as for a dropped connection; a server that keeps ending early hits the profile's `retries` |
| Timing in chaos tests makes them flaky | Faults are queued per connection, not timed; waits are deadlines or `Await.until`; real-time sleeps say why (`ArchitectureTest`) |
| Session log failures now pass silently to code that relied on the exception | Nothing caught it: it surfaced as the failure of whatever published; the user now gets a notice instead |
| Ending a turn on any exception hides a bug | The turn's error, the log and the screen carry the exception's class and message |

## Open

| Item | Why not here |
| --- | --- |
| Write files through a temporary file and a rename | Keeps a file whole when a write fails midway; changes the file's inode (hard links, some watchers); the checkpoint already restores it |
| Idle limit on proxy tunnels and relays | A silent upstream holds a virtual thread and two sockets until it closes; HTTP/1.1 tunnels may idle legitimately, so the limit needs a decision |
| A grandchild left in the background on macOS | sandbox-exec has no PID namespace; ending it needs a process group or a supervisor (the binary itself, with `setpgid`) around sandbox-exec |
| Session start when the proxy's Unix socket can't be bound | `Session.open` fails with the bind error and leaves the log and the TCP listener to the process's exit; fine for the CLI, not for an embedder |
