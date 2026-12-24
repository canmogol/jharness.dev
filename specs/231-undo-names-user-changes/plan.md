# Plan 231 — Undo names every change of yours

Spec: `spec.md` · Status: Draft · Created: 2026-12-24

## Approach

- D-044 already asks for this: undo stops when a file changed since the agent wrote it. No decision changes.
- Regression tests first, run red, through `Checkpoints`, the api and the agent loop.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or process type | Yes |
| II Host owns side effects | Undo stays in the host | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process | Yes |
| V Proxy | Unchanged | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Stricter: more changes are named before anything is written | Yes |
| VIII Events | No new action | Yes |
| IX Native first | Plain JDK APIs | Yes |
| X Tested | Each case has a test that failed first | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Every change the agent made, in order, and its moves | `Checkpoints` (`steps`; `moved`, called after the move happened), `HostApi` (`moveFile`, `writePlan`) |
| Where someone else's text is now | `OthersText`: goes through the undone turns' changes in order; hashes only, no file is read |
| Between turns, the note, the hint | `Checkpoints` (`restoreChecked`, `Restore`) |
| Tests | `CheckpointsTest`, `GitFileSafetyTest`, `HostApiCodeTest`, `UndoTest`; `UndoModelTest`, random sequences from fixed seeds |

## What can go wrong

| Case | Answer |
| --- | --- |
| Moves a → b → c, or a → b → a, in one turn | The text is followed, so only the file that holds it is named; text the target had of its own stays its own |
| A file moved in a later turn, its old name put back by hand | The new name still holds the text and is named |
| Two files that swap names in one rename | All texts leave before any arrives |
| A move or rename that fails half way and is put back | The text goes along only for a move that stayed; a rename of which neither name could be put back counts as one |
| A move whose old file can't be removed | Taken back only while both files hold just the moved text; else both stay and both count as holding it |
| An undo that stopped part way, run again | A file that holds the target text though the agent left another counts as restored |
| The user puts the text back by hand after the refusal | The same rule, so the browser can finish |
| The agent switched branches between the turns | The file's text differs from what it left: named |
| A turn whose change failed and recorded nothing | It left what it found |
| A denied file's name | Only its masked name is shown, in the hint and the note too |
| `/clear`, `/compact`, resume | Undo doesn't go back past them; unchanged |

## Checks

- [x] `mvn -pl jharness-sandbox,jharness-agent -am test` and the modules above them on Linux
- [x] The `spotbugs` and `lint` jobs' commands (shellcheck, actionlint and ruff are left to CI: no script or workflow changed)
- [ ] CI green, Linux and macOS

## Risks

| Risk | Response |
| --- | --- |
| Undo refuses where it ran before | Only when a text would be lost; the message gives both ways on |
