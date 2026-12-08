# Plan 109 — Anthropic context window from the Models API

Spec: `spec.md` · Status: Draft · Created: 2026-12-08

## Approach

Reuse spec 066's shape. `ContextProbe.anthropic` makes the one request; `ContextProbe.window` holds the window rules both providers now share; `AnthropicProvider` caches answers by base URL and model, emits `model.context_window` and returns the notice `Session` already prints from `discoverContext()`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency | Yes |
| II Host owns side effects | The host asks; nothing reaches the isolate | Yes |
| III Untrusted | No sandbox or isolate change | Yes |
| IV No shell | No process | Yes |
| V Proxy | The request uses the provider's HTTP client, which goes through the egress proxy | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | The profile's cap always wins over a larger reported window; a failure falls back to the old default | Yes |
| VIII Events | `model.context_window`, as spec 066 | Yes |
| IX Native first | JDK HTTP client and Jackson, already in the image | Yes |
| X Tested | `AnthropicContextTest`: request, rules, fallback, range, no key, deadline, event | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Request and rules | `jharness-llm/.../ContextProbe.java` (`anthropic`, `window`) |
| Provider | `jharness-llm/.../AnthropicProvider.java` (`contextWindow`, `discoverContext`) |
| Shared rules | `OpenAiCompatibleProvider.contextWindow` calls `ContextProbe.window` |
| Docs | `docs/user-guide.md` (Context) |

## Checks

- [x] `AnthropicContextTest` (7 tests) and `ContextProbeTest` pass
- [x] config, agent, CLI and testkit tests pass (Anthropic-profile tests still pass with the extra request)
- [ ] A real session on Opus 5.5 shows `Context window: 1,000,000 tokens, as Anthropic reports for claude-opus-5-5.`
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| Costlier sessions by default | The guide says so and shows the cap; the status line shows how full the window is |
| Slower start | One request with a 2-second deadline, once per model per process |
