# Plan 181 — Model-based tests and a TLA+ model

Spec: `spec.md` · Status: Done · Created: 2026-12-20

## Approach

- Write the model first, as plain Java beside the test, and a check that the model keeps the TLA+ invariants on many
  random runs of its own (`theModelKeepsTheInvariants`).
- Drive the real thing at the level a user does: keys into a live `Tui` (its read loop, key widgets, queue, worker and
  prompter), a real `Session` with isolates and the subagent runner. Only the model provider is fake, and it answers
  only when the test says, so each step ends where every agent waits on the model or the user.
- Compare after every step; wait for the comparison to hold, with a 30 s limit per step, never a sleep.
- Each mismatch is either a model error (fix the model) or a bug: a regression test that fails first, then the fix.
- The TLA+ model mirrors the Java one. Each bug fix gets a constant that switches it off and a config that must fail, so
  the property that tells the flows apart can't go vacuous.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new process or runtime in the product; TLC runs only in CI and from a script | Yes |
| II Host owns side effects | No change to where side effects happen | Yes |
| III Untrusted | No isolate, policy or limit change; Esc still cancels the context, only while its turn runs | Yes |
| IV No shell | No process started; the script runs only in CI and locally | Yes |
| V Proxy | No network in the product; the CI job downloads a pinned jar and checks its SHA-256 | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No approval, trust or secret change; a question still takes one answer (the tests check a second is refused) | Yes |
| VIII Events | No new action; the tests read the session's own events | Yes |
| IX Native first | No dependency added to any module | Yes |
| X Tested | Each bug has a regression test that failed before its fix | Yes |
| XI Spec first | This spec; every task names its AC | Yes |

## Design

| Piece | Where |
| --- | --- |
| Model, runs, fixed sequences | `jharness-cli/src/test/java/dev/jharness/cli/SessionFlowModelTest.java` |
| Fake model | `jharness-cli/src/test/java/dev/jharness/cli/GatedModel.java` |
| Keys | `jharness-cli/src/test/java/dev/jharness/cli/KeyFeed.java` |
| Esc after a user's turn | `jharness-cli/src/main/java/dev/jharness/cli/Tui.java` (`work`) |
| Esc just after an answer | `Tui.escStopsMainTurn`, `KeyWidgets.escKey`, `Talking.answer`, `EscWatcher` (`escWhileStopping`) |
| Esc's late interrupt | `jharness-agent/src/main/java/dev/jharness/agent/AgentLoop.java` (`interrupt`, `turn`); `InterruptRaceTest` |
| TLA+ | `tla/SessionFlow.tla`, `tla/SessionFlow.cfg`, `tla/SessionFlowBefore.cfg`, `tla/SessionFlowLateEsc.cfg` |
| TLC | `scripts/tlc-check.sh`; `.github/workflows/ci.yml` job `tla` |
| Docs | `docs/testing/model-based-tests.md`, `docs/testing/README.md`, `product/decisions.md` (D-217, Q228), `product/roadmap.md` |

## Proof runs

Linux x86-64, 8 CPUs, Java 25 (Oracle GraalVM 25.0.5.1).

| Run | Result |
| --- | --- |
| `escOnAUsersTurnStartsNoAutomaticTurn` before its fix | failed: an automatic turn ran after Esc (the seeded run's failure) |
| `escRightAfterAnAnswerStopsTheTurn` before its fix | failed: the turn still waited for the model after Esc |
| `InterruptRaceTest` before its fix | failed: the queued turn ended with `error` |
| The three, after the fixes | pass |
| Seed 7784462625500570298 before the fixes | failed 5 of 5 runs at the same step |
| Seed 5857210218774724105 before the `AgentLoop` fix | failed at step 17; passes after |
| 200 seeds of 24 steps in one run (default base seed), after the fixes | 200 of 200 passed, 212 s (about 1 s a sequence) |
| 200 seeds of 40 steps, base seed `-Djharness.seed=181` | 200 of 200 passed, 220 s |
| Default run (12 seeds, the four fixed sequences, the model check) | 14.5 s in `mvn verify` |
| TLC, `SessionFlow.cfg` | 16,140 distinct states, no error, about 8 s; the whole script about 10 s |
| TLC, `SessionFlowBefore.cfg`, `SessionFlowLateEsc.cfg` | `EscStops` and `EscOwnTurn` violated in under a second, with the same steps the seeded runs found |

## Checks

- [x] `mvn -B -ntp verify -pl jharness-agent,jharness-cli -am` (Checkstyle, Error Prone, tests; 15 minutes)
- [x] SpotBugs on the touched modules
- [x] `ArchitectureTest`
- [x] `shellcheck -S warning scripts/tlc-check.sh`, `actionlint`, `action-pins.py`, `testing-docs-check.py`
- [x] `scripts/tlc-check.sh`
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A step that settles slowly on a loaded runner | 30 s per step; a step that never settles fails with both states, not a hang |
| The model is wrong, not the code | Each mismatch is read against the code and the specs first; the model's own invariants are checked on 2,000 random runs |
| The default run's time in every `JVM tests` job | 12 sequences, about 15 s; more seeds by property |
| TLC's state space grows with the model | The bounds in the cfg; three subagents and `autoTurns` 2 took 44 s, so the CI bounds stay small |
