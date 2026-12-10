# Plan 129 — Prompt history per project

Spec: `spec.md` · Status: Draft · Created: 2026-12-10

## Approach

- `Tui.historyFile(home, workspace)` returns `home/.jharness/projects/<SessionLog.projectFolder(workspace)>/history`; `Main.interactive` passes it to the `Tui` instead of `home/.jharness/history`.
- The `Tui` constructor makes each missing folder above the file with mode 0700, outermost first (as `SessionLog` does for `sessions/`), instead of `Files.createDirectories` with the umask's mode. The file's 0600 handling and the JLine variables don't change.
- Nothing reads, moves or deletes `~/.jharness/history`; the user guide tells the user how to remove it.
- Tests: `ProjectHistoryTest` runs `Main` interactively twice per workspace with a replay provider and a temporary home.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | The host writes the history file, as before | Yes |
| III Untrusted | No sandbox change; agent code can't reach `~/.jharness` | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | File 0600, new folders 0700; prompts no longer cross projects | Yes |
| VIII Events | No event changes; history was never an event | Yes |
| IX Native first | JDK file APIs only; native binary checked in tmux | Yes |
| X Tested | `ProjectHistoryTest`, `TuiTest`, `TuiLiveTest`, tmux checks | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Path and folders | `jharness-cli/src/main/java/dev/jharness/cli/Tui.java`, `Main.java` |
| Tests | `jharness-cli/src/test/java/dev/jharness/cli/ProjectHistoryTest.java` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify -DskipNative`
- [x] `scripts/tui-tmux-check.py` with the native binary on Linux
- [x] By hand in tmux with a temporary home: Up in project A doesn't show B's prompt
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| Users miss their old history after upgrading | It can't be split by project; the guide explains it and how to remove the old file |
| Two folders with the same project name | `projectFolder` adds a hash of the path, as for sessions |
