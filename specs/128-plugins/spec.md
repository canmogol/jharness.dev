# Spec 128 — Plugins

Status: Draft · Phase: After v0.1 · Created: 2026-12-10

## Summary

A plugin is a folder with a manifest and a JavaScript file that follows the session's events and keeps a small display up to date: rows under the TUI's input and a section in a pane on the right of the browser view. It can emit its own events (`plugin.NAME.*`), offer actions the user can pick, and call the same `api` as the agent, through the permission gate and the action reviewer. It never sends anything to the agent by itself, never answers a question, and never puts HTML or script in the browser. It is the ninth kind of extension and builds on hooks (D-073: an isolate per plugin, the same isolate rules) and the status line (D-080: a structured snapshot, refreshed on events, throttled).

| | Hook | Status line script | Plugin |
| --- | --- | --- | --- |
| Runs when | Around each `api` call; at a turn's end | On status refreshes | On batches of the events it names; when the user picks one of its actions |
| `api` | Yes, through the gate | No | Yes, through the gate, only the methods its manifest names (P-02) |
| Shows | Block and error lines | One line | Up to 3 TUI rows (all plugins together) and a browser pane section |
| Can stop or steer the agent | Blocks calls; continues a turn | No | No: it offers actions; only the user's pick sends a message |
| Project files | Trusted projects | Never | Trusted projects, named in the trust question (P-01) |

Items marked P-NN are safeguards the user decided on 2026-12-10; the plan's "Safeguards and the user's answers" records each answer. Everything else follows the user's choices of 2026-12-09 and 2026-12-10.

## Roadmap items

- Plugins: folders with a manifest and JS that follow the session's events, show rows in the TUI and a resizable pane in the browser view, offer actions the user picks, and call the `api` through the gate (D-167, spec 128)

## User stories

| ID | Story | From |
| --- | --- | --- |
| US-4.1 | Repo folders define prompts, tools and optional JS | `user-stories.md` |
| US-4.6 | A documented api with typings and examples | `user-stories.md` |
| — | I add small tools that watch the session (changed files, failed calls, CI or branch state) and show it next to the conversation, and that suggest a next step I can pick | User, 2026-12-09 |
| — | I resize the plugins pane by dragging its edge, as the menu | User, 2026-12-10 (D-164) |

## A plugin

```
~/.jharness/plugins/changes/
  plugin.json
  plugin.js
```

`plugin.json`:

| Field | Meaning |
| --- | --- |
| `description` | Required, one line, 1 to 200 characters |
| `events` | The event types it gets: exact types (`turn.completed`) or a prefix with `.*` (`file.*`); `*` for every type it may get. Required, 1 to 50 entries |
| `tools` | The `api` methods it may call, as in a custom agent's `agent.json` (P-02). Missing or `[]`: no `api` |

`plugin.js` defines any of three functions; each returns a result object or nothing:

| Function | Runs | Gets |
| --- | --- | --- |
| `init(ctx)` | Once, when the plugin loads or is turned on again | `ctx`: `name`, `scope` (`user` or `project`), `session`, `workspace` (the folder's name), `mode`, `model` |
| `onEvents(events, state)` | After events it named arrived, at most once per `plugins.minInterval` | The events since its last run, oldest first, as their JSON (envelope and body); `state` as it last returned it |
| `onAction(id, state)` | When the user picks one of its `run` actions | The action's `id`; `state` |

At least one of `onEvents` and `onAction` must be defined.

The result:

| Field | Meaning | Caps |
| --- | --- | --- |
| `state` | Any JSON, kept by the host and passed to the next run; `null` clears it; missing keeps it | 64 KB as JSON |
| `display` | `{line, badge, rows}`: `line` for the TUI, `badge` next to its name in the pane, `rows` for the pane, each `{text, tone}`; missing keeps the last display, `null` clears it | `line` 200 characters, `badge` 20, at most 20 rows of 300 characters; `tone` one of `normal`, `dim`, `accent`, `ok`, `warn`, `error` |
| `emit` | Events to publish, each `{type, ...fields}` with `type` `plugin.NAME.SOMETHING` | 10 per run, each 64 KB (as `api.emit`) |
| `actions` | Choices for the user, each `{id, label}` plus `send` (a message the user may send to the agent) or nothing (runs `onAction`); missing keeps the last list | 5 actions; `id` as a name; `label` 40 characters; `send` 4,000 characters |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Plugins load from `~/.jharness/plugins/NAME/` and, in trusted projects, `.jharness/plugins/NAME/`; the trust question names the project's plugins and the `tools` each asks for (P-01). Names are lower-case letters, digits and `-`, at most 40. `plugin.json` at most 8 KB, `plugin.js` at most 64 KB; links (the folder or either file) are refused, and so is a user file others can write. A bad manifest, a file that doesn't run, or neither `onEvents` nor `onAction` defined: not used, and reported in `plugins.loaded`, the banner and `/plugins`. At most 10 load. A project plugin with a user plugin's name is not used and is reported (P-11). |
| AC-02 | Each plugin runs in its own isolate (`SandboxPolicy.UNTRUSTED`, `HostAccess.UNTRUSTED`, internal isolate mode, one thread) with a fresh context per run, under a new `plugin` sandbox profile whose values the user can change and not remove (P-06). Runs of one plugin never overlap; each plugin has its own platform thread, so a slow plugin never delays the agent, another plugin, the TUI or the browser view. |
| AC-03 | `onEvents` gets the event types its manifest names, as the session log has them, except: streamed chunks (`model.delta`, `model.thinking_delta`), every event whose envelope agent is a plugin (`plugin-*`), and `plugin.*` and `plugins.*` events (P-07). At most 200 events a run and 16 KB an event (longer strings cut with `…`, the event marked `truncated`). A queue of at most 1,000 events per plugin drops the oldest; the next run's batch starts with `{type: "plugins.dropped", count}`. |
| AC-04 | A result's `emit` events are published with a host-stamped envelope: the host's `id`, `ts`, `session` and `turn`, agent `plugin-NAME`, source `guest`. A type other than `plugin.NAME.*` for its own name (such as `agent.x`, `permission.decided`, `process.started`, `plugin.other.x`) or envelope fields in the body cannot forge anything: the type is refused and recorded in `plugins.failed`; envelope fields are replaced. Its own `api` calls' `api.call` and `permission.*` events carry agent `plugin-NAME`. |
| AC-05 | A plugin can call only the `api` methods its `tools` names (P-02), and never `spawnAgent`, `messageAgent` or `stopAgent` (P-03): those would reach agents without the user's click. Every other method works as for the agent, `todos`, `proposePlan`, `requestMount`, `skill` and the `save*` and `delete*` methods included. `api.emit` from a plugin takes only `plugin.NAME.*` types, as the result's `emit` does (AC-04). A refused method returns an error to the plugin and is recorded, before any work the method does ahead of the gate: `saveFunction` and `saveCommand` load submitted code to check it only once the plugin's gate (tools, plan mode, silenced) lets them, and that code's `api` calls go through the plugin's gate. Every `api` call in the first run of `plugin.js`, which finds its functions, is refused. `saveAgent` saves an agent with the tools its file names, not the plugin's; the question shows the whole file. Every allowed call goes through the hooks, the permission gate, the rule checks and the action reviewer as an agent's would; the reviewer gets `plugin-NAME` as the caller and no task (a plugin's own description would count as the user's request in the rule checks). |
| AC-06 | A plugin's calls follow the session's mode exactly as the agent's do: `auto` allows, `accept-edits` allows writes, saved project rules apply (P-04 rejected). In plan mode every plugin `api` call is refused, reads too (P-05). A connection a plugin opens that no network rule allows asks as `plugin-NAME` (AC-07). Reads follow the file policy and mounts as for the agent. |
| AC-07 | A plugin's question is held like a background subagent's (D-072): a notice in the TUI's row of waiting questions and in its pane section; the user answers with `/answer plugin-NAME` or in the browser; it offers yes and no, not "always" (P-13); it is refused after `agent.backgroundQuestionWait`, at once with `agent.backgroundQuestions: deny`. Nothing a plugin returns or calls answers a question, its own or another's. While its question waits the plugin gets no other run; its events queue. After 3 refused questions in a session its state-changing calls are refused without asking until the user turns it off and on (P-09). The egress proxy's network questions for its connections are held the same way, yes or no, and count; the question events carry agent `plugin-NAME`. |
| AC-08 | Nothing reaches an agent from a plugin unless the user picks an action. A `send` action, picked with `/plugins NAME ID` or its button in the browser, puts its text into the TUI's input (or the browser's message box) for the user to read, change and send; it is never sent by the pick itself (P-08). A `run` action runs `onAction`. Every pick publishes `plugins.action` (`plugin`, `action`, `kind`, `by`, `outcome`). |
| AC-09 | Limits per plugin, from the user's `plugins` settings (P-06): `apiCallsPerRun` (20), `apiCallsPerMinute` (60), `eventsPerMinute` (120, emitted events), `minInterval` (500 ms). A call or event over a limit is refused and recorded once per minute in `plugins.limited`. A run that throws, returns something other than an object, breaks a cap, or hits a sandbox limit or the watchdog keeps the last state and display, shows an error row, and publishes `plugins.failed`; `failuresToDisable` (3) failures in a row turn the plugin off for the session with `plugins.toggled`. A plugin stuck in a loop is ended by the CPU limit and the watchdog (D-037), never by the agent's loop. |
| AC-10 | TUI: under the input, at the top of the status area, one row per plugin with a `line`, as `NAME · line` (the name dim, the line in its tone's theme color), in name order, at most `ui.pluginRows` rows (0 to 3, default 3); when more plugins have a line than rows, the last row reads `+N more · /plugins`. A window under 16 rows shows at most 1, under 10 none. The rows are escaped with `TerminalSafe`, cut to the width, redrawn at most every 250 ms, hidden while the terminal asks a question, and never on dumb terminals or in `-p`. They take no keys and add no key binding; the prompt reads and redraws as before. |
| AC-11 | `/plugins` lists each plugin: name, where, on, off or failed, `tools`, runs, `api` calls (allowed, asked, refused), the last 5 calls (api, summary, status), a waiting question, the actions with their ids, and the folders that didn't load. `/plugins NAME` shows one with its rows and last 20 calls. `/plugins NAME ID` picks an action; `/plugins off NAME` and `/plugins on NAME` turn it off and on for the session (P-10). Tab offers names, ids and `on`/`off`. `/extensions plugins` lists them as a table (Plugin, Description, Where); `/help` and `guide.md` name `/plugins`. |
| AC-12 | Browser view: a pane on the right with one collapsible section per plugin (`<details>`, styled as the Agents, Todos, Commands and Processes panels): its name, badge and a status pill (on, off, failed, asking), its rows in their tones, its last 5 `api` calls, a waiting question, and its actions as buttons. A header button opens and closes the pane, remembered per browser; the pane is hidden when no plugin loaded. It is resized by dragging its left edge with spec 130's `resizable(pane, "left", "jharness.pluginsWidth", {width: 280, min: 160, label: "Plugins width"})`, with the same limits, keys, double-click and narrow-window rules as the menu. |
| AC-13 | The pane is built from events only (`plugins.loaded`, `plugins.display`, `plugins.toggled`, `plugins.failed`, and `api.call` and question events with a `plugin-*` agent), so the watch link shows it read-only. With the control link, the buttons post `POST /control/act` `plugin.action` (`plugin`, `id`), `plugin.toggle` (`plugin`, `on`) and answers through the existing answer action, with D-130's checks. A `send` action fills the message box and sends nothing. |
| AC-14 | No plugin text becomes markup: every string reaches the page through `textContent`, tones map to classes whose colors are the theme's CSS variables, and the CSP doesn't change. No plugin script or style reaches the browser. |
| AC-15 | Events: `plugins.loaded` (`plugins`, `errors`), `plugins.ran` (`plugin`, `entry`, `events`, `calls`, `durationMs`, `outcome`), `plugins.failed` (`plugin`, `entry`, `reason`, `error`), `plugins.display` (`plugin`, `line`, `badge`, `rows`, `actions`; only when it changed, at most once a second per plugin), `plugins.action`, `plugins.toggled` (`plugin`, `on`, `by`, `reason`), `plugins.limited` (`plugin`, `limit`). The plugin isolates' own `sandbox.*` events go to a private bus (as the status script's). The TUI prints failures, turn-offs and limits; the browser view shows `plugins.ran` only with "details" on. |
| AC-16 | Plugins don't load in `-p` runs, with `--no-plugins`, or with `plugins.enabled: false`; `plugins.disabled` names plugins never to load (P-12). Only the user's settings set `plugins`; a project's settings can't. |
| AC-17 | `examples/.jharness/plugins/changes/` loads and works in a test: on `turn.completed` and `file.changed` it calls `api.git` status (its `tools`: `["git"]`) and shows the branch and the changed files' count; it offers a `send` action "Review changes" and a `run` action "Refresh". docs/extensions.md quotes it. |
| AC-18 | Security tests on the JVM and the native binary cover: loading only from the two folders, trust, links and other-writable files; forged event types and envelopes; `api` methods outside `tools` and the excluded ones; asking in `auto`; refusing in plan mode; questions never answered by a plugin and refused after the wait; nothing sent to an agent without a pick; the CPU limit, the watchdog and turning off after failures; the call and event limits. The attack catalogue (D-056) gains a malicious project plugin, a plugin that tries to message the agent and forge a permission event, and a plugin that saves code which reads past its tools and calls `api` while `plugin.js` first loads. |
| AC-19 | docs/extensions.md (a Plugins section and table row), the user guide (`/plugins`, the pane, the `plugins` settings and `ui.pluginRows`), tech-stack's sandbox table (the `plugin` column), the README, `guide.md`, D-167, Q178 and the roadmap describe plugins. `viewer-check.mjs` and `tui-tmux-check.py` check them, and the manual checks record it. |

## Out of scope

- Plugin HTML, CSS or JavaScript in the browser; charts or images in the pane.
- Plugins that change, block or approve `api` calls (hooks block; nothing approves).
- Plugins sending messages to agents, starting or stopping agents, or answering questions.
- Timers: a plugin runs on events and actions only.
- State kept across sessions (a plugin may write a file through the `api`, which asks).
- Installing plugins from a git URL or a registry (D-017).
- Plugin settings or keys in the plugin's folder; typings for plugin entry points beyond the docs.

## Dependencies and assumptions

- Hooks (D-073, spec 034) for loading and isolates; the status line (D-080, spec 042) for throttled refreshes and the private bus.
- Background questions (D-072), the gate's per-agent mode limit (spec 069), the reviewer (D-031, D-110, D-166).
- The browser view's menu and panels (D-150, specs 098, 115), its resize helper (D-164, spec 130), the agent cards' pill styles (D-165, spec 131), themes (D-155).
- The TUI's status area: the waiting line (D-144) and the row of waiting questions (spec 068).

## Open questions

None. The user answered P-01 to P-13 on 2026-12-10 (`plan.md`).
