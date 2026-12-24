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
| The mark goes with a move | `Checkpoints` (a new method, called after the move happened), `HostApi` (`moveFile`, `writePlan`) |
| Between turns, the note, the hint | `Checkpoints` (`restoreChecked`, `Restore`) |
| Tests | `CheckpointsTest`, `HostApiCodeTest`, `UndoTest` |

## What can go wrong

| Case | Answer |
| --- | --- |
| Moves a → b → c, or a → b → a, in one turn | The mark goes along with the text, so only the file that holds it is named; a mark the target has of its own stays |
| A move or rename that fails half way and is put back | The mark goes along only for a move that stayed; a rename of which neither name could be put back counts as one |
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
