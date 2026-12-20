# Model-based tests and the TLA+ model

The session flow as a small model of its states and steps, checked two ways (spec 181, D-217): seeded JUnit runs drive
the real terminal UI and session through random sequences of steps, and TLC checks a TLA+ model of the same flow.

| Check | What it runs | Where |
| --- | --- | --- |
| `SessionFlowModelTest` | Random step sequences from a seed against the live `Tui`, `Session`, agent loop, subagent runner and terminal prompter, the real state compared with the model's after every step; fixed sequences for each bug it found | jharness-cli, `JVM tests`, every target |
| `InterruptRaceTest` | Esc's late interrupt held until the next turn runs, as on a busy machine; a late Esc neither cancels nor marks the next turn | jharness-agent, `JVM tests`, every target |
| `scripts/tlc-check.sh` | TLC on `tla/SessionFlow.tla`: every invariant and property holds; the flow before the spec's fixes breaks them | `ci.yml`'s `tla` job, every PR |

## The flow

The main agent is idle, waits for the model, waits on a question, or runs a foreground subagent. Each background
subagent waits for its model, waits on a held question, finished (its reply waiting for a main turn), had its reply
delivered, or was stopped.

| Step | What the test does | Model |
| --- | --- | --- |
| `TYPE` | Types `message N` and Enter at the prompt | A turn starts with it, or it waits in the queue while a turn runs |
| `MAIN_DONE` | The main agent's model replies with text | The turn ends; the queue goes next as one message, else an automatic turn if a reply waits and `agent.autoTurns` allows it, else idle |
| `MAIN_ASK` | The model's code writes a file | The question takes the prompt |
| `ANSWER_YES`, `ANSWER_NO` | Types `y` or `n` and Enter | The code goes on to the model |
| `ANSWER_BROWSER` | Answers through the prompter's browser path | As above; a second answer is refused |
| `SPAWN_BG`, `SPAWN_FG` | The model's code calls `api.spawnAgent`, in the background or not | A subagent waits for its own model; the main agent waits for a foreground one |
| `FG_DONE` | The foreground subagent's model replies | Its reply is the code's result |
| `ESC` | Types Esc | The turn stops, its foreground subagent with it; the queue goes next; no automatic turn starts until the user writes again |
| `SUB_DONE`, `SUB_ASK`, `SUB_ANSWER` | A background subagent's model replies, writes a file (held question), or the browser answers it | Finished replies start an automatic turn when the main agent is idle; a turn delivers them |
| `STOP` | Types `/stop sub-N` | Stopped; its reply starts no turn |

After every step the test waits (`Await.until`, never a sleep) until the real state is the model's: whether a main
turn runs, the queue, whose model call waits, the question asked in the terminal, each subagent's status, whether a reply
waits for delivery, and the main turns started and ended with their prompts and stop reasons. The model gives no reply
of its own: `GatedModel`, the test's fake model, answers each agent's call only when the test says, so every step ends
where each agent waits on the model or the user and the run is the same every time. At the end, `/exit`: no model call
waits, no subagent runs, every turn that started ended, and each typed message went to the model exactly once, in order,
unless `/exit` dropped it from the queue.

## Seeds

```sh
mvn -B -ntp -pl jharness-cli -am test -Dtest=SessionFlowModelTest -Dsurefire.failIfNoSpecifiedTests=false
```

| Property | Default | What it sets |
| --- | --- | --- |
| `jharness.seed` | `Tries.DEFAULT_SEED` | The base seed, as for the property tests |
| `jharness.flow.runs` | 12 | Sequences per run |
| `jharness.flow.steps` | 24 | Steps per sequence |
| `jharness.flow.seed` | none | Runs only this sequence: the seed a failure printed |

A failure prints the seed, the steps, the model's state and the real one, and the screen's last lines. Rerun it with
`-Djharness.flow.seed=S`, then add the steps as a fixed sequence beside the others once the bug is fixed.

## The TLA+ model

`tla/SessionFlow.tla` has the same states and steps. Esc has two parts there, as in the code: it cancels the model
call, which ends the turn, and its interrupt of the turn's thread lands after.

| Property | Kind | Holds that |
| --- | --- | --- |
| `OneTurn` | invariant | At most one main turn runs |
| `NeverTwice`, `NeverLost` | invariant | A typed message goes to the model once, and waits in the queue until then; only `/exit` drops it |
| `QueueOnlyWhileBusy` | invariant | A message waits only while a turn runs |
| `AnsweredOnce` | invariant | A question gets one outcome: an answer or a stop |
| `FgInsideTurn`, `FgEndsWithTurn` | invariant, action | A foreground subagent runs only inside its parent's turn and stops with it |
| `NothingAfterClose`, `AutoCapped` | invariant | Nothing runs after `/exit`; automatic turns stay under the cap |
| `EscOwnTurn` | invariant | Esc stops only the turn it was for |
| `EscStops` | action | Esc returns to idle, unless messages typed meanwhile go next (a user turn, never an automatic one) |
| `EverySent`, `TurnsEnd`, `SubsEnd` | liveness | Every typed message reaches the model, every turn ends, every background subagent ends, unless the session ended |

Liveness assumes the model eventually answers without code and the user eventually answers questions; typing, Esc,
`/stop` and `/exit` need no fairness. The bounds in `tla/SessionFlow.cfg` (three messages, two background subagents,
`autoTurns` 1) give about 16,000 states, checked in about ten seconds. `scripts/tlc-check.sh` runs it, then
`SessionFlowBefore.cfg` and `SessionFlowLateEsc.cfg`, the flow before each fix, which must break `EscStops` and
`EscOwnTurn`. It needs Java 11 or later; it downloads tla2tools.jar v1.8.0 once into `~/.cache/jharness-tla` and refuses
a jar whose SHA-256 differs.

```sh
scripts/tlc-check.sh
```

## Bugs found

| Seed | Bug | Fix | Regression test |
| --- | --- | --- | --- |
| 7784462625500570298, step 6 | Esc on a turn of the user's while a background subagent's reply waited started an automatic turn at once | Esc stops the automatic turns after any turn it stopped, as after an automatic one (`Tui`) | `escOnAUsersTurnStartsNoAutomaticTurn`; TLC: `SessionFlowBefore.cfg` |
| 7784462625500570298, step 17 | Esc typed just after a question's answer, before the prompt read again, was read by the question's Esc watcher and dropped | That watcher's Esc stops the main turn, also while it stops; only a lone Esc, not an arrow or Alt key (`Talking`, `EscWatcher`) | `escRightAfterAnAnswerStopsTheTurn`, `EscWatcherTest` |
| 5857210218774724105, step 17 | Esc on a turn with a message queued behind it: the queued message's turn started on the same thread, and the Esc's late thread interrupt failed it with an error | The interrupted mark, the model cancel and the thread interrupt reach the turn only while the turn they were for still runs (`AgentLoop`) | `InterruptRaceTest`; TLC: `SessionFlowLateEsc.cfg` |

## Not modelled

| Left out | Why |
| --- | --- |
| `/switch`, `/follow`, talking to a subagent | Their own prompt and Esc paths; the next candidates for the model |
| Questions of a foreground subagent, `always` answers | `always` changes later questions; a foreground question goes through the same prompter as the main agent's |
| Compaction, `/model`, checks and hooks during a turn | Each runs inside a turn's step and is tested in its own spec |
| Keys typed while a question's Esc watcher holds the terminal | Come back as text in the next prompt by design (spec 154, D-190); the runs wait for the prompt before typing |
