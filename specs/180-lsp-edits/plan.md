# Plan 180 — Syntax-tree edits through the language servers

Spec: `spec.md` · Status: Done · Created: 2026-12-16

## Approach

- Read D-200, D-202, specs 164 and 166, `LspConnection`, `LspServer`, `LanguageServers`, `HostApi`'s write path (`writeFile`, `editFile`, `moveFile`), `FilePolicy`, `ProjectRules`, the `api` shim and `ApiDocs`.
- Settings first: `editFiles`, `editCount`, `editBytes` and `request` join each `languageServers` entry (so a project still sets only `enabled`).
- In `jharness-lsp`: the client gains async requests, a reply for a server's request and an `applyEdit` hook; `LspServer` sends the edit capabilities, keeps each document's sent text and runs a command with an `applyEdit` window; `WorkspaceEdits` turns an edit into a plan (each file's text before and after) with the URI, resource-operation, staleness, range and limit checks; `CodeEdits` (one per session, from `LanguageServers.code()`) finds the server, asks it and keeps action ids.
- In `jharness-sandbox` (now depending on `jharness-lsp`): `ApiServices.code`; `HostApi.code` checks every path through `FilePolicy`, asks the gate and applies the plan atomically through checkpoints and `file.changed`; a command is a `build` call whose `applyEdit`s are nested `write` calls.
- Session and subagents wire it; events, levels, log format, terminal and browser lines; docs.
- Tests against the fake server, extended with rename, code actions, document symbols, a command that sends `applyEdit`, and options that make it send a hostile edit; a real-server rename skipped where none is installed.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new process kind: the language servers of D-202 | Yes |
| II Host owns side effects | The host applies every edit, after the gate; a server's `applyEdit` outside a command the host runs is refused | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No new process; `executeCommand` is a JSON-RPC request to a running server, asked as `build`, only for commands the server offered | Yes |
| V Proxy | No new connection | Yes |
| VI Strings | `api.code` takes a JSON request and returns a JSON string | Yes |
| VII Safe by default | Every edit asks (`write`), every command asks (`build`); multi-file edits save no rule; only trusted projects run servers | Yes |
| VIII Events | `code.applied`, `code.refused`, `code.command`, plus `api.call`, `permission.decided`, `file.changed` | Yes |
| IX Native first | No new dependency; Jackson tree model only | Yes |
| X Tested | Outside the workspace, links, deny list, `.jharness/`, resource ops, stale versions, limits, `applyEdit` in and outside a command: `CodeEditsTest`, `WorkspaceEditsTest`, `HostApiCodeTest` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Limits | `jharness-config/.../LanguageServerSettings.java` (`Server.edits`) |
| Client | `jharness-lsp/.../LspConnection.java` (`requestAsync`, `reply`, `Listener.applyEdit`) |
| Server | `jharness-lsp/.../LspServer.java` (capabilities, sent text, `ensureSynced`, `awaitReady`, `runCommand`) |
| Plan | `jharness-lsp/.../WorkspaceEdits.java` |
| Requests, ids | `jharness-lsp/.../CodeEdits.java`, `LanguageServers.code()` |
| Host | `jharness-sandbox/.../ApiServices.java`, `HostApi.code`, `AgentIsolate` shim, `api.d.ts` |
| Rules | `jharness-security/.../ProjectRules.java` (`paths`) |
| Wiring | `Session`, `SubagentRunner`, `AgentDefinition.API` |
| Events | `EventTypes`, `EventLevel`, `LogFormat`, `EventPrinter`, `app.js` |
| Docs | `docs/api.md` (generated), `docs/user-guide.md`, `docs/threat-model.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -B -ntp -pl jharness-config,jharness-lsp,jharness-security,jharness-sandbox,jharness-agent,jharness-cli -am test`
- [x] `mvn -B -ntp -pl jharness-testkit -am test -Dtest=ArchitectureTest,ThreatModelTest -Dsurefire.failIfNoSpecifiedTests=false`
- [x] The same lsp and sandbox tests on macOS arm64, and the real-server rename with a server installed there
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A server edits a file it never opened, from an older read of the disk | It gets the text on disk; the host opens every file the agent changes (spec 166) and resends after each applied edit; noted in the threat model |
| A server's command writes files itself | It could since spec 166 (its sandbox can write the workspace); commands ask as `build`, and the threat model says so |
| A server that never answers `executeCommand` | `request` times it out; later `applyEdit`s are refused |
| Rename returns a file rename (jdtls renames `Foo.java`) | Allowed as a checked `rename` resource operation |
| The approval question shows a long diff for a large rename | `editFiles`, `editCount` and `editBytes` cap it |
