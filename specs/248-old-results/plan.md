# Plan 248 — Letting go of old results

Spec: `spec.md` · Status: Accepted · Created: 2026-12-28

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, III, IV, V | Unchanged | Yes |
| II | One more method in the `api` facade, `api.oldResult(n)`. It asks no question, as `api.help` doesn't: an agent gets only what it was already told | Yes |
| VI | A number goes in, a text comes out | Yes |
| VII | It changes nothing, so there is nothing to approve. No limit goes. The copies have one of their own, 8 MB for each agent; the setting `agent.letGoAt` has a range | Yes |
| VIII | The new event `context.let_go`. The call `api.oldResult` has the events that every call has, with the number and the size, never the text | Yes |
| IX | No package | Yes |
| X | Tests first; the leak suite covers the new method | Yes |
| XI | This spec | Yes |

## Design

| Part | Change |
| --- | --- |
| `src/agent/oldresults.ts` (new) | Everything about it: which messages are results and how long their printed part is, what may go, when, the note, the copies and their limit, `get(n)`. No clock and no provider inside: it is told the time, the limit and the reason, so it can be tested alone |
| `src/agent/agentloop.ts` | `#step` registers each result with the length of its printed part. Before `#compactIfFull`, each round asks `oldresults` whether something goes. Clear, rewind, compaction, snapshot and restore tell it what stayed |
| `src/llm/` | `ChatRequest.marks` names messages; the Anthropic provider marks them besides the last one, and gives the system prompt what is left of the 4. An error says whether an answer had begun |
| `src/agent/sessionstate.ts` | One more field beside the conversation, `oldResults`: the results' positions, numbers and lengths, and the copies. `version` stays 1, as older versions skip fields they don't know |
| `src/agent/sessionopen.ts`, `subagentrunner.ts` | Set `letGoAt` on each loop and give each agent's services its own copies; a resumed session also gives the time it was saved |
| `src/host/api/`, `hostapi.ts`, `apiservices.ts`, `assets/api.d.ts` | `api.oldResult(n)`; plugins and hooks don't have it |
| `src/config/agentsettings.ts` | `letGoAt`: 0, or 1,000 to 1,000,000; 40,000 when it isn't set |
| `src/events/`, `src/cli/`, `assets/web/app.js` | The event, its line in the terminal, in `-p` and in the browser, the row in `/context` |

- **The printed part.** A result's message is `Result of your code:`, the printed part, and what the host adds after it. The length is noted when the message is made. It is never looked for in the text, which the agent's code could imitate.
- **A replaced message** is a new object in the same place, so undo's positions hold. The two kept ends never cut a character in half.
- **What counts as tokens.** The estimate that `/context` uses, of what would really be saved: the printed part less what stays of it. The same numbers go into the decision, the event and the line. The model's own count of the last request is lowered in proportion, until the next reply brings a new one.
- **The pause** is measured with the wall clock of `HostClock`, which goes on while a laptop sleeps. It starts at the end of the last reply, so it is never too short. A clock that was set back means no pause.
- **Providers.** `cacheTtl` says how long the cache lasts. Without one, Anthropic with the cache off uses the smallest amount, any other server goes by size.
- **Order.** Letting go comes before compaction, and compaction then sees the smaller size. A one-off request, such as a compaction's, doesn't count as this conversation's last.
- **Results read again** are results like any other, and may go again.

- **The prompt cache.** The loop knows the last message with a note, and between a letting go and the next answer the one before; undo, rewind, compaction, resume and another model leave them right or none. `test/support/promptcache.ts` has the documented rules and counts what each request reads.

## What can go wrong

| Risk | Answer |
| --- | --- |
| The model works worse without the full texts | The live eval (AC-11), with a limit low enough that it happens; a task that needs an early result again |
| It reads the same thing again and again | The last 5 results stay; the eval counts the calls of `api.oldResult` |
| The cache is lost more often than thought | The eval compares tokens written and read with the simulation |
| A secret in a copy gets somewhere new | The copies are what the model already got, after the masking; they are kept only in memory and in the private session file. AC-08 |
| The session file grows | By 8 MB at most; reading and writing it go in slices as today |

## Cost

One live eval with both models, capped at $6, with the user's key, once, before the merge. It counts toward the $50 a month, of which about $42.7 is used in December. Before it, the rules are run over the sessions saved from spec 245's eval, which costs nothing and shows how often something would go.

It ran on 28 December 2026 and came to $2.81: the new task, with `letGoAt` 3,000 and with 0, three times each.

| Model | With letting go | Without | A run, with and without |
| --- | --- | --- | --- |
| Opus 5.6 | 3 of 3 | 3 of 3 | $0.41, $0.25 |
| Sonnet 5.6 | 2 of 3 | 3 of 3 | $0.21 (the two that passed), $0.13 |

- **The run that failed** ended before anything had gone: the model's first reply made up all results of the task by itself, and the real one then surprised it. The other five let 8 results go in three steps and read 8 or 9 back.
- **The cache does what the design expects.** The requests after a second and third letting go read 13,900 to 15,200 tokens from it, within 1.5 % of what the marks should give. With the marks of D-312 alone it would have been 12,800.
- With so low a limit letting go costs more, as expected. The run shows whether the models work with notes, not what a long session costs.
