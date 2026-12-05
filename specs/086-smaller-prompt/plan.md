# Plan 086 — A smaller system prompt

Spec: `spec.md`

## Approach

- **Two forms of `api.d.ts` (AC-01).** `ApiDocs` (sandbox) parses `api.d.ts` into its top-level types and interfaces and the methods of `declare const api`, each with its doc comment. `prompt()` removes the units tagged `/** @help` and adds one comment naming them. `SystemPrompt` uses it for `{{API}}`.
- **`api.help` (AC-02).** `ApiDocs.help(name, guide)` starts from the method or type and adds every capitalized word in its declaration or comment that names a type, until no new one appears. `HostApi.help` is a `READ` call; the guide comes from `Planning.guide()`, which `PlanState` answers with `SystemPrompt.guide()`. Shim: `help(name | {name})`. `AgentDefinition` always adds `help` to an agent's tools, as it does `readContext`, and `AgentStore` doesn't count it as wider.
- **Guide (AC-03).** `system-prompt.md` drops `{{GUIDE}}` for one line pointing to `api.help("jharness")`. `guide.md`, the README copy and `GuideTest`'s other checks stay.
- **Docs and contract (AC-04).** `ApiReference` drops the tag; `docs/api.md` regenerated; method counts 37; reachability metadata for `help(String)`.
- **Tagged types.** `ReadBytesOptions`, `ReadBytesRequest`, `BytesJson`, `ToolsJson`, `CustomAgentsJson`, `AgentRequest`, `AgentRef`, `AgentResultJson`, `McpResultJson`, `CommandsJson`, `CommandRef`, `CommandRequest`, `CommandResultJson`, `FunctionsJson`, `FunctionRef`, `FunctionRequest`, `FunctionResultJson`, `AgentEvent`.
- **Measurement (AC-05).** `scripts/eval.py --model claude` with Sonnet 5.5 on master and on this branch; two `-p` probes: hex bytes of a file (needs `ReadBytesOptions`), and "How do I resume a session?" (needs the guide).

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | `api.help` reads shipped text only | Yes |
| III Untrusted | Strings only cross the boundary | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | Takes and returns a string | Yes |
| VII Safe by default | A read; no permission change | Yes |
| VIII Events | `api.call` as every method | Yes |
| IX Native first | No dependency; metadata updated | Yes |
| X Tested | `ApiDocsTest`, `SystemPromptTest`, `GuideTest`, contract tests | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets
