# Plan 150 — Build tools run in a folder of the project

Spec: `spec.md` · Status: Draft · Created: 2026-12-11

## Approach

- `ToolDefinition`: a `folder` top-level key, parsed into a `Field` of type folder (`folder()`), refused beside a field named `folder`; `describe()` adds it.
- `BuildOperations.dir(d, req)`: the working folder, through `Workspace.resolve`, then `.git`/`.jharness` segments and the session's `DenyList` (`useDenyList`, set by `Session` from the file policy). `values()` accepts `folder` when declared and reads project files there; `executable(d, dir)` walks up for the wrapper; `prepare()` carries `dir` to `run` and `startBackground`; `summary` and `detail` name it. Folder fields resolve against the working folder.
- `ProjectChecks.yarnPlugins(workspace, dir)`; the message names the file.
- `ProcessRunner.cwdShown`: `cwd` relative to the sandbox policy's workspace in `process.started`.
- Shipped JSON: one `"folder"` line before `"operations"` in ten files, away from spec 149's edits so the two merge cleanly.
- `SystemPrompt.tools`: one header sentence and a `folder:` line per tool; `api.d.ts`: `ToolRequest` and `ToolsJson`.
- `guide.md`: the network rules sentence.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; JSON resources already in the image | Yes |
| II Host owns side effects | The host picks and checks the folder; the agent passes a string | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | Same `ProcessRunner` with typed argv; only the working folder changes, and it is a checked workspace folder | Yes |
| V Proxy | Environment and proxy wiring unchanged | Yes |
| VI Strings | `folder` is a JSON string | Yes |
| VII Safe by default | Real path inside the workspace, no `.git`/`.jharness`, deny list honoured, refused before approval; sandbox grants unchanged; `.yarnrc.yml` checked up to the root | Yes |
| VIII Events | No new action; the question, the detail and `process.started` name the folder | Yes |
| IX Native first | No reflection; the native binary runs the tmux and viewer checks, CI runs the Go case natively | Yes |
| X Tested | `ToolFolderTest`, `BackgroundProcessesTest`, `BuildToolsTest`, CI | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Format and runs | `jharness-process/.../ToolDefinition.java`, `BuildOperations.java`, `ProjectChecks.java`, `ProcessRunner.java` |
| Session | `jharness-agent/.../Session.java`, `SystemPrompt.java`, `guide.md`; `jharness-sandbox/.../api.d.ts` |
| Definitions | `examples/.jharness/tools/*.json` |
| Tests | `ToolFolderTest`, `BackgroundProcessesTest`, `BuildToolsTest`, `Ticker`; `.github/workflows/build.yml` |
| Docs | `docs/user-guide.md`, `docs/extensions.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify -DskipNative`
- [x] `tui-tmux-check.py` and `viewer-check.mjs` on the native binary on Linux
