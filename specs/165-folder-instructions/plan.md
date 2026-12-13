# Plan 165 — Instruction files in subfolders

Spec: `spec.md` · Status: Draft · Created: 2026-12-13

## Approach

- Sandbox: `HostApi` adds `folders` (workspace-relative real folders, never a mount) to each ok or failed `api.call` of the file calls, `listFiles`, `grep` and `tool` with `folder`.
- Agent: `FolderInstructions` keeps one record per agent (folders looked at, real paths loaded, chars used). The session subscribes it to the bus: an `api.call` with `folders` from a registered agent marks them. `AgentLoop` clears the agent's marks before each block and, after it, takes the files for the marked folders and appends them to the result message, then publishes `instructions.loaded` per folder. `InstructionFiles.one` does the path checks for both.
- Compaction and `/clear` call `forget`; `restore` rebuilds main's record from the labels.
- Subagents: `SubagentRunner` registers each subagent's loop with its profile's list.
- Config: `Settings.folderInstructions` (default true); `untrusted` keeps `false`.
- TUI: `EventPrinter` prints the dim line; `/context` a `Folder instructions:` line. Browser: a step line.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | The host reads the files; the model gets text only | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change; an extra field on a host event | Yes |
| VII Safe by default | The root files' path checks (workspace after symlinks, deny list, `.jharness/`, 1 MiB), 32 KB per file and 64 KB per agent; the model is told the files don't outrank the user; an untrusted project can only turn it off | Yes |
| VIII Events | `instructions.loaded` with `folder`, host envelope | Yes |
| IX Native first | Plain Java; no reflection or resources added | Yes |
| X Tested | `FolderInstructionsTest`, `FolderInstructionsSessionTest`, `InstructionsSettingsTest`, `TuiTest` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Touched folders | `jharness-sandbox/.../HostApi.java` |
| Record and files | `jharness-agent/.../FolderInstructions.java`, `InstructionFiles.java` |
| Loop, session, subagents | `AgentLoop.java`, `Session.java`, `SubagentRunner.java` |
| Setting | `jharness-config/.../Settings.java` |
| TUI and browser | `jharness-cli/.../EventPrinter.java`, `CommandRouter.java`, `LogFormat.java`; `jharness-web/.../app.js` |
| Docs | `docs/user-guide.md`, `product/decisions.md`, `product/roadmap.md` |

## Decisions in this spec

| Question | Choice | Why |
| --- | --- | --- |
| Where the files go | Appended to the step's result message | Keeps the system prompt and its cache; the model reads them right after the call that touched the folder |
| Which names | The profile's `instructions` entries without a `/`, then `JHARNESS.md` | `docs/LOCAL-MODEL.md` names a root path, not a per-folder name |
| Total cap | 64 KB per agent until its next `/clear` or compaction | Each agent has its own context; a session-wide cap would starve later subagents |
| After `/clear` or compaction | Forget, load again on the next touch | The summary doesn't carry the files' text |
| Untrusted projects | Read, as root files are; the project may only turn it off | Same as D-179; turning off only tightens |

## Checks

- [x] `mvn -B -ntp -pl jharness-config,jharness-sandbox,jharness-agent,jharness-cli -am test`
- [x] A JVM TUI test for the dim line (no tmux check: only one dim line is new)

## Risks

| Risk | Response |
| --- | --- |
| A planted folder file pulls in a file outside | Same checks as root files; symlink test |
| Big folder files fill the context | 32 KB per file, 64 KB per agent |
| The label in a file's text fools the restore | Only makes that folder skipped; no file is read because of it |
