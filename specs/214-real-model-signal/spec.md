# Spec 214 — A real-model signal

Status: Done · Phase: After v0.1 · Created: 2026-12-21 · Decision: D-252

## Summary

Every CI check replays recorded model replies. A change to the system prompt, compaction, prompt caching or a provider
can make real behaviour worse while every check stays green. The last recorded live eval is v0.0.3 (2026-12-06): 6/6 on
six small tasks, done in 2 to 4 steps each. Runs by hand on 2026-12-20 scored 6/6 again on Sonnet 5.5 and Opus 5.5, so
the tasks no longer tell models, prompts or changes apart. The release test's "with a model" step (step 4) was skipped
in all three rounds (`findings/v0.1.0-SNAPSHOT*.md`: "no key and no local model").

This spec gives the project a real-model signal in three parts:

1. Harder and more eval tasks, 24 in all, each with a hidden check and a replay.
2. A live eval job in GitHub Actions on one Linux target, with a hard spend cap, kept results and a visible drop in score.
3. A model-backed step in the release test that must pass before a tag.

Behaviour choices were asked before building (the user's rule, 2026-12-21); the answers are in [Questions](#questions) and D-252.

## Roadmap items

- Harder eval tasks: multi-file changes, a failing build to diagnose, a larger repository and tasks that need several steps, so live runs separate models, prompts and changes (6/6 in 2–4 steps for every Sonnet 5.5 and Opus 5.5 run on 2026-12-20); each with a hidden check and a replay, a live run well under $5 (spec 214)
- With it (the roadmap row now covers both): a live eval job with a spend cap; a model-backed release test step required before a tag.

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | As the maintainer, I learn within days, not at the next release, that a change made the agent worse with a real model | This spec |
| — | As the maintainer, I see which tasks a model, prompt or change fails, because the tasks are hard enough that not every run scores full marks | Roadmap row 214 |
| — | As the maintainer, a live run never spends more than a cap I set, whatever the model does | This spec |
| — | As the maintainer of a public repository, the API key can't be read by a fork, a pull request, the agent or a log | This spec |
| — | As a user, a release was used with a real model on a clean machine before it was tagged | D-045, D-137; US-6.3 |

## Design

The answers are in [Questions](#questions); D-252 records them.

### 1. Tasks

| Kind | Tasks |
| --- | --- |
| Baseline (D-085's six, kept so scores compare with v0.0.2 and v0.0.3) | `add-median`, `find-mailer`, `fix-csv-quotes`, `fix-date-parse`, `fix-pagination`, `rename-function` |
| Multi-file change | `add-contact-email`, `add-retries-option`, `round-money`, `split-util-module` |
| Failing build to diagnose | `maven-compile-error` (Maven), `gradle-missing-resource` (Gradle), `npm-failing-test` and `npm-test-script` (npm) |
| Larger repository | `large-repo-rule-bug` (220 rule files and 40 helpers), `large-repo-npe` (125 classes), `large-repo-question` |
| Multi-step | `inventory-fix-and-report`, `todo-cli-commands`, `shipping-economy` (and the build tasks) |
| Compaction | `compaction-long-log`: a 2,400-line log in a 60,000-token window |
| Subagents | `subagents-two-modules`, `subagents-find-ports` |
| MCP | `mcp-exchange-rate`: a value only the task's own stdio server knows |

| Piece | What it does |
| --- | --- |
| `task.json` | Adds `tags` (required), `trusted`, `settings` (merged into the task's home, `${TASK}` for its folder), `profile` (merged into a live run's model profile) and `expect` (`subagents`, `events`: what a replay must show; a live run only notes a miss) |
| Homes | Each task gets a fresh home. A live run copies `settings.json`, `network.rules` and `secrets` from `--home` (default: the user's); a trusted task's folder is marked trusted. `--logs DIR` keeps failed tasks' session logs |
| Checks | Run as before (`javac`/`java`, `node`), without any environment variable named like a key, token, secret or password |
| Results | Each task's tags, subagents and `expectMissed`; the summary's `byTag` and `skipped`; the run's `commit`, `trigger`, `capUsd` and `effort` (empty until spec 215) |

### 2. The spend limit

| Piece | What it does |
| --- | --- |
| `jharness -p … --max-cost USD` | Adds up each `model.completed` event's `costUsd`, every agent's. Once the total reaches the limit, or a request comes back without a price, it records `cost.limit_reached` (`limitUsd`, `costUsd`, `reason`, `from`), and no agent sends another request: each loop checks a gate before every request, compactions included (`AgentLoop.useRequestGate`, shared with subagents). The result's `stopReason` is `max_cost`, exit code 1 |
| Refusals | Without `-p`, a value that isn't a positive number, or a profile without a `price`: exit 2 before the session opens |
| `--replay` | Replies are priced like the session's profile when it has a price, so the limit can be tested without a model |
| `scripts/eval.py --max-cost USD` | The run's cap: each task gets `jharness --max-cost` set to what is left, less a reserve of every request that can be in flight, each at the worst of every profile the run can reach, since a subagent may pick any (review F6 and R3 of PR #352); a task left less than `--min-task` ($0.25) is `skipped: cap`, one its limit stopped is `capped` if it was given less than a normal budget ($1), and a fail otherwise; skipped and capped tasks are out of the score and counted apart (review T2, T3); a reachable profile without a price stops the run (exit 2). Spend goes to a ledger as each task ends; a task without a known cost counts at its full limit plus its reserve (review F2, R4) |
| `scripts/live-eval.py budget` | From the spend ledgers on the `eval-results` branch: a scheduled run starts only while the month spent under $40; no run is handed more than what is left below $45; an unreadable branch starts no run (review F4, F6) |
| `scripts/live-eval.py run` | One `eval.py` per model, each with `min($5, what is left)`, or `min($8, what is left)` for an Opus model (D-252, amended 2026-12-22); a model with less left than its reserve and `--min-task` ($2.53 today, computed) is left out, and the run fails for want of a verdict on it (review T5) |
| The workspace limit | The user sets one on the key's Anthropic workspace, in the Anthropic console |

### 3. The live eval job

| Piece | What it does |
| --- | --- |
| Workflow | `.github/workflows/live-eval.yml`: `schedule` (Mondays 03:41 UTC), `workflow_dispatch` (models, tasks), `push` to `release-*`. One run at a time |
| Binary | The `candidate-linux-amd64` archive of a green `ci` run: for a release push, that commit's (the job waits for it); otherwise `master`'s newest green push. The tasks and scripts are checked out at the same commit |
| Home | `evals/live-home/.jharness/`: priced profiles for `claude-sonnet-5-6` and `claude-sonnet-5-5` ($2/$10 per million tokens) and `claude-opus-5-6` and `claude-opus-5-5` ($4/$20), each with a 100,000-token window, `maxTokens` 16,000 and no thinking setting (5.6 refuses a request that turns thinking off), `agent.maxSteps` 60 and one background subagent at a time; network rules allowing only the model's host and the build tools' registries |
| Jobs | `candidate` refuses a ref other than `master` and `release-*` (review T4) and finds the binary; `eval` holds the key and runs only jharness sessions; `check` runs the hidden checks on another runner without it; `reserve` writes the run down on `eval-results` at its handout before the key is used; `record-spend` replaces that with the keyed job's ledgers, by artifact id, before `check` runs, or leaves it (fail closed); `record` writes the results, read by name, one `MODEL.json` per model, each checked field by field (review F1, R1, R4, S1, S3). `eval` starts only with a reservation of its own run attempt, so "Re-run failed jobs" can't use the key; "Re-run all jobs" reserves anew, in a file of its own (review T1) |
| Key | `secrets.ANTHROPIC_API_KEY` of the `live-eval` environment, in the `Eval` step's env only; the job has `contents: read` and `actions: read`. The environment's branch rule is the control that holds |
| Guard | `scripts/live-eval-check.py`, in the lint job: only this workflow names the key, once, in one step; its triggers are only the three above, and push only for `release-*`; the job runs in `live-eval` with read rights only. It reads the workflows as YAML: no other job names `live-eval` in any form, no environment is built by `${{`, secrets are read only as `secrets.NAME` (review R2), in any letter case (review T6); the key's job has the same-attempt condition (review T1); a job may call only a local workflow, which is checked too (review S2) |
| Leak check | After the sessions, everything they wrote is searched for the key raw, as base64 and base64url, URL-encoded, as hex and split across lines; if it is there, the sessions are deleted, the spend is kept, and the job fails, naming files only |
| Answering model | With fallbacks on, a safeguard may send a 5.6 request on to an older model. A live eval result names the model that actually answered when the response reports it: the Anthropic provider reads `message_start`'s model and `model.completed` carries it as `answeredBy` when it isn't the requested one; each task and the summary list them, and the job's summary says so |
| Summary | `scripts/live-eval.py compare`: per model, score, cost, tokens, steps and skipped tasks against the previous run and the last release run; the score by tag; each task's outcome in the three runs; then the regression verdict |
| Regression | At least 2 tasks below the median of the last 3 runs on the tasks all four ran, or a task that passed in each of the 3 runs before and then in neither of the last two (failed, or kept from ending by the budget or time; review U3). The run fails with an `::error` per regression. Tasks that passed when they last ran and didn't run this time are named |
| Verdict | A run is green only with one: at least two thirds of its tasks passed or failed (16 of 24), and as many also ran in each of the last 3 runs, once there are 3; every model ran and has readable results; the earlier runs could be read; the budget let it start. Otherwise it fails with `no verdict` and why. Earlier runs that ran fewer than two thirds of this run's tasks are no reference (review T2, U1, U4). With too few tasks, the reason names the task that took the most of the cap (review U2) |
| Results | Artifact `live-eval` (results and failed tasks' session logs, 30 days); the `record` job, with no key and `contents: write`, appends the results files to `results/YYYY-MM/` on the `eval-results` branch |

### 4. The release test

| Piece | What it does |
| --- | --- |
| `docs/testing/release-test.md` | A real model is required before a tag: a key for the round, from a workspace with its own low spend limit, exported in the test shell only. Step 4's model checks are required. A dry run may still go without one |
| Tag rule | No open `high` finding, a round whose header doesn't say `Model: none`, and a green live eval on the candidate (or each regression fixed or explained in the release notes) |
| `findings/README.md` | The header names the provider and model |
| `docs/releasing.md` | The live eval on the release branch is a step before the release test |

### Constitution notes

| Article | Note |
| --- | --- |
| IV (processes) | Checks run in `scripts/eval.py`, outside the binary, as D-085 says. The agent's builds and the MCP server go through `ProcessRunner` and the OS sandbox as always |
| V (network) | The binary's model calls and the agent's build tools go through the egress proxy; the live home allows only the model host and the registries |
| Limits | `--max-cost` adds a limit and removes none |
| Events | `cost.limit_reached` has a host-stamped envelope and is in `EventTypes` and the events contract |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `evals/tasks/` has 24 tasks: the six baseline ones and at least 3 multi-file, 3 build (Maven, Gradle and npm), 2 large-repo, 2 multi-step, 1 compaction, 1 subagents and 1 MCP task, every one tagged, under 5 MB in all. Proof: `live-eval-test.py` `TheTasks.test_the_set` |
| AC-02 | Each new task's check fails on the untouched repository, and its replay passes: `scripts/eval.py BIN --replay` scores 24/24 in `native jharness` on every target. Proof: the CI step |
| AC-03 | Each new replay has at least 4 code blocks; the compaction task's replay compacts once, the subagents tasks' start 2 and 3 subagents, and the MCP task's calls the server's tool, as each `expect` asks; a replay that misses its `expect` fails, and a live run only notes it. Proof: `TheTasks.test_the_set`, `EvalTasks.test_expectations_fail_a_replay_and_are_noted_live`, the replay run |
| AC-04 | Results carry tags, `byTag`, `skipped`, `commit`, `trigger`, `capUsd` and `effort`; each task's home has the base files, the task's settings and profile, and its trust; checks get no key or token. Proof: `EvalTasks.test_results_carry_tags_commit_and_trigger`, `test_the_home_gets_base_files_task_settings_profile_and_trust`, `test_checks_get_no_key` |
| AC-05 | The live eval workflow runs only on a schedule, by hand and on `release-*` pushes, names the key once in one step's env, in a job of the `live-eval` environment with read rights only; no other workflow names it. A pull request, `pull_request_target`, `workflow_run` or comment trigger, a `master` push, a second use of the key, a job-level key, write rights, no environment, a secret read by another form or letter case, or a key job that may start without its own attempt's reservation fail the lint job. Proof: `live-eval-check.py` and `WorkflowCheck` in `live-eval-test.py` |
| AC-06 | `jharness --max-cost` stops the run after the request that reached the limit, sends no further request from main or a subagent, records one `cost.limit_reached`, and reports `max_cost` with exit 1; under the limit nothing changes. `eval.py --max-cost` gives each task what is left, less the reserve, and skips the rest; `live-eval.py run` gives each model `min($5, what is left)`, or `min($8, what is left)` for an Opus model, and leaves out one that couldn't start a task. The key is used only with a reservation made in the same run attempt. Proof: `MaxCostTest#theRunStopsOnceItsRequestsReachTheLimit`, `#aRunBelowTheLimitEndsAsUsual`, `#subagentsCountAndStopToo`; `EvalCap.test_each_task_gets_what_is_left`, `Phases.test_each_model_gets_what_the_ledger_leaves`, `test_an_opus_run_is_capped_at_8_and_others_at_5`, `test_a_model_starts_only_with_enough_for_one_task`; `LiveEval.test_a_rerun_never_touches_another_attempts_reservation`, `test_rerunning_all_jobs_reserves_anew` |
| AC-07 | A profile without a price can't take `--max-cost` (exit 2, no session); `eval.py` then stops with exit 2. A scheduled run doesn't start once the month spent $40, and no run starts once $45 is spent or held. Proof: `MaxCostTest#aProfileWithoutAPriceIsRefused`, `#theFlagNeedsPrintModeAndAPositiveAmount`, `EvalCap.test_a_profile_without_a_price_is_broken_and_its_spend_kept`, `LiveEval.test_budget_keeps_the_plan_and_the_handout` |
| AC-08 | A planted key value in the run's output is found, the output deleted and the run failed, and the value is never printed. Proof: `LiveEval.test_scan_names_files_never_the_value`, `test_run_drops_everything_when_the_key_leaks` |
| AC-09 | A score 2 below the median of the last 3 runs, or a task failing twice after passing three times, is a regression: `compare` writes the summary with each task against the previous and last release runs, prints an `::error` and exits 1; fewer than 3 earlier runs make no call. A run with too few tasks to judge fails with "no verdict", and is no reference for later runs. Proof: `LiveEval.test_the_regression_rules`, `test_an_agent_that_loops_gets_no_green_run`, `test_runs_without_a_verdict_are_no_reference`, `test_a_run_that_may_not_start_is_not_green`, `test_the_comparison_always_runs_for_every_model_of_the_run`, `test_tasks_that_no_longer_run_are_named_for_as_long_as_they_dont`, `test_the_history_must_be_read`; `Phases.test_a_check_phase_that_dies_is_an_error`; `EvalTasks.test_what_the_agent_left_fails_its_task_and_never_the_run`; `EvalCap.test_a_task_stopped_with_a_normal_budget_fails`, `test_starved_tasks_are_out_of_the_score_and_counted_apart` |
| AC-10 | The `record` job, without the key, appends the results to the `eval-results` branch, creating it on the first run; the next run reads its history from there. Proof: actionlint, and the first two live runs |
| AC-11 | A first live run of each model, done by hand after merge once the `live-eval` environment and its secret exist, as `docs/testing/evals.md` "A run by hand" says, within the cap. Proof: its results on the `eval-results` branch |
| AC-12 | `docs/testing/release-test.md` requires a real model before a tag and says how the tester gets the key; a `Model: none` round can't clear a tag; `findings/README.md`'s header names the model; `docs/releasing.md` has the live eval step |
| AC-13 | `docs/testing/evals.md` lists the 24 tasks and describes the live job, the cap, the results, the regression rule and the settings to create; `docs/testing/README.md` has the rows for the evals, the live eval guard and both jobs (the testing docs check passes); the user guide and the agent's guide name `--max-cost` (`GuideTest`) |
| AC-14 | `product/decisions.md` has D-252 and Q263, with D-045, D-085 and D-137 marked amended; the roadmap's row is ticked |

## Out of scope

- The `effort` setting (spec 215). This spec leaves room for it in the results.
- Live evals on macOS or Linux arm64. Replays keep running there.
- Providers other than Anthropic in the live job.
- A test of `--max-cost`'s unpriced-request stop: a replay prices every reply alike, so no test reaches it; the code stops the run as for the limit.
- Running the live job on pull requests, from forks or from Dependabot.
- Posting results anywhere online: no issues, comments or badges from the job.
- Grading by a model (LLM-as-judge). Hidden checks stay the only score.
- Changing the agent, the prompt or compaction to raise the score. This spec measures; fixes come in later specs.

## Questions

Each choice below was the user's; all were answered on 2026-12-21 (D-252, Q263).


### Q-1. When does the live eval run?

| Option | What it means |
| --- | --- |
| A | Weekly (one night a week), plus by hand, plus on each push to a `release-*` branch |
| B | Nightly, plus by hand, plus on release branches |
| C | Only by hand, plus on release branches |
| D | Only on release branches |

Recommendation: **A**. A week bounds how long a regression goes unseen, at a quarter of nightly's cost; release branches always get a run.

Answer: **A**; answered by the user, 2026-12-21.

### Q-2. Which models run?

| Option | What it means |
| --- | --- |
| A | Sonnet 5.5 (`claude-sonnet-5-5`) every run; Opus 5.5 (`claude-opus-5-5`) on release branches and by hand |
| B | Sonnet 5.5 and Opus 5.5 every run |
| C | Sonnet 5.5 only |
| D | Sonnet 5.5, Opus 5.5 and Haiku 5.5 (`claude-haiku-5-5`) every run |

Recommendation: **A**. Sonnet is the default most users run and is cheaper; Opus before each release still shows the two apart.

Answer: **A**; answered by the user, 2026-12-21. Amended by the user 2026-12-21: the 5.6 models replace 5.5 (`claude-sonnet-5-6` every run, `claude-opus-5-6` too on release branches and by hand, at the 5.5 prices); Sonnet 5.5 and Opus 5.5 stay selectable by hand for a comparison run.

### Q-3. How large is the spend cap?

| Option | Per run, per model | Per month, all runs |
| --- | --- | --- |
| A | $5 | $40 |
| B | $10 | $80 |
| C | $3 | $25 |
| D | Another amount you name | |

Recommendation: **A**. The roadmap row asks for "well under $5" a run; $40 covers four weekly Sonnet runs and one release run with Opus.

Answer: **A, with a hard ceiling: "try not to go over $50 per month", so $40 a month is the planned budget and $50 a month the ceiling across all runs**; answered by the user, 2026-12-21.

### Q-4. How is the cap enforced?

| Option | What it means |
| --- | --- |
| A | `scripts/eval.py` only: it adds up each finished task's cost and starts no task whose worst case (its step limit and timeout) could pass what is left |
| B | A plus a new headless flag in `jharness`, `--max-cost USD`, that ends the turn (with an event) once the session's cost reaches it; `eval.py` gives each task what is left of the cap |
| C | B plus a spend limit on the Anthropic workspace that owns the key, set by you in the Anthropic console |

Recommendation: **C**. A alone can overrun inside one task; B stops a task mid-run; the console limit still holds if the script has a bug.

Answer: **C. You set the Anthropic console spend limit yourself; this spec builds A and B, the `--max-cost` flag and its event included**; answered by the user, 2026-12-21.

### Q-5. Where are the results kept?

| Option | What it means |
| --- | --- |
| A | On a dedicated `eval-results` branch: a job without the key appends each run's files; `master` gets a row in `docs/testing/evals.md` only at releases |
| B | As run artifacts and in the run's summary only (90 days); release rows copied into `evals/results/` by hand |
| C | A pull request to `master` after each run with the new results file |

Recommendation: **A**. History lasts and the month's spend can be counted from it, without pull request noise or pushes to `master`.

Answer: **A**; answered by the user, 2026-12-21.

### Q-6. What counts as a regression?

| Option | What it means |
| --- | --- |
| A | Score at least 2 tasks below the median of the last 3 runs of the same model, or a task that passed in each of the last 3 runs failing twice in a row |
| B | Any task that passed last run and fails now |
| C | Score below the last release's score for that model |
| D | Nothing is called a regression; the summary only shows the change |

Recommendation: **A**. One run of a real model is noisy (`rename-function` passed 7 of 8 and then 0 of 4, D-119); A ignores one-off failures and catches real drops.

Answer: **A**; answered by the user, 2026-12-21.

### Q-7. What happens on a regression?

| Option | What it means |
| --- | --- |
| A | The run fails (GitHub's failed-run notice reaches you) and the summary names the tasks; the next tag needs the regression fixed or explained in the release notes |
| B | The run fails and the summary names the tasks; nothing else |
| C | A warning annotation and a summary line; the run stays green |

Recommendation: **A**. A red run is the one signal already watched, and tying it to the tag stops a release from shipping a known drop unseen.

Answer: **A**; answered by the user, 2026-12-21.

### Q-8. How is the key protected in GitHub?

| Option | What it means |
| --- | --- |
| A | A `live-eval` environment holds the secret, limited to `master` and `release-*` branches; no approval per run |
| B | A, plus a required reviewer (you) who approves each run |
| C | A repository secret, as `NVD_API_KEY` is today |

Recommendation: **A**. Branch limits keep the key out of any other branch's workflow; an approval on every weekly run would mean runs wait for you.

Answer: **A**; answered by the user, 2026-12-21.

### Q-9. Which model does the release tester use?

| Option | What it means |
| --- | --- |
| A | A key you give for the round, from a workspace with its own low spend limit, exported in the test shell only (as `release-test.md` already allows) |
| B | A local model on the test machines (such as Ollama with a small coding model); no key |
| C | A key on one machine (Linux x86-64) and a local model on the other two |
| D | No model for the tester; the live eval job on the candidate counts as the model-backed step |

Recommendation: **A**. Step 4 checks what a user does with a real model on each target; a small local model often fails the tasks for its own reasons, and D tests no TUI.

Answer: **A**; answered by the user, 2026-12-21.

### Q-10. How many times does each task run per model?

| Option | What it means |
| --- | --- |
| A | Once |
| B | Twice; a task scores passed, flaky or failed |
| C | Three times; the score is the pass rate |

Recommendation: **A**. Q-6's rule over past runs handles noise at a third of C's cost; B or C can come later if A proves too noisy.

Answer: **A**; answered by the user, 2026-12-21.

### Q-11. How many tasks?

| Option | What it means |
| --- | --- |
| A | 20 (the six kept and 14 new) |
| B | 24 (the six kept and 18 new) |
| C | 30 (the six kept and 24 new) |

Recommendation: **B**. Enough for two to four tasks of each kind, and a Sonnet run likely stays under Q-3's $5.

Answer: **B (24 tasks)**; answered by the user, 2026-12-21.

### Q-12. What does the job upload from a public repository?

| Option | What it means |
| --- | --- |
| A | Results files, plus the session logs of failed tasks, as artifacts for 30 days |
| B | Results files only |
| C | Results files and every task's session log |

Recommendation: **A**. A failure needs its log to be understood; eval logs hold only the tasks' own code, and every upload is searched for the key first (AC-08).

Answer: **A**; answered by the user, 2026-12-21.

## Dependencies and assumptions

- Spec 051 (evals, D-085), spec 104 (release test, D-137, D-156), D-084 (cost per request), specs 204 and 205 (price tiers and cache prices, so costs are counted right).
- The `candidate-linux-amd64` artifact of `ci` runs (D-137).
- The repository's owner creates the `live-eval` environment, its branch rules and its `ANTHROPIC_API_KEY` secret, and sets the Anthropic workspace's spend limit (`docs/testing/evals.md`).
- Before spec 215, which records the effort the evals ran at.
- No new dependency. The binary gets one headless flag, `--max-cost`, and one event, `cost.limit_reached`.
