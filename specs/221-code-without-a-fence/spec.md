# Spec 221 — Code without its opening line

Status: In progress · Phase: After 0.0.4 · Created: 2026-12-25

## Summary

A model sometimes writes its JavaScript without the opening ```` ```js ```` line, so nothing runs. In a live eval run the turn then ended as `done` after 0 steps. Spec 083 sends one reminder; this spec runs the clear case, reminds twice, and doesn't call a turn done whose code never ran.

| Reply | Now | After |
| --- | --- | --- |
| JavaScript, then a closing ```` ``` ```` with no opening line | One reminder, then `done` | It runs as code |
| Other code that didn't run (spec 083: no label, another label, plain lines) | One reminder, then `done` | Up to two reminders, then `no_action` |
| An answer without code | `done` | `done` |

## Roadmap items

- A reply that lacks only its opening js line runs as code; up to two reminders; a turn whose code never ran ends with `no_action` and headless exit 1

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When the model forgets the js line, the agent still does what I asked, or says that it didn't | User, 2026-12-21; spec 083 |

## Design

| Piece | What it does |
| --- | --- |
| What runs without its opening line | The reply has exactly one fence line, a bare closing one, and it is the last line with text. The code starts at the first line that starts like code: a call of the `api` or of a saved function (`fn.NAME(`), a declaration, a comment or a control statement. Above it there may be only lines that read as words (two or more, with code only in backticks) or a lone `js`; anything else might be a statement the run would leave out. The code calls the `api` or a saved function |
| When it doesn't parse | The run fails with its syntax error and the model corrects it, as for any block |
| Everything else | Stays a reminder: an unlabelled or `ts` block might be an example (D-116). When a bare fence closes no block, or a line of code ends in one, any call outside the blocks counts, so code that lost its opening line is never taken for the answer |
| What counts as a call | A method in `api.d.ts` or a saved function (`fn.NAME(`, not `fn.apply`, `call`, `bind` or `toString`), outside comments and inline code. It counts in a block with any label but another language's or format's (`python`, `json`, `diff`, `hook`…): an answer may show the user's own `api.get(…)`, and a hook draft names calls |
| Permissions | Unchanged: every `api` call is decided as in a js block |
| Reminders | Two a turn, no steps. They count again from the start after a block has run |
| `no_action` | The turn's stop reason when the last reply still holds code that didn't run after the reminders. The result says so; `jharness -p` exits with 1. A plain answer, as to `jharness -p "explain this file"`, stays `done` with exit code 0, whether code ran in the turn or not (user, 2026-12-25) |
| Where it shows | Terminal, browser viewer, `jharness log`, headless JSON, subagent results (`api.d.ts`). With `-p`, automatic turns (`agent.autoTurns`) stop on it; in the terminal they go on, as after `error` and `max_steps` |
| Events | `loop.code` gets `fence: "missing"` for such a run; `loop.nudged` gets `attempt`; `turn.completed` and `subagent.completed` may have `no_action` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A reply of JavaScript that ends with a bare closing fence and has no opening one runs, with or without prose above it, and its result goes to the model |
| AC-02 | Prose that ends with a stray fence, an unlabelled block, a `ts` block, code with no call of the `api` or a saved function, and code below a line that may be a statement don't run |
| AC-03 | Code that didn't run gets up to two reminders a turn; after a run they count from the start. An answer that shows the user's own `api`, another language or a hook gets none |
| AC-04 | A turn whose last reply still holds code that didn't run ends with `no_action`, in a subagent too; an answer without code ends with `done` |
| AC-05 | `jharness -p` exits with 1 on `no_action` and says why, in all three output formats |
| AC-06 | The events have the new fields and pass their schema; the terminal and the viewer show both cases |
| AC-07 | The user guide, `docs/api.md` and D-116 say it |

## Out of scope

- Running an unlabelled block, or one of another label.

## Dependencies and assumptions

- Amends D-116 (one reminder, "running anything else" rejected): agreed by the user on 2026-12-21 and 2026-12-25, recorded as D-265 with this spec. No new dependency.
