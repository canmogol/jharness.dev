# Spec 126 — Routine step lines in the browser view are details

Status: Draft · Phase: After v0.1 · Created: 2026-12-09

## Summary

The browser view gives every approval, process exit and api call its own step line, so one `api.git` call shows four ("allowed: git log (read-only)", "git exited 0 in 15 ms", "git exited 0 in 11 ms", "git: git log"). A **details** checkbox under View, off by default, hides the routine ones, as the TUI does; everything that needs attention still shows.

## Roadmap items

- Browser view: routine lines (allowed decisions, exit 0, ok api calls) hidden as in the TUI, with a "details" checkbox to show them (D-161, spec 126)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I follow a turn in the browser without a line for every approval, exit and api call, and turn them back on when I need them | User, 2026-12-09 ("how do I turn these off?") |

## Mapping

What the TUI (`EventPrinter`, `/events steps`) shows for these events, and the browser view with **details** off.

| Event | TUI | Browser, details off |
| --- | --- | --- |
| `permission.decided`, allowed, no `by` | Nothing | Hidden |
| `permission.decided`, allowed after a question (`by`) | The question and its answer | Shown |
| `permission.decided`, denied | The question, or the step's error | Shown |
| `process.completed`, exit 0, foreground | Nothing (the step shows) | Hidden |
| `process.completed`, exit 1 with no output, foreground (nothing found: `git config --get-regexp` safety queries, `rg`) | Nothing | Hidden |
| `process.completed`, other non-zero, exit 1 with output, timed out or stopped | Nothing (the step's error, if any) | Shown |
| `process.completed`, background (`process`) | `p1 (npm) ended with exit code 0` | Shown |
| `api.call`, `ok` | Nothing | Hidden |
| `api.call`, other status | The step's error | Shown |
| `permission.asked` | The question | Shown |
| `loop.code`, `loop.result` | Step lines, the error | Shown |
| `file.changed` | The diff | Shown, with the diff |
| `subagent.started`, `subagent.completed` | Step lines | Shown |
| `context.compacted`, `todo.updated`, `hook.ran` (not `ok`) | Step lines | Shown |
| `model.error`, `model.retry`, `turn.completed`, `result` | Error, retry line, turn end | Shown |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The menu's View section has a **details** checkbox, off by default; the browser remembers it in local storage (`jharness.details`), on the watch link and the control link alike. |
| AC-02 | Off, the page hides an allowed `permission.decided` without `by`, a `process.completed` without `process`, not timed out, with exit 0 or exit 1 and no output, and an `api.call` whose status is `ok`. |
| AC-03 | Every other line in the mapping shows whatever the checkbox says. |
| AC-04 | On, the page shows today's full list. A change re-filters the lines already on the page, with no reload. |
| AC-05 | Events, the session log, **every event**, the TUI and the CSP don't change; no markup is built from event text. |
| AC-06 | `ViewerDetailsTest` covers AC-01 to AC-04; `viewer-check.mjs` checks the default, the toggle and the reload in Chromium, Firefox and WebKit. The user guide, manual checks, D-161, Q172 and the roadmap say so. |

## Out of scope

- A filter per event type.
- The TUI's `/events` levels.

## Dependencies and assumptions

- The browser view's menu (spec 115, D-150); `permission.decided`'s `by` (spec 120, D-154).

## Open questions

None.
