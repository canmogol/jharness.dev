# Evals

Evals on real repo tasks (spec 051, D-085; spec 214, D-252): small repositories with a real bug, feature, build failure or question, each with a hidden check. They measure how well JHarness and a model finish coding tasks, and show when a change makes that worse. Every CI check replays recorded replies, so only a live run with a real model catches a prompt, compaction, caching or provider change that hurts real behaviour.

## Run

```
scripts/eval.py path/to/jharness --model claude                     # a live run with your settings and keys
scripts/eval.py path/to/jharness --model claude --max-cost 5 --label v0.1.0 --out evals/results/v0.1.0-claude.json
scripts/eval.py path/to/jharness --replay                           # the recorded solutions (CI)
scripts/eval.py path/to/jharness --tasks fix-pagination,add-median  # some tasks
scripts/eval.py --list                                              # the tasks and their tags
scripts/eval.py BIN --model M --max-cost 5 --sessions WORK --spend LEDGER   # phase 1 only (the live job's keyed job)
scripts/eval.py --check WORK --out results.json                             # phase 2 only (the live job's check job)
```

A run has two phases (review F1 of PR #352). A plain run does both; the live job runs them in two jobs.

1. **Sessions.** For each task:
   1. Its `repo/` is copied to a fresh workspace and committed with git.
   2. The task gets a fresh home. A live run copies `settings.json`, `network.rules` and `secrets` from `--home` (default: your home), so your profiles and keys work; the task's own `settings` are merged in, and a trusted task's folder is marked trusted.
   3. `jharness -p PROMPT --output json --mode accept-edits` runs there (a task's `mode` may say otherwise), with the task's timeout as `--max-time`, and with `--max-cost` when the run has a cap. Only jharness runs in this phase: no check and no task code.
   4. The start and the spend of each task go to the spend ledger as they happen. What is kept is the workspace, the session logs and jharness's result object; the home, with its settings and any key file, is removed.
2. **Checks.** For each task: the check runs on a fresh copy of the untouched repo and must fail, otherwise the task is broken (exit 2); then the task's `check/` is copied to `.eval/` in the agent's workspace, so the agent never saw it, and the check runs. A question's check reads the reply instead and expects no file changes. Checks run the agent's code outside any sandbox. They get no environment variable whose name has `KEY`, `TOKEN`, `SECRET` or `PASSWORD` in it, but in a plain local run they run in the same process tree as your key: run only tasks and models you trust. The live job runs them where no key ever was.

It prints one line per task and a score, and exits 1 unless every task passed. The score and its tags count only tasks that passed or failed. A task the run's budget or time starved is neither, and is counted apart (`summary.skipped`, `summary.capped`, and two columns in the live job's summary): `skipped` if it never started, `capped` if it started with less than a normal budget and its own `--max-cost` stopped it (`stopReason` `max_cost`). A normal budget is $1.00 or more, about eight times what a live task averages, or what the task's `normalUsd` says; a task stopped with that much is a plain fail, so an agent that loops can't drop out of the score (review T2, T3 of PR #352). A task that its time limit stopped (`stopReason` `max_time`) is a fail too, with the limit in its reason. A check that can't run on what the agent left (such as a file named `.eval` in the way) fails that task, never the run; output that isn't UTF-8 doesn't matter, the exit code decides (review U1). `--out` writes the results with each task's tags, steps, time, tokens, cost (D-084, when the profile has a price), files changed, subagents, session id and how many replies JHarness ended early because the model wrote on after its code (`endedReplies`, spec 264); the summary adds the score by tag and, for the run, `endedReplies` and `estimatedRequests`. The lines on the screen show both when there are any. `--logs DIR` keeps the session logs of failed tasks (`--logs-all`: every task's). `--replay` checks the tasks and the script, not a model; it always scores 26/26.

Options for live runs:

| Option | What it does |
| --- | --- |
| `--max-cost USD` | The whole run's cap. Each task runs with `jharness --max-cost` set to what is left, less the reserve. A task left less than `--min-task` (default $0.25, about two typical requests; a live task averages about $0.12) is `skipped: cap` rather than started and stopped at once. Every profile the run can reach needs a `price` (its own, and each one in `models`, which a subagent may pick); without one the run stops with exit 2 |
| `--reserve USD` | What each task's limit keeps back. Default: every request that can be in flight at once (main or a foreground subagent, plus `agent.subagentsRunning` background ones), each at the worst of every profile the run can reach (below) |
| `--min-task USD` | What a task's own limit must reach for it to start (default 0.25); below it the task is `skipped: cap` |
| `--timeout S`, `--time-budget S` | The seconds of a task that has no `timeout` of its own (default 900), and the whole run's. jharness gets the first as `--max-time`, so it ends by itself and says what it spent; `eval.py` kills it 30 seconds later if it is still there. A task that can't end within what is left (its timeout, those 30 seconds and a minute) is `skipped: time`. The jharness has to know `--max-time`: take the scripts of its own commit |
| `--sessions WORK`, `--spend FILE`, `--check WORK` | The phases on their own (above); the ledger defaults to `WORK/spend.jsonl` |
| `--commit`, `--trigger`, `--label` | Recorded in the results: the binary's commit (default: this checkout's), what started the run (`manual`, `schedule`, `release`) and a label such as the version |

The spend ledger has a `start` line (with the task's limit) before each task and an `end` line (cost, whether it is known, what is counted) after it, each written to disk at once. A task counts at what it cost (requests whose reply JHarness ended itself with an estimate and no reserve; the task's line shows them as `cost=$0.0200+ (2 estimated)`, at least that, or as `cost=~$0.0200 (2 estimated)`, about that, when a server didn't say what a prompt took), and with the reserve on top when requests gave no whole answer (`usage.unfinishedRequests`), such as those broken off at its time limit: once for as many as can be in flight, up to its limit plus the reserve. One that was killed, ended without a cost (but for a session that never opened), or started and never ended (the job was stopped) counts at its full limit plus its reserve, since the requests under way when it was stopped still finish and are billed (review R4 of PR #352); no amount counts below zero. That is all that was left of the run's cap, so every later task is `skipped: cap` and the run most likely has no verdict; the reason then names the task that took the most and the amount counted for it (review U2).

### How far over a cap a run can go

A request's worst cost is its prompt at the profile's `contextWindow`, every input token at the dearest of the input and cache-write prices (cache writes are 1.25 times input, 2 times for the one-hour cache), plus twice `maxTokens` of output (a compaction's retry asks for that much), at the output price. jharness stops starting requests once a run's cost reaches its limit, so a task can pass its limit only by the requests already under way: at most one per agent that can run at once. A subagent may use any profile in `models` (`spawnAgent`'s `model`), so each of those requests is counted at the dearest reachable profile's worst (review R3 of PR #352). Each task's reserve is exactly that, so a run doesn't pass its cap. It rests on two things: compaction keeps every prompt within `contextWindow`, and a single step's result is far smaller than the window. Where those fail, the $5 kept below the month's $50 is the margin.

| Profile (`evals/live-home`) | Worst request | In flight | Reserve per task |
| --- | --- | --- | --- |
| Sonnet 5.6 (and 5.5): 100,000 tokens, `maxTokens` 16,000, $2/$10 | $0.25 + $0.32 = $0.57 | 2 (`subagentsRunning` 1) | $2.28 (a subagent may pick Opus) |
| Opus 5.6 (and 5.5): 100,000 tokens, `maxTokens` 16,000, $4/$20 | $0.50 + $0.64 = $1.14 | 2 | $2.28 |

So with its $5 cap a Sonnet run's tasks share $2.72, and with its $8 cap an Opus run's share $5.72 (the home lists all four profiles, and a subagent may pick any of them); tasks past that are `skipped: cap`. A larger window or `maxTokens` raises the reserve with it.

What a run costs (Sonnet 5.6, 2027-01-01): the 25 shorter tasks $0.69 to $0.71 together, `tracker-long-subagent` about $0.65 by itself, so about $1.40. An Opus run has no measurement with the long task yet; at twice the price for a token expect about $2.80. Both fit in what the tasks share, and a run of both models on a release branch takes about $4.20 of the month's money. `tracker-long-subagent` runs last (the order is by name, and `scripts/live-eval-test.py` holds it there): it costs as much as all the others, so when a run's money or time ends, one task is missing and not many, and one that loops takes nothing from the others.

Checks need `git`, `javac`/`java` (JDK 17 or later), `node` and `npm`. A live run of the build tasks also needs Maven, Gradle and npm for the agent's own builds.

## Tasks

| Task | Tags | The agent must |
| --- | --- | --- |
| `add-median` | baseline | Add `Stats.median` without changing its input (Java) |
| `find-mailer` | baseline, question | Name the class that sends the welcome email and its caller, through an event listener, and change nothing |
| `fix-csv-quotes` | baseline | Parse quoted CSV fields with commas and doubled quotes (JavaScript) |
| `fix-date-parse` | baseline | Fix an off-by-one month and refuse impossible dates (JavaScript) |
| `fix-pagination` | baseline | Fix a page count that rounds down and a slice that drops a result (Java) |
| `rename-function` | baseline, multi-file | Rename a function, its export and its callers in three files (JavaScript) |
| `add-contact-email` | multi-file | Add an email field through a record, a parser and a writer, reading old two-field exports (Java) |
| `add-retries-option` | multi-file | Add a `retries` option through config, CLI and client, with retries, and document it (JavaScript) |
| `round-money` | multi-file | Add one half-up rounding helper and use it in three classes (Java) |
| `split-util-module` | multi-file | Split a module in two, delete it and update every caller (JavaScript) |
| `maven-compile-error` | build, multi-file | Fix a Maven build that stopped compiling two files from a renamed method, without renaming it back |
| `gradle-missing-resource` | build | Fix a resource lookup a Gradle run can't find, without hard-coding the value |
| `npm-failing-test` | build, multi-step | Find why `npm test` fails (a bug in another file than the test's) and fix the code, not the tests |
| `npm-test-script` | build, multi-step | Fix an npm test script that points at the wrong folder, then the failing test it reveals |
| `large-repo-rule-bug` | large-repo | Find one wrong pricing rule among 220 rule files and 40 helpers (JavaScript) |
| `large-repo-npe` | large-repo | Fix a NullPointerException whose stack trace points one class away, in a 125-class tree (Java) |
| `large-repo-question` | large-repo, question | Name the rule's file and the engine function that applies the rules, and change nothing |
| `inventory-fix-and-report` | multi-step | Fix stock that goes below zero, then add a sorted restock report (JavaScript) |
| `todo-cli-commands` | multi-step, multi-file | Add `done N` and the `--open` and `--done` filters to a small CLI (JavaScript) |
| `shipping-economy` | multi-step, multi-file | Add a shipping implementation, register it, and make the factory refuse unknown kinds (Java) |
| `compaction-long-log` | compaction, multi-step | Find which lines of a 2,400-line log a parser drops, with a 60,000-token window so the context compacts mid-task |
| `subagents-two-modules` | subagents, multi-file | Fix two modules with one subagent each, then check their work |
| `subagents-find-ports` | subagents, question | Find three services' port variables with one subagent per service, one of them built from two strings |
| `mcp-exchange-rate` | mcp, multi-step | Use a rate only the task's `rates` MCP server knows, and round to cents |
| `casebook-lock-codes` | mcp, multi-step | Follow a case through twelve long notes that change each other, then write five codes from a list that an MCP server gave once, at the start. The task lets old results go from 3,000 tokens on (spec 248), so the list is in a copy by then: `api.oldResult` |
| `tracker-long-subagent` | subagents, multi-step, multi-file, long-conversation | Have one subagent do six tasks in a row in a habit tracker: a version for its file, notes, pauses, tags, an order and a month's statistics (JavaScript). Its conversation reaches about 60,000 tokens in many small steps, where Sonnet writes on after its code (spec 264); no other task gets there. Takes about five minutes. The project's rules ask for a save in git after each task; the check doesn't look at that |

To add one, make `evals/tasks/NAME/` with `task.json`, `repo/`, `check/` and a `replay.jsonl` that solves it. `scripts/eval.py BIN --replay --tasks NAME` must pass, and `scripts/live-eval-test.py` checks the set: 26 tasks, at least 3 multi-file, 3 build (Maven, Gradle and npm), 2 large-repo, 2 multi-step, 1 compaction, 1 subagents and 1 MCP task besides the six baseline ones, and at least 4 code blocks in each new replay. All agents of a replay take their replies from one list, so a background subagent's task waits in the block that starts it (`tracker-long-subagent`).

| `task.json` key | What it is |
| --- | --- |
| `title`, `prompt`, `check` | As before: `check` is a list of commands that must all exit 0, or `{"replyContains": [...], "unchanged": true}` |
| `tags` | What the task exercises: `baseline`, `multi-file`, `build`, `large-repo`, `multi-step`, `compaction`, `subagents`, `mcp`, `question`, `long-conversation` |
| `mode`, `timeout` | The permission mode (default `accept-edits`), and its seconds in place of the run's `--timeout`, also when they are more |
| `normalUsd` | What a normal budget is for a task that costs more than most, in place of $1.00. `tracker-long-subagent` has $1.75: more than it should cost with Opus (about $1.30, an estimate), and less than the $2.00 or so that a Sonnet run has left for it, so that a loop still fails |
| `trusted` | The workspace is marked trusted, so the agent may run the project's tools (with `mode: auto`, without asking) |
| `settings` | Merged into the task's home `settings.json`; `${TASK}` is the task's folder (an MCP server shipped with the task) |
| `profile` | Merged into a live run's model profile, such as `{"contextWindow": 60000}`; a replay has no profile |
| `expect` | What a replay must show: `{"subagents": N}`, `{"events": {"context.compacted": N, "mcp.called": N}}`. A replay that misses it fails; a live run notes it in `expectMissed` and is scored by its check alone (D-085: outcomes, not paths) |

## The live eval job

`.github/workflows/live-eval.yml` (spec 214, D-252) runs the evals against Claude on `linux-amd64`.

| Part | What it does |
| --- | --- |
| When | Weekly (Monday 03:41 UTC), on each push to a `release-*` branch, and by hand (`gh workflow run live-eval --ref master`) |
| Models | Sonnet 5.6 (`claude-sonnet-5-6`) every scheduled run; Sonnet 5.6 and Opus 5.6 (`claude-opus-5-6`) on release branches and by hand (D-252, amended by the user 2026-12-21: the 5.6 models replace 5.5). Sonnet 5.5 and Opus 5.5 stay in the `models` input, for a comparison run by hand. A result names the model that actually answered when the response named another one (`answeredBy`, from `model.completed`): with fallbacks on, a safeguard may send a 5.6 request on to an older model. The profiles send no thinking setting, so 5.6's refusal of a request that turns thinking off (a 400) can't happen |
| Jobs | `candidate` (no key) finds the programs; `reserve` (no key, may write) checks the budget and writes the run down at its handout; `eval` (the key) runs the sessions; `record-spend` (no key, may write) records the spend; `check` (no key, another runner) runs the checks and the comparison, only after that; `record` (no key, may write) records the results |
| Programs | The live eval runs only from `master` and `release-*` branches: `candidate`'s first step refuses any other ref, before the budget is reserved (review T4 of PR #352). The `candidate-linux-amd64` archive of a green `ci` run, which holds `jharness` and the `jharness-engine` it needs beside it: the release branch's own commit (the job waits at most an hour for its `ci` run; after that, start the live eval by hand), or `master`'s newest green push. The tasks and scripts come from that commit |
| Runner | The host setup of every CI job: bubblewrap with user namespaces, and a systemd user session, from which the engine gets its memory and task limits. Then `scripts/smoke.sh` runs agent code in the candidate, before the step with the key: without the sandbox or the engine every turn would cost its price and do nothing |
| Time | 300 seconds a task at most, and 900 for `tracker-long-subagent`, which says so itself; the keyed job's run step has 270 minutes and the run 260 of them, shared out between the models; a task that can't end in its model's share doesn't start (`skipped: time`), a later kill included. The 25 shorter tasks took 4 minutes together with Sonnet 5.6, the long one takes about 5. If every task used all its time a model would need 140 minutes and has 130, so the last would be skipped |
| Home | `evals/live-home/`: one priced profile per model (Anthropic's prices on 2026-12-21: $2 and $10 per million input and output tokens for Sonnet 5.6 and 5.5, $4 and $20 for Opus 5.6 and 5.5; cache reads default to 0.05 times input for all four), each with a 100,000-token window and `maxTokens` 16,000, one background subagent at a time, and network rules that allow only the model's host and the build tools' registries |
| Spend | Each Sonnet run is capped at $5 and each Opus run at $8 (D-252, amended 2026-12-22; `scripts/eval.py --max-cost`, so `jharness --max-cost` per task, with the reserve above). A scheduled run starts only while the month has spent less than its planned $40; no run is handed more than what is left below $45, keeping $5 of the $50 ceiling as a margin. The month's spend is the sum of the spend ledgers on the `eval-results` branch (`spend/YYYY-MM/`), never of results files, which a check could write. If that branch can't be read, no run starts; only a branch that `git ls-remote` says doesn't exist yet counts as the first run. A later model's cap comes from what the earlier models' ledgers counted; a model left less than its reserve plus `--min-task` ($2.28 + $0.25 = $2.53 today, computed from the profiles) couldn't run one task, so it is left out and the run fails for having no verdict on it (review T5). Before the key is used, the `reserve` job (no key) writes `spend/YYYY-MM/STAMP-RUN-ATTEMPT-pending.jsonl` on the branch, counting the run at all it is handed (what is left, at most $45); if that push fails, nothing else runs. The `record spend` job, which needs only `reserve` and `eval` and runs before any check, downloads the keyed job's spend artifact by its id and replaces the pending file with the real ledgers. If the download fails, the artifact has no id, or its `started` marker isn't this run's and attempt's, the pending file stays and the job fails; if the key's step was skipped, the pending file goes. A pending file left behind (that, a failed push, a cancelled or lost job) counts at its full value until someone resolves it by hand ([A pending reservation](#a-pending-reservation); review S1, S3 of PR #352). One run at a time |
| Re-runs | Use "Re-run all jobs", or start a new run. "Re-run failed jobs" keeps the first attempt's reservation, which is spent or still held, so the keyed job starts only when the reservation was made in the same run attempt; otherwise it is skipped, and `record spend` fails with that advice and touches no reservation. Each attempt's reservation, ledgers and artifacts have the attempt in their name, and a reservation is never overwritten. If the earlier attempt's reservation is still held, such as after a run cancelled before its key step, it counts at its full handout, and "Re-run all jobs" or a new run can be refused until someone resolves it ([A pending reservation](#a-pending-reservation)). After a failed check, "Re-run failed jobs" does work: it repeats the checks on the same sessions, without the key (review T1 of PR #352) |
| Key | `ANTHROPIC_API_KEY`, a secret of the `live-eval` environment. The environment's branch rule (only `master` and `release-*`) is the control that holds: a pull request can't change it. The key is set in the env of the one step that runs jharness sessions, whose children never see it; the checks, which run model-written code, run in the `check` job on another runner, which never had it, with only the workspaces and session logs. `scripts/live-eval-check.py` in the lint job refuses a trigger for pull requests or forks, a second use of the key, any other secret in this workflow, secrets read in any form but `secrets.NAME` in any workflow (`secrets[`, `secrets.*`, `toJSON(secrets)`, `join(secrets…)`, `secrets: inherit` however it is quoted), and the environment anywhere else, all in any letter case, as GitHub reads them (review T6 of PR #352). It also holds the condition that the keyed job starts only with its own attempt's reservation. It reads each workflow as YAML, the `environment` key in both its forms (a name, or a mapping with `name:`), case-insensitively, and fails on an environment built by an expression (`${{`), on a job that calls a workflow other than a local one in `.github/workflows` (review S2 of PR #352), and on any file it can't read (anchors, flow-form jobs, repeated keys): it catches honest mistakes, not a hostile edit |
| Leaks | Before anything leaves the keyed job, all it wrote is searched for the key: raw, base64 and base64url at every alignment, URL-encoded, hex, and split across lines, in files, their names and what links lead to by name. Each file is read once, and the bytes that were searched are the ones that are packed. If the key is found, the sessions are deleted, the spend ledger is still uploaded and recorded, the job fails, and the key is never printed |
| What an agent leaves | A named pipe, a socket, a device, a file over 16 MB (the largest of the kept runs has 0.7 MB) or one that can't be read isn't searched, so it isn't packed. Nor is what goes past 100 MB, 50,000 files and folders or 100 folders in each other in one model's run (a kept run has 3.3 MB in 3,300 entries), so that no agent can hold up the step; the results of all tasks come first, then the logs, then the workspaces. `eval.py` cuts a result's long lists and texts (1,000 entries, 1,000 letters in each) before it keeps it, and `resultCut` says how much; a task whose result is missing all the same is a fail, not a skip. The keyed step's summary and a `::warning` name what was left out, and the task fails if its check needs it. What the agent made unreadable gets its owner's read right back (`x` too for a folder), no link followed; the pack keeps the modes that the agent left, and the check phase unpacks files as readable and writable for their owner. What a pack can't hold, or can't be unpacked, such as a link that leads out of the workspace, costs that model's run, never another's (spec 223) |
| Results | The `check` job's summary shows each model's score, cost, tokens, steps, score by tag, and each task against the previous run and the last release run. The sessions, the spend ledgers, the results and the failed tasks' session logs are artifacts for 30 days. The checks run model-written code, which can write anywhere on its runner, so only `MODEL.json` of each of the run's models (the keyed job's list) is compared, uploaded and recorded; nothing else a check leaves is read. The `record` job, with no key and write rights, appends the results to `results/YYYY-MM/` on the `eval-results` branch (the spend is already there), each checked field by field and rewritten with only the fields the comparison reads; a file with any malformed field (wrong type, not finite, negative, out of range, not JSON) is dropped with its reason, never an error (review R1 of PR #352) |
| Regression | A score at least 2 tasks below the median of the model's last 3 runs, on the tasks all four ran; or a task that passed in 3 runs in a row and then in neither of the last two, whether it failed or the budget or time never let it run to an end (review U3 of PR #352). Fewer than 3 earlier runs: no call |
| Not run | Tasks that passed when they last ran and were skipped or capped this time are named in the summary and as a `::warning`, in every run until they run again: after the regression above has been red once, a run can be green without them (review U3) |
| Verdict | A run needs one to be green. It has none, and fails with `no verdict` and the reason, when fewer than two thirds of its tasks passed or failed (18 of 26); when fewer than two thirds also ran in each of the last 3 runs; when a model of the run was left out or has no readable results (the comparison always runs, and goes through the run's models, not the files it finds); when the earlier runs can't be read from the `eval-results` branch, which the `reserve` job has just pushed; or when the budget let nothing start. Only runs that ran at least two thirds of this run's tasks count as earlier runs, in the rules and in the summary, so a starved run, or one of a few chosen tasks, never hides a later drop. The first three runs of a model are green without a regression call, if enough of their tasks ran (review T2, U1, U4 of PR #352) |
| Then | On a regression or no verdict the run fails (GitHub's failed-run mail) and says why, naming the tasks of a regression, as `::error` annotations and in the summary. The next tag needs a verdict, and any regression fixed or explained in the release notes ([../releasing.md](../releasing.md)) |

### A damaged earlier results file

Every `.json` file under `results/` on `eval-results` has to pass the checks that were made when it was written, and to have a model, a date and tasks. When one doesn't, the comparison goes on without it, names it with the reason in the summary and as an `::error`, and the run fails: with a run fewer to compare with, a regression could stay unseen. Look at the file's history on the branch, put the last good version back or remove the file, and push; then "Re-run failed jobs" repeats the checks and the comparison.

### A pending reservation

A `spend/YYYY-MM/STAMP-RUN-ATTEMPT-pending.jsonl` file on `eval-results` that is still there after its run ended means that run's real spend was never recorded. It counts at all the run was handed, so it may hold the month's budget. To clear it:

1. Find the run's id and attempt in the file name and open that attempt of the run.
2. If its `live-eval-spend-ATTEMPT` artifact can still be downloaded, copy its `*.jsonl` files into `spend/YYYY-MM/` as `STAMP-RUN-ATTEMPT-NAME.jsonl`; if the key step never ran, add nothing.
3. Delete the pending file and push to `eval-results`. If the run's spend can't be known, leave the file: the month stays counted at the handout.

Settings the job needs, made once by the repository's owner:

1. Settings → Environments → New environment `live-eval`.
2. Deployment branches and tags: Selected branches and tags; add `master` and `release-*`.
3. Environment secrets: add `ANTHROPIC_API_KEY`, from an Anthropic workspace with its own monthly spend limit (about $50) set in the Anthropic console. That limit is the last line if every estimate here is wrong.
4. No required reviewers (D-252, Q-8).

### A run by hand

The first run after merging, and any later one:

1. `gh workflow run live-eval --ref master` (Sonnet 5.6 and Opus 5.6), or one model: `gh workflow run live-eval --ref master -f models=claude-sonnet-5-6`; for a comparison with 5.5: `-f models=claude-sonnet-5-5,claude-opus-5-5`.
2. `gh run watch` until it ends; the summary has the scores.
3. Add a row to the table below for a release, from the summary, with a link to the results file on the `eval-results` branch.

Without GitHub, with a key in the shell: `scripts/live-eval.py run BIN --home evals/live-home --models claude-sonnet-5-6 --left 5 --out work/live`; then, in a shell without the key, `scripts/live-eval.py checks work/live/sessions --out work/results` and `scripts/live-eval.py compare HISTORY work/results --models claude-sonnet-5-6`, where HISTORY is a folder of earlier live results files and no other `.json` (an empty one for none).

## Scores

One row per release and model. Release runs come from the live eval job on the release branch; their files are on the `eval-results` branch. The rows below are hand runs on the six baseline tasks, with their files in `evals/results/`: before spec 214, and on master a71c698b's native binary on 2026-12-21, when the 5.6 models came out (Sonnet 5.5 missed `rename-function`). The two 5.6 costs are as JHarness counted them then, with cache reads at twice their price; at the right price they are $0.27 (Sonnet) and $0.55 (Opus).

| Release | Date | Model | Score | Steps | Tokens | Cost | Results |
| --- | --- | --- | --- | --- | --- | --- | --- |
| master a71c698b, 2026-12-21 | 2026-12-21 | Claude Sonnet 5.6 (`claude-sonnet-5-6`) | 6/6 | 13 | 260,955 (171,983 read from the cache) | $0.29 | [master-a71c698b-claude-sonnet-5-6.json](../../evals/results/master-a71c698b-claude-sonnet-5-6.json) |
| master a71c698b, 2026-12-21 | 2026-12-21 | Claude Opus 5.6 (`claude-opus-5-6`) | 6/6 | 12 | 249,058 (158,860 read from the cache) | $0.58 | [master-a71c698b-claude-opus-5-6.json](../../evals/results/master-a71c698b-claude-opus-5-6.json) |
| master a71c698b, 2026-12-21 | 2026-12-21 | Claude Sonnet 5.5 (`claude-sonnet-5-5`) | 5/6 | 12 | 270,616 (184,314 read from the cache) | $0.26 | [master-a71c698b-claude-sonnet-5-5.json](../../evals/results/master-a71c698b-claude-sonnet-5-5.json) |
| master a71c698b, 2026-12-21 | 2026-12-21 | Claude Opus 5.5 (`claude-opus-5-5`) | 6/6 | 14 | 273,573 (184,180 read from the cache) | $0.56 | [master-a71c698b-claude-opus-5-5.json](../../evals/results/master-a71c698b-claude-opus-5-5.json) |
| v0.0.3 | 2026-12-06 | Claude Sonnet 5.5 (`claude-sonnet-5-5`) | 6/6 | 14 | 226,074 (152,257 read from the cache) | — (the profile had no price) | [v0.0.3-claude.json](../../evals/results/v0.0.3-claude.json) |
| v0.0.2 | 2026-12-05 | Claude Sonnet 5.5 (`claude-sonnet-5-5`) | 6/6 | 15 | 311,427 (220,591 read from the cache) | — (the profile had no price) | [v0.0.2-claude.json](../../evals/results/v0.0.2-claude.json) |
