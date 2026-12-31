# Spec 264 — A reply ends when a second code block begins

Status: Done · Phase: Bun · Created: 2026-12-31

## Summary

Only a reply's first `js` block runs. Some models go on after it: more blocks, hundreds of empty ones, or a result they make up themselves. All of that is paid for, stays in the conversation, and misleads the model later. From this spec on the reply ends there.

In a long real session about a quarter of the output went into replies that ran to the limit. In 416 saved replies of our own runs, 2 of Sonnet 5.6's 207 went on after the first block, one of them with results it made up, and none of Opus 5.6's 209.

| Case | Now | After |
| --- | --- | --- |
| A second `js` block begins | Paid for and kept; a note says that it didn't run | The reply ends before it |
| A line begins with `Result of your code:` after the first block | Kept, and later taken for a real result | The reply ends before it |
| An empty block of any label after the first `js` block | Kept | The reply ends before it |
| Ordinary text, or a `json` or `text` block, after the first block | Kept | As now |
| The reply reaches `maxTokens` and has no text | The turn ends as `done` with an empty reply | The turn ends as `no_action` and says so, to the user and to the agent that waits for it |
| A run of empty code blocks in an old log | Hundreds of empty boxes | One dim line with their number |

## Roadmap items

- A model's reply ends where a second code block or a made-up result begins, as only the first block runs; a reply that is all thinking up to its limit says so; empty code blocks in a row show as one line (user, 2026-12-31)

## The two ways, and the one taken

| | Stop sequence in the request | Closing the stream |
| --- | --- | --- |
| Tokens and cost | Exact: the stream ends as usual, with its usage | The provider sends the output's count, and how much of it was thinking, only at the end. Sonnet 5.6 always thinks and doesn't show it, so the text tells too little |
| Where it ends | At a fixed text. It can't tell a first block from a second one | Anywhere: JHarness reads the text as it comes |
| Anthropic | `stop_sequences`; the reply names the one that was met; not looked for in thinking; not among what empties the prompt cache | What a closed stream costs isn't documented |
| OpenAI-compatible servers | `stop`, at most 4 at OpenAI, where some models take none; `finish_reason` is `stop` for this and for a normal end | OpenAI: the usage chunk may not come. OpenRouter: ends the bill with most providers, and with some the whole reply is billed |

**Both, each for what it is good at.** JHarness reads the text as it comes and alone decides where a reply ends. The stop sequences only make the model stop early in the shapes that were seen, so that the usage comes along.

1. Requests of the agents' conversations to Anthropic carry four stop sequences: a closing fence, none, one or two empty lines, then an opening `js` fence; and a line `Result of your code:`.
2. The sequence that was met is put back and read like the rest, so the first block keeps its closing fence.
3. Where the reply ends and no sequence was met (text between two blocks, another spelling), JHarness closes the stream.
4. OpenAI-compatible servers get no `stop`: JHarness closes the stream.
5. A sequence that was met where the reply doesn't end (inside a first block with a longer fence, or between a `json` block and the first `js` block) cut off something good. Its code isn't run. The model hears it, and the turn's next requests carry no stop sequences. In 372 different saved replies this happened 0 times.

**What a closed stream counts.** What the provider has sent by then: Anthropic's input and cache counts, which are exact. The rest is estimated from the text, as the context is before a first answer. The event has `usageEstimated`, the cost shows with a `+` (at least), `--max-cost` counts it, and a headless result says how many requests were estimated. For a model that thinks unseen the estimate is far too low, and the guide says so. That is better than reading on for the exact number, which costs up to `maxTokens` to learn what was spent.

**What the model hears**, with the result, in place of the note on ignored blocks:

- `Note: your reply was ended where its second code block began, as only the first one runs. Send the next one after you have read this result.`
- `Note: your reply was ended where you wrote "Result of your code:" yourself. The result is only what this message says.`

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | After the first `js` block a reply ends before the opening fence of a second one, of an empty block of any label, or before a line that begins with `Result of your code:`. Nothing from there on is in the conversation, an event, the screen or the browser, however the text is cut into chunks; no half line and no blank row is left of it |
| AC-02 | Text and other blocks after the first block stay. A fence inside the first block, and a reply with one block, change nothing: the text is the same, character for character |
| AC-03 | An Anthropic request of an agent's conversation carries the four stop sequences; a compaction's and every other request don't. A reply that ends by one has the provider's own usage and its first block whole |
| AC-04 | Where no sequence was met the stream is closed at once, the request isn't sent again, and `model.completed` has the counts that came, the estimate and `usageEstimated`; `/usage`, `jharness usage`, the status line and `--max-cost` count it, the first two with a `+`; `-p`'s result has `usage.estimatedRequests` when there are any, none of which is in `unfinishedRequests` too, and `eval.py` shows them for each task |
| AC-05 | A sequence met where the reply doesn't end runs nothing; the model hears it, and the turn goes on without stop sequences |
| AC-06 | The result has one sentence that says that the reply was ended, and why |
| AC-07 | A reply that reached the limit without text ends the turn as `no_action`, exit code 1, without another try, with `the reply reached maxTokens (8192) without text`, for the user, in `-p`'s result, and in what a waiting agent gets from `spawnAgent`. `model.completed` says how many tokens were thinking, where the provider does |
| AC-08 | Two or more empty code blocks in a row (a single one shows as before) show as one dim line with their number, in the terminal and the browser |
| AC-09 | A recorded reply (`--replay`) ends in the same way |
| AC-10 | A reply of 1 MB is read in time linear in its length, whatever it holds |

## What remains

| Limit | Why |
| --- | --- |
| What a closed stream really cost isn't known | The provider doesn't say. The estimate leaves out thinking that isn't shown |
| A server that doesn't notice a closed stream writes on | Neither llama.cpp's, Ollama's nor vLLM's documentation says what they do |
| A made-up result in other words | Only the words that JHarness itself uses are looked for |

## Out of scope

- The default of `maxTokens`, and what a subagent's report says when its text was cut off: looked at, proposed, decided later.
- Trying again by itself after a reply without text.
