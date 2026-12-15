# Spec 168 — Contract tests

Status: Done · Phase: After v0.1 · Created: 2026-12-14

## Summary

JHarness's tests run against fakes: stub model servers, fake MCP servers, a fake GitHub API, and the browser viewer reads events it never sees from a real session in its tests. A fake that drifts from the real protocol lets a test pass against a shape no real server sends. This spec writes each protocol down once as data under `contracts/`, from the provider's public docs (with the URL and the date checked), and runs it against both JHarness's code and every fake: the model providers (Anthropic Messages, OpenAI-compatible chat completions), MCP 2025-06-18 (a vendored subset of the published schema), the JHarness event stream (a checked-in schema of the envelope and each type's body) and the GitHub pulls API. A fake that answers outside its contract fails. The contracts found two real mismatches in JHarness, both fixed with a failing test first, and drift in most fakes, all fixed.

## Roadmap items

- Contract tests: model providers, MCP, the event stream and GitHub pinned to the published protocols as data, checked against the code and every fake, with the mismatches found fixed (D-204, spec 168)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When the tests pass, JHarness works against the real Anthropic, OpenAI-compatible, MCP and GitHub servers, not only against fakes that agree with it | User, 2026-12-14 |
| — | A new event field the viewer reads can't ship unless the event stream defines it | User, 2026-12-14 |

## Design

| Part | Choice |
| --- | --- |
| Data | `contracts/` at the repository root: `models/anthropic-messages/`, `models/openai-chat/`, `mcp/`, `events/`, `forges/github/`. Each `contract.json` names its sources, the API version and `checked` (the day) |
| Fixtures | The docs' own examples, unchanged (`.sse` streams, JSON bodies); one built from the schema says so |
| Checker | `JsonSchema` in `jharness-events`' test jar: the draft-07 keywords the contracts use; any other keyword throws, so no check silently doesn't run. No new dependency |
| Requests | What JHarness sends is checked closed (`additionalProperties: false`): a field the reference doesn't name fails |
| Answers | Checked open: required fields and types; unknown fields and unknown event types are allowed, as the APIs add them |
| Fakes | Each fake checks its own answers (`McpContract.requireFromServer`, `ForgeContractTest.fakeAnswer`); `ModelContractTest` checks the `Streams` constants, the Python model servers, `chaos-check.py`'s replies and every chunk written in a test source |
| Events | `contracts/events/events.schema.json`: the envelope, one entry per host type (required fields and the type of each field), guest type patterns, and the headless `result` record. `LogCheck.valid` checks every line against it |
| Viewer | `EventStreamContractTest` reads `app.js`: each `ev.X` under a `case "t":` of a `switch (ev.type)` must be an envelope field or a field of `t`; one outside a case, a field of some type |
| Forges | `contracts/forges/<forge>/contract.json` with `operations` (method, path, headers, request and response schemas, fixtures); `ForgeContractTest.RUNNERS` maps `<forge>/<operation>` to code that calls the adapter. GitLab and Gitea (spec 172) add a folder and runners; a folder without a runner fails |
| CI | Ordinary JVM tests in each module, so in every target's JVM test job; no network |

### Contracts

| Contract | Source | Version | Checked against |
| --- | --- | --- | --- |
| Anthropic Messages | platform.claude.com Messages API and streaming docs | `anthropic-version: 2023-06-01` | the request and headers `AnthropicProvider` sends; five example streams (text, tool use, thinking, web search, an error) and three error bodies read as expected; an unknown event is skipped |
| OpenAI chat completions | the openai-openapi spec (2.3.0), the API reference; vLLM and Ollama docs for the compatible servers | `/v1/chat/completions` | the request and headers `OpenAiCompatibleProvider` sends, with and without a key; two streams and an error body |
| MCP | modelcontextprotocol `schema/2025-06-18/schema.json` (36 of 91 definitions: what JHarness uses and what they refer to, verbatim), the specification pages' examples | 2025-06-18 | every message `McpClient` sends over stdio (initialize, `notifications/initialized`, `tools/list`, `tools/call`, its ping answer and its refusal of a request it doesn't serve); 14 spec examples, the answers read as expected; HTTP headers; `fake_mcp_server.py` |
| Events | `EventTypes` and the events every module's tests emitted (a harvest of 21,628 events over 126 types) | — | `EventTypes`' types and required fields; every `publish` call's type and fields; a session's log; the viewer |
| GitHub | github/rest-api-description (`api.github.com`), `pulls/create` | `X-GitHub-Api-Version: 2022-11-28` | the request and headers `GitHubPulls` sends; the docs' 201, 422 and 403 answers |

### Mismatches found and fixed

| # | Where | Mismatch | Fix |
| --- | --- | --- | --- |
| 1 | `AnthropicProvider` | `message_delta`'s usage is cumulative and carries the input and cache counts when server tools ran the model more than once (the docs' web-search stream: 10,682 input tokens, of which `message_start` says 2,679); JHarness read only `output_tokens`, so input tokens and cost were under-reported | Input and cache counts in `message_delta` replace `message_start`'s |
| 2 | `McpClient` over HTTP | Every request after initialize carried `MCP-Protocol-Version: 2025-06-18`, JHarness's own version, even when the server answered an older one; the transport says it is the negotiated version, and a server may refuse another with 400. The session's closing DELETE carried none | The version the server answered is sent on every later request, the DELETE too |

### Fake drift fixed

| Fake | Was | Now |
| --- | --- | --- |
| OpenAI chunks (`Streams`, the Python servers, `chaos-check.py`, chunks written in tests) | no `id`, `object`, `created`, `model`; usage without `total_tokens`; an error without `param` and `code` | all required fields (`Streams.chunk`, `Streams.openAiReply` build them) |
| Anthropic partial streams (`Streams`) | started without `message_start`, or with a partial message | a whole `message_start` and `content_block_start` before the cut |
| MCP fakes (`McpClientTest`, `McpChaosTest`) | initialize answers without `capabilities` and `serverInfo.version`; tools without `inputSchema`; notifications without their params | as the schema requires, checked on every answer |
| GitHub fake (`GitHubPullsTest`) | a 201 with three fields; errors without `documentation_url` | the whole pull request; errors as documented, checked on every answer |
| Event schema | `command.shadowed` is registered but never published | listed; `EventStreamContractTest` names it as kept on purpose |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `contracts/models/` holds the Anthropic and OpenAI contracts with their sources, dates and the docs' streams and error bodies; `ModelContractTest` checks the requests and headers both providers send and that they read every fixture as expected. |
| AC-02 | Every model fake (the `Streams` constants and helpers, the Python model servers, `chaos-check.py`'s replies, chunks written in test sources) fits its contract, and a fake outside it fails. |
| AC-03 | `contracts/mcp/` holds a trimmed copy of the 2025-06-18 schema with a note of its source, commit and roots, and the examples; `McpContractTest` checks every message `McpClient` sends, that it reads the examples as expected, the HTTP headers, and `fake_mcp_server.py`; the MCP fakes check their answers. |
| AC-04 | `contracts/events/events.schema.json` lists the envelope and every host type with its fields; its types and required fields equal `EventTypes`'; every `publish` call's type and fields are in it; `LogCheck.valid` checks each line against it; a session's log fits it. |
| AC-05 | The viewer check fails on a field `app.js` reads for a type that doesn't define it, and passes on today's `app.js`. |
| AC-06 | `contracts/forges/github/` holds the `pulls.create` contract; `ForgeContractTest` checks the request and reads the docs' answers; `GitHubPullsTest`'s fake checks its answers; a forge folder without a runner fails. |
| AC-07 | Mismatches 1 and 2 each have a failing test first and are fixed. |
| AC-08 | `docs/contract-tests.md` and `CONTRIBUTING.md` say what is checked, how to run it and how to add a contract for a provider, an MCP method or version, an event, a viewer read and a forge; D-204, Q215 and the roadmap say what changed. |

## Out of scope

- Calling the real APIs. Fixtures are checked in; refreshing them is a manual step (`docs/contract-tests.md`).
- GitLab, Gitea and Forgejo contracts: spec 172 landed their adapters (`GitLabForge`, `GiteaForge`) while this spec was open. Each is a follow-up of `contracts/forges/<forge>/contract.json` from its API docs and a runner in `ForgeContractTest.RUNNERS`; no other test code changes. Its `git.pr_created` event is in the event contract.
- MCP over HTTP: restarting a session after a 404 (the transport's "session expired"), and refusing a server whose answered version JHarness doesn't support (the spec says the client SHOULD disconnect). Both are behaviour changes, left as candidates.
- Moving `AnthropicProvider` to `anthropic-version` 2026-10-21, which the docs now show: 2023-06-01 is still accepted.
- OpenAI's `max_completion_tokens`: `max_tokens` is deprecated for OpenAI's reasoning models but is what compatible servers (vLLM, Ollama, LM Studio) read.

## Dependencies and assumptions

- No new dependency: the schema checker is test code on Jackson, already a dependency.
- The public docs as of 2026-12-14 describe the APIs; their examples are taken as real answers.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency; data and test code | Yes |
| II Host owns side effects | No new side effect | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | Tests start `python3 -I` with `ProcessBuilder`, as other tests do; product code unchanged | Yes |
| V Proxy | No network in tests; the MCP fix changes a header only | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No limit changed | Yes |
| VIII Events | No new action; the events are now pinned by a schema | Yes |
| IX Native first | No dependency; the two fixes are plain Java | Yes |
| X Tested | Each mismatch has its failing test first; every fake is checked | Yes |
| XI Spec first | This spec | Yes |
