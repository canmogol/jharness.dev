# Plan 176 — One event level list, stamped by the host, and /follow all

Spec: `spec.md` · Status: Draft · Created: 2026-12-14

## Approach

- `jharness-events`: `EventLevel` (the four levels, `of`, `shows`, `stamp` for a JSON line without a level); `Event` gets a `level` component, written after `type`; `EventBus.emit` stamps it; `level` joins `Event.ENVELOPE`, so a guest's is dropped.
- `jharness-web`: `EventFeed.add` stamps a line without a known level (old logs through `jharness view`, a resumed session's backlog); `app.js` drops `jharnessDetail` for `jharnessShows(choice, level)` and the **Events** select, adds the lines the terminal prints that the page didn't (plan, mode, folder deleted, reviewer, credentials, log notices, plugin failures), and lists main, each subagent and all in the Agent select.
- `jharness-cli`: `EventPrinter` filters by `EventLevel.shows` before drawing; the `if (steps)` guards go; lines for api calls, permission decisions and foreground processes at `details`; event lines for plugin and dictation events at `all`. `LiveFeed` stamps logged lines for stream-json. `/events` takes four levels; `/follow all` and `/follow main`; Esc ends `/follow all`; `FollowAll` keeps each subagent's partial reply line and its own Markdown styler.
- `jharness-config`: `UiSettings.EVENT_LEVELS` is `EventLevel.LEVELS`.
- Tests: `EventLevelTest`, `EventBusTest` (guest level), `EventFeedTest` (old lines), `EventLevelParityTest` (the fixture stream through both filters), `TuiTest` (`/events`, Tab, `/follow all`), `ViewerEventsTest` (the select, the filter, the agent list); `scripts/tui-tmux-check.py --only events`; `scripts/viewer-check.mjs` `events` check.

## Which level

| Level | Events |
| --- | --- |
| `none` | `model.delta`, `model.thinking_delta`, `model.completed`, `model.error`, `model.retry`, `turn.started`, `question.waiting`, `permission.asked`, `subagent.waiting`, `file.changed`, `folder.deleted`, `todo.updated`, `plan.proposed`, `plan.mode`, `permission.mode`, `instructions.changed`, `prompt.attached`, `git.credentials_needed`, `review.failed`, `review.check`, `context.compact_failed`, `session.log_notice`, `session.state_failed`, `session.crashed`, `result`; `subagent.wait_ended` timed out; `question.wait_ended` stopped; `hook.ran` not ok; `review.verdict` deny; `context.compacted` by auto; `process.completed` of a background process; `turn.completed` not done or with a notice; a plugin's `plugins.failed`, `plugins.limited`, `plugins.toggled` off by the host, its questions |
| `steps` | `subagent.started`, `subagent.continued`, `subagent.completed`, `subagent.closed`, `loop.code`, `loop.result`, `loop.nudged`, `review.skipped`, `session.model_changed`, `session.resumed`, `ui.theme`, `git.branch`; `process.started` in the background; `context.compacted` by the user; `turn.completed` done |
| `details` | `api.call`, `permission.decided`, `process.completed` of a foreground process |
| `all` | Everything else: requests and responses, sandbox runs, network decisions, loading, guest `agent.*` and `custom.*` events, dictation's events, the rest of a plugin's |

Each side draws a shown event its own way. The terminal shows the theme, branch, model, resume and turn end in its status line or the command's own answer; the browser draws them as step lines.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new module or binary | Yes |
| II Host owns side effects | The host stamps the level; the sides only read it | Yes |
| III Untrusted | No isolate change; a guest can't set `level` (envelope field) | Yes |
| IV No shell | No process change | Yes |
| V Proxy | No network change | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No limit changed; questions and failures show at every level | Yes |
| VIII Events | Every event gains a host-stamped envelope field; `/follow all` is a view, no new action | Yes |
| IX Native first | No library added; one more record component | Yes |
| X Tested | Unit, parity, TUI and GraalJS page tests; tmux check at three sizes; viewer-check in Chromium, Firefox and WebKit | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Level function | `jharness-events/src/main/java/dev/jharness/events/EventLevel.java`, `Event.java`, `EventBus.java` |
| Feed | `jharness-web/src/main/java/dev/jharness/web/EventFeed.java`, `jharness-cli/.../LiveFeed.java` |
| Terminal | `EventPrinter.java`, `FollowAll.java`, `CommandRouter.java`, `Completion.java`, `Talking.java`, `KeyWidgets.java`, `Tui.java` |
| Page | `jharness-web/src/main/resources/dev/jharness/web/index.html`, `app.js` |
| Settings | `jharness-config/.../UiSettings.java` |
| Tests | `EventLevelTest`, `EventBusTest`, `EventFeedTest`, `EventLevelParityTest`, `TuiTest`, `ViewerEventsTest`, `ViewerDetailsTest` (removed into `ViewerEventsTest`) |
| Checks | `scripts/tui-tmux-check.py`, `scripts/viewer-check.mjs` |
| Docs | `docs/user-guide.md`, `README.md`, `jharness-agent/.../guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -B -ntp -pl jharness-events,jharness-web,jharness-config,jharness-cli -am test`
- [x] `python3 scripts/tui-tmux-check.py jharness-cli/target/jharness --only events` at 80x24, 120x40 and 50x16
- [x] `node scripts/viewer-check.mjs jharness-cli/target/jharness` on Linux (Chromium, Firefox, WebKit)
- [x] The same with `--browsers webkit,chromium` on macOS: viewer, events, settings, menu and agents pass in WebKit 27.2 and Chromium 159; `tui-tmux-check --only events` passes at 80x24, 120x40 and 50x16 (2026-12-14)
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| The browser's step view loses denied permissions and failing processes (spec 126 kept them) | They come at `details`; the step's result line still shows a denial's error. One list on both sides was the ask |
| Two agents' replies mix in one stream | Lines, not chunks: each subagent's partial line waits for its newline, and each has its own Markdown state |
| Esc meaning two things | While following all, Esc only ends the watch; the next Esc stops the turn, as before |
| A body field named `level` in an old log's guest event | The feed recomputes any level that isn't one of the four |
