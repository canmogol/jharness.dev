# Contract tests

JHarness's tests talk to fakes: stub model servers, fake MCP servers, a fake GitHub API. Contract tests (spec 168, D-204) pin each fake to the real protocol, so a fake can't drift from what the real service sends and a test can't pass against a shape no real server uses. Each contract is data under `contracts/`, written once from the provider's public docs, and checked against both JHarness's code and the fakes.

## What is checked

| Contract | Files | JHarness side | Fakes |
| --- | --- | --- | --- |
| Anthropic Messages | `contracts/models/anthropic-messages/` | the request the Anthropic provider sends; it reads the docs' example streams and error bodies as `fixtures` says | `Streams.ANTHROPIC_*`, every Anthropic event written in a test source |
| OpenAI Chat Completions (and compatible servers) | `contracts/models/openai-chat/` | the request the OpenAI-compatible provider sends; the docs' example streams and error bodies | `Streams.OPENAI_*` and `Streams.chunk`, the Python model servers in `test/llm/servers/`, every chunk written in a source under `test/` or `scripts/`, `scripts/chaos-check.py` among them |
| MCP 2025-06-18 | `contracts/mcp/` (`schema-2025-06-18.json`, a subset of the published schema) | every message `McpClient` sends over stdio; the specification's example answers; HTTP headers, the negotiated `MCP-Protocol-Version` | the tests in `test/mcp/mcp.test.ts` check each answer they give; `test/mcp/fake_mcp_server.py` is run and checked |
| JHarness events | `contracts/events/events.schema.json` | the schema lists exactly the types and required fields that `src/events/eventtypes.ts` registers; every `publish` call's type and fields are in it; a session's log fits it; `validLog` checks every line | none. That the browser's page reads only fields the schema has isn't checked here: the page is 0.0.6's own, which was |
| GitHub | `contracts/forges/github/` | the request that opens a pull request; it reads the docs' 201 and the error bodies | `GitHubPullsTest` checks each answer it gives |
| Forge reads (spec 200) | `contracts/forges/github/`, `gitlab/`, `gitea/`, `bitbucket/`, `bitbucket-datacenter/` | each read call that `list` and `view` make (path, query, headers, token header, no body); the adapters' reading of each fixture | `PullReadsTest` answers only with contract fixtures, checked by `answer` in `test/net/forgehelp.ts` |

| Test | File |
| --- | --- |
| `ModelContractTest` | `test/llm/contract.test.ts` |
| `McpContractTest` | `test/mcp/mcp.test.ts` |
| `EventContractTest` | `test/events/bus.test.ts` |
| `EventStreamContractTest` | `test/agent/scenarios.test.ts` |
| `ForgeContractTest` | `test/net/forges.test.ts` |

They run with all other tests, on every target. None uses the network; the docs' examples are checked in. The helpers are `test/support/contracts.ts`, `test/support/jsonschema.ts`, `test/support/shapes.ts` and `test/support/streams.ts`.

```sh
bun test ./test -t ContractTest
```

## What fails

| Contract | Tests | Fails when |
| --- | --- | --- |
| Model providers (`contracts/models/`) | `ModelContractTest` | a request field the API doesn't name, a docs example read wrong, a fake reply in `Streams`, a Python server or a test's source that no real server would send |
| MCP (`contracts/mcp/`) | `McpContractTest` | a client message outside the 2025-06-18 schema, a spec example read wrong, a missing or wrong HTTP header, a fake server's answer outside the schema |
| Events (`contracts/events/`) | `EventContractTest`, `EventStreamContractTest`, every `validLog` | a type or field the code publishes that the schema lacks, a schema type that isn't registered or that nothing publishes |
| Git forges (`contracts/forges/`) | `ForgeContractTest` | a request outside the operation's schema, a docs answer read wrong, a fake answer outside it, a forge folder without a runner |

A new provider, MCP method, event type or field, or forge adds its contract entry in the same change ([how](#adding-a-contract)).

## How a contract is written

- Each contract file names its sources (URLs), the API version and the day it was checked (`contract.checked`).
- Fixtures are the docs' own examples, copied unchanged; a fixture built from a schema instead says so in its `source`.
- Requests JHarness sends are checked closed (`additionalProperties: false`): a field the API reference doesn't name fails.
- Answers are checked open: a real API adds fields and event types, so only what the docs promise is required.
- The schemas use the draft-07 keywords that `test/support/jsonschema.ts` knows; another keyword is an error, so no check silently doesn't run.

## Adding a contract

| When | Do |
| --- | --- |
| A model provider | Add `contracts/models/<name>/contract.json` with `definitions.request`, `definitions.event`, `definitions.errorBody`, `headers`, `fixtures` and `errorBodies`, and the docs' streams as `.sse` files; add it to `ModelContractTest` and its stream rules to `test/support/shapes.ts` |
| A fake reply in a test | Build it with `Streams.chunk`, `Streams.openAiReply` or a `Streams` constant; written out, `ModelContractTest` checks it anyway |
| An MCP method or a new protocol version | Add the method's definitions to `contracts/mcp/contract.json`; for a version, vendor its schema next to the old one (the same subset: the definitions JHarness uses and what they refer to) and point `contract.schema` at it |
| An event type or field | Register it in `src/events/eventtypes.ts`, then add it to `contracts/events/events.schema.json` (one line per type); `EventContractTest` and `EventStreamContractTest` say what is missing |
| A viewer change | Read only fields the schema lists for the type in its `case`. Nothing checks that here, so the reviewer does |
| A forge | Add `contracts/forges/<forge>/contract.json` with its `operations` (method, path under the API base, `params` for the path, `query`, headers with the token in `bearer` or `auth`, request (none for a GET) and response schemas, fixtures; spec 200: `more` for a view that makes follow-up calls, `call` for one follow-up call run on its own, `expect` keys as JSON pointers such as `/checks/state`) and a runner in `RUNNERS` in `test/net/forges.test.ts`; the adapter's fake-server tests check their answers with `answer` in `test/net/forgehelp.ts` (as `bitbucket` and `bitbucket-datacenter` do); a folder without a runner fails |

When the docs change, update the fixture and `contract.checked` in the same change, and say what moved in the PR.
