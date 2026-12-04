# Plan 084 — Questions that wait for Enter, and CI runs once

Spec: `spec.md`

## Approach

- **Wake (AC-01).** `Tui.wakeForQuestion` runs on the asking turn's thread inside `Holds.waiting`, before the turn waits for its answer. It now loops every 10 ms while `answerNow` is set, the user talks to the main agent, and `TerminalPrompter.waitingToAsk()` (a held ticket neither let go nor cancelled) is true. When the prompt reads, it calls the `jharness-ask` widget once for that read; when the prompt isn't reading, the loop asks before its next read, or the next read is woken in turn. `takeQuestion` clears `answerNow`, which ends the loop.
- **Test (AC-02).** `Keys` records a wait that gives up, clears the rest of the script and returns end of input; `check()` throws an `AssertionError` naming it, and `TuiLiveTest` calls it after each test. A package-private `Tui.beforeRead` hook runs just before the prompt reads; `aQuestionWakesAPromptThatStartsLate` holds the read after the first message until the question is held, then 1 s more. The stricter keys showed one wait that had always expired silently (`aMessageDuringATurnIsQueued` waited for a reply that never comes); it now waits for the real one.
- **CI (AC-03).** `ci.yml`'s `push` trigger lists only `master`; `pull_request` and `workflow_dispatch` stay.
- **Docs.** D-117; Q128; roadmap; `docs/p3-gate.md`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | No change to what runs | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No api change | Yes |
| VII Safe by default | The question is still asked and answered the same way; only its wake changes | Yes |
| VIII Events | No new action; `question.waiting` and `question.wait_ended` as before | Yes |
| IX Native first | No dependency | Yes |
| X Tested | `TuiLiveTest.aQuestionWakesAPromptThatStartsLate`; every live test checks its keys | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets
