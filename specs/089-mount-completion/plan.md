# Plan 089 — Folders for /mount, and Tab that doesn't guess

Spec: `spec.md`

## Approach

- **Folders (AC-01, AC-02).** `MountChoices.folders(word, workspace, home)` lists one folder with `Files.list`: the workspace's parent for an empty word, the typed folder otherwise, with `~/` read as the home folder. `Tui.completeCommand` adds them as JLine candidates that aren't complete, so no space follows.
- **Spaces (AC-03).** JLine's parser escapes a space in a candidate as `\ `; `/mount` turns `\ ` back into a space.
- **No guessing (AC-04).** `LineReader.Option.COMPLETE_MATCHER_TYPO` is turned off.
- **Docs.** User guide (typing, mounts); D-122; Q133; roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | Lists folder names for the user's own typing; nothing reaches the model, and mounting still goes through `MountStore.check` | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No api change | Yes |
| VII Safe by default | The workspace and `~/.jharness` aren't offered; `/mount` refuses what it refused before | Yes |
| VIII Events | No new action; a mount still emits `files.mount_changed` | Yes |
| IX Native first | No dependency | Yes |
| X Tested | `MountChoicesTest`, `TuiTest.mountCompletesFolders` | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets
