# Plan 264 — A reply ends when a second code block begins

Spec: `spec.md` · Status: Done · Created: 2026-12-31

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, II | One block for each reply, as before; what never ran no longer looks as if it had | Yes |
| III, IV | Nothing runs that didn't run before | Yes |
| V | No new setting | Yes |
| VI, VII | No new event. `model.completed` gets `endedAt`, `usageEstimated`, `inputEstimated`, `thinkingTokens`, and `turn.completed` `contextEstimated`; what was left out isn't logged | Yes |
| VIII, IX | No new host or package. One more field in requests to Anthropic | Yes |
| X | Recorded streams of every shape; a comparison with the code finder on random replies | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Reads a reply as it comes, holds back a line that may end it, says where it ended | New, `src/llm/replyend.ts` |
| Whether a request is one of a conversation | `ChatRequest.oneBlock`, set by the loop's own request alone |
| `stop_sequences`, the met one put back, `thinking_tokens` | `src/llm/anthropicprovider.ts` |
| Closing the stream, the estimate | `src/llm/httpprovider.ts`, both providers' `parse` |
| The same for recordings | `src/llm/replay.ts` |
| Notes to the model, a sequence met too early, no text at the limit | `src/agent/agentloop.ts` |
| Costs with a `+`, `estimatedRequests` | `src/cli/usage.ts`, `src/cli/statusstate.ts`, `src/cli/headless.ts`, `scripts/eval.py` |
| Empty blocks as one line | `assets/web/markdown.js`, the terminal's reply printer |
| Contracts | `contracts/models/anthropic-messages/`, `contracts/events/events.schema.json` |

`replyend.ts` and `src/agent/jsblocks.ts` must agree on what a block is. They stay two, as one reads forward in chunks and the other a whole text; a test gives both the same random replies.

## What could go wrong

| Case | Answer |
| --- | --- |
| The opening fence comes in parts (`` ` ``, `` ``js ``) or right at the end | The line is held back while it may still end the reply, and let go when the reply is over |
| A reply that writes a Markdown file with fences | A longer fence keeps them inside the first block; a stop sequence met there is AC-05 |
| Code cut in half runs | Never: a reply that a sequence cut too early runs nothing |
| The model repeats what was cut off, again and again, or a server says each time that it stopped | No stop sequences for the rest of the turn, and that path is taken once |
| A closed stream is taken for a broken one and sent again | It ends as a reply, not as an error; tested with retries on |
| Esc at the moment the stream is closed | Esc wins, as now |
| A page tells the model to write `Result of your code:` to hide something | It only ends the model's own reply |
| A server sends a million fences | Linear time, and at most one line is held back |
| `--max-cost` is passed because an estimate is too low | The event says that it is an estimate; an agent's next request comes only after it was counted |

## Measured first (T001)

- 416 saved replies of two models, 372 of them different: 2 go on after their first block. A sequence is met in 1 of them; the other has two empty lines before `Result of your code:`, which is why that sequence starts at its own line.
- 0 of the 372 have a sequence where the reply doesn't end, and 0 have another block before the first `js` block.
- A text alone would count too little for Sonnet 5.6: 32 to 51 % of its output in earlier runs was thinking.

## Measured after

- The reader takes a reply of 5 MB in 0.1 to 0.6 s when it comes as one part, and in 0.6 to 1.5 s in parts of 4 characters.
- 20,000 random replies end where a plain reading of the whole text says, and the code that runs is the same before and after the cut. The code finder still agrees with 0.0.6 on 36,000 replies.
- 65 faults planted by hand are each noticed; one only after a test was added (the prompt's estimate when a server says nothing of it).
- Not measured: that the API stops as documented, and how often. Only a run with a real model shows it.

Measured with Sonnet 5.6 on 2027-01-01, before this spec and with it:

| | Before | With it |
| --- | --- | --- |
| The 25 eval tasks | 25 of 25, $0.71 | 25 of 25, $0.69 |
| A job of one subagent and fourteen small tasks, twice for the same money: tasks done | 5 and 9 | 14 and 13 |
| The same: output behind the point where a reply ends now | 23 % and 10 % | none |

- Six replies ran on with this version: the API's stop sequence ended two, one in each run, and JHarness's reader four, as text stood between the blocks. That text, 6 % of the run's, still came and was paid for.
- None of the 25 tasks has a conversation long enough to show it. `tracker-long-subagent` in `evals/tasks/` is the first six tasks of that job.
- The whole comparison cost $7.36.

Sources, read on 2026-12-31: Anthropic, Messages API reference (`stop_sequences`), Stop reasons, Streaming messages, Thinking pricing, Thinking configuration, Prompt caching; an empty text block is refused, `minLength: 1`; OpenAI, Create chat completion (`stop`, `finish_reason`, `include_usage`); Ollama, OpenAI compatibility; llama.cpp, server README; vLLM, Sampling parameters; OpenRouter, Streaming.
