# Tasks 128 — Plugins

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-10

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

The user answered P-01 to P-13 on 2026-12-10 (`plan.md`).

## Group 1 — Security tests first
- [x] T001 [P] `PluginSecurityTest`: forged types (`agent.*`, `permission.*`, `process.*`, `plugin.other.*`) refused and envelopes replaced; methods outside `tools` and `spawnAgent`, `messageAgent`, `stopAgent` refused; `api.emit` only `plugin.NAME.*`; the mode applies as for the agent; every call refused in plan mode; hooks and the reviewer see `plugin-NAME`; questions held, yes or no only, refused after the wait, never answered by a plugin; changes refused after 3 refused questions; nothing reaches an agent without a pick (AC-04, AC-05, AC-06, AC-07, AC-08, AC-18)
- [x] T002 [P] `PluginRunnerTest`: event filter and exclusions, the 16 KB and 200-event caps, the queue's drop and `plugins.dropped`, `minInterval`, no overlap, state kept and cleared, result caps, failures keep the last state, off after `failuresToDisable`, a loop ended by the CPU limit and the watchdog, the call and event limits and `plugins.limited` (AC-02, AC-03, AC-09, AC-15)
- [x] T003 [P] `PluginLibraryTest`: both folders, trust, names, sizes, links, others-writable files, bad manifests, missing functions, the cap of 10, a project plugin with a user plugin's name, `plugins.enabled` and `plugins.disabled` (AC-01, AC-16)
- [x] T004 [P] `SecuritySuite` attack cases in `jharness-testkit`: a malicious project plugin before and after trust; a plugin that tries to message the agent and to forge a permission event; run on the JVM and the native binary (AC-18)

## Group 2 — Host
- [x] T005 `PluginSettings`, `Settings.TOP`, bounds, user settings only; the `plugin` sandbox profile; `ui.pluginRows`; `PluginSettingsTest`, `SandboxSettingsTest` (AC-02, AC-09, AC-10, AC-16)
- [x] T006 `EventTypes` host types and `EventBus.publishPlugin`; `EventBusTest` (AC-04, AC-15)
- [x] T007 `PluginLibrary`: loading, checks, probes, `projectPlugins` (AC-01, AC-16)
- [x] T008 `PluginRunner` and `PluginResult`: queue, thread, isolate, private bus, results, display coalescing, limits, failures, toggles (AC-02, AC-03, AC-04, AC-09, AC-15)
- [x] T009 `PluginGate`; held questions in `PluginRunner`, answered through the same `Session` methods as a subagent's; yes or no only (`Operation.yesNoOnly`) (AC-05, AC-06, AC-07)
- [x] T010 `Session` wiring, `pluginAction`, toggles, `extensions("plugins")`; no plugins in `-p` and with `--no-plugins` (AC-08, AC-11, AC-16)

## Group 3 — TUI
- [x] T011 `PluginRows` and the status area in `TuiScreen`: rows, order, `+N more`, small windows, tones, hidden while asking; `TuiPluginRowsTest` (AC-10)
- [x] T012 `/plugins` (list, one, pick, off, on), Tab, `/extensions plugins`, `/help`, `guide.md`, the trust question, `EventPrinter` and `LogFormat` lines; `TuiTest.plugins`, `MainTest`, `GuideTest` (AC-01, AC-08, AC-11, AC-15, AC-16)

## Group 4 — Browser view
- [x] T013 `index.html`, `app.js`, `app.css`: the pane, its button, sections from events, pills, tones, calls, the question, actions; `resizable(pane, "left", "jharness.pluginsWidth", …)`; `send` fills the message box; `ViewerPluginsTest`, `ViewerResizeTest` (the left edge), `SessionViewerTest` (CSP unchanged, no `innerHTML`) (AC-12, AC-13, AC-14)
- [x] T014 `BrowserControl.act` `plugin.action` and `plugin.toggle`; answers to plugin questions; `TuiBrowserControlTest` (AC-07, AC-08, AC-13)

## Group 5 — Example and docs
- [x] T015 `examples/.jharness/plugins/changes/` and `PluginRunnerTest.theExampleWorks`; a CI native step runs it (AC-17)
- [x] T016 [P] `docs/extensions.md`: a Plugins section, the table row, the rules list, the example quoted (AC-17, AC-19)
- [x] T017 [P] User guide (`/plugins`, the pane, `plugins` and `ui.pluginRows` in the settings reference), README, `product/tech-stack.md` (the `plugin` column) (AC-19)
- [x] T018 [P] Roadmap row: "Plugins: folders with a manifest and JS that follow the session's events, show rows in the TUI and a resizable pane in the browser view, offer actions the user picks, and call the `api` through the gate (D-167, spec 128)" (AC-19)
- [x] T019 D-167 in `product/decisions.md` with the user's answers: index row, `## D-167` section, Q178 row, `Last updated` (AC-19)

## Group 6 — Manual checks
- [x] T020 `scripts/viewer-check.mjs`: a live session with the example plugin; the pane opens and closes, drags and takes keys on its left edge, keeps its width; a section's rows, pill and calls; a `send` action fills the message box and sends nothing; screenshots in a dark and a light theme (AC-12, AC-13, AC-14, AC-19)
- [x] T021 `scripts/tui-tmux-check.py`: the plugin rows at 80x24, 120x40 and 50x16, none at 50x9; typing and Enter while rows redraw; `/plugins changes review` puts the text in the input without sending (AC-08, AC-10, AC-19)
- [x] T022 `docs/manual-checks.md` Results rows for Linux and macOS (AC-19)

## Group 7 — Check
- [x] T023 `mvn -o verify` (AC-18)
- [x] T024 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T003, T007, T012 |
| AC-02 | T002, T005, T008 |
| AC-03 | T002, T008 |
| AC-04 | T001, T006, T008 |
| AC-05 | T001, T009 |
| AC-06 | T001, T009 |
| AC-07 | T001, T009, T014 |
| AC-08 | T001, T010, T012, T014, T021 |
| AC-09 | T002, T005, T008 |
| AC-10 | T005, T011, T021 |
| AC-11 | T010, T012 |
| AC-12 | T013, T020 |
| AC-13 | T013, T014, T020 |
| AC-14 | T013, T020 |
| AC-15 | T002, T006, T008, T012 |
| AC-16 | T003, T005, T007, T010, T012 |
| AC-17 | T015, T016 |
| AC-18 | T001, T004, T023 |
| AC-19 | T016, T017, T018, T019, T020, T021, T022 |
