# Spec 109 — Anthropic context window from the Models API

Status: Draft · Phase: After v0.1 · Created: 2026-12-08

## Summary

Every `anthropic` profile without `contextWindow` gets 200,000 tokens, while Claude Opus 5.5 and Sonnet 5.5 take 1,000,000. JHarness compacts at 80% of the window, so long sessions on these models lose detail sooner than they need to. Setting `contextWindow` already works; the default is what's wrong.

At start, and on `/model`, an `anthropic` profile asks Anthropic's Models API for the model's `max_input_tokens`, the way spec 066 asks local servers. The profile's `contextWindow` caps it; 200,000 stays the fallback.

## Roadmap items

- Anthropic context window from the Models API (D-142, spec 109)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A long session on a 1M-token Claude model keeps its history until it needs to compact, without my setting anything | User, 2026-12-08 ("Do this as a spec" on the 200,000 default) |
| — | I can keep sessions cheaper by capping the window | User, 2026-12-08 (cost of larger windows) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | An `anthropic` profile's provider asks `GET {baseUrl}/v1/models/{model}` with its key and `anthropic-version`, through the same HTTP client as chat (so the egress proxy), with a 2-second deadline. |
| AC-02 | The window is the profile's `contextWindow` when set, capped by what Anthropic reports; else Anthropic's `max_input_tokens`; else 200,000. Numbers outside 2,048 to 10,000,000 are ignored. |
| AC-03 | A line says what was found: the reported window, a profile above it (the smaller is used), or that nothing answered (200,000 assumed, how to set it). A set window with nothing reported says nothing. Without a key nothing is asked or said. |
| AC-04 | Each base URL and model is asked once per process (subagents and `/model` reuse it); a `model.context_window` event says where the window came from. |
| AC-05 | The user guide explains the default, the cost trade-off and the cap. |

## Out of scope

- Using the API's `max_tokens` (output cap) for `maxTokens`.
- A long-context price for models that charge more past a prompt size (`price` has no tiers).

## Dependencies and assumptions

- Anthropic's Models API returns `max_input_tokens` (since March 2026).

## Open questions

None.
