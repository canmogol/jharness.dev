# Tasks 168 — Contract tests

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-14

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Checker
- [x] T001 `JsonSchema` and `Contracts` in `jharness-events`' test jar, with a self-test of every keyword and the SSE parser (AC-01, AC-03, AC-04)

## Group 2 — Model providers
- [x] T002 [P] `contracts/models/anthropic-messages/` from the Messages and streaming docs: request, headers, events, five streams, three error bodies (AC-01)
- [x] T003 [P] `contracts/models/openai-chat/` from the OpenAPI description: request, headers, chunk, two streams, an error body (AC-01)
- [x] T004 `ModelContractTest`: requests and headers, the fixtures read as expected; the web-search stream fails first on `AnthropicProvider`, then the fix (AC-01, AC-07)
- [x] T005 The fakes: `Streams`, the Python model servers, `chaos-check.py`, chunks in test sources, each checked; a fake outside the contract fails (AC-02)

## Group 3 — GitHub
- [x] T006 `contracts/forges/github/` from the REST description; `ForgeContractTest` with `RUNNERS` and the folder check; `GitHubPullsTest`'s fake checks its answers (AC-06)

## Group 4 — Events
- [x] T007 `contracts/events/events.schema.json` from `EventTypes` and a harvest of the suite's events; `EventContractTest`; `LogCheck` checks each line (AC-04)
- [x] T008 `EventStreamContractTest`: every `publish` call's type and fields, the schema's types published, the viewer's reads, a session's log (AC-04, AC-05)

## Group 5 — MCP
- [x] T009 `contracts/mcp/` with the trimmed 2025-06-18 schema and the spec's examples; `McpContract` (AC-03)
- [x] T010 `McpContractTest`: client messages, the examples read, the Python server; the MCP fakes check their answers (AC-03)
- [x] T011 `httpRequestsCarryTheNegotiatedVersion` fails first, then `McpClient` sends the negotiated version (AC-07)

## Group 6 — Document
- [x] T012 `docs/contract-tests.md`, `CONTRIBUTING.md`; D-204, Q215, roadmap (AC-08)
- [x] T013 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003, T004 |
| AC-02 | T005 |
| AC-03 | T001, T009, T010 |
| AC-04 | T001, T007, T008 |
| AC-05 | T008 |
| AC-06 | T006 |
| AC-07 | T004, T011 |
| AC-08 | T012, T013 |
