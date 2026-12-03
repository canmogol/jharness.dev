# Plan 083 — Code that didn't run

Spec: `spec.md`

## Approach

- **Detection (AC-01).** `JsBlocks.unrun(reply)` returns null when `find` has a block. Otherwise it walks the fenced blocks as `find` does: a body matching `\bapi\.\w+\(` returns "a code block with no js label" or "a code block marked LABEL, not js". The text outside blocks is checked line by line against `CODE_LINE`: a line starting with `const|let|var NAME = …api.NAME(`, `api.NAME(`, `await api.NAME(` or `JSON.parse(api.NAME(`, which returns "code outside a code block".
- **Correction (AC-02).** In `AgentLoop.runTurn`, when there is no block and `nudged` is false, `unrun` decides. A reason sets `nudged`, publishes `loop.nudged` and adds the user message `UNRUN_PREFIX + reason + UNRUN_NOTE`; the loop continues without counting a step. This comes before the stop hook.
- **Events and UI (AC-03).** `EventTypes`, `LogFormat`; a dim TUI line on `loop.nudged`.
- **Docs.** User guide; D-116; Q127; roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | Nothing runs that the model didn't send in a js block | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No api change | Yes |
| VII Safe by default | The model is asked; nothing runs on a guess | Yes |
| VIII Events | New `loop.nudged` | Yes |
| IX Native first | No dependency | Yes |
| X Tested | `JsBlocksTest.unrunCode`, `AgentLoopTest.codeThatDidntRunGetsOneCorrection`, `proseAboutCodeEndsTheTurn`, `TuiTest.nudgedLine` | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets
