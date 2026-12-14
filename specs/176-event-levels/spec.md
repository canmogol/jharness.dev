# Spec 176 — One event level list, stamped by the host, and /follow all

Status: Draft · Phase: After v0.1 · Created: 2026-12-14

## Summary

The terminal's `/events` took `none`, `steps` or `all`; the browser view had two checkboxes, **details** and **every event**, and its own rules for which lines are routine. Both now use one list, `none · steps · details · all`, and neither classifies events: the host stamps every event's envelope with a `level`, the lowest choice that shows it, in one function (`EventLevel.of`), and both sides only compare it with their choice. The browser's View section gets an **Events** select in place of the two checkboxes. `/follow all` shows main and every subagent live in one terminal stream, each subagent's lines tagged, while the prompt stays live; Esc goes back to the main view. The terminal's `/follow` choices and the browser's **Agent** select offer the same set: main, each subagent, all.

## Roadmap items

- One event level list on both sides (`none · steps · details · all`), each event stamped with its `level` by the host; `/follow all` in the terminal; the browser's Events select (D-212, spec 176)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I set how much of the event stream I see with the same four words in the terminal and the browser, and both show the same events at each | User, 2026-12-14 |
| — | I watch the main agent and every subagent at once in the terminal, each line saying whose it is, and still type | User, 2026-12-14 |
| — | A tool reading the session log or the stream-json output knows which events are routine without its own rules | User, 2026-12-14 |

## Design

| Part | Choice |
| --- | --- |
| Levels | `none` (replies and what needs you), `steps` (the default: also the step lines), `details` (also each api call, permission decision and foreground process), `all` (every event, each as an event line too) |
| `level` field | In every event's envelope, after `type`: the lowest choice that shows the event, one of the four. `none` means shown at every choice (the user listed three values; without a fourth each side would have to recognise replies and questions itself) |
| One function | `EventLevel.of(agent, type, body)` in `jharness-events`; the bus calls it for every host, guest and plugin event; a guest can't set it (it is an envelope field) |
| Old logs | A line without a known `level` (a log from before this spec, a replay) gets one from the same function when it enters the browser's feed or the stream-json output |
| Filter | `shows(choice, level)`: the level's rank is at most the choice's; the TUI (`EventLevel.shows`) and the page (`jharnessShows`) both do only this. An unknown level counts as `all` |
| Which level | Table in `plan.md`; conditions on the body (a hook's outcome, a background process, a timed-out question) are part of the function |
| Terminal | `/events [none\|steps\|details\|all]`; Tab and `/help` list the four; `"ui": {"events": "details"}` too. At `details` the terminal adds a line per api call (`▸ api git: git status`), permission decision (`▸ allowed: … (read-only)`) and foreground process (`▸ git exited 0 in 15 ms`) |
| Browser | View section: **Events** select (none, steps, details, all; default steps) in place of **details** and **every event**; **thinking** stays a checkbox. Stored per browser as `jharness.events`; the old `jharness.details` = `on` reads as `details` once |
| Thinking | A separate toggle on both sides, as before |
| `/follow all` | Main and every subagent, live, in one terminal stream. Subagent lines start with their tag, `[sub-1]` or a custom agent's name, `[jack]`; main's lines are untagged, as on the main view and in the browser, so the conversation you're having reads as before and only other agents' lines are marked. A subagent's reply prints line by line with its tag, Markdown styled on its own (its code fences don't mix with main's); thinking streams for main only |
| Prompt | `/follow all` doesn't take the prompt: it works during a turn, the prompt keeps reading and lines go above it. Esc (or `/follow main`) goes back to the main view; Esc stops a running turn only when nothing is followed |
| Same set | `/follow` Tab offers `main`, each subagent (as today), `all`; the browser's Agent select lists `main`, each subagent (`sub-1`, or `jack (sub-1)`), `all` (the default). Plugin and dictation events are not agents there |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Every published event's JSON has a `level` in `none`, `steps`, `details`, `all`, set by `EventLevel.of`; a guest's own `level` is replaced; a line without one gets it in the browser feed and stream-json. |
| AC-02 | `/events` takes exactly `none`, `steps`, `details`, `all` (others print the usage); Tab and `/help` list the four; `ui.events` accepts `details`. |
| AC-03 | The terminal shows an event only when `EventLevel.shows(choice, level)`; at `details` it prints the api call, permission and foreground process lines; at `all` every event line. |
| AC-04 | The browser's View has an **Events** select with the four options, no details or every-event checkbox; it hides and shows lines by `jharnessShows` on the event's `level`, remembers the choice per browser and reads the old details setting. |
| AC-05 | Over one shared fixture stream, the terminal's filter and the browser's filter show the same events at each of the four levels. |
| AC-06 | `/follow all` shows every agent's lines, subagents tagged, main untagged; the prompt keeps reading meanwhile and during a main turn; Esc and `/follow main` return to the main view. |
| AC-07 | `/follow` Tab offers main, each subagent and all; the browser's Agent select offers main, each subagent and all. |
| AC-08 | The user guide (events, `/follow`, the viewer, the event envelope), README, `guide.md`, `docs/manual-checks.md`, D-212, Q223 and the roadmap say so; the tmux check (`--only events`) and viewer-check (`events`) pass. |

## Out of scope

- Hiding the agent's `js` blocks in the browser at `none` (the terminal does; the browser shows its replies whole).
- Saving `/events` to the settings file (it applies to the session, as before; `ui.events` sets the start).
- Switching, answering or interacting from `/follow all` (`/switch` and `/answer` do that).

## Dependencies and assumptions

- Specs 030, 068, 113, 126, 141, 152 and 174; no new dependency.
