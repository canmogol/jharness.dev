# Spec 110 — TUI waiting line

Status: Draft · Phase: After v0.1 · Created: 2026-12-08

## Summary

While JHarness waits for a model, only the faint status line says so (`waiting for the model 3s`). An animated line above the status line makes it visible:

```
⠹ sonnet is thinking · 14s · Esc stops
```

It says what is waited for (thinking, running code, running a build tool), for how long, and how to stop it. It goes as soon as text streams.

## Roadmap items

- TUI waiting line: an animated line above the status line says what the agent waits for, with the time and how to stop it (D-144, spec 110)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | While I wait for the model, I can see at a glance that it is working and for how long | User, 2026-12-08 ("only the status bar shows that we are waiting … maybe an animation"; "I like the example. Do it like that.") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | After a request goes out, a row above the status line shows `⠹ PROFILE is thinking · 14s · Esc stops`, the spinner moving about 8 times a second and the time counting. |
| AC-02 | `running code` while the agent's JavaScript runs, `running EXECUTABLE` while a foreground tool runs (background processes don't count), `waiting to retry` after `model.retry`; each phase's own time. |
| AC-03 | It goes when text streams (and thinking text, when `ui.thinking` is `show`), while a question waits for the user, and when the run or turn ends. Only the agent the prompt talks to counts (`/switch`). |
| AC-04 | The prompt takes typing while it animates; the status line stays the last row, and a row of waiting questions (spec 068) stays right above it, with the waiting line above that; nothing is left on screen after it goes. |
| AC-05 | `"ui": {"waitingLine": false}` turns it off; dumb terminals and `-p` never show it; without UTF-8 the spinner is `| / - \`. |
| AC-06 | The user guide, `docs/manual-checks.md`, D-144, Q155 and the roadmap say so. |

## Out of scope

- A line for background subagents (the status line counts them).
- Showing the line above the prompt instead of below it (see D-144).

## Dependencies and assumptions

- JLine's `Status` area (spec 042) and the row of waiting questions (spec 068).

## Open questions

None.
