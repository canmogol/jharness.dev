# Spec 171 — Friendly model errors, retries and stops

Status: Draft · Phase: After v0.1 · Created: 2026-12-13

## Summary

A local model server that answers HTTP 502 showed this in the terminal:

```
▸ HTTP 502 from openai-compatible, retrying in 1 s (attempt 2 of 5)
▸ HTTP 502 from openai-compatible, retrying in 2 s (attempt 3 of 5)
▸ HTTP 502 from openai-compatible, retrying in 4 s (attempt 4 of 5)
▸ HTTP 502 from openai-compatible, retrying in 6 s (attempt 5 of 5)
> /model opus
/model waits until the main agent's turn ends (Esc stops it).

[interrupted]
```

The lines name the provider type, not the profile or the server; a bare status code doesn't say what happened; four lines say one thing; `/model` was refused, not queued, so after Esc the old model was still in use; and `[interrupted]` says nothing about what stopped or what is left. This spec makes each of them say, in plain words, what happened and what the user can do.

## Roadmap items

- Model errors in plain words: one retry line in place, `/model` during a failing request's retries switches at once, a queued `/model` after a turn, a stop notice for every state Esc stops, the unanswered message kept (D-207, spec 171)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When the model server fails, I read which profile and server failed and what that means, not a provider type and a status code | User, 2026-12-13 |
| — | While a request is retried, one line shows it and the keys that help, and my prompt stays live | User, 2026-12-13 |
| — | `/model NAME` while a failing request waits to be retried sends the next attempt to that model | User, 2026-12-13 |
| — | After Esc I read what was stopped, where it stood, and what happens next; a queued `/model` takes effect | User, 2026-12-13 |
| — | A message the model never answered isn't lost: ↑ brings it back | User, 2026-12-13 |

## Design

| Part | Choice |
| --- | --- |
| Who failed | `PROFILE at SERVER`: the profile's name and the host and port of its `baseUrl`, such as `qwen3.5-9b-mlx at localhost:1234`. `model.retry` and `model.error` carry `server`; `model.error` also `profile`, `reason` and `attempts` |
| What happened | Per cause, the status or exception in parentheses for experts (table below) |
| Retry line, live terminal | The waiting line (spec 110) shows it and updates in place: `⠹ qwen3.5-9b-mlx at localhost:1234 isn't answering properly (HTTP 502) · retry 3 of 5 in 2s · Esc stops · /model switches`; then `trying qwen3.5-9b-mlx again (attempt 3 of 5)` while that attempt waits. No line per retry in the conversation. Parts drop from the end at narrow widths |
| Retry line, otherwise | Without the waiting line (`ui.waitingLine` off, a dumb terminal, a tmux-less pipe) one dim line per retry: `▸ qwen3.5-9b-mlx at localhost:1234 isn't answering properly (HTTP 502); trying again in 2 s (attempt 3 of 5)`; the first adds `· Esc stops, /model NAME switches`. `-p` (text output) writes the same lines to stderr, without the keys |
| Session log | Every `model.retry` as before |
| Retries ran out | `✗ qwen3.5-9b-mlx at localhost:1234 isn't answering properly (HTTP 502), after 5 attempts. Check the server, or switch with /model NAME.` and `Your message is kept: ↑ brings it back, Enter sends it again.` `-p` writes the first line to stderr, ending `Check the server, or run again with --model NAME.` |
| The message | A turn that ends (error or Esc) before the model answered anything and before a step ran takes its user message back out of the conversation, so sending it again doesn't send it twice; the TUI puts the text in the prompt's history if it isn't its last entry (a queued or browser message). Typed-ahead Enter still never sends (D-190): ↑ and Enter are the user's |
| `/model NAME`, request waiting to retry | Switches now; the loop sends the next attempt to the new model: `Switched to opus; trying again with it.` Only between attempts of a failed request; a request in flight is not cut |
| `/model NAME`, other mid-turn cases | Checked, then queued (the last one wins): `/model opus will apply when this turn ends; Esc stops the turn now.` It applies when the turn ends (`Now using opus.`), before queued messages go; after Esc on the stop notice's line |
| Other waiting commands | `/clear`, `/compact`, `/diff`, `/undo`, `/rewind`, `/follow`, `/switch NAME` aren't queued: they change the conversation or take the prompt, and could surprise later. `/clear can't run during the main agent's turn; send it again when the turn ends, or Esc stops the turn now.` The browser's buttons say the same with "stop the turn" for Esc; its model menu switches or queues as `/model` does |
| Stop notice | `[interrupted]` is gone. `turn.completed` of a stopped or failed main turn carries `notice` (one or two sentences), `stoppedAt`, `unsent` and `filesChanged`; the terminal prints it, the browser's timeline shows it, `-p` prints errors' |
| Partial reply | A reply stopped while it streamed stays in the conversation, as far as it came |

| Cause (`reason`) | Says |
| --- | --- |
| `HTTP 502`, `503`, `504`, other 5xx | isn't answering properly |
| `HTTP 500` | had an internal error |
| `HTTP 529` | is overloaded |
| `HTTP 429` | is rate limiting requests; with `retry-after`: trying again in N s, as it asks |
| `HTTP 408` | timed out the request |
| `HTTP 401`, `403` | refused the API key |
| `HTTP 404` | doesn't know this model or address |
| Other 4xx | refused the request (the server's message after the code) |
| `connection: ConnectException` | can't be reached; is the server running? (connection refused) |
| `connection: HttpConnectTimeoutException` | didn't accept a connection in time |
| `connection: HttpTimeoutException` | didn't answer within responseTimeout |
| Other `connection: …` | can't be reached |
| `stream: …`, `stream error` | cut the reply off |

| Esc while | Notice |
| --- | --- |
| Waiting to retry | `Stopped while waiting to retry qwen3.5-9b-mlx (attempt 3 of 5).` |
| The model hasn't answered yet | `Stopped while waiting for qwen3.5-9b-mlx to answer.` |
| The reply streams | `Stopped while qwen3.5-9b-mlx was answering; the partial reply is kept.` |
| Code runs | `Stopped step 2 while its code ran.` |
| A tool runs in the foreground | `Stopped step 2 while mvn ran; mvn was stopped.` |
| A question waits | `Stopped while a question waited for you (Allow writeFile: a.txt); it was denied.` |
| A foreground subagent works | `Stopped while sub-1 worked; it was stopped too.` |
| Before the model was asked | `Stopped before the model was asked.` |

Then one of: `Your message is kept: ↑ brings it back, Enter sends it again.` (taken back), `The 2 file changes from this turn are kept; /undo reverts them.`, `No files changed.` (after a step); and `Now using opus.` for a queued `/model`. A subagent's own turn (after `/switch`) prints `Stopped.` with the same file line.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A retry and a final failure name the profile and the server and say what happened per cause, with the status or exception in parentheses; a 429 with `retry-after` says the wait is the server's. |
| AC-02 | On a live terminal with the waiting line, retries show as one line in place, with the attempt, a countdown, `Esc stops` and `/model switches`, and print nothing in the conversation; without it, and in `-p` (stderr), one line per retry. The session log keeps every `model.retry`. The prompt takes typing and commands meanwhile. |
| AC-03 | When the retries run out, the terminal says what failed, to check the server or `/model NAME`, and that the message is kept; the message is out of the conversation and ↑ brings it back. |
| AC-04 | `/model NAME` while the main turn waits to retry a failed request switches at once and the next attempt goes to the new model; in other mid-turn cases it is queued and applies when the turn ends or after Esc (`Now using opus.`). The other waiting commands say the same thing in the terminal and the browser, which switches or queues the model the same way. |
| AC-05 | Esc never prints `[interrupted]`: it prints where the turn stood for each state in the table, whether file changes are kept and that `/undo` reverts them, in one or two lines; `turn.completed` carries the notice and the browser's timeline shows it; a partial reply stays in the conversation. |
| AC-06 | `scripts/tui-tmux-check.py --only model-errors` checks, against a fake server returning 502s: one retry line in place, the prompt live, `/model` switching during a retry wait and the reply from the other model, a queued `/model` and Esc's notice, and the final failure; at 80x24, 120x40 and 50x16. `docs/user-guide.md` and `docs/manual-checks.md` say so. |

## Out of scope

- The retry policy: counts, backoff, which statuses and exceptions are retried (spec 020; spec 163 tests provider faults).
- Queueing commands other than `/model`.
- Friendlier text for `max_steps` and errors that don't come from the model.

## Dependencies and assumptions

- No new dependency.
- `jharness-llm` changes only by event fields and a way to end a retry wait early for a switch.
