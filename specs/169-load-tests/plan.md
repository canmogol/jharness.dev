# Plan 169 — Load tests

Spec: `spec.md` · Status: Draft · Created: 2026-12-14

## Approach

- One TUI session, as the soak test (spec 159) runs it: the pseudo-terminal driving, the process sampling and the leftover checks are `scripts/soak.py`'s, imported. The load is what changes: many things at once instead of many turns.
- A local OpenAI-compatible model server instead of `--replay`. A recording is one queue shared by every agent, so background subagents running at once would take each other's replies (159 left them out for that reason). The server picks each recorded reply by a `[[load:ID]]` marker in the request's last prompt and the steps since, so every agent's replies are fixed whatever order the calls come in. It keeps each step's result (the next request's last message) for the checks.
- Responsiveness is measured where the user feels it: letters typed at the main prompt while 16 subagents run, timed until they show on the screen.
- Viewers are sockets on 127.0.0.1 with the watch token the session prints after `/view`: seven read and count, one never reads (a stuck tab), a ninth must be refused.
- Bounds are set from Linux runs with margin and checked on macOS arm64 (spec, Findings); `docs/load-test.md` says what size of regression each catches.
- A bug the load finds gets its JVM test first, then the fix; the load test then checks it in the native binary too.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | A test script; the fixes stay in the modules they were in | Yes |
| II Host owns side effects | No host change; every step goes through the `api` facade and its permissions (`--mode auto`) | Yes |
| III Untrusted | No sandbox, limit, engine or context change; `agent.subagentsRunning` is set to its documented maximum, never past it; `writeFile`'s 10 MB limit is checked to hold | Yes |
| IV No shell | The product starts processes only through `ProcessRunner` (git, `rg`, the MCP servers from the user's config); the script's own `git` calls are test harness, with argv lists | Yes |
| V Proxy | `api.http` reaches the local server only through the egress proxy and a `network.rules` line; the model server is a model profile's `baseUrl`, as the chaos pass (spec 163) uses one; clients are still built only by `HttpClients`, now also shut down after use | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No approval, trust or secret change; the viewer's token is read from the session the script started and used only on 127.0.0.1; a stuck viewer now frees its slot, so it can't keep the eight from others | Yes |
| VIII Events | No new action; `file.changed` diffs are cut per line, as they already were per line count | Yes |
| IX Native first | No dependency; the load test runs the native binary on Linux and macOS | Yes |
| X Tested | Each fix has its regression test; the analysis has its own tests in the `lint` job | Yes |
| XI Spec first | This spec; every task names its AC | Yes |

## Design

| Piece | Where |
| --- | --- |
| Driver, model server, viewers, verdict | `scripts/load.py` |
| Analysis and routing tests | `scripts/load-test.py`, run by `ci.yml`'s `lint` job |
| MCP server with many tools | `jharness-agent/src/test/resources/fake_mcp_server.py --tools N` |
| Diffs | `Diffs.unified` in `jharness-sandbox`: one hunk past `MAX_EXACT_LINES` changed lines, lines cut at `MAX_LINE_CHARS`; `DiffsTest` |
| Viewer stream | `SessionViewer.events` (queue sized for the backlog, the batch loop, a stuck viewer cut), `LiveFeed.Follower`, `jharnessFresh` in `app.js`; `SessionViewerTest`, `ViewTest`, `ViewerReconnectTest` |
| HTTP clients | `HttpOperations` shuts each request's client down; `ModelProvider.close`, called by `SubagentRunner` when a subagent with its own provider is closed; `HttpOperationsTest`, `SubagentModelTest` |
| Nightly job | `.github/workflows/nightly.yml` (`load`, input `load-rounds`) |
| Docs | `docs/load-test.md`, `CONTRIBUTING.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `python3 -I scripts/load-test.py`, `ruff check scripts/*.py`, `actionlint`, `python3 -I scripts/action-pins.py .`
- [x] `mvn -B -ntp -pl jharness-cli -am test`
- [x] A nightly-length run and a longer run on Linux: both pass (spec, Findings)
- [ ] A run on macOS arm64
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A slow runner makes the time bounds flaky | Bounds are several times the measured values; the ratio with and without viewers compares the runner with itself |
| Echo detection misses letters the TUI echoes between redraws | The letters come from a small set; the screen's other characters and escape codes are dropped before looking for them |
| 16 subagents need more memory than a runner has | Measured on Linux (22 GB); a 16 GB macOS arm64 machine is the smallest target; `--running` lowers it for a small machine |
