# Spec 223 — `--max-time`, and a live eval that survives what an agent leaves

Status: Done · Phase: Bun · Created: 2026-12-31

## Summary

`scripts/eval.py` kills jharness at a task's timeout. Nothing then says what the task cost, so it counts at its full limit plus the reserve, and one such task eats most of a run's budget. From this spec on jharness ends such a run itself, shortly before the limit, and reports what it spent. And what an agent leaves in its workspace, such as a named pipe, no longer hangs or ends a live eval.

## Roadmap items

- A `--max-time` option, with the live eval's packing and its earlier results (user, 2026-12-22)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A script gives a run ten minutes, and gets its result, its cost and no leftover process within them | User, 2026-12-22 |

## Design: the option

- **`--max-time TIME`**, with `-p` only: a positive number of seconds, or one with `s`, `m` or `h` (`90`, `90s`, `10m`, `1.5h`). Anything else: exit 2, `--max-time must be a positive number of seconds, or a number with s, m or h, such as 90, 90s, 10m or 1.5h`.
- **The clock** starts with the program, the session's opening included, and doesn't move with the system's time.
- **The stop** comes 3 seconds before the limit, and a quarter of the limit before it when that is less (from 12 seconds down), so that the program is normally gone before the limit. The plan has the measured times behind this.
- **It stops as a signal does:** requests are broken off, processes ended, subagents stopped, in every state of a run. Nothing new starts. What is left of a git call is in the `notice`, as after Ctrl-C. A program that isn't through 12 seconds after the stop, such as one whose output nobody reads, ends as it is, with exit code 1. That is after the limit: by 9 seconds, and by up to 12 when the limit is very short. Once the result is out, the program waits for the last processes that it stopped, as long as the limit leaves.

| When the time is up | `stopReason` | Exit code |
| --- | --- | --- |
| The turn, a command or the wait for background subagents is cut off | `max_time` | 1 |
| A Stop hook is cut off: nobody has approved the work. The `notice` says `Stopped while a Stop hook ran.` | `max_time` | 1 |
| The turn had ended before the stop reached it, and no background subagent was left to wait for | As it ended, such as `done` | As it ended |
| `--max-cost` was reached before | `max_cost` | 1 |
| A signal came before, or comes while the run ends | As the first of the two says | The signal's |
| The session is still opening | `max_time`, `session` `null` | 1 |

- **`error`** names the limit: `stopped after 297.0 s, to end within --max-time 5m`.
- **The event** `time.limit_reached` (`limitMs`, `elapsedMs`) comes before all that the stop ends. A session that is still opening has none.
- **`usage.unfinishedRequests`** is new, in every result, and only there when it isn't 0: how many requests may have been worked on and gave no whole answer: broken off, still under way when the result was written, or without an answer because the server said nothing in time or hung up. Their cost isn't in `costUsd`, though the provider may bill it. Left out is only what surely cost nothing: an error status from the server, and a connection that was never made. JHarness's own proxy answers for a server that it can't reach; its words tell which it was.
- **The conversation** of a session that is resumed says that the time limit stopped the code, not the user with Esc.
- **`stream-json`:** the result is the last line. Until now events of the session's close, such as a background process that ended, could follow it, after any run. The result still doesn't wait for the close, and the session's log still has those events.

## Design: the evals

- **`eval.py`** gives each task's timeout to jharness as `--max-time`, and kills it 30 seconds later as a last resort. Whether a task can still start counts those 30 seconds too.
- **A task stopped by `max_time`** fails with `stopped at its time limit of 300 s`, and its check doesn't run.
- **What a task counts:** what it cost. Unfinished requests add the reserve, once for as many as can be under way at a time, up to the task's limit and the reserve. A killed one, and one without any answered request, counts as today, at its limit and the reserve; only a session that never opened cost nothing.
- **The key search and the packing** are one pass: a file's bytes are read once, searched, and those bytes are packed. So nothing is packed that wasn't searched, and no pack leaves its place before all of every model's files were searched.

| What the agent left | Today | From this spec on |
| --- | --- | --- |
| A named pipe | The key search hangs until the job's limit | Left out, and the summary says so |
| A socket | Left out without a word | Left out, and the summary says so |
| An unreadable or unenterable file or folder | Never searched, and the packing dies for all models | Searched and packed: its owner's read right is given back first (`x` too for a folder), no link followed. The pack has the mode that the agent left |
| A link | The search reads what it leads to, so one to `/dev/zero` never ends | The link itself is searched and packed; nobody follows it |
| A file over 16 MB, or one that can't be read all the same | Read whole, or not searched but packed | Left out, and the summary says so |
| More than 100 MB, 50,000 files and folders, or 100 folders in each other, in one model's run | All of it read and packed, however long that takes | The rest is left out, and the summary says so. The results of all tasks come first, then the logs, then what the agents made |
| So many refused calls that jharness's result is too large | Read and packed whole | `eval.py` keeps 1,000 entries of a list and 1,000 letters of each text in it (100 and 200 when that is still over 2 MB), and `resultCut` says what was cut. A task whose result is missing all the same fails, and isn't skipped |
| The key in a file's name or a link's target | Not found | Found |

- **The keyed step's summary** and a `::warning` name what was left out, by model. The verdict doesn't change: a check that misses the file fails its task.
- **In the check phase** a pack that can't be unpacked costs its model's run, whatever is wrong with it, and `git status` in the agent's workspace has a time limit.
- **`compare`:** every `.json` file of the earlier runs has to pass the checks that `sanitize` makes before it writes one. It also needs a model, a date and tasks, without which nothing would be compared with it. One that doesn't pass is an error that names the file and the reason; the comparison goes on without it, and the step fails. All 21 files on the `eval-results` branch pass, and the six in `evals/results/`.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `--max-time` takes the forms above, refuses all others and a run without `-p` with exit 2, and is in the help |
| AC-02 | The time counts from the program's start, holds for limits longer than a timer can, and doesn't move with the system's clock |
| AC-03 | A run stops at the margin above; the result is printed and its processes are gone before the limit, when nothing holds them up |
| AC-04 | It stops during the opening, a command that loads or runs, a request, a wait between retries, a compaction, a build, and the wait for background subagents; no request follows |
| AC-05 | `stopReason`, exit code, `error`, `notice` and the event are as in the table, in all three formats |
| AC-06 | `usage.unfinishedRequests` counts broken-off requests, those of subagents too, and no others |
| AC-07 | The result is the last line of `stream-json` |
| AC-08 | A run that can't end is ended, with a stalled reader too |
| AC-09 | The session can be resumed, and its conversation says that the time limit stopped it |
| AC-10 | `eval.py` passes the time on, kills later, counts what the task cost and what may still be billed, and takes the kill into account when it decides on a start |
| AC-11 | Each row of the second table, with a test: at worst the model's own run is lost, and nothing hangs |
| AC-12 | Nothing is packed that wasn't searched, and the summary says what was left out |
| AC-13 | A damaged earlier results file fails `compare` by name; the files of the branch pass |
| AC-14 | The guides say all this |

## Out of scope

- A setting, and a limit for terminal sessions.
- A limit for `denied` in jharness's own result, which grows with every refused call.
- Budgets, the score and the rules of a verdict.
- Processes that the agent's checks leave on the check job's machine.

## Limits

- On a very busy machine a process that was stopped can still be there for a moment after the limit; a small one of JHarness's own, which watches for leftovers, always ends just after the program.
- Whether the time that a machine sleeps counts is the system's choice: on Linux it doesn't.
- The program can't stop while one step of it holds the thread; those steps are short.
- A link that leads out of the workspace still costs its model's run in the check phase, as before.
- The check phase unpacks files as readable and writable for their owner, whatever the agent left, as before.
- `eval.py` needs a jharness that has the option, so one of the same checkout.
