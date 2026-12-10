# Plan 131 — Agent cards in the browser view

Spec: `spec.md` · Status: Draft · Created: 2026-12-10

## Approach

- `SubagentRunner`: each `Run` keeps `current` (its latest `api.call` summary) and `replyLine` (its last reply's first line). A bus subscriber sets `current` from the `api.call` events the subagent already emits; a start, continuation, talk or finish clears it; `finish` and `talk` set `replyLine`. `Info` and `Session.Subagent` carry both; `list()` gives the held question as `current` while it waits, and nothing once it ends. `cardLine` and `firstLine` make them one line of at most 200 characters without control or format characters.
- `BrowserControl.panels`: each agent row adds `current` and `reply`. `durationMs` (already sent, and live while it runs) gives the elapsed time.
- `app.js`: top-level `jharnessElapsed`, `jharnessAgentLive`, `jharnessAgentOrder` and `jharnessAgentCard` turn a row into plain strings; the panel builds a card from them with `el()` (`textContent`). The panel rebuilds when anything but `durationMs` changes; each card's clock updates from each poll and ticks each second while it runs. "more" shows where the task overflows its two lines, measured after a render, when the panel opens and when it resizes (`ResizeObserver`).
- `app.css`: the card, the pill and the clamp, after the existing rules, with the theme's variables only.
- Tests: `ViewerAgentCardsTest` runs the card functions in GraalJS; `BackgroundSubagentTest` covers `current` and `replyLine`; `TuiBrowserControlTest` the new fields; `viewer-check.mjs` runs a live session in tmux with a finished and a waiting subagent and checks the cards through the control link.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; resource files and two classes change | Yes |
| II Host owns side effects | Nothing new runs on the host | Yes |
| III Untrusted | No sandbox change; a subagent's summaries and reply reach the page as capped, cleaned text | Yes |
| IV No shell | No process (the manual check runs tmux and browsers, as the other checks do) | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Text set with `textContent` only; control and format characters dropped on the host; CSP unchanged | Yes |
| VIII Events | No new action or event; `current` is derived from `api.call` events | Yes |
| IX Native first | Resources already registered; native build checked | Yes |
| X Tested | `ViewerAgentCardsTest`, `BackgroundSubagentTest`, `TuiBrowserControlTest`, `viewer-check.mjs` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| State | `jharness-agent/.../SubagentRunner.java`, `Session.java`; `jharness-cli/.../BrowserControl.java` |
| Cards | `jharness-web/src/main/resources/dev/jharness/web/app.js`, `app.css` |
| Tests | `ViewerAgentCardsTest`, `TuiBrowserControlTest` (jharness-cli), `BackgroundSubagentTest` (jharness-agent), `scripts/viewer-check.mjs` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify`
- [x] `viewer-check.mjs` in Chromium, Firefox and WebKit on Linux, screenshots in a dark and a light theme looked at
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A poll rebuilds the cards every two seconds and closes an open task | The rebuild skips `durationMs`; the open cards are kept in a set |
| `api.call` comes after the call, so "Now" is the last call, not the one in flight | Good enough to see what it works on; a waiting agent shows its question |
| The reply was cut to its tail for the main agent | `replyLine` is taken from the full reply before the cut |
| Spec 130 changes the same menu | Only the Agents section's markup and new CSS classes change; no width or edge |
