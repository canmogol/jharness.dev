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
