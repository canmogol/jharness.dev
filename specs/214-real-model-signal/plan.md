# Plan 214 — A real-model signal

Spec: `spec.md` · Status: Done (D-252) · Created: 2026-12-21

## Approach

- Read D-045, D-085, D-137, D-156, spec 051's runner (`scripts/eval.py`), the six tasks, `LiveLoopTest`,
  `LiveProvidersTest`, `nightly.yml`, `build.yml`'s replay step, `docs/testing/evals.md` and `release-test.md`, and the
  three release-test rounds' findings.
- Ask the twelve behaviour questions first (the user's rule, 2026-12-21); build only the answers (D-252).
- Make the spend limit hard where the money is spent: in the binary, before each model request, for every agent. The
  scripts only share out what is left.
- Write the tasks with a generator kept outside the repository, commit its output, and run every replay on the JVM build
  before CI runs them on the native binaries.
- No live model call while building: the cap, the budget, the comparison, the leak check and the workflow guard are
  tested with recorded replies and a stand-in binary. The first live run is done by hand after merge (AC-11).

## Design

| Piece | Where |
| --- | --- |
| The request gate | `AgentLoop.useRequestGate`/`requestGate`, checked at the top of each request loop and after a compaction; `SubagentRunner` gives each subagent its parent's gate; `Session.gateRequests` sets it |
| `--max-cost` | `Main`: the option and its checks, the price check before the session opens (`defaultPrice`), `watchCost` (sums `costUsd` from `model.completed`, records `cost.limit_reached`, closes the gate), `max_cost` in the result, no more delivery turns |
| Replay prices | `Main.open`: a `--replay` session prices replies like its profile when it has a price (`ReplayProvider.price`) |
| The event | `EventTypes`, `EventLevel` (shown at every level), `LogFormat`, `contracts/events/events.schema.json` |
| The runner | `scripts/eval.py`: tags, per-task homes (`make_home`), `settings`, `profile`, `trusted`, `expect`, `--max-cost`/`--reserve`, `--logs`, `--commit`, `--trigger`, `--list`, checks without keys (`check_env`) |
| The tasks | 18 new folders in `evals/tasks/`; the six get `tags` |
| The job's steps | `scripts/live-eval.py`: `spent`, `budget`, `run`, `compare`, `scan` |
| The guard | `scripts/live-eval-check.py` (a small block-YAML reader, failing on what it can't read) |
| The job | `.github/workflows/live-eval.yml` (`eval`, `record`); `evals/live-home/.jharness/`; the lint job runs the guard and `scripts/live-eval-test.py` |
| Docs | `docs/testing/evals.md`, `docs/testing/README.md`, `docs/testing/release-test.md`, `findings/README.md`, `docs/releasing.md`, `docs/user-guide.md`, the agent's `guide.md` and `README.md` (`scripts/sync-guide.py`), `evals/README.md`; D-252, Q263, D-045, D-085 and D-137 amended; the roadmap row |

### Rejected alternatives

| Option | Why not |
| --- | --- |
| The cap only in `eval.py`, between tasks | One task could spend without bound (Q-4) |
| Stopping the run with Esc (`interrupt`) when the limit is reached | Asynchronous, and it cancels the stream of the thread that published the reply; in a test one more request went after the limit. The gate is checked before every request instead |
| A YAML library for the workflow guard | No YAML parser is pinned for the lint job's Python; the workflow is written in the subset the guard reads |
| Results committed to `master` by the job | Pushes to `master` are refused (CLAUDE.md); a branch of its own keeps the history without pull requests |
| `workflow_run` after `ci` for release branches | It runs with secrets for runs a pull request started; the job polls for its commit's `ci` run instead |

## Regression runs

| Run | Result |
| --- | --- |
| `MaxCostTest` on master's `Main` | fails: `Unknown option: '--max-cost'` |
| `MaxCostTest#subagentsCountAndStopToo` with the stop done by `interrupt()` on another thread | 4 requests, not 3: a compaction's request reached the limit and the request after it still went. Hence the gate, checked before every request and again after a compaction |
| The 18 new tasks' checks on their untouched repositories | all fail (the runner refuses a task whose check passes) |
| `scripts/eval.py` on the JVM build, `--replay` | 24/24; `shipping-economy` failed until its check compiled through `-sourcepath` (the new class wasn't listed) |

## Review of PR #352

Reviewed at 8f23228a, depth deep. Each new test was run on 8f23228a first and failed there (17 Python cases; the three
new `MaxCostTest` cases on this branch's code with each change taken out).

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| F1 (high) the key leaks through the checks | `eval.py` split into a sessions phase (only jharness) and a check phase; the workflow's `eval` job holds the key and runs only the sessions; a `check` job on another runner, without it, runs the checks on the handed-on workspaces and session logs (no home, settings or key file); the scan finds base64, base64url, URL-encoded, hex and split forms | `live-eval-test.py` `test_the_checks_get_nothing_of_the_key` (a check reading every `/proc/*/environ` and every reachable file; with the key in its process tree it finds it, as the control shows), `test_scan_finds_the_key_in_every_common_form` |
| F2 (high) lost spend | A spend ledger written and synced as each task starts and ends; an unknown cost counts at the task's limit, a start without an end too; uploaded and recorded on every exit; a later model's cap comes from the ledger | `test_a_timed_out_task_counts_at_its_limit`, `test_a_task_that_never_ended_counts_at_its_limit_and_nothing_below_zero`, `test_a_profile_without_a_price_is_broken_and_its_spend_kept`, `test_a_leak_removes_the_sessions_and_keeps_the_spend`, `test_each_model_gets_what_the_ledger_leaves` |
| F3 (medium) time | The candidate in its own job (an hour at most); 300 s a task; `--time-budget` shared between the models; no task starts that can't end | `test_tasks_that_cant_finish_in_time_dont_start` |
| F4 (medium) the budget fails open | `budget` starts no run without the history, unless `git ls-remote` says the branch doesn't exist | `test_an_unreadable_history_starts_no_run` |
| F5 (medium) the guard's bypasses | Any other secret in the workflow, `secrets[`, `toJSON(secrets)` and `secrets: inherit` anywhere, and the environment named elsewhere are refused; the docs say the branch rule is the control | `test_the_reviewers_bypasses_fail`, `test_the_jobs_rights_and_environment` |
| F6 (medium) soft caps | The reserve is every request in flight at the profile's worst; the live profiles have a 100,000-token window, `maxTokens` 16,000 and one background subagent; the compaction's retry checks the gate; $45 handed out at most; the worst case written down in `evals.md` | `test_the_reserve_is_every_request_in_flight_at_its_worst`, `test_budget_keeps_the_plan_and_the_handout`, `MaxCostTest#aCompactionRetryWaitsForTheGate` |
| F7 (medium) the tests prove the stand-in | `RealBinary` drives a real jharness with `--replay --max-cost` (CI, every target); `MaxCostTest` covers an unpriced reply (replay lines may say `"unpriced": true`) and the gate after a compaction | `RealBinary.test_a_real_run_stays_within_its_cap`, `MaxCostTest#anUnpricedReplyStopsTheRun`, `MaxCostTest#noRequestFollowsACompactionThatReachedTheLimit` |
| F8 (low) shortcut checks | `gradle-missing-resource` copies the project's resources with another greeting; `npm-test-script` runs `npm test` and needs both tests run | `test_a_hard_coded_greeting_fails_the_gradle_task`, `test_npm_test_must_really_run_the_tests` |
| F9 (low) threat model | B12 and T-71 in `docs/testing/threat-model.md` | `ThreatModelTest` |

### Second deep review

Reviewed at b4d5267c, depth deep. Each new case was run on b4d5267c's scripts first and failed there.

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| R1 (medium) a check's file blocks the spend | The `record` job saves the spend in a step of its own, first, `if: always()`, from the keyed job's ledgers alone; the results follow in a later step. `sanitize` checks every field it keeps (type, finite, not negative, below 10^15, no `NaN` or `Infinity`, at most 100 tasks, no task twice) and drops a malformed file with its reason, never an error; `compare` reports one and fails. The checks write to a folder of their own; only `MODEL.json` of each of the run's models (the keyed job's `models` output) is copied on, compared, uploaded and recorded | `test_sanitize_drops_a_malformed_file_and_never_raises`, `test_results_are_read_by_name_one_per_model`, `test_the_workflow_records_spend_first_and_on_its_own` |
| R2 (medium) the guard's line regex | `live-eval-check.py` reads every workflow with a strict block-YAML reader (it fails on anchors, aliases, tags, merge keys, repeated keys, flow-form jobs and unclosed quotes); a job's `environment` is read in its scalar and mapping forms, case-insensitively; an environment built by `${{`, or written other than plainly, fails; secrets read any way but `secrets.NAME` inside an expression (`secrets.*`, `join(secrets…)`, `format(…, secrets)`) are wide | `test_the_environment_and_secrets_in_any_form_fail` |
| R3 (low) a subagent on a dearer profile | `reserve_for` takes the worst request of every profile the run can reach (its own and every one in `models`), times the requests in flight; a reachable profile without a price stops the run. Chosen over trimming `evals/live-home` to the run's model: a task's own settings can add profiles, and the evals should keep measuring what a subagent's model choice does. The cost: a Sonnet run's tasks share $2.72 of the $5, as an Opus run's do | `test_a_dearer_profile_a_subagent_may_pick_sets_the_reserve`, `test_the_reserve_is_every_request_in_flight_at_its_worst` |
| R4 (low) spend counted low (superseded by S1 and S3: the missing-marker ledger is gone; a pending reservation stays instead) | A task without a known cost, or one that never ended, counts at its limit plus its reserve (the ledger's `start` line carries `reserveUsd`). The keyed job's `Eval` step writes a `started` marker into the spend folder and the job reports the step's outcome; when that step wasn't skipped and the spend download fails or lacks the marker, the `record` job writes a ledger that counts the run at the full $45 handout and fails, so no further run starts that month until someone replaces it with the real ledgers (fail closed; documented in `evals.md`) | `test_a_timed_out_task_counts_at_its_limit_and_reserve`, `test_a_task_that_never_ended_counts_at_its_limit_and_reserve_and_nothing_below_zero`, `test_spend_is_recorded_or_the_run_counts_at_the_handout` |

### Third deep review

Reviewed at 2940bec0, depth deep: R2, R3 and R4 hold, R1 partly. The spend recording is rebuilt around a reservation
rather than patched. Each new case was run on 2940bec0's scripts first and failed there.

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| S1 (medium) a check rewrites the spend artifact before it is recorded | A new `reserve` job (no key, before `eval`) checks the budget and pushes `spend/MONTH/STAMP-RUN-pending.jsonl`, counting the run at what `left` gives it (at most $45); if the push fails, nothing else runs. A `record-spend` job needing only `reserve` and `eval` downloads the spend by the upload step's `artifact-id`, never by name, and replaces the pending file with the ledgers when the download succeeded and the `started` marker is this run's; otherwise it leaves the pending file and fails. `check` needs `record-spend`, so no model-written code runs before the spend is recorded. The missing-marker $45 ledger is gone | `test_a_run_is_reserved_at_its_handout_before_the_key_is_used`, `test_the_real_spend_replaces_the_reservation_or_it_stays`, `test_the_workflow_reserves_first_and_records_spend_before_any_check` |
| S2 (low) a called workflow isn't checked | The guard fails on any job-level `uses:` but `./.github/workflows/NAME.yml` that exists there (and so is checked like every workflow) | `test_a_called_workflow_must_be_a_local_one_that_is_checked` |
| S3 (low) a record job that never finishes | The pending file counts at full value in `budget()` (a start line without an end) and its reason names it; a person clears it by hand (`evals.md`, "A pending reservation") | `test_a_run_is_reserved_at_its_handout_before_the_key_is_used` |

The local live run on 2940bec0 found one more: Opus 5.6's last task was left $0.04 after the reserve, started, stopped
after one request and was scored as a fail (23/24).

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| C1 (low) a task started with almost nothing left counts as a fail | A task left less than `--min-task` (default $0.25, about two typical requests) is `skipped: cap` without running; a task whose run ends with `stopReason` `max_cost` is `capped`: neither a pass nor a fail, out of the score, the tags and the regression rules, counted in `summary.capped` and shown in the live job's summary. The $5 cap and the reserve are unchanged | `test_a_task_with_too_little_left_is_skipped_not_started`, `test_a_task_its_limit_stopped_is_capped_not_failed` |

The user, 2026-12-22: an Opus run is capped at $8 (D-252 amended), since the reserve over every reachable profile left a $5 Opus run about $2.72 for its tasks; Sonnet stays at $5, the $45 handout and $50 ceiling stay. `live-eval.py run` gives each model `min(per_model(model), what is left)`; `test_an_opus_run_is_capped_at_8_and_others_at_5`.

### Fourth deep review

Reviewed at 0fb341c7, depth deep. Each new case was run on 0fb341c7's scripts and workflow first and failed there.

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| T1 (medium) "Re-run failed jobs" uses the key without a reservation | `reserve` outputs its `github.run_attempt`, and `eval` starts only when that is the current one; the guard holds the condition. In such a re-run `record-spend` touches no reservation and fails with what to do. Reservation, ledger, marker and artifact names carry the attempt; a reservation file is created, never overwritten | `test_a_rerun_never_touches_another_attempts_reservation`, `test_rerunning_all_jobs_reserves_anew`, `test_the_key_job_needs_this_attempts_reservation`, `test_the_workflow_reserves_first_and_records_spend_before_any_check` |
| T2 (medium) a looping agent's run is green | One threshold, two thirds of the run's tasks: a run with fewer passed or failed, or fewer in common with its 3 references, fails with "no verdict"; an earlier run is a reference only if it ran that many. A task stopped by its limit fails if it was given $1 or more. A run that didn't start, or left a model out, fails too: green always means a verdict | `test_an_agent_that_loops_gets_no_green_run`, `test_runs_without_a_verdict_are_no_reference`, `test_a_task_stopped_with_a_normal_budget_fails`, `test_the_regression_rules`, `test_a_run_that_may_not_start_is_not_green` |
| T3 (low) `skipped: cap` in the score, `capped` out | Both are out of the total and the tags, and counted apart. `eval.py` exits 1 unless every task passed | `test_starved_tasks_are_out_of_the_score_and_counted_apart` |
| T4 (low) a refused branch leaves a reservation | `candidate`'s first step refuses a ref other than `master` and `release-*`. An environment that refuses for another reason still leaves the reservation: the key's use is unknown | `test_a_branch_the_environment_refuses_stops_before_the_reservation` |
| T5 (low) `MIN_RUN` $0.50 | Gone: `min_run` is the reserve from the profiles plus `eval.py`'s `MIN_TASK`, $2.53 today | `test_a_model_starts_only_with_enough_for_one_task` |
| T6 (low) letter case and quotes in the guard | Secrets, the key's name and contexts are matched in any case; any job-level `secrets:` that isn't a mapping is refused, however `inherit` is written | `test_secret_names_in_any_case_fail` |
| T7 (low) records | D-252, the roadmap row, `docs/testing/README.md` and AC-06 say $2.28 for both and $5 or $8; stale test names in AC-06, AC-07 and AC-09 corrected | — |

Rejected: letting `record-spend` or a re-run reserve again for the failed jobs (more states in the reservation, for what
"Re-run all jobs" already does); a separate job for the re-run message (`record-spend` always re-runs with `eval`).

### Fifth deep review

Reviewed at 7fb0a871, depth deep: T1 and the reservation hold. Each new case was run on 7fb0a871's code first and failed there.

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| U1 (medium) green with no verdict when a check phase dies | `compare` goes through the run's models, not the files it finds, and always runs: a model without readable results fails by name. `checks` fails unless `eval.py` exits 0 or 1 and left results; `run` fails on any exit but 0. In `eval.py`, a check that can't run on the agent's workspace fails that task, and output that isn't UTF-8 is read anyway | `test_a_check_phase_that_dies_is_an_error`, `test_a_sessions_phase_that_dies_is_an_error`, `test_what_the_agent_left_fails_its_task_and_never_the_run`, `test_results_are_read_by_name_one_per_model`, `test_the_comparison_always_runs_for_every_model_of_the_run` |
| U2 (medium) one timed-out task starves the run, and the reason hides it | The results carry what each task counted; the missing verdict's reason names the task that took the most, the amount, and why its cost isn't known. The counting is unchanged (below) | `test_a_timed_out_task_counts_at_its_limit_and_reserve` |
| U3 (low) tasks after a loop never run again, unseen | The second regression rule counts a task that didn't run to an end like a failed one; tasks that passed when they last ran are named, in the summary and as a warning, for as long as they don't run | `test_the_regression_rules`, `test_tasks_that_no_longer_run_are_named_for_as_long_as_they_dont` |
| U4 (low) an unread history taken for a first run | The `History` step clones the branch, and any failure is an error, since `reserve` has just pushed it; `compare` gives no verdict without the history | `test_the_history_must_be_read` |
| U5 (low) review labels in comments | Replaced by their reasons, in a commit of their own | — |
| U6 (low) the pull request's description | Brought up to date | — |

U2's counting stays because no simple rule both helps and never undercounts. A limit per task doesn't help: a killed task
also counts its $2.28 reserve, and the next task needs $2.28 kept back again, so $5 is used up after one timeout. Counting
what the session log had recorded plus the reserve is safe but leaves the same sum: it would save an Opus run ($8), not a
Sonnet one ($5). What would work is a time limit inside jharness, closing the request gate `--max-cost` already has before
`eval.py`'s timeout, so that the run ends by itself and reports its real cost.

## The 5.6 models

The user, 2026-12-21: Claude Opus 5.6 and Sonnet 5.6 came out at the 5.5 prices and replace 5.5 in the live job; 5.5
stays selectable by hand. Two things 5.6 changes:

| Change | What this spec does |
| --- | --- |
| A request that turns thinking off gets a 400 | Nothing to do: JHarness sends no thinking setting, and no eval profile sets one (`test_the_reserve_is_every_request_in_flight_at_its_worst` checks the profiles) |
| With fallbacks on, a safeguard may send a request on to an older model | The Anthropic provider keeps `message_start`'s model; `model.completed` carries it as `answeredBy` when it isn't the requested one (or a dated form of it); the eval results and the job's summary name it. `ProvidersTest#anthropicNamesAnotherModelThatAnswered` and `test_results_name_another_model_that_answered` failed before the change |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary or runtime; the scripts are maintainer and CI tools | Yes |
| II Host owns side effects | The limit lives in host code; the agent's JavaScript can't see or change it | Yes |
| III Untrusted | No isolate, policy, engine or context change; a limit is added, none removed | Yes |
| IV No shell | No new process type. Checks run in `eval.py`, outside the binary (D-085); the agent's builds and the MCP server go through `ProcessRunner` and the sandbox | Yes |
| V Proxy | No new network path in the binary; the live home allows only the model host and the build registries | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | `--max-cost` is opt-in and only stops work; an unpriced request stops the run rather than going uncounted; the key stays in one step, never with forks or pull requests, and is kept from checks | Yes |
| VIII Events | `cost.limit_reached`, host-stamped, in the registry and the contract | Yes |
| IX Native first | No dependency, no reflection; the flag is picocli's, as the others | Yes |
| X Tested | `MaxCostTest` (seen failing on master), `scripts/live-eval-test.py` (20 cases with a stand-in binary), the replays in CI on every target | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Checks

- [x] `mvn -B -ntp -pl jharness-events,jharness-agent,jharness-cli,jharness-testkit -am test`
- [x] `python3 -I scripts/live-eval-test.py`, `scripts/live-eval-check.py`, `scripts/testing-docs-check.py`, `scripts/action-pins.py`
- [x] `ruff check scripts/*.py scripts/demo/*.py`, `actionlint`
- [x] `scripts/eval.py BIN --replay` on the JVM build: 24/24
- [ ] The first live run of each model (AC-11), by hand after merge
- [x] CI green
