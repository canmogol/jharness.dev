# Spec 181 — Model-based tests and a TLA+ model

Status: Done · Phase: After v0.1 · Created: 2026-12-20

## Summary

The session flow (main turns, questions, the prompt's queue, Esc and subagents) has many states that run at once on
several threads: the prompt reads while a turn runs, a question takes the prompt, background subagents finish and start
automatic turns, and Esc can arrive at any point. Example tests cover the paths someone thought of. This spec adds a small
model of the allowed states and steps, checked two ways:

1. Seeded JUnit runs make random sequences of steps from a seed and run them against the real terminal UI and session,
   comparing the real state with the model's after every step.
2. A TLA+ model of the same flow, with its invariants and liveness properties, checked by TLC in CI.

The runs found three bugs, each fixed test-first: Esc on a user's turn started an automatic turn at once; Esc just after
an answer was dropped; and Esc's late interrupt failed the queued message's turn with an error.

## Roadmap items

- Model-based tests of the turn, question, queue, Esc and subagent flow as seeded JUnit tests, and a TLA+ model of it checked by TLC in CI (D-217, spec 181)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | As a maintainer, I want a sequence of steps nobody wrote down to fail a test when the session leaves its allowed states, so races show before a user hits them | Testing plan 158–183, 2026-12-15 |
| — | As a user, Esc stops what is running now, and nothing else: not the message I queued, and the agent doesn't go on by itself right after | Found by this spec |

## Design

| Piece | What it is |
| --- | --- |
| Model | `SessionFlowModelTest.Flow`: the main agent (idle, waiting for the model, on a question, running a foreground subagent), the queue, the automatic-turn count, each subagent's state, the turns' prompts and stop reasons. Steps: `TYPE`, `MAIN_DONE`, `MAIN_ASK`, `ANSWER_YES`, `ANSWER_NO`, `ANSWER_BROWSER`, `SPAWN_BG`, `SPAWN_FG`, `FG_DONE`, `ESC`, `SUB_DONE`, `SUB_ASK`, `SUB_ANSWER`, `STOP` |
| System under test | A live `Tui` (xterm, its read loop on a thread) and a `Session` on the real agent loop, isolates, subagent runner and terminal prompter. Keys go in through `KeyFeed`, which blocks until the test types |
| Fake model | `GatedModel`: each agent's call waits until the test answers it; cancel and interrupt end it as a real stream's would. Subagents share it through `forAgent`, each under its own name. It publishes the events `ReplayProvider` does |
| Each step | The test picks an allowed step from the seed, does it to the real session, applies it to the model, and waits (`Await.until`) until the observed state equals the model's and the terminal reads again. A question's answer is tried a second time and must be refused |
| End | `/exit`; then no model call waits, no subagent runs, every turn ended, every typed message went once, in order |
| Seeds | From `Tries.seed()` (`-Djharness.seed`); `-Djharness.flow.runs`, `-Djharness.flow.steps`; `-Djharness.flow.seed=S` reruns one. A failure prints the seed, the steps, both states and the screen |
| TLA+ | `tla/SessionFlow.tla` with the same steps; Esc in two parts (cancel, then the interrupt). Invariants, an action property for Esc, liveness for messages, turns and subagents. `tla/SessionFlow.cfg` bounds it to about 16,000 states |
| TLC in CI | `scripts/tlc-check.sh`: tla2tools.jar v1.8.0 downloaded once, its SHA-256 checked every run, cached by version; the model must pass, and `SessionFlowBefore.cfg` and `SessionFlowLateEsc.cfg` (the flow before each Esc fix) must fail on `EscStops` and `EscOwnTurn`. Job `tla` in `ci.yml` |

### Bugs found and fixed

| Found by | Bug | Fix |
| --- | --- | --- |
| Seed 7784462625500570298, step 6 | Esc on a turn of the user's while a background subagent's reply waited: the worker took the waiting reply and started an automatic turn at once, so the agent went on right after the user stopped it. Spec 054 stopped the chain only for Esc on an automatic turn | `Tui.work`: an interrupted turn of the user's sets the automatic-turn count to `agent.autoTurns`, as an interrupted automatic turn does; the user's next message resets it |
| Seed 7784462625500570298, step 17 | Esc typed just after a question's answer, while the prompt came back: the question's Esc watcher read it and did nothing (`() -> {}`), and once stopping it drops every Esc | `Talking.answer`: its watcher's Esc stops the main turn (`Tui.escStopsMainTurn`, the Esc key's own action), also while the watcher stops (`EscWatcher`'s new `escWhileStopping`); only a lone Esc acts, so an arrow or an Alt key (an Esc with a byte right behind it) doesn't stop the turn |
| Seed 5857210218774724105, step 17 | Esc on a turn with a message queued: cancelling the model call ended the turn, the queued message's turn started on the same worker thread, and Esc's thread interrupt, sent after the cancel, landed in it and failed it with an error | `AgentLoop.interrupt` notes the turn it is for (a generation that goes up as each turn starts and ends) and marks the turn interrupted, cancels its model call and stops the block and the thread only while that turn still runs, each checked under the turn lock |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `SessionFlowModelTest` has a model of the flow with the steps above, picks each step from the seed among the steps the model allows, and runs it against a live `Tui` and `Session` with `GatedModel`; after every step the observed state (busy, queue, waiting model calls, the question asked, held questions, subagent statuses, delivery pending, main turns' prompts and stop reasons) equals the model's |
| AC-02 | A failure names the seed and the command that reruns it (`-Djharness.flow.seed=S`), the steps, the model's and the real state, and the screen's tail; `-Djharness.flow.runs` and `-Djharness.flow.steps` change the run; the base seed comes from `-Djharness.seed` |
| AC-03 | No sleep and no retry: every wait is `Await.until` on the state or a blocking queue; `ArchitectureTest`'s sleep rule passes; 200 seeds in a row pass locally, timed in the plan |
| AC-04 | Each bug the runs found has a regression test that fails without its fix and passes with it: `escOnAUsersTurnStartsNoAutomaticTurn`, `escRightAfterAnAnswerStopsTheTurn`, `InterruptRaceTest` |
| AC-05 | `tla/SessionFlow.tla` models the same flow with `OneTurn`, `NeverTwice`, `NeverLost`, `QueueOnlyWhileBusy`, `AnsweredOnce`, `FgInsideTurn`, `NothingAfterClose`, `AutoCapped`, `EscOwnTurn`, the action properties `EscStops` and `FgEndsWithTurn`, and the liveness properties `EverySent`, `TurnsEnd`, `SubsEnd`; TLC finds no error with `SessionFlow.cfg` in under a minute |
| AC-06 | `scripts/tlc-check.sh` downloads tla2tools.jar v1.8.0 and refuses a jar whose SHA-256 differs; `SessionFlowBefore.cfg` and `SessionFlowLateEsc.cfg` must fail on `EscStops` and `EscOwnTurn`, else the script fails; it passes `shellcheck -S warning` |
| AC-07 | CI job `tla` in `ci.yml` runs the script with the jar cached by version; every `uses:` is pinned to a full SHA with its version; `actionlint` and `action-pins.py` pass |
| AC-08 | `docs/testing/model-based-tests.md` describes the model, the steps, the seeds, the TLA+ properties, the bugs found and what isn't modelled; `docs/testing/README.md` has its rows and the `tla` job; `testing-docs-check.py` passes; D-217 and Q228 are recorded and the roadmap row is ticked |

## Out of scope

- `/switch`, `/follow` and talking to a subagent: their own prompt and Esc paths; the next candidates for the model.
- A controllable clock and scheduler: spec 183.
- Questions of a foreground subagent, `always` answers, compaction, `/model` and hooks during a turn.

## Open questions

| ID | Question | Default meanwhile |
| --- | --- | --- |
| Q-1 | Should Esc pressed just as a question comes up (while its Esc watcher drains the keys typed before it) stop the turn too? Those keys go to the next prompt as text (spec 154), and an Esc among them is dropped | Unchanged; a window of a few milliseconds |
| Q-2 | Should the seeded runs also run in the nightly with many more seeds (for example 500)? | 12 sequences of 24 steps in every `JVM tests` job, about 15 s |

## Dependencies and assumptions

- No new dependency in any module. TLC (tla2tools.jar, MIT) runs only in CI and locally from the script, never in the build.
- The CI job uses the runner's preinstalled Java and the already pinned `actions/checkout` and `actions/cache`.
- Production changes in `jharness-agent` (`AgentLoop`) and `jharness-cli` (`Tui`, `KeyWidgets`, `Talking`, `EscWatcher`), each after its regression test failed.
