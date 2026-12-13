# Plan 175 — Changing extensions while running

Spec: `spec.md` · Status: Draft · Created: 2026-12-13

## Approach

- `PluginLibrary.Plugin` keeps `plugin.json` as read, so a reload compares both files. `PluginRunner.diff` (pure) names new, changed, removed, broken and untrusted folders; `pending` reads the folders now and runs nothing; `reload` stops what goes, starts what comes (each with its own thread and isolate, as at the start) and swaps the plugin map whole, so the bus subscriber and `/plugins` never see it half changed. A stopped plugin's thread ends on a per-plugin flag; its held question ends `stopped`.
- One record, `ExtensionChange` (kind, name, scope, what, detail), gives both sentences: `pending()` before a reload and `done()` after, so every kind reads the same.
- `Session`: `pluginChanges`, `pluginNotes` (without errors `/plugins` already lists), `pluginNotLoaded`, `reloadPlugins`, `extensionChanges(kind)` and `reloadExtensions`. Main turns are counted in `turn` and `deliveryTurn`; a reload during one is held and runs when the count reaches zero. The MCP, tools and instruction part runs on one daemon platform thread (`jharness-reload`) that lives as long as the session, since bubblewrap's `--die-with-parent` ends a child with the thread that started it.
- `/c-` commands: the folders' names, sizes and times are compared on each use, as functions and skills already do.
- `McpServers.reload(before, next)` reuses the start's open-then-handshake path for the servers to start; the server map is replaced whole. The session always has an `McpServers`, empty when none is set up; the prompt's MCP part shows only with servers, as before.
- `BuildOperations.useTools` swaps the definitions and the executables found on `PATH`. The project's tools reload only while `ToolDefinitions.changed(projectHashes, confirmedTools)` is empty, read from `trusted.json` at the reload.
- The system prompt is built again from the start's context, the instruction files read now and a tail of the tools text, functions and skills, only when the text differs; `SubagentRunner.usePromptText` gives the next subagent the same.
- TUI: `/plugins reload`, `/extensions reload`, the hints, `PluginRows` dropping an unloaded plugin's row and existing whenever plugins may load, `StatusLine.useScript`, `EventPrinter` lines for `extensions.reloaded`. Browser: a `plugins.reload` control action and a Reload plugins button at the end of the control link's pane; `jharnessPluginApply` handles `plugins.unloaded` and `plugins.reloaded`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new process kind: MCP servers start as at the start, from the user's settings, through `ProcessRunner` | Yes |
| II Host owns side effects | Reloads are host code run by the user's command or click; plugins' and servers' calls go through the same gate | Yes |
| III Untrusted | Each started plugin gets its own isolate with the `plugin` profile and a fresh context per run, as at the start; a stopped one's isolate is closed; the status line script keeps the subagent limits; no limit changes | Yes |
| IV No shell | Stdio MCP servers and tools start only through `ProcessRunner` with typed arguments; executables are found outside the workspace as at the start | Yes |
| V Proxy | MCP servers reach the network through the proxy as at the start | Yes |
| VI Strings | Plugins get the same JSON strings; nothing new crosses | Yes |
| VII Safe by default | Trust as at the start: an untrusted project's plugins, hooks and tools never load; the project's tools only as confirmed (D-066); MCP only from the user's settings (D-076); hooks aren't reloaded, so no guard disappears mid-session; plugin actions still only by the user's pick | Yes |
| VIII Events | `plugins.unloaded`, `plugins.reloaded`, `extensions.reloaded`, `mcp.stopped`, `statusline.reloaded`, `instructions.changed` | Yes |
| IX Native first | No dependency | Yes |
| X Tested | Tests for untrusted projects, unconfirmed project tools and plugins off; the plugin security suite unchanged | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Diff, reload, stop | `jharness-agent/.../PluginLibrary.java`, `PluginRunner.java`, `ExtensionChange.java` |
| Session API, turn count, reload thread, commands' stamp | `jharness-agent/.../Session.java`, `SubagentRunner.java` |
| MCP | `jharness-mcp/.../McpServers.java`, `jharness-config/.../Settings.java` (`userMcp`) |
| Tools | `jharness-process/.../BuildOperations.java` (`useTools`) |
| Events | `jharness-events/.../EventTypes.java` |
| TUI | `WaitingLine` (process only in a code run), `TuiCommands`, `Tui` (`/help`, `reloadTrouble`), `Completion`, `EventPrinter`, `PluginRows`, `TuiScreen`, `StatusLine`, `StatusScript`, `BrowserControl` |
| Browser | `jharness-web/.../app.js`, `app.css` |
| Checks | `scripts/tui-tmux-check.py` (`plugin-reload`), `scripts/viewer-check.mjs` (Reload plugins) |
| Docs | `docs/extensions.md`, `docs/user-guide.md`, `docs/manual-checks.md`, `README.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [ ] `mvn -pl jharness-cli,jharness-testkit -am test`
- [x] `ruff check scripts/`
- [x] `scripts/tui-tmux-check.py --only plugin-reload` at 80x24, 120x40, 50x16 (Linux)
- [x] `node scripts/viewer-check.mjs … --only plugins` (Linux)
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A plugin's thread or isolate outlives its stop | A per-plugin flag ends the loop, the isolate is cancelled and closed after a 2 s join; the test checks no event follows `plugins.unloaded` |
| A stdio MCP server dies with the thread that started it | Reloads run on one long-lived thread; `close` ends it before the servers and the log |
| A system prompt change mid-turn | The MCP, tools and instruction part waits for the main turn; the prompt is rebuilt only when its text differs (one cache miss) |
| A project tool changed since confirmation slips in | The project's tools reload only when none is new or changed since `trusted.json` confirmed them; otherwise nothing reloads and each is named |
