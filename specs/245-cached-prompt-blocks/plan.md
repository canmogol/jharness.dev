# Plan 245 — The system prompt in cached blocks

Spec: `spec.md` · Status: Draft · Created: 2026-12-27

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, II, III, IV, V, VI | Unchanged: the host builds the prompt and sends it, as now | Yes |
| VII | No limit goes. The instruction files keep their order among themselves, so the user's `JHARNESS.md` still comes after the project's files | Yes |
| VIII | No new action. `model.completed` already has the cache's counts, by which the saving is measured | Yes |
| IX | No package | Yes |
| X | Tests first; what the prompt says of safety is unchanged, and a test compares the sections with today's | Yes |
| XI | This spec | Yes |

## Design

| Part | Change |
| --- | --- |
| `assets/system-prompt.md` | The Workspace section leaves the template, whose text is then block 1 |
| `src/agent/systemprompt.ts` | `build` returns the blocks. One type, `readonly string[]`; empty blocks are left out. The workspace section and the subagent's note are built here |
| `src/agent/session.ts` | `prompt` and `systemPrompt` give blocks; tools go into block 2, functions and skills into block 4 |
| `src/agent/subagentrunner.ts` | The note goes into block 4 |
| `src/agent/extensionreload.ts` | "Rebuilt" compares the joined texts |
| `src/agent/agentloop.ts` | Holds the blocks; its estimates use the joined text, kept beside them |
| `src/llm/modelprovider.ts` | `ChatRequest.system` is a list of blocks, a plain string for one-off requests, or null |
| `src/llm/anthropicprovider.ts` | With the cache on, one text block for each, the first three marked; without it one text |
| `src/llm/openaicompatibleprovider.ts` | One `system` message with the blocks joined |

- **Which blocks are marked** is the provider's rule: the first three. The fourth needs no mark, since the last message's covers it.
- **No shared block is the last.** Anthropic's cache doesn't find a system prompt's last block again when another follows it (measured, spec, "Why four blocks"). The functions section is in every prompt, so block 4 is never empty.
- **Joining.** Each section keeps the line break before its heading, so the joined blocks are one well-formed Markdown text, and the providers send the same characters.
- **Sessions.** The prompt isn't stored with a session, so old sessions open as before. A resumed session's first request misses the cache, as it does today.

## What can go wrong

| Risk | Answer |
| --- | --- |
| The model behaves differently with the tools before the instruction files and the workspace | The live eval of AC-09 before the merge |
| Something that changes slips into block 1 later, and the saving is gone without a failure | The test of AC-02 builds the prompt for two unlike projects and compares |
| A fifth mark makes Anthropic refuse the request | A test counts the marks with every option on |
| A subagent starts before Anthropic has written the main agent's entry | It can't: the entry is there once the reply that starts it has begun |

## Cost

One live eval with both models: about $4 at the 0.0.7 release's price, less if the saving is as expected. It counts toward the $50 a month and runs once, before the merge. It came to $2.17, and the small second run for the four blocks to $0.31.
