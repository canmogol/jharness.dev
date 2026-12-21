# Evals

Evals on real repo tasks (spec 051, D-085; spec 214, D-252): small repositories with a real bug, feature, build failure or question, each with a hidden check. They measure how well JHarness and a model finish coding tasks, and show when a change makes that worse. Every CI check replays recorded replies, so only a live run with a real model catches a prompt, compaction, caching or provider change that hurts real behaviour.

## Run

```
scripts/eval.py path/to/jharness --model claude                     # a live run with your settings and keys
scripts/eval.py path/to/jharness --model claude --max-cost 5 --label v0.1.0 --out evals/results/v0.1.0-claude.json
scripts/eval.py path/to/jharness --replay                           # the recorded solutions (CI)
scripts/eval.py path/to/jharness --tasks fix-pagination,add-median  # some tasks
scripts/eval.py --list                                              # the tasks and their tags
```

Each task:

1. Its `repo/` is copied to a fresh folder and committed with git.
2. The check runs on the untouched repo and must fail; otherwise the task is broken (exit 2).
3. The task gets a fresh home. A live run copies `settings.json`, `network.rules` and `secrets` from `--home` (default: your home), so your profiles and keys work; the task's own `settings` are merged in, and a trusted task's folder is marked trusted.
4. `jharness -p PROMPT --output json --mode accept-edits` runs there (a task's `mode` may say otherwise), with `--max-cost` when the run has a cap.
5. The task's `check/` is copied to `.eval/`, so the agent never saw it, and the check runs. A question's check reads the reply instead and expects no file changes. Checks get no environment variable whose name has `KEY`, `TOKEN`, `SECRET` or `PASSWORD` in it: they run the agent's code outside the sandbox.

It prints one line per task and a score, and exits 1 if any task fails or is skipped. `--out` writes the results with each task's tags, steps, time, tokens, cost (D-084, when the profile has a price), files changed, subagents and session id; the summary adds the score by tag. `--logs DIR` keeps the session logs of failed tasks (`--logs-all`: every task's), since each task's home is removed afterwards. `--replay` checks the tasks and the script, not a model; it always scores 24/24.

Options for live runs:

| Option | What it does |
| --- | --- |
| `--max-cost USD` | The whole run's cap. Each task runs with `jharness --max-cost` set to what is left, less `--reserve` (default $0.25), because the request that reaches a limit still counts. A task with nothing left is `skipped: cap`. The profile needs a `price`; without one the run stops with exit 2 |
| `--commit`, `--trigger`, `--label` | Recorded in the results: the binary's commit (default: this checkout's), what started the run (`manual`, `schedule`, `release`) and a label such as the version |

Checks need `git`, `javac`/`java` (JDK 17 or later) and `node`. They run on your machine, outside JHarness and its sandbox, so only run tasks you trust. A live run of the build tasks also needs Maven, Gradle and npm for the agent's own builds.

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

To add one, make `evals/tasks/NAME/` with `task.json`, `repo/`, `check/` and a `replay.jsonl` that solves it. `scripts/eval.py BIN --replay --tasks NAME` must pass, and `scripts/live-eval-test.py` checks the set: 24 tasks, at least 3 multi-file, 3 build (Maven, Gradle and npm), 2 large-repo, 2 multi-step, 1 compaction, 1 subagents and 1 MCP task besides the six baseline ones, and at least 4 code blocks in each new replay.

| `task.json` key | What it is |
| --- | --- |
| `title`, `prompt`, `check` | As before: `check` is a list of commands that must all exit 0, or `{"replyContains": [...], "unchanged": true}` |
| `tags` | What the task exercises: `baseline`, `multi-file`, `build`, `large-repo`, `multi-step`, `compaction`, `subagents`, `mcp`, `question` |
| `mode`, `timeout` | The permission mode (default `accept-edits`) and seconds (default 900) |
| `trusted` | The workspace is marked trusted, so the agent may run the project's tools (with `mode: auto`, without asking) |
| `settings` | Merged into the task's home `settings.json`; `${TASK}` is the task's folder (an MCP server shipped with the task) |
| `profile` | Merged into a live run's model profile, such as `{"contextWindow": 60000}`; a replay has no profile |
| `expect` | What a replay must show: `{"subagents": N}`, `{"events": {"context.compacted": N, "mcp.called": N}}`. A replay that misses it fails; a live run notes it in `expectMissed` and is scored by its check alone (D-085: outcomes, not paths) |

## The live eval job

`.github/workflows/live-eval.yml` (spec 214, D-252) runs the evals against Claude on `linux-amd64`.

| Part | What it does |
| --- | --- |
| When | Weekly (Monday 03:41 UTC), on each push to a `release-*` branch, and by hand (`gh workflow run live-eval --ref master`) |
| Models | Sonnet 5.5 (`claude-sonnet-5-5`) every run; Opus 5.5 (`claude-opus-5-5`) too on release branches, and by hand when chosen |
| Binary | The `candidate-linux-amd64` archive of a green `ci` run: the release branch's own commit (the job waits for its `ci` run), or `master`'s newest green push. The tasks and scripts come from that commit |
| Home | `evals/live-home/`: one priced profile per model (Anthropic's prices on 2026-12-21: $2 and $10 per million input and output tokens for Sonnet 5.5, $4 and $20 for Opus 5.5) and network rules that allow only the model's host and the build tools' registries |
| Spend | Each model's run is capped at $5 (`scripts/eval.py --max-cost`, so `jharness --max-cost` per task). A scheduled run starts only while the month has spent less than its planned $40; no run starts once the month reaches $50, and a run gets at most what is left below that. The month's spend is counted from the `eval-results` branch. One run at a time |
| Key | `ANTHROPIC_API_KEY`, a secret of the `live-eval` environment, which only `master` and `release-*` may use. It is set in one step's environment only. The workflow never runs for a pull request or a fork; `scripts/live-eval-check.py` in the lint job keeps it so |
| Leaks | Everything the run wrote is searched for the key's value before anything is kept; if it is found, the output is deleted, the job fails, and the key is never printed |
| Results | The job summary shows each model's score, cost, tokens, steps, score by tag, and each task against the previous run and the last release run. The results files and the failed tasks' session logs are an artifact for 30 days. A second job with no key and write rights appends the results files to the `eval-results` branch (`results/YYYY-MM/`) |
| Regression | A score at least 2 tasks below the median of the model's last 3 runs, on the tasks all four ran; or a task that passed in each of the 3 runs before failing in the last two. Fewer than 3 earlier runs: no call |
| Then | The run fails (GitHub's failed-run mail) and names the tasks, as `::error` annotations and in the summary. The next tag needs the regression fixed or explained in the release notes ([../releasing.md](../releasing.md)) |

Settings the job needs, made once by the repository's owner:

1. Settings → Environments → New environment `live-eval`.
2. Deployment branches and tags: Selected branches and tags; add `master` and `release-*`.
3. Environment secrets: add `ANTHROPIC_API_KEY`, from an Anthropic workspace with its own monthly spend limit (about $50) set in the Anthropic console.
4. No required reviewers (D-252, Q-8).

### A run by hand

The first run after merging, and any later one:

1. `gh workflow run live-eval --ref master` (Sonnet 5.5), or `gh workflow run live-eval --ref master -f models=claude-sonnet-5-5,claude-opus-5-5`.
2. `gh run watch` until it ends; the summary has the scores.
3. Add a row to the table below for a release, from the summary, with a link to the results file on the `eval-results` branch.

Without GitHub, with a key in the shell: `scripts/live-eval.py run BIN --home evals/live-home --models claude-sonnet-5-5 --left 5 --out target/live`, then `scripts/live-eval.py compare HISTORY target/live/*.json`.

## Scores

One row per release and model. Release runs come from the live eval job on the release branch; their files are on the `eval-results` branch. The two rows below are the hand runs before spec 214, on the six baseline tasks, with their files in `evals/results/`.

| Release | Date | Model | Score | Steps | Tokens | Cost | Results |
| --- | --- | --- | --- | --- | --- | --- | --- |
| v0.0.3 | 2026-12-06 | Claude Sonnet 5.5 (`claude-sonnet-5-5`) | 6/6 | 14 | 226,074 (152,257 read from the cache) | — (the profile had no price) | [v0.0.3-claude.json](../../evals/results/v0.0.3-claude.json) |
| v0.0.2 | 2026-12-05 | Claude Sonnet 5.5 (`claude-sonnet-5-5`) | 6/6 | 15 | 311,427 (220,591 read from the cache) | — (the profile had no price) | [v0.0.2-claude.json](../../evals/results/v0.0.2-claude.json) |
