# Spec 175 — Changing extensions while running

Status: Draft · Phase: After v0.1 · Created: 2026-12-13

## Summary

Plugins load only at the start (spec 128). A user copied `examples/.jharness/plugins/changes/` into their project's `.jharness/plugins/` while JHarness ran and got `No plugin changes.` from `/plugins changes`, `No plugins. Add …` from `/plugins` and `none: add …` from `/extensions plugins`: true, but they read as if the folder were wrong. This spec adds `/plugins reload`, which starts new plugins, restarts changed ones and stops removed ones under the same trust rules as the start, and makes every "not loaded" message say why (added after start, broken, untrusted, plugins off) and what loads it. It audits the other extension kinds, makes `/c-` commands pick up changes by themselves, and adds `/extensions reload` for the kinds that load only at start where a reload is safe: MCP servers, tool definitions, instruction files and the status line script. What changes a running turn's system prompt or tools waits for the turn to end; the prompt stays live.

## Roadmap items

- Extensions changed while running: `/plugins reload` and `/extensions reload` (plugins, MCP servers, tools, instruction files, the status line script; after the turn where needed), "not loaded yet" messages that say why and what loads it, `/c-` commands read when their folder changes, a Reload button in the browser's plugins pane (D-211, spec 175)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | As a user who copied a plugin in while JHarness runs, I'm told it was added after start and how to load it, and I load it without a restart | User, 2026-12-13 (the `/plugins changes` → `No plugin changes.` report) |
| — | As a user, I know which extensions pick up my edits by themselves and which need a reload or a restart | User, 2026-12-13 |

## Audit: when each kind is read

| Kind | Before this spec | Now |
| --- | --- | --- |
| Custom agents | Read at each spawn and each listing; the session's own `--agent` at start | Same |
| Skills (spec 122) | Read again when a folder changes; their list in the system prompt is from the start | Same; `/extensions reload` builds the list in the prompt again |
| Functions (spec 079) | Read again when a file changes (`fn.NAME` works at once); their list in the prompt is from the start | Same; `/extensions reload` builds the list in the prompt again |
| `/c-` commands (spec 035) | At first use, and after `api.saveCommand`; a file added by hand after that wasn't seen | Read again when a file in either folder changes |
| Hooks (spec 034) | At start | At start; a hook added, changed or removed is named with "restart jharness to use it" |
| Plugins (spec 128) | At start | `/plugins reload` or `/extensions reload`, at once |
| Tool definitions (specs 028, 149, 150) | At start | `/extensions reload`, after the turn: the user's tools always; the project's only while each is the one the user confirmed (D-066) |
| MCP servers (spec 037) | At start | `/extensions reload`, after the turn: new servers start, changed ones restart, removed ones stop |
| `~/.jharness/statusline.js` (spec 042) | At the TUI's start | `/extensions reload`, at once |
| Instruction files and `~/.jharness/JHARNESS.md` (spec 144) | At start and on a profile switch | `/extensions reload`, after the turn; the system prompt is built again |
| Network rules (spec 029) | `/network reload` | Same |
| Settings | At start | Same (`plugins.disabled` and the plugins' limits too) |

## Design

| Part | Choice |
| --- | --- |
| `/plugins reload` | Reads `~/.jharness/plugins/` and, in a trusted project, `.jharness/plugins/` with the start's checks. A new folder starts (its `init` runs); one whose `plugin.json` or `plugin.js` changed stops and starts again (fresh state); a removed or newly broken one stops; the rest keep running with their state. Each stopped one publishes `plugins.unloaded` (`removed`, `changed`, `broken`), then one `plugins.reloaded` lists the plugins, errors and changes. A held question of a stopped plugin is refused |
| Trust | Unchanged: an untrusted project's plugins never load, and the output names them (`plugin changes (project) not loaded: this project isn't trusted`); in a trusted project a plugin added after the trust question loads without a new question and is named (`new plugin changes (project), loaded`). `--no-plugins`, `-p` and `plugins.enabled: false` load none, and say which |
| Messages | One sentence per extension that differs from disk, the same shape for every kind: `New plugin changes (project) added after start, not loaded yet; /plugins reload loads it.`, `Changed …; … restarts it.`, `Removed …; … stops it.`, `Plugin x (user) can't load: ERROR. Fix it, then /plugins reload.`, `… isn't loaded: this project isn't trusted.`, `Hook guard (user) changed since start; hooks load only at start, so restart jharness to use it.` |
| Where they show | `/plugins NAME` for a folder that isn't running; `/plugins` and `/extensions plugins` under the table; `/extensions hooks` and `/extensions mcp`; `/extensions` ends with "Changed since start" for tools, instruction files and the status line script |
| `/extensions reload` | Plugins and the status line script at once; hooks named. MCP servers, tool definitions and instruction files on one long-lived reload thread (a stdio server started on a thread that ends would end with it), after the main turn when one runs (`… reload when this turn ends; a line says what changed.`); the result is `extensions.reloaded` and one line per change above the prompt. When any of them changed, the system prompt and the next subagent's prompt are built again |
| MCP | Reads only `mcp` from `~/.jharness/settings.json` (D-076). A server whose settings are the same keeps running; `mcp.stopped` for a stopped one, `mcp.connected` for a started one. The session always has its server list now, empty when none is set up |
| Tools | `~/.jharness/tools/` always; the project's when they counted at start and none is new or changed since the user confirmed them (`trusted.json`); otherwise nothing is reloaded and each such tool is named (`… restart jharness here to review it`). Executables are found on `PATH` outside the workspace again; a running background process keeps its own |
| Browser | The control link's plugins pane ends with **Reload plugins**, the same as `/plugins reload`; the terminal notes it. Only the user's click does it, and nothing reaches an agent (P-03); the pane takes no plugin markup |
| Waiting line | Shows a process only inside the agent's own code run: a plugin's `git` goes through the session's git, so its process events carry `main`, and a reloaded plugin's `init` showed `the model is running git` (found by the tmux check) |
| Events | `plugins.unloaded`, `plugins.reloaded`, `extensions.reloaded`, `mcp.stopped`, `statusline.reloaded`; `instructions.changed` when the files changed |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `/plugins reload` (and the pane's Reload) starts new plugins, restarts changed ones, stops removed or broken ones and keeps unchanged ones running with their state; the TUI rows and the browser pane follow; `plugins.unloaded` and `plugins.reloaded` are published; trust as at the start: an untrusted project loads none and says so, a plugin added after trust loads and is named; `--no-plugins` and `-p` load none. |
| AC-02 | `/plugins NAME`, `/plugins` and `/extensions plugins` for a folder on disk that isn't running say it was added after start, is broken (with the `plugin.json` or `plugin.js` error), is in an untrusted project, is in `plugins.disabled`, or that plugins are off, and say that `/plugins reload` loads it where it would. `No plugin NAME.` stays for a name with no folder. |
| AC-03 | The audit table above is true; `/c-` commands are read again when their folders change; `/extensions reload` reloads plugins and the status line script at once, names changed hooks for a restart, and reloads MCP servers (changed ones restart), tool definitions (D-066 kept) and instruction files on the reload thread, after the main turn when one runs, saying so; `/extensions hooks`, `/extensions mcp` and `/extensions` show the same "not loaded yet" sentences. |
| AC-04 | `docs/extensions.md` has "Changing extensions while running"; the user guide's command list, `/help` and Tab name `/plugins reload` and `/extensions reload`. |
| AC-05 | `scripts/tui-tmux-check.py --only plugin-reload` copies the example plugin into a running session's project, sees the hint, runs `/plugins reload` and sees its row, at 80x24, 120x40 and 50x16; `scripts/viewer-check.mjs --only plugins` clicks Reload plugins. |

## Out of scope

- Reloading hooks: they guard every call, and a hook loaded mid-session would change what earlier approvals relied on; a restart is asked for instead.
- Reloading settings other than `mcp` (limits, `plugins.disabled`, the reviewer).
- Watching folders for changes; a reload is always the user's command or click.
- A reload button when no plugin is loaded (the pane shows only with a plugin); `/plugins reload` covers it.

## Dependencies and assumptions

- No new dependency.
- A subagent's MCP call to a server being restarted fails with the server's error, as a call to a server that went away does.
