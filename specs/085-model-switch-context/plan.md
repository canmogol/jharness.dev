# Plan 085 — The context window follows /model

Spec: `spec.md`

## Approach

- **Event (AC-01).** `Session.switchModel` publishes `session.model_changed` after `loop.useProvider`, with `contextWindow` from `loop.context().window()`. `LogFormat` lists the field.
- **Status line (AC-02).** `StatusState.apply` reads `contextWindow` from `session.model_changed`, keeping the last one when it's absent.
- **Docs.** User guide (status line); D-118; Q129; roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | No change to what runs | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No api change | Yes |
| VII Safe by default | Display only | Yes |
| VIII Events | `session.model_changed` gains a field | Yes |
| IX Native first | No dependency | Yes |
| X Tested | `SwitchModelTest`, `StatusLineTest.aModelSwitchShowsTheNewWindow` | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets
