# Plan 168 — Contract tests

Spec: `spec.md` · Status: Done · Created: 2026-12-14

## Approach

- Take each contract from the provider's public docs and API description, not from JHarness's code or fakes: the docs' example streams and bodies become fixtures unchanged.
- Write the contracts as data (JSON Schema draft-07 plus a few rules a schema can't say, such as "the event name equals `data.type`"), one folder per protocol under `contracts/`, so a new provider, method or forge is a new file, not new test code.
- Check them with a small in-house checker (`JsonSchema`), so no dependency is added (spec 157 removed one over its build output); unknown keywords throw.
- Run each contract both ways: JHarness's requests and its reading of the fixtures, and every fake's answers. Where a fake is a Python script, run it.
- For the event stream, generate the first schema from `EventTypes` and a harvest of every event the test suite emitted (a temporary `EventBus` patch in a throwaway worktree, never committed), then add what only the code shows; keep one line per type so a diff shows one type.
- Each mismatch with a real protocol gets its failing test first, then the fix.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Data and test code; no dependency | Yes |
| II Host owns side effects | No new side effect | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | Tests run `python3 -I` through `ProcessBuilder` as other tests do; no product process change | Yes |
| V Proxy | No network in tests; the MCP fix changes a header the client already sends | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No limit changed | Yes |
| VIII Events | No new action; every event type and field now has a schema entry | Yes |
| IX Native first | No dependency; plain Java fixes | Yes |
| X Tested | Failing tests first for both mismatches; fakes are checked on every answer | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Checker and loaders | `jharness-events/src/test/java/dev/jharness/testing/`: `JsonSchema`, `Contracts` (paths, JSON, SSE parsing), `EventContract`, `McpContract`; `LogCheck` checks each line with `EventContract` |
| Model contracts | `contracts/models/anthropic-messages/`, `contracts/models/openai-chat/`; `ModelContractTest` and `Shapes` in `jharness-testkit` tests |
| MCP contract | `contracts/mcp/schema-2025-06-18.json` (trimmed, with its `$comment`), `contracts/mcp/contract.json`; `McpContractTest` in `jharness-mcp` (test dependency on `jharness-events`' test jar) |
| Event contract | `contracts/events/events.schema.json`; `EventContractTest` (`jharness-events`), `EventStreamContractTest` (`jharness-testkit`); `EventTypes.hostTypes()` (package-private) |
| Forge contract | `contracts/forges/github/`; `ForgeContractTest` in `jharness-net` |
| Fixes | `AnthropicProvider` (cumulative `message_delta` usage); `McpClient.Http` (negotiated `MCP-Protocol-Version`, on the DELETE too) |
| Fakes | `Streams` (`chunk`, `openAiReply`, whole messages), `slow_model_server.py`, `failing_model_server.py`, `scripts/chaos-check.py`, chunks in `SessionChaosTest`, `InterruptTest`, `ModelChaosTest`, `ProxyWiringTest`, `Smoke`, `TuiChaosTest`, `TuiModelErrorsTest`; `McpClientTest`, `McpChaosTest`; `GitHubPullsTest` |
| Docs | `docs/contract-tests.md`, `CONTRIBUTING.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] The web-search fixture fails on `AnthropicProvider` before the fix (2,679 input tokens, not 10,682), passes after
- [x] `httpRequestsCarryTheNegotiatedVersion` fails before the fix (`2025-06-18` sent after the server answered `2025-03-26`), passes after
- [x] The viewer check fails when `app.js` reads `ev.waitSeconds` for `model.retry`
- [x] `mvn test` on `jharness-events`, `jharness-llm`, `jharness-net`, `jharness-mcp`, `jharness-testkit`, `jharness-cli`, `jharness-web`
- [x] `ruff check scripts/chaos-check.py` and the Python test servers
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| The docs change and the fixtures age | Each contract says the day it was checked; refreshing is described in `docs/contract-tests.md`; answers are checked open, so added fields don't fail |
| A fixture from the docs isn't what the server really sends | The docs are the published promise; a real answer that breaks it is a provider bug or a docs change to record in the contract |
| The viewer scan misreads `app.js` | It reads only `switch (ev.type)` blocks and `ev.X`; its own test covers shared cases, braces and `default:`; a read through another variable isn't seen (none today) |
| The event schema gets stale when an event is added | `EventContractTest` fails until the entry is added, naming it |

## Open

| Item | Why not here |
| --- | --- |
| Restart an MCP HTTP session on 404 | Behaviour change: the transport says the client starts a new session; needs a retry rule for the call in flight |
| Disconnect from an MCP server that answers a version JHarness doesn't support | The spec says SHOULD; today the client goes on and sends that version; refusing could break servers that work |
| `anthropic-version` 2026-10-21 | The docs' current version; 2023-06-01 still works; moving needs its own check of what changed |
| A contract per OpenAI-compatible server (vLLM, Ollama, LM Studio) | They follow the OpenAI shape for what JHarness reads; their extras (`reasoning_content`, `reasoning`) are in the chunk definition |
