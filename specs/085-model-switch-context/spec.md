# Spec 085 — The context window follows /model

Status: Done · Phase: After v0.1 · Created: 2026-12-03

## Summary

After `/model NAME` the status line showed the new model's name but kept the old model's context window: switching from a local model with 144K to Sonnet still showed `~8% of 144K`. The status line reads the window when it starts and at the end of each turn, and `session.model_changed` carried only the profile, provider and model. The event now carries the new window, and the status line uses it at once.

## Roadmap items

- The status line's context size follows `/model` at once (D-118)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | After I switch models, the status line shows how full the new model's context is | User report, 2026-12-03 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `session.model_changed` carries `contextWindow`: the window the loop counts against with the new provider (its own, the server's, or the fallback). `jharness log` shows it. |
| AC-02 | The status line's context item uses that window as soon as the event comes, so `/model sonnet` from a 144K model shows `of 200K` before any turn. An event without `contextWindow` keeps the last window. |
| AC-03 | Tests cover AC-01 and AC-02; the full build passes on Linux and macOS; docs: user guide, D-118, Q129, roadmap. |

## Out of scope

- **The token count after a switch.** It stays the last count, from the old model's tokenizer, until the new model answers; the item shows it as an estimate (`~`) only when it was one already.

## Dependencies and assumptions

- D-032, D-080, D-099.

## Open questions

None.
