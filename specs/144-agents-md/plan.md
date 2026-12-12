# Plan 144 — AGENTS.md and instruction files per profile

Spec: `spec.md` · Status: Draft · Created: 2026-12-11

## Approach

- Config: `ModelProfiles` holds the top-level list (default `["AGENTS.md"]`) and each profile's own; `instructions(profile)` picks. `instructions` is a top-level key; `models.NAME.instructions` a profile key. `Settings.layerCheck` lets a trusted project set only a profile's list; an untrusted project's lists are dropped like its other keys.
- Agent: `InstructionFiles.read(workspace, deny, list)` checks each path (relative, no `..`, not `.jharness/`, `FilePolicy.read` for the workspace, symlinks and deny list, regular file, 1 MiB), reads and cuts, then `JHARNESS.md` last. `SystemPrompt.build` takes the files and puts the user's file after them.
- Session: reads the start profile's list, emits `instructions.loaded`, keeps the prompt's other parts; `switchModel` calls `switchInstructions`, which rebuilds and calls `AgentLoop.useSystem` only when the list differs, and emits `instructions.changed`. `SubagentRunner.bind` takes a profile-to-files function used at each spawn.
- TUI: the start-up warning per refused path, `/context`'s `Instructions:` line, and the switch line from the event (so the browser's switch prints it too); headless prints the warnings on stderr. Browser view: a step line for `instructions.changed`.
- Prompt: two sentences under `# The project`; the examples' and two sections' wording trimmed to stay under 25,000 characters.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | The host reads the files; the model gets text only | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Paths confined to the workspace with the file policy (symlinks, deny list), `.jharness/` refused, size caps; project lists only when trusted; repository text told not to outrank the user | Yes |
| VIII Events | `instructions.loaded` and `instructions.changed` with host envelopes | Yes |
| IX Native first | Plain Java and resources; native build and tmux check run | Yes |
| X Tested | `InstructionsSettingsTest`, `InstructionFilesTest`, `InstructionsSessionTest`, `TuiTest`, `tui-tmux-check.py` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Settings | `jharness-config/.../ModelProfiles.java`, `Settings.java` |
| Files and prompt | `jharness-agent/.../InstructionFiles.java`, `SystemPrompt.java`, `system-prompt.md`, `examples.md` |
| Session and subagents | `Session.java`, `AgentLoop.java`, `SubagentRunner.java`; `jharness-events/.../EventTypes.java` |
| TUI and browser | `jharness-cli/.../EventPrinter.java`, `Tui.java`, `CommandRouter.java`, `Main.java`, `LogFormat.java`; `jharness-web/.../app.js` |
| Tests | `InstructionsSettingsTest`, `InstructionFilesTest`, `InstructionsSessionTest`, `TuiTest`; `scripts/tui-tmux-check.py` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify`
- [x] Native build; `tui-tmux-check.py` and `viewer-check.mjs` on it on Linux

## Risks

| Risk | Response |
| --- | --- |
| A project setting pulls in a file outside the workspace | Relative paths only, `..` refused, real path checked inside the workspace, deny list and `.jharness/` refused; tests for each |
| Large files fill the prompt | 1 MiB read cap, 32 KB per file, 64 KB for the listed files together |
| A switch drops the prompt cache | Only when the list differs; documented |
| The prompt cap test | Wording trimmed elsewhere; the test stays at 25,000 |
