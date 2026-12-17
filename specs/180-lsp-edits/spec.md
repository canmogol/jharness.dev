# Spec 180 — Syntax-tree edits through the language servers

Status: Done · Phase: After v0.1 · Created: 2026-12-16

## Summary

Spec 166 starts language servers for their diagnostics. The same servers can rename a symbol across files, organize a file's imports and fix what they report, from the syntax tree, where the model's text edits miss uses and break code. This spec adds `api.code`: `rename`, `organizeImports`, `actions` (the quick-fixes and refactorings a server offers for a range, with its diagnostics there) and `apply` (one of them, by id). A server answers with a WorkspaceEdit; the host checks every path it names, applies it whole or not at all, through the same permission question, checkpoints and `file.changed` events as `api.editFile`, so `/undo`, checks (spec 164) and the step's diagnostics (spec 166) follow. A quick-fix that is a server command asks like a build tool, and the edits the server sends while it runs (`workspace/applyEdit`) get the same checks and their own question. Nothing else lets a server edit a file.

## Roadmap items

- Syntax-tree edits through the language servers: `api.code` rename, organize imports and quick-fixes (D-229, spec 180)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The agent renames a function and every caller in other files changes with it, in one approved edit | User, 2026-12-16 |
| — | The agent organizes a file's imports after an edit instead of fixing them by hand | User, 2026-12-16 |
| — | The agent lists the fixes a server offers for an error and applies one | User, 2026-12-16 |
| — | A hostile or broken server can't write outside the workspace, onto a denied file, past a limit, or onto text that changed | User, 2026-12-16 |

## Design

### `api.code`

| `op` | Request | Result |
| --- | --- | --- |
| `rename` | `path`, `newName`, and `line` and `column` (from 1) or `symbol` (a name declared in the file) | `CodeEditJson` |
| `organizeImports` | `path` | `CodeEditJson`; `files` is empty when nothing changes |
| `actions` | `path`, `line`, optional `column`, `endLine`, `endColumn` (default: the whole line), `only` (`quickfix`, `refactor` or `source`) | `{server, path, diagnostics, actions: [{id, title, kind, preferred, diagnostics, edit, command}]}` |
| `apply` | `id` from `actions` | `CodeEditJson` |

`CodeEditJson` is `{op, server, title, files: [{path, edits, created?, movedFrom?}], edits, command?: {name, title, edits}}`. Columns count UTF-16 code units, as in LSP and JavaScript strings. Diagnostics read as in spec 166 (`12:5: error: …`).

### Rules

| Part | Rule |
| --- | --- |
| Server | The one spec 166 runs for the file and its root, started now if it isn't running; the call waits for its start up to `request` |
| Sync | Before asking, the host sends the file's text on disk if the server has another (or none) |
| Edits | The server's WorkspaceEdit (`changes` or `documentChanges`) is applied by the host, never by the server |
| Paths | Every file it names must be a `file:` URI inside the workspace that `api.editFile` could write: not through a link outside, not on the deny list, not under `.jharness/`, not in a mount. One bad path refuses the whole edit |
| Resource operations | `create` and `rename` of a file: allowed, checked as `writeFile` and `moveFile` (the target must not exist; `ignoreIfExists` skips; `overwrite` is refused). `delete`, folders and any other kind: the whole edit is refused |
| Stale | A versioned edit must name the version the server has from the host, and the file on disk must still be the text the host sent; an unversioned edit of an open file needs that text too; an action id is refused once its file changed. A file the server doesn't have open is edited as it is on disk |
| Well-formed | Ranges inside the text, not overlapping; UTF-8 text files only |
| Limits | Per server in `languageServers`: `editFiles` (files one edit touches, 50, 1–1,000), `editCount` (document changes and text edits in one edit, 5,000, 1–100,000), `editBytes` (bytes it writes, `4MB`, `64KB`–`64MB`), `request` (each request, `30s`, `1s`–`10m`) |
| Atomic | All checks first, then the question, then the files are checked again and written; a failed write puts back the files already written |
| Question | One `write` question for the whole edit, with its diff: a one-file edit takes saved rules and accept-edits like `editFile`; a multi-file edit is allowed by saved rules only when each path has one, and "always" saves none (as `moveFile`) |
| After | `file.changed` for each file (`movedTo` on a renamed file's old path), a checkpoint for `/undo`; the host sends the new text to the server; the step's diagnostics and `afterEdit` checks follow |
| Commands | An action's `command` (`workspace/executeCommand`) runs server code, so it is asked as `build` (`lsp SERVER COMMAND`, which a saved rule can allow). Only commands a server offered in `actions` run; the agent can't name one |
| applyEdit | While a command runs, each `workspace/applyEdit` from the server is checked as above and asked as its own `write` question; at most 10 per command. Outside a command the host answers `applied: false` and records `code.refused` |
| No server | No server checks the file, its program isn't on `PATH`, the project isn't trusted, `/lsp off`, or the server is off for the session: the call fails and says which |
| No capability | The server lacks `renameProvider`, `codeActionProvider` or the action kind: the call fails naming it; `symbol` without `documentSymbolProvider` asks for `line` and `column` |
| Agents | The main agent and subagents; not hooks or plugins |

### Shown

| Where | What |
| --- | --- |
| Events | `code.applied` (`op`, `server`, `files`, `edits`, `title`), `code.refused` (`op`, `server`, `via` `edit` or `applyEdit`, `reason`), `code.command` (`server`, `command`, `title`, `applyEdits`, `outcome`, `durationMs`); `api.call`, `permission.decided`, `file.changed` as usual |
| Terminal | `▸ code rename (typescript): 3 files, 7 edits`; a red `▸ code refused …` line |
| Browser | The same step lines |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `api.code` renames by position or symbol across files, organizes imports, lists actions with their diagnostics and applies one by id, against a fake server; strings and JSON only |
| AC-02 | An edit naming a file outside the workspace, through a link, on the deny list, under `.jharness/`, a `delete`, a folder or an `overwrite` is refused whole, and no file changes |
| AC-03 | A stale version, changed text, a stale action id, an overlapping or out-of-range edit, or an edit over `editFiles`, `editCount` or `editBytes` is refused whole; `request` times a server out |
| AC-04 | An applied edit asks one `write` question with the diff, writes through checkpoints (`/undo` restores it) and `file.changed`, and the server gets the new text; a failed write puts back what was written |
| AC-05 | A command is asked as `build`; each `workspace/applyEdit` it causes is checked and asked; one outside a command is answered `applied: false` and changes nothing |
| AC-06 | No server, an untrusted project, `/lsp off`, or a missing capability fail with a message naming the cause |
| AC-07 | `editFiles`, `editCount`, `editBytes` and `request` parse with their ranges; a project can't set them |
| AC-08 | `code.applied`, `code.refused` and `code.command` are host events with levels; the terminal and browser show their lines |
| AC-09 | `api.d.ts`, `docs/api.md`, the user guide, the threat model, D-229, Q240 and the roadmap say so; a real server's rename passes where one is installed |

## Out of scope

- Hover, completion, go to definition, find references, formatting.
- Edits a command's server code writes straight to disk (it already may write the workspace, as since spec 166); they aren't seen as `file.changed`.
- Deleting files or touching folders through an edit.
- Hooks and plugins calling `api.code`.

## Dependencies and assumptions

- Specs 164 and 166 (D-200, D-202). No new dependency.
- CI has no real language server; the fake server covers the rules, and the real-server test runs where one is installed.
