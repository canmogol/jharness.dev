# Tasks 214 — A real-model signal

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-21

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.
The user answered the twelve questions on 2026-12-21 (D-252).

## Group 1 — The spend limit in the binary
- [x] T001 `MaxCostTest`: the limit, under it, subagents, no price, the flag's checks; fails on master (AC-06, AC-07)
- [x] T002 `AgentLoop` request gate, shared with subagents; `Session.gateRequests` (AC-06)
- [x] T003 `Main --max-cost`: checks, price check, `watchCost`, `max_cost`, no delivery turns after it; replay priced like the profile (AC-06, AC-07)
- [x] T004 [P] `cost.limit_reached` in `EventTypes`, `EventLevel`, `LogFormat` and the events contract (AC-06)

## Group 2 — The runner and the tasks
- [x] T005 `scripts/eval.py`: tags, per-task homes, `settings`, `profile`, `trusted`, `expect`, `--max-cost`, `--reserve`, `--logs`, `--commit`, `--trigger`, `--list`, checks without keys (AC-03, AC-04, AC-06, AC-07)
- [x] T006 18 new tasks with checks and replays; tags on the six (AC-01, AC-02, AC-03)
- [x] T007 Every replay on the JVM build: 24/24 (AC-02, AC-03)

## Group 3 — The live eval job
- [x] T008 `scripts/live-eval.py`: `spent`, `budget`, `run`, `compare`, `scan` (AC-06–AC-09)
- [x] T009 `scripts/live-eval-check.py` (AC-05)
- [x] T010 `scripts/live-eval-test.py`: runner, tasks, budget, regression, summary, leak and guard cases with a stand-in binary (AC-01, AC-03–AC-09)
- [x] T011 `.github/workflows/live-eval.yml` (`eval`, `record`), `evals/live-home/`; the lint job runs the guard and its cases (AC-05, AC-10)

## Group 4 — Release test and docs
- [x] T012 `release-test.md`, `findings/README.md`, `releasing.md`: a real model before a tag; the live eval step (AC-12)
- [x] T013 [P] `evals.md` (tasks, options, the job, settings to create, a run by hand), `docs/testing/README.md`, `evals/README.md`, the user guide and the agent's guide (`--max-cost`), `README.md` synced (AC-11, AC-13)
- [x] T014 D-252, Q263, D-045, D-085 and D-137 amended; the roadmap row (AC-14)

## Group 5 — Checks
- [x] T015 Module tests (`events`, `agent`, `cli`, `testkit`), ruff, actionlint, action pins, testing docs check (AC-01–AC-14)
- [x] T016 CI green
- [x] T017 After merge, by hand: the `live-eval` environment and secret (the user), then the first live run of each model (AC-10, AC-11). Done: [run 51155387229](https://github.com/canmogol/jharness.dev/actions/runs/51155387229), 2026-12-22, build 2ff7fc57: Sonnet 5.6 24/24 ($1.29), Opus 5.6 24/24 ($2.60)

## Group 6 — Review fixes (PR #352)
- [x] T018 Tests first, failing on 8f23228a: phases, scan forms, ledger, time, budget, reserve, guard bypasses, task checks, `RealBinary`, `MaxCostTest` cases (AC-03–AC-09)
- [x] T019 F1: sessions and checks apart; the `check` job without the key; the scan's encodings (AC-08)
- [x] T020 F2, F3, F4: the spend ledger on every exit; time budget; fail-closed history (AC-06, AC-07, AC-10)
- [x] T021 F5: the guard refuses other secrets, built names and the environment elsewhere (AC-05)
- [x] T022 F6, F7: the reserve, the live profiles, the gated compaction retry, $45 handed out; `RealBinary` in CI (AC-06)
- [x] T023 F8, F9: the two checks; B12 and T-71 (AC-02, AC-13)
- [x] T024 CI green after the fixes

## Group 7 — The 5.6 models (the user, 2026-12-21)
- [x] T025 Sonnet 5.6 weekly, Sonnet 5.6 and Opus 5.6 on release branches and by hand; 5.5 kept in the `models` input; both 5.6 profiles in `evals/live-home`; no thinking setting in any profile (AC-05, AC-06)
- [x] T026 The answering model: `ProvidersTest#anthropicNamesAnotherModelThatAnswered` and the eval case first, failing; `message_start`'s model as `answeredBy`; results name it (AC-04)
- [x] T027 Q-2's answer, D-252 and Q263 amended; the lead's master a71c698b rows and files in `evals/results/` (AC-13, AC-14)
- [x] T028 CI green after the 5.6 changes

## Group 8 — Second deep review (PR #352, at b4d5267c)
- [x] T029 R1: spend recorded first and on its own; total `sanitize`; results read by name, one per model (AC-06, AC-07)
- [x] T030 R2: the guard reads the workflows as YAML; the environment in any form; every wide secrets read (AC-05)
- [x] T031 R3: the reserve at the worst reachable profile (AC-06)
- [x] T032 R4: unknown spend at limit plus reserve; a lost spend artifact counts $45 and fails the record job (AC-06, AC-10)
- [x] T033 CI green after the second review's fixes

## Group 9 — Third deep review (PR #352, at 2940bec0)
- [x] T034 S1, S3: the `reserve` job and its pending file; `record-spend` by artifact id before `check`; pending counted in the budget and cleared by hand (AC-06, AC-07, AC-10)
- [x] T035 S2: the guard refuses a called workflow that isn't a local, checked one (AC-05)
- [x] T036 C1: `--min-task` skips a task with too little left; a task its limit stopped is `capped`, out of the score (AC-06, AC-09)
- [x] T037 Opus runs capped at $8, Sonnet at $5 (the user, 2026-12-22); D-252 amended (AC-06)
- [x] T038 CI green after the third review's fixes

## Group 10 — Fourth deep review (PR #352, at 0fb341c7)
- [x] T039 T1: the key only with a reservation of the same run attempt, held by the guard; attempts in the names; a re-run's message (AC-05, AC-06)
- [x] T040 T2, T3: no green run without a verdict; references with one; a task stopped with a normal budget fails; starved tasks out of the score (AC-09)
- [x] T041 T4, T5: the ref checked before the reservation; the least a model starts with, computed (AC-06)
- [x] T042 T6: the guard in any letter case and quoting (AC-05)
- [x] T043 T7: D-252, the roadmap, the testing docs, the threat model and the spec match the code (AC-13, AC-14)
- [x] T044 CI green after the fourth review's fixes

## Group 11 — Fifth deep review (PR #352, at 7fb0a871)
- [x] T045 U5: review labels in the live eval files replaced by their reasons
- [x] T046 U1, U4: a verdict on every model of the run, or red; the history must be read; what the agent left fails only its task (AC-09)
- [x] T047 U2, U3: the reason names the task that took the cap; tasks that no longer run count and are named (AC-09)
- [x] T048 The re-run message and `evals.md` say when a held reservation blocks the next attempt (AC-06)
- [x] T049 U6: the pull request's description

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T006, T010 |
| AC-02 | T006, T007 |
| AC-03 | T005, T006, T007, T010 |
| AC-04 | T005, T010 |
| AC-05 | T009, T010, T011, T039, T042 |
| AC-06 | T001, T002, T003, T004, T005, T008, T010, T039, T041, T048 |
| AC-07 | T001, T003, T005, T008, T010 |
| AC-08 | T008, T010 |
| AC-09 | T008, T010, T040, T046, T047 |
| AC-10 | T011, T017 |
| AC-11 | T013, T017 |
| AC-12 | T012 |
| AC-13 | T013, T043 |
| AC-14 | T014, T043 |
