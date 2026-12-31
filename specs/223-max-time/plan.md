# Plan 223 — `--max-time`, and a live eval that survives what an agent leaves

Spec: `spec.md` · Status: In progress · Created: 2026-12-31

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I to VI | An option, one event, one field of the result; the evals' scripts | Yes |
| VII | Nothing is approved by it. The key search gets stricter: what can't be searched isn't packed | Yes |
| VIII | `time.limit_reached`, stamped by the host | Yes |
| IX | No package | Yes |
| X | The key search and the packing have tests, and one shows that a pack holds only searched bytes | Yes |
| XI | This spec | Yes |

## Measured

From SIGTERM, which ends a run the same way, to the program's end; built program, Linux, 4 or 5 runs each.

| State | Idle | One core shared with four busy loops |
| --- | --- | --- |
| A request under way | 10 to 14 ms | 29 to 56 ms |
| Agent code | 47 to 53 ms | 119 to 157 ms |
| A build of seven processes that ignore SIGTERM | 45 to 57 ms | 197 to 208 ms |
| The same in the background | 47 to 57 ms | 177 to 218 ms |
| A clone from a server that says nothing | 48 to 61 ms | 216 to 231 ms |
| An MCP server that ignores its end | 48 to 67 ms | 179 to 203 ms |
| Four subagents, each with a request | 60 to 74 ms | 117 to 148 ms |

- The start until the first turn takes 0.15 s, and 0.7 s on the busy core.
- A git that doesn't answer when it is asked to end gets 2 s. **Margin: 3 s**, which holds that, and is over ten times the slowest above.
- A quarter for short limits: at `--max-time 1` the run stops after 0.75 s, and 0.25 s are left.
- The program's clock starts 3 ms after its process.
- **64 MB for a file:** in the kept sessions of three live runs (six packs) the largest file has 0.7 MB, a session's log, and a whole pack 3.3 MB; the largest file of the 25 tasks has 0.16 MB.

## Design

| Piece | Where |
| --- | --- |
| The option, its forms and message | `src/cli/options.ts`, `src/cli/timelimit.ts` (new), `src/cli/program.ts` |
| When it stops, and that it did | `TimeLimit` in `src/cli/timelimit.ts`, on a `HostClock` |
| The stop itself, and its bound | `Ending` in `src/cli/ending.ts`: `timeUp` beside `end`. The signals' way already covers every state |
| `max_time`, the event, `unfinishedRequests` | `src/cli/headless.ts` |
| What the conversation says | `src/agent/agentloop.ts`, `Session.stopWork(why)` |
| The event's contract, level and log line | `src/events/eventtypes.ts`, `eventlevel.ts`, `contracts/events/events.schema.json`, `src/cli/logformat.ts` |
| The evals | `scripts/eval.py`, `scripts/live-eval.py`, `.github/workflows/live-eval.yml` (`--summary`) |

- **Unfinished** is read from the events of one agent, which has one request at a time: `model.request` opens it; `model.completed` closes it; `model.retry` and `model.error` close it too, and count it when an answer had begun to come (`model.response` with status 200) or it was interrupted. What is open when the result is written counts too.
- **Which came first**, cost or time, is what the first of the two found: each looks whether the other has stopped the run.

## What could go wrong

| Risk | Answer |
| --- | --- |
| The time is up between the loop's check and its next request | The loop is stopped for good, and it looks again right before each request |
| It is up just as the opening ends, and a first request goes out | The run looks once more when the session is open, before its first turn |
| The turn ends at the same moment | What the turn says counts, unless background subagents were left |
| The limit is so short that nothing opened | A result with `session` `null` and no requests, so a script needs no special case |
| Events after the result in `stream-json` | None are written once the result is |
| A reader that reads slowly loses the end | Only 12 s after the stop; the exit code is 1 then |
| A provider bills what was broken off | `unfinishedRequests`, and the evals add the reserve |
| An agent swaps a file between the search and the packing | Both use the same bytes, read once from a file that was opened without following a link |
| A file's name forges a line of the job's log, or shows the key | Names are printed as JSON text, and one that holds the key isn't printed |
| The agent fills the disk or the memory with one file | The size limit; a file with holes is as large as it says |
| Someone puts a damaged file on `eval-results` to hide a regression | That fails the step |
