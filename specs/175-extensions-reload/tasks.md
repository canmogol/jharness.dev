# Tasks 175 — Changing extensions while running

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-13

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Plugins
- [x] T001 `PluginLibrary.Plugin` keeps `plugin.json`; `PluginRunner.diff`, `pending`, `reload`, a per-plugin stop; `plugins.unloaded`, `plugins.reloaded` (AC-01)
- [x] T002 `Session.pluginChanges`, `pluginNotes`, `pluginNotLoaded`, `reloadPlugins`, `pluginsOff`; `ExtensionChange` sentences (AC-01, AC-02)
- [x] T003 `/plugins reload`, the hints in `/plugins`, `/plugins NAME` and `/extensions plugins`; `PluginRows` drops an unloaded row and exists whenever plugins may load (AC-01, AC-02)
- [x] T004 [P] Browser: `plugins.reload`, the pane's Reload plugins, `plugins.unloaded` and `plugins.reloaded` in `jharnessPluginApply` (AC-01)
- [x] T005 Tests: `PluginReloadTest` (diff, new, changed, removed, broken, untrusted, trusted, off, disabled), `TuiTest`, `TuiPluginRowsTest`, `TuiBrowserControlTest`, `ViewerPluginsTest` (AC-01, AC-02)

## Group 2 — Other kinds
- [x] T006 The audit in the spec; `/c-` commands read when their folders change (AC-03)
- [x] T007 `McpServers.reload`, `Settings.userMcp`, `BuildOperations.useTools`, the reload thread and the turn count; hooks named for a restart; instruction files and the system prompt; `extensions.reloaded`, `mcp.stopped` (AC-03)
- [x] T008 `/extensions reload`, the status line script, the hints in `/extensions`, `EventPrinter` lines, `/help` and Tab (AC-03, AC-04)
- [x] T009 Tests: `ExtensionReloadTest` (commands, hooks, tools, unconfirmed project tools, MCP, instruction files after the turn), `TuiTest` (AC-03)

## Group 3 — Docs and checks
- [x] T010 `docs/extensions.md` "Changing extensions while running", `docs/user-guide.md`, `README.md`, D-211, Q222, roadmap (AC-04)
- [x] T011 `scripts/tui-tmux-check.py --only plugin-reload`, `scripts/viewer-check.mjs` Reload plugins, `docs/manual-checks.md`; run both on Linux (AC-05)
- [x] T012 `mvn test` on the changed modules, `ruff check scripts/`
- [ ] T013 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003, T004, T005 |
| AC-02 | T002, T003, T005 |
| AC-03 | T006, T007, T008, T009 |
| AC-04 | T008, T010 |
| AC-05 | T011, T012, T013 |
