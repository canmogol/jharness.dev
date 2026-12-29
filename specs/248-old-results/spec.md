# Spec 248 — Letting go of old results

Status: Done; accepted by the user, 2026-12-28 (Q-1 to Q-4), and kept as built, 2026-12-29 · Phase: Bun · Created: 2026-12-28

## Summary

Every request sends the whole conversation again, and most of it is what the agent's code printed: file texts, build output, search results. In the live eval of 2026-12-28 these results were 68 % of all characters in 48 conversations. Most are used once, in the next step, and are then carried along until the conversation is compacted.

This spec replaces old, large results by a short note that says how to read them again. It does so rarely and many at once, since each time the prompt cache is lost from the first replaced result on.

## When it pays

A token read from the cache costs a twenty-fifth of one written (Opus 5.6: $0.20 and $5 per million). So letting go is worth it only when much goes and little follows it, or when the cache is gone anyway:

| Moment | What it costs | What it saves |
| --- | --- | --- |
| **After a pause longer than the cache lasts** (5 minutes, or an hour with `"promptCacheTtl": "1h"`) | Nothing: the next request writes everything again in any case | Everything let go isn't written again, and isn't read in later requests |
| **In the middle of work, once about 40,000 tokens of old results have piled up** | What follows the first replaced result is written once more | The old results in every later request, and a compaction later or not at all |
| In the middle of work, for less | The same | Less than it costs |

A simulation with JHarness's own loop and requests against a cache that follows Anthropic's documented rules, at Opus 5.6's prices: turns of 1 to 8 steps, 24 random sessions a row, and a fifth of what was let go is read again. **These are estimates, not measurements:**

| Session | Context window | Without letting go | With it |
| --- | --- | --- | --- |
| 25 turns, results of about 5,000 characters, a pause before every third turn | 1,000,000 | $6.71 | $4.21 |
| The same | 200,000 | $6.64, 0.6 compactions | $4.21, none |
| 40 turns without pauses, the same results | 1,000,000 | $7.74 | $6.05 |
| The same | 200,000 | $5.77, 1.0 compactions | $6.05, none |
| 40 turns, results of about 15,000 characters, pauses | 1,000,000 | $38.84 | $13.36 |
| The same | 200,000 | $14.23, 4.2 compactions | $13.36, none |
| The same without pauses | 1,000,000 | $18.38 | $10.26 |
| The same | 200,000 | $8.92, 4.2 compactions | $10.28, none |

- In a window of 1,000,000 tokens letting go saves 22 % to 66 %. In one of 200,000 it saves up to about a third when there are pauses. Short sessions stay as they are.
- In a window of 200,000 tokens and without pauses it costs roughly 5 % to 20 % **more** than compacting. If nothing is read again it costs the same or a little less ($5.26 against $5.83, and $8.87 against $9.02). What it buys there is that the conversation isn't replaced by a summary. What the agent has to find out again after a summary isn't in these figures: when it reads the same fifth again there too, the two cost about the same. A second simulation, written by the reviewer, agrees in size with all rows, but gives 3 % more in place of 6 % less in the sixth.
- Limits of 20,000, 60,000 and 80,000 tokens cost within 15 % of 40,000 in every row.

## What the model sees

Before:

```
Result of your code:
<24,237 characters of a file>
```

After:

```
Result of your code:
<the first 300 characters>
[23,637 characters let go to save room. api.oldResult(12) gives the whole result as it was; files may have changed since.]
<the last 300 characters>
```

## Rules

| Rule | Choice | Why |
| --- | --- | --- |
| What may go | Only what the agent's code printed or returned, from 2,000 characters on | Shorter ones save less than the note costs |
| What stays | The user's messages with their attached files, the agent's replies and code, instruction files of folders, results of checks, hook notes, user notes | They are requests and rules, or short |
| How old | Never one of the agent's last 5 results | Those are what it is working with |
| How much at once | At least 5,000 tokens (or `letGoAt`, when it is set lower), or nothing happens | Rarely, and in large steps |
| After a pause | When this agent's last reply ended longer ago than its cache lasts, before the next request goes out. After `--resume`, the time the session was saved counts | See above |
| By size | When the results that may go reach `agent.letGoAt` tokens (40,000), but at most a quarter of the context window | A local model with 32,000 tokens gets the benefit too |
| Cache off | With `"promptCache": false` the 5,000 are enough | Every request pays for everything |
| A server that caches by itself (`openai-compatible`) | By size only | JHarness doesn't know how long its cache lasts |
| Subagents | The same rules, each with its own conversation | An idle one that is asked again after a pause gains most. Their copies live as long as they do |
| Compaction | It comes later. The summary is written from the results as they were, from their copies, as these go with the messages | A fact in the middle of a result would be lost for good |
| The prompt cache (`anthropic`) | The last message with a note has a cache mark, and until the next answer the one that was the last before it too. The system prompt has the marks that are left: first the project's block, then JHarness's, then the tools' | Anthropic makes entries only at marks and looks back 20 blocks from each. Without these, everything after the system prompt would be written again each time results go |
| Undo and rewind | Unchanged: no message is added or removed | |

**The copies.** JHarness keeps each result it let go, for this agent only, up to 8 MB in all; beyond that the oldest is dropped, and `api.oldResult` then says to run the code again. The main agent's copies are saved with the session (the same private file that holds the conversation today), so they are there after `--resume` and in a `--fork`. `/clear`, a compaction, `/undo` and `/rewind` drop those whose messages they remove. Numbers are never used twice in a session.

**What the user sees.** A dim line, `▸ let go of 14 old results: about 82,000 → 31,000 tokens`, a row in `/context`, and the event `context.let_go` with the count, the tokens before and after, and the reason (`pause` or `size`).

## Roadmap items

- Letting go of old results

## User stories

| ID | Story | From |
| --- | --- | --- |
| US-2.8 | As a developer, I want long sessions to keep working when context fills up, so big tasks can finish. | `user-stories.md` |
| — | A long session doesn't pay again and again for output that nobody needs any more | The user, 2026-12-27 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | After a pause longer than the cache lasts, the next request has the results of the rules above replaced; one second before that, it is byte for byte what it is today. The clock is the test's. |
| AC-02 | Without a pause nothing is replaced until the results that may go reach `letGoAt` or a quarter of the window; then all that may go are replaced at once. |
| AC-03 | Fewer than 5,000 tokens (or a lower `letGoAt`) are never let go, nor any of the last 5 results, nor one under 2,000 characters. |
| AC-04 | In a replaced message only the printed part changes. Instruction files, checks, hook notes and user notes in the same message stay, byte for byte. |
| AC-05 | `api.oldResult(n)` gives the result exactly as the model first got it, to the agent that made it and to no other. For a number never let go, or dropped, it says what to do instead. |
| AC-06 | After `--resume` and in a `--fork` the notes and copies are there. A session saved by 0.0.7 opens, and its results stay as they are; 0.0.7 opens one saved by this version, without the copies. |
| AC-07 | `/undo`, `/rewind`, `/clear` and compaction do what they do today, also right after results were let go. A summary is written from the results as they were. |
| AC-08 | A copy goes nowhere else: not into the session log, events, or another agent's answers. The canary leak test covers `api.oldResult`. |
| AC-09 | `"letGoAt": 0` turns all of it off, and the messages of each request are then byte for byte today's. (The system prompt has one more line for everybody, the description of `api.oldResult`.) |
| AC-10 | The line, the row in `/context` and the event have the same numbers. |
| AC-11 | In a live eval with `letGoAt` set low, Opus 5.6 and Sonnet 5.6 solve a new, longer task, which needs an early result again at its end, as often as without letting go. The other 24 tasks are too short for it: in the 48 conversations of the last full eval nothing would have gone at any setting, so they stay as they are. Three runs for each model and setting can show only a gross difference. |
| AC-12 | A request has at most 4 cache marks. After results went a second time, all that was sent up to the last note before is read from a cache with Anthropic's documented rules. With no note in the conversation the marks are today's. |

## Out of scope

- **Letting go of the agent's own replies and code.** They say what was done; compaction handles them.
- **Asking a model what is still needed.** It costs a request each time.
- **Anthropic's own way of clearing tool results.** It works on tool calls, which JHarness doesn't use.
- **Warming the cache during a pause** with empty requests.
- **Letting go when the user switches models.** Another model has no cache of this conversation, so that would cost nothing either; to be looked at when it turns out to matter.
- **Message threads:** the next item. A thread ends whenever earlier messages change, which fits, as that happens rarely.

## Dependencies and assumptions

- D-007, D-077, D-078, D-081, D-233, D-234, D-312. Built after spec 245 is merged.
- The prices are those of Anthropic's list for Opus 5.6. With a model whose cache reads cost a tenth of the input price, letting go pays sooner.

## Questions

The user accepted all four recommendations on 2026-12-28 (Q287 to Q290, D-314).

| # | Question | Answer |
| --- | --- | --- |
| Q-1 | On by default, with a setting to turn it off? | Yes. The agent can read each result again, and only long sessions change |
| Q-2 | Keep the copies, with the new call `api.oldResult(n)`? The other way is a note that says "run the code above again", with nothing stored | Yes. A build or a commit must not run twice just to read its output, and a file may have changed since |
| Q-3 | Are 40,000 tokens and the last 5 results right as defaults? | Yes. In the simulation 20,000 to 80,000 differ little |
| Q-4 | A live eval with both models before the merge, with your key, capped at $6 (the last full one cost $2.17)? | Yes: only a real model shows whether it works as well with notes as with full results |
