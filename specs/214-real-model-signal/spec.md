# Spec 214 — A real-model signal

Status: Draft · Phase: After v0.1 · Created: 2026-12-21 · Decision: — (one is added once the questions are answered)

## Summary

Every CI check replays recorded model replies. A change to the system prompt, compaction, prompt caching or a provider
can make real behaviour worse while every check stays green. The last recorded live eval is v0.0.3 (2026-12-06): 6/6 on
six small tasks, done in 2 to 4 steps each. Runs by hand on 2026-12-20 scored 6/6 again on Sonnet 5.5 and Opus 5.5, so
the tasks no longer tell models, prompts or changes apart. The release test's "with a model" step (step 4) was skipped
in all three rounds (`findings/v0.1.0-SNAPSHOT*.md`: "no key and no local model").

This spec gives the project a real-model signal in three parts:

1. Harder and more eval tasks, 20 to 30 in all, each with a hidden check and a replay.
2. A live eval job in GitHub Actions on one Linux target, with a hard spend cap, kept results and a visible drop in score.
3. A model-backed step in the release test that must pass before a tag.

Behaviour choices are asked before building (the user's rule, 2026-12-21). They are in [Questions](#questions).

## Roadmap items

- Harder eval tasks: multi-file changes, a failing build to diagnose, a larger repository and tasks that need several steps, so live runs separate models, prompts and changes (6/6 in 2–4 steps for every Sonnet 5.5 and Opus 5.5 run on 2026-12-20); each with a hidden check and a replay, a live run well under $5 (spec 214)
- New with this spec (added to the roadmap when it finishes): a live eval job with a spend cap; a model-backed release test step required before a tag.

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | As the maintainer, I learn within days, not at the next release, that a change made the agent worse with a real model | This spec |
| — | As the maintainer, I see which tasks a model, prompt or change fails, because the tasks are hard enough that not every run scores full marks | Roadmap row 214 |
| — | As the maintainer, a live run never spends more than a cap I set, whatever the model does | This spec |
| — | As the maintainer of a public repository, the API key can't be read by a fork, a pull request, the agent or a log | This spec |
| — | As a user, a release was used with a real model on a clean machine before it was tagged | D-045, D-137; US-6.3 |

## Design

The shape below is fixed by the scope. Each part a question decides is marked with its `Q-N`.

### 1. Tasks

| Kind | What the agent must do | How many (about) |
| --- | --- | --- |
| The six existing tasks | As today; kept so scores stay comparable with v0.0.2 and v0.0.3 | 6 |
| Multi-file change | A feature or fix that touches 3 or more files, such as a new field through model, parser, writer and tests | 3–4 |
| Failing build to diagnose | A Maven, Gradle or npm build that fails (a compile error two files from the cause, a failing test, a wrong version range); the agent runs the build tool, reads the output and fixes the cause | 3–4 |
| Larger repository | A repository of a few hundred files, where the code to change has to be found by search, not by listing | 2–3 |
| Multi-step | A task that needs reading, a change, a run and a second change after what the run shows | 2–3 |
| Compaction | A long task run with a low `compactAt`, so at least one compaction happens mid-task and the work must survive it | 1–2 |
| Subagents | A task whose prompt asks for subagents (two independent parts, or a review of the change), checked by the result and by the `agent.*` events | 1–2 |
| MCP | A task that needs a tool from a small stdio MCP server shipped with the task (in the eval home's settings) | 1 |
| Build tool | Covered by the failing-build tasks: Maven, Gradle and npm each at least once | — |

Rules for every task:
- `task.json`, `repo/`, `check/` (never shown to the agent) and `replay.jsonl`, as D-085 lays out.
- The check fails on the untouched repository (the runner already refuses one that passes).
- `scripts/eval.py BIN --replay` scores every task, in CI, on every target as today.
- No dependency is downloaded during the run other than what the job fetches first; the eval home's settings name the hosts a build tool may reach.
- The total size of `evals/tasks/` stays small enough for the repository (target: under 5 MB).
- A task records what it exercises (`tags` in `task.json`: `multi-file`, `build`, `compaction`, `subagents`, `mcp`, …), and the results group the score by tag.
- The number of tasks is Q-11.

### 2. The live eval job

| Piece | What it does |
| --- | --- |
| Workflow | A new `.github/workflows/live-eval.yml`. Triggers are Q-1. Never `pull_request` or `pull_request_target`: a fork or a pull request never gets the key |
| Target | `linux-amd64` on `ubuntu-24.04` |
| Binary | The `candidate-linux-amd64` archive of the newest green `ci` run of the commit, not a new build. On a release branch, that is the release candidate |
| Key | `ANTHROPIC_API_KEY` as a GitHub secret, set only in the one step that runs `scripts/eval.py`. Where it is stored and whether each run needs an approval is Q-8 |
| Home | A fresh eval home made by the job: one profile per model (Q-2) with its `price` (a live CI run without a price refuses to start, so the cap can be counted), `logBodies` off |
| Models | Q-2. Repeats per task: Q-10 |
| Spend cap | Per run and per month: amounts in Q-3, how it is enforced in Q-4 |
| Results | One results file per model per run, as `evals/results/` has today, plus `commit`, `trigger`, `capUsd` and `effort` (empty until spec 215). Where they are kept is Q-5 |
| Summary | The run's summary shows, per model: score, score by tag, cost, tokens, steps, and the change from the previous run and from the last release, task by task |
| Drop in score | What counts as a regression is Q-6; what happens then is Q-7 |
| Logs | What is uploaded from a public repository is Q-12. Anything uploaded or printed is first searched for the key's value; if found, the upload is dropped and the job fails, without printing the key |
| Permissions | The job that holds the key has `contents: read` only. Writing results (if Q-5 says so) is a separate job with no key |

### 3. The release test

- `docs/testing/release-test.md` gets a required step: the model-backed checks of step 4 (run the tests, fix a broken test in a Maven, Gradle, npm and Go project) with a real model.
- Which model the tester uses is Q-9.
- A round without that step can't clear a tag: the findings file's header names the model used, and "none" blocks the tag like an open `high` finding.
- The live eval job on the release branch's candidate must also be green before the tag.

### Constitution notes

| Article | Note |
| --- | --- |
| IV (processes) | Checks and build tools of the checks run in `scripts/eval.py`, outside the binary, as D-085 says. The agent's own builds go through `ProcessRunner` as always |
| V (network) | The binary's model calls and the agent's build tools go through the egress proxy; the eval home allows only the model host and the build tools' hosts |
| Secrets | The key reaches the binary through its environment only. `ProcessRunner` clears every child's environment, so builds the agent starts never see it |
| Events | No new action in the binary, unless Q-4 chooses a session spend limit (then it emits an event when it stops a turn) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `evals/tasks/` has the number of tasks Q-11 settles, the six existing ones among them, with at least: 3 multi-file, 3 failing-build (Maven, Gradle and npm each at least once), 2 larger-repository, 2 multi-step, 1 compaction, 1 subagents and 1 MCP task. Each has `tags`. Proof: a check in `scripts/eval.py --list` or a test of the task layout |
| AC-02 | Each new task's check fails on the untouched repository, and its replay passes: `scripts/eval.py BIN --replay` scores every task on every target in CI |
| AC-03 | Each new task's replay needs at least 4 steps; the compaction task's replay compacts at least once; the subagents task's replay starts at least one subagent; the MCP task's replay calls the server's tool. Proof: the replay run's events |
| AC-04 | Results group the score by tag, and carry `commit`, `trigger`, `capUsd` and `effort`; the summary compares each task with the previous run and the last release. Proof: a test of `scripts/eval.py` on a recorded results pair |
| AC-05 | The live eval workflow has only the triggers Q-1 settles. A lint check (`scripts/live-eval-check*`) fails if it gains `pull_request`, `pull_request_target`, a trigger from forks, or the key in more than one step's `env`. Proof: the check, and a test that feeds it bad workflows |
| AC-06 | The spend cap holds: with a fake priced provider (a stub server, no real model), a run whose tasks would pass the per-run cap stops before or at the cap as Q-4 says, records the tasks not run as `skipped: cap`, and the reported cost never exceeds the cap. A run that would pass the month's cap doesn't start. Proof: tests of `scripts/eval.py` against the stub |
| AC-07 | A live CI run with a profile without a `price` refuses to start. Proof: a test of `scripts/eval.py` |
| AC-08 | The key never leaves the step: the agent's JS and the children it starts (an `npm` script and a Maven build that print their environment) don't see `ANTHROPIC_API_KEY`; uploads and printed output are searched for its value, and a planted value fails the job without printing it. Proof: a replay test with a planted fake key, and the upload guard's own test |
| AC-09 | A drop in score is shown as Q-6 and Q-7 settle: a recorded results pair with a regression makes the job show it (summary row, annotation, failed run as chosen). Proof: a test of the comparison on recorded results |
| AC-10 | Results are kept as Q-5 settles, by a job with no key; the previous run's results are found for the comparison. Proof: the first two live runs |
| AC-11 | A first live run of the job is recorded for each model in Q-2, within the cap, as the new baseline row in `docs/testing/evals.md` |
| AC-12 | `docs/testing/release-test.md` makes the model-backed step required, names the model source Q-9 settles, and says a round with "Model: none" can't clear a tag; `findings/README.md`'s header format names the model |
| AC-13 | `docs/testing/evals.md` lists every task and describes the live job, the cap, the results and what a regression does; `docs/testing/README.md` gets rows for the live job and the lint check (the `lint` job's testing docs check passes) |
| AC-14 | `product/decisions.md` records the answers to the questions as a new decision, amending D-085 (where live scores come from), D-137 (the required model step) and D-045 (the live Claude run is now a recurring check) |

## Out of scope

- The `effort` setting (spec 215). This spec leaves room for it in the results.
- Live evals on macOS or Linux arm64. Replays keep running there.
- Providers other than Anthropic in the live job. A local model may serve the release tester if Q-9 says so.
- Running the live job on pull requests, from forks or from Dependabot.
- Posting results anywhere online: no issues, comments or badges from the job.
- Grading by a model (LLM-as-judge). Hidden checks stay the only score.
- Changing the agent, the prompt or compaction to raise the score. This spec measures; fixes come in later specs.

## Questions

Each choice below is the user's. The builder doesn't start until they are answered.

### Q-1. When does the live eval run?

| Option | What it means |
| --- | --- |
| A | Weekly (one night a week), plus by hand, plus on each push to a `release-*` branch |
| B | Nightly, plus by hand, plus on release branches |
| C | Only by hand, plus on release branches |
| D | Only on release branches |

Recommendation: **A**. A week bounds how long a regression goes unseen, at a quarter of nightly's cost; release branches always get a run.

### Q-2. Which models run?

| Option | What it means |
| --- | --- |
| A | Sonnet 5.5 (`claude-sonnet-5-5`) every run; Opus 5.5 (`claude-opus-5-5`) on release branches and by hand |
| B | Sonnet 5.5 and Opus 5.5 every run |
| C | Sonnet 5.5 only |
| D | Sonnet 5.5, Opus 5.5 and Haiku 5.5 (`claude-haiku-5-5`) every run |

Recommendation: **A**. Sonnet is the default most users run and is cheaper; Opus before each release still shows the two apart.

### Q-3. How large is the spend cap?

| Option | Per run, per model | Per month, all runs |
| --- | --- | --- |
| A | $5 | $40 |
| B | $10 | $80 |
| C | $3 | $25 |
| D | Another amount you name | |

Recommendation: **A**. The roadmap row asks for "well under $5" a run; $40 covers four weekly Sonnet runs and one release run with Opus.

### Q-4. How is the cap enforced?

| Option | What it means |
| --- | --- |
| A | `scripts/eval.py` only: it adds up each finished task's cost and starts no task whose worst case (its step limit and timeout) could pass what is left |
| B | A plus a new headless flag in `jharness`, `--max-cost USD`, that ends the turn (with an event) once the session's cost reaches it; `eval.py` gives each task what is left of the cap |
| C | B plus a spend limit on the Anthropic workspace that owns the key, set by you in the Anthropic console |

Recommendation: **C**. A alone can overrun inside one task; B stops a task mid-run; the console limit still holds if the script has a bug.

### Q-5. Where are the results kept?

| Option | What it means |
| --- | --- |
| A | On a dedicated `eval-results` branch: a job without the key appends each run's files; `master` gets a row in `docs/testing/evals.md` only at releases |
| B | As run artifacts and in the run's summary only (90 days); release rows copied into `evals/results/` by hand |
| C | A pull request to `master` after each run with the new results file |

Recommendation: **A**. History lasts and the month's spend can be counted from it, without pull request noise or pushes to `master`.

### Q-6. What counts as a regression?

| Option | What it means |
| --- | --- |
| A | Score at least 2 tasks below the median of the last 3 runs of the same model, or a task that passed in each of the last 3 runs failing twice in a row |
| B | Any task that passed last run and fails now |
| C | Score below the last release's score for that model |
| D | Nothing is called a regression; the summary only shows the change |

Recommendation: **A**. One run of a real model is noisy (`rename-function` passed 7 of 8 and then 0 of 4, D-119); A ignores one-off failures and catches real drops.

### Q-7. What happens on a regression?

| Option | What it means |
| --- | --- |
| A | The run fails (GitHub's failed-run notice reaches you) and the summary names the tasks; the next tag needs the regression fixed or explained in the release notes |
| B | The run fails and the summary names the tasks; nothing else |
| C | A warning annotation and a summary line; the run stays green |

Recommendation: **A**. A red run is the one signal already watched, and tying it to the tag stops a release from shipping a known drop unseen.

### Q-8. How is the key protected in GitHub?

| Option | What it means |
| --- | --- |
| A | A `live-eval` environment holds the secret, limited to `master` and `release-*` branches; no approval per run |
| B | A, plus a required reviewer (you) who approves each run |
| C | A repository secret, as `NVD_API_KEY` is today |

Recommendation: **A**. Branch limits keep the key out of any other branch's workflow; an approval on every weekly run would mean runs wait for you.

### Q-9. Which model does the release tester use?

| Option | What it means |
| --- | --- |
| A | A key you give for the round, from a workspace with its own low spend limit, exported in the test shell only (as `release-test.md` already allows) |
| B | A local model on the test machines (such as Ollama with a small coding model); no key |
| C | A key on one machine (Linux x86-64) and a local model on the other two |
| D | No model for the tester; the live eval job on the candidate counts as the model-backed step |

Recommendation: **A**. Step 4 checks what a user does with a real model on each target; a small local model often fails the tasks for its own reasons, and D tests no TUI.

### Q-10. How many times does each task run per model?

| Option | What it means |
| --- | --- |
| A | Once |
| B | Twice; a task scores passed, flaky or failed |
| C | Three times; the score is the pass rate |

Recommendation: **A**. Q-6's rule over past runs handles noise at a third of C's cost; B or C can come later if A proves too noisy.

### Q-11. How many tasks?

| Option | What it means |
| --- | --- |
| A | 20 (the six kept and 14 new) |
| B | 24 (the six kept and 18 new) |
| C | 30 (the six kept and 24 new) |

Recommendation: **B**. Enough for two to four tasks of each kind, and a Sonnet run likely stays under Q-3's $5.

### Q-12. What does the job upload from a public repository?

| Option | What it means |
| --- | --- |
| A | Results files, plus the session logs of failed tasks, as artifacts for 30 days |
| B | Results files only |
| C | Results files and every task's session log |

Recommendation: **A**. A failure needs its log to be understood; eval logs hold only the tasks' own code, and every upload is searched for the key first (AC-08).

## Dependencies and assumptions

- Spec 051 (evals, D-085), spec 104 (release test, D-137, D-156), D-084 (cost per request), specs 204 and 205 (price tiers and cache prices, so costs are counted right).
- The `candidate-linux-amd64` artifact of `ci` runs (D-137).
- You add the `ANTHROPIC_API_KEY` secret (and, for Q-4 C, the workspace limit) yourself; the builder gives the exact steps.
- Before spec 215, which records the effort the evals ran at.
- No new dependency in the binary. Option B or C of Q-4 adds one headless flag and its event.
