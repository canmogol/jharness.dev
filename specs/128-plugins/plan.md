# Plan 128 — Plugins

Spec: `spec.md` · Status: Draft · Created: 2026-12-10

## Approach

- **Loading (AC-01, AC-16).** `PluginLibrary` reads both folders as `HookRunner` and `SkillLibrary` do: name pattern, sizes, `NOFOLLOW_LINKS`, others-writable user files, the manifest's fields. It probes `plugin.js` in the plugin's isolate for `init`, `onEvents` and `onAction`, as `HookRunner` probes its three functions. `projectPlugins(ws)` reads the project's manifests (without running code) for the trust question. `Session` builds the runner unless `-p`, `--no-plugins`, `plugins.enabled: false` or the name is in `plugins.disabled`.
- **Running (AC-02, AC-03, AC-09).** `PluginRunner` keeps, per plugin: one `AgentIsolate` from `IsolateManager.create("plugin-NAME", "plugin")`, a bounded event queue, the last `state`, display and actions, counters, and one platform thread. A bus subscriber filters each event by the manifest's patterns and the fixed exclusions, cuts it to 16 KB and queues it; it never blocks the publisher (an `offer` that drops the oldest). The thread runs `onEvents` at most once per `minInterval`, in a fresh context, with the batch and the state as JSON strings, the way `HookRunner.invoke` passes a call. The isolate's own `sandbox.*` events go to a private bus (as `StatusScript`'s).
- **Results (AC-04, AC-08, AC-15).** `PluginResult` parses and checks the returned JSON against the caps; any breach fails the run as a whole (nothing of it applies). `emit` events go through a new `EventBus.publishPlugin(origin, name, raw)`: the guest path's size check, the type must start with `plugin.NAME.`, envelope fields removed, agent `plugin-NAME`. `display` and `actions` are compared with the last ones; a change publishes `plugins.display`, coalesced to once a second.
- **The `api` (AC-05 to AC-07, AC-09).** Each plugin gets `ApiServices` like a hook's, with the session's hooks (a hook guards plugin calls too) and MCP, without subagents and planning. Its gate is a `PluginGate` around the session's gate, as `ToolsGate` wraps it for custom agents. In order it:
  1. refuses `spawnAgent`, `messageAgent`, `stopAgent` and methods outside `tools`;
  2. refuses every call in plan mode;
  3. counts calls against `apiCallsPerRun` and `apiCallsPerMinute`;
  4. refuses state-changing calls without asking after 3 refused questions;
  5. passes the rest on, under `Caller.as("plugin-NAME")`, decided in the session's mode as the agent's calls are.

  `api.emit` from a plugin goes through `EventBus.publishPlugin`, so it takes only `plugin.NAME.*` types.
- **`todos` and `proposePlan` from a plugin.** Neither steers an agent without the user:
  - `todos` reads and sets the caller's own list (`PlanState.todos(agent, …)` keys it by the envelope agent), so a plugin has its own `plugin-NAME` list; no agent's list or prompt changes. It shows in the Todos panel under `plugin-NAME`.
  - `proposePlan` is refused for any caller but `main` (`PlanState.proposePlan`), and it only works in plan mode, where every plugin call is refused (P-05). Even for `main`, the plan goes to the user's yes or no.

  Questions are held through the background subagents' path (`SubagentRunner.await`), moved to a small `HeldQuestions` class both use, so `/answer`, the waiting row and the browser's answers work unchanged. The reviewer's request state gets `plugin NAME: DESCRIPTION` as the task.
- **Actions (AC-08).** `Session.pluginAction(name, id, by)`: a `send` action returns its text, which the TUI puts into the next prompt's buffer and the browser into its message box; a `run` action queues an `onAction` run on the plugin's thread. Both publish `plugins.action`.
- **TUI (AC-10, AC-11).** `PluginRows` renders the rows from the last `plugins.display` per plugin (like `WaitingLine`, it only follows events and renders); `TuiScreen.drawStatus` adds them at the top of the status area, under the input, through the same lock and widget as the waiting line, so no new key handling. `/plugins` in `TuiCommands`, Tab in `Completion`, the trust question in `TrustQuestions`, the table in `Session.extensions("plugins")`, lines in `EventPrinter` and `LogFormat`.
- **Browser view (AC-12 to AC-14).** `index.html` gets `<aside id="plugins">` after `<main>` and a header button. `app.js` builds the sections from events with `el()` and `textContent` (top-level `jharnessPluginSection` and `jharnessPluginTone`, testable in GraalJS like the agent-card functions) and calls `resizable(pane, "left", "jharness.pluginsWidth", {width: 280, min: 160, label: "Plugins width"})`. `app.css` reuses the panel, pill and `.resizer.edge-left` rules. `BrowserControl.act` gains `plugin.action` and `plugin.toggle`.
- **Settings.** `PluginSettings` (`plugins`: `enabled`, `disabled`, `minInterval`, `apiCallsPerRun`, `apiCallsPerMinute`, `eventsPerMinute`, `failuresToDisable`), user settings only, each value bounded (no 0 that means "no limit"); `SandboxSettings.PROFILES` gains `plugin`; `ui.pluginRows`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Plugins run in isolates inside the process; no process, server or runtime | Yes |
| II Host owns side effects | Plugins act only through the `api`; every call goes through the hooks, the gate and the reviewer (`PluginGate` only narrows); the mode applies as for the agent, by the user's choice (P-04) | Yes |
| III Untrusted | One isolate (`Engine`) per plugin, a fresh `Context` per run, `UNTRUSTED` policy and host access, internal isolate mode, one thread, a watchdog. A new `plugin` profile adds smaller limit values; none can be removed, and policy, isolate mode and threads stay fixed | Yes |
| IV No shell | No process of its own; `api.tool` and `api.git` go through `ProcessRunner` as for the agent | Yes |
| V Proxy | `api.http`, `api.fetch` and MCP over HTTP go through the egress proxy; nothing else opens a connection | Yes |
| VI Strings | Events, state, results and calls cross as JSON strings; no host object reaches the guest | Yes |
| VII Safe by default | Project plugins need trust and are named with their `tools`; nothing approves; questions go to the user only, yes or no; plugin calls follow the mode and are refused in plan mode; nothing reaches an agent without the user's pick and send; plugin text never becomes markup and the CSP is unchanged; secrets: events are already redacted, the `plugins` settings hold none | Yes |
| VIII Events | `plugins.loaded`, `.ran`, `.failed`, `.display`, `.action`, `.toggled`, `.limited`; `api.call` and `permission.*` with `plugin-NAME`; emitted `plugin.NAME.*` events host-stamped | Yes |
| IX Native first | No dependency; JSON and GraalJS only; the example plugin runs in the native binary in CI | Yes |
| X Tested | `PluginSecurityTest` on the JVM and the native binary, and new attack cases (AC-18) | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Design

| Piece | Where |
| --- | --- |
| Loading, manifest | `jharness-agent/.../PluginLibrary.java` (new) |
| Runs, queue, results, limits | `jharness-agent/.../PluginRunner.java`, `PluginResult.java` (new) |
| Gate | `jharness-agent/.../PluginGate.java` (new, beside `ToolsGate`); `HeldQuestions.java` (new, from `SubagentRunner`) |
| Wiring | `Session.java`, `SubagentRunner.java` |
| Events | `jharness-events/.../EventTypes.java`, `EventBus.java` |
| Settings | `jharness-config/.../PluginSettings.java` (new), `Settings.java`, `SandboxSettings.java`, `UiSettings.java` |
| TUI | `jharness-cli/.../PluginRows.java` (new), `TuiScreen.java`, `TuiCommands.java`, `CommandRouter.java`, `Completion.java`, `TrustQuestions.java`, `EventPrinter.java`, `LogFormat.java`, `Main.java`, `guide.md` |
| Browser view | `jharness-web/.../index.html`, `app.js`, `app.css`; `jharness-cli/.../BrowserControl.java` |
| Example | `examples/.jharness/plugins/changes/` |
| Tests | `PluginLibraryTest`, `PluginRunnerTest`, `PluginSecurityTest` (agent); `EventBusTest`; `PluginSettingsTest`, `SandboxSettingsTest`; `TuiPluginRowsTest`, `TuiTest.plugins`, `MainTest`, `TuiBrowserControlTest`, `ViewerPluginsTest`, `ViewerResizeTest`, `SessionViewerTest`, `GuideTest` (cli); `SecuritySuite` cases (testkit) |
| Manual checks | `scripts/viewer-check.mjs`, `scripts/tui-tmux-check.py` |
| Docs | `docs/extensions.md`, `docs/user-guide.md`, `docs/manual-checks.md`, `README.md`, `product/tech-stack.md`, `product/decisions.md`, `product/roadmap.md` |

About 30 files: 7 new classes, some 15 changed, 3 web resources, the example, 2 scripts, 7 docs.

## Safeguards and the user's answers

The user answered on 2026-12-10.

| ID | Safeguard | AC | Answer |
| --- | --- | --- | --- |
| P-01 | Load only from `~/.jharness/plugins/` and, in trusted projects, `.jharness/plugins/`; the trust question names project plugins and their `tools` | AC-01 | Yes |
| P-02 | The manifest's `tools` lists the `api` methods a plugin may call; none by default | AC-05 | Yes |
| P-03 | Methods plugins never call | AC-05 | Changed: "Plugins get the full api through the gate. The only methods barred are `spawnAgent`, `messageAgent` and `stopAgent`", since messages to agents go only by a user's click |
| P-04 | Changes ask in every mode | AC-06 | Rejected: "A plugin's calls follow the current mode exactly as the agent's do: `auto` allows, `accept-edits` allows writes, and saved rules apply" |
| P-05 | No plugin `api` calls in plan mode, reads included | AC-06 | Yes |
| P-06 | Limits from configuration: a `plugin` sandbox profile (isolate 128 MB, heap 64 MB, CPU 2 s a run, wall clock 60 s, watchdog as the subagent's) and `plugins` settings (`minInterval` 500 ms, 100 ms to 60 s; `apiCallsPerRun` 20, 0 to 100; `apiCallsPerMinute` 60, 0 to 600; `eventsPerMinute` 120, 0 to 600; `failuresToDisable` 3, 1 to 10). 0 means none allowed, never unlimited | AC-02, AC-09 | Yes |
| P-07 | No streamed chunks, events of plugins' own calls, or `plugin.*` and `plugins.*` events to plugins; 200 events a run, 16 KB an event, a queue of 1,000 | AC-03 | Yes |
| P-08 | A `send` action fills the input or message box; the user sends it | AC-08 | Yes |
| P-09 | After 3 refused questions, changes are refused without asking until turned off and on | AC-07 | Yes |
| P-10 | `/plugins off NAME` and `on NAME`; the last calls in `/plugins` and the pane | AC-11, AC-12 | Yes |
| P-11 | A project plugin with a user plugin's name is not used | AC-01 | Yes |
| P-12 | No plugins in `-p`, with `--no-plugins` or `plugins.enabled: false`; `plugins.disabled`; user settings only | AC-16 | Yes |
| P-13 | Plugin questions offer yes and no only | AC-07 | Yes |

## D-167

Added to `decisions.md` with the user's answers (T019); the text there is the one that counts.

> ## D-167 — Plugins
>
> **Decision.** Spec 128. A plugin is `~/.jharness/plugins/NAME/` or a trusted project's `.jharness/plugins/NAME/` with `plugin.json` (`description`, `events`, `tools`) and `plugin.js`. It follows the session's events, keeps a display, emits its own events, offers actions, and calls the `api` through the gate.
>
> | Piece | Choice |
> | --- | --- |
> | Code | `init(ctx)`, `onEvents(events, state)`, `onAction(id, state)`; each returns `{state, display, emit, actions}` |
> | Isolate | One per plugin, a fresh context per run, the new `plugin` sandbox profile; its own thread; runs never overlap; at most once per `plugins.minInterval` |
> | Events in | The types its manifest names; never streamed chunks, plugins' own calls, or `plugin.*` and `plugins.*` |
> | Events out | `plugin.NAME.*` only, host-stamped with agent `plugin-NAME`; nothing else can be forged |
> | `api` | The methods in `tools`, never `spawnAgent`, `messageAgent` or `stopAgent`; `emit` only `plugin.NAME.*`; through the hooks, the gate, the rule checks and the reviewer, in the session's mode; nothing in plan mode; questions held as a background subagent's, yes or no only, never answered by a plugin |
> | Agents | Nothing reaches an agent unless the user picks a `send` action and sends the text it put in the input |
> | TUI | Up to `ui.pluginRows` (3) rows under the input, `NAME · line`; no keys; `/plugins` lists, picks, turns off and on |
> | Browser | A pane on the right, a section per plugin, from events only; buttons on the control link; resized with `resizable(pane, "left", "jharness.pluginsWidth", …)`; `textContent` only, CSP unchanged |
> | Limits | `plugins.apiCallsPerRun`, `apiCallsPerMinute`, `eventsPerMinute`, `failuresToDisable`; off for the session after 3 failures in a row or after 3 refused questions for changes |
> | Where not | `-p`, `--no-plugins`, `plugins.enabled: false`, `plugins.disabled` |
>
> **Why.** The user wanted small tools that watch the session, show what they find beside the conversation and suggest next steps, with the full `api` (2026-12-09). Hooks and the status line already run guest code on events in isolates; plugins add a display, actions and their own events on the same rules. Plugins act without a request from the user, so their changes always ask, and only the user's click and send reach an agent.
>
> **Rejected.** Plugin HTML or scripts in the browser (the CSP and every theme rule would have to bend). No `api` or a read-only `api` (the user chose the full `api` through the gate). Actions that message the agent on a click (plugin text is untrusted). A context kept between runs (Article III; the host keeps `state`). Timers (polling; events and actions are enough for now).
>
> **Source.** User, 2026-12-09 and 2026-12-10 (full `api` through the gate; messages only by a user's click; structured display; TUI rows and a resizable right pane). Specifying 128-plugins. Follows D-017, D-073, D-080, D-164.

Q178 row (also added by T019): "How should users add tools that watch the session, show results and suggest next steps?" · plugins as in D-167 · "Hooks block and the status line shows one line; nothing could keep a display, offer actions or emit events" · D-167.

## Checks

- [ ] `mvn -o verify`
- [ ] Native `jharness` with the example plugin and `PluginSecurityTest` (CI)
- [ ] `viewer-check.mjs` in Chromium, Firefox and WebKit; screenshots in a dark and a light theme looked at
- [ ] `tui-tmux-check.py` at 80x24, 120x40 and 50x16 on Linux and macOS
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A plugin asks many questions | Questions are held, not taken over the prompt; P-09 stops it after 3 refusals; `/plugins off` |
| A plugin floods the log | Emitted events, `plugins.display` and calls are capped per minute; `plugins.ran` is hidden in the browser by default |
| A plugin's rows hide the conversation on a small window | At most 3 rows; 1 under 16 rows, none under 10; `ui.pluginRows: 0` |
| A slow plugin delays the agent | Its own thread; the bus subscriber only queues; a full queue drops the oldest |
| A plugin steers the agent through a `send` text | The user sees the text in the input and sends it; the plugin is named in `plugins.action` |
| A malicious project plugin | Trust, named with its `tools`; only the methods in `tools`; P-11 |
| A plugin writes in `auto` mode without anyone asking for it | The user chose the mode to apply as for the agent (P-04); `tools` limits what it can call, and `/plugins off` stops it |
| Two plugins feed each other | They never get `plugin.*` events or events of plugins' calls (P-07) |
| A hook blocks every plugin call | Intended: hooks guard plugins as they guard agents; `hook.ran` names it |
| Spec 130's helper assumed one pane | It takes an edge and a key; the plugins pane is its second user (D-164) |
