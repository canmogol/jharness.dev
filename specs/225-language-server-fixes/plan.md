# Plan 225 — Language server fixes from release test 4

Spec: `spec.md` · Status: Done · Created: 2026-12-23

## Approach

- Read D-202, D-227, D-229, specs 166 and 180, both testers' findings, the LSP specification on `version`, and gopls's source for the version it sends.
- Reproduce each finding with the real servers in the real sandbox before changing anything.
- Prove each fix twice: with the fake server, which CI runs, and with the real servers (`RealServersTest`, skipped where they aren't installed).

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency; servers stay the user's own | Yes |
| II Host owns side effects | The host still plans and writes every edit | Yes |
| III Untrusted | No isolate change; servers still start in trusted projects only | Yes |
| IV No shell | Typed arguments and variables, as before | Yes |
| V Proxy | No network added; Maven and Gradle imports are set offline | Yes |
| VI Strings | The result gains a string, `note` | Yes |
| VII Safe by default | Two folders become readable, none writable outside the cache; hidden files stay hidden, also through a link; files the agent may not read aren't sent to a server | Yes |
| VIII Events | `code.applied` gains `unchanged` | Yes |
| IX Native first | Plain JDK APIs | Yes |
| X Tested | Regression tests with the fake and the real servers | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Shipped entries, key-by-key merge | `LanguageServerSettings`; `LanguageServerSettingsTest` |
| `{home}`, the "no diagnostics yet" line | `LanguageServers`; `LanguageServersTest` |
| Waiting, opening and closing files, `cause`, `mayHoldOldText` | `LspServer` |
| Reading a file for a server | `LanguageServers.textFor`, `FilePolicy.readsPlain`; `LanguageServersTest`, `LanguageServerSessionTest`, `FilePolicyTest` |
| What a server's sandbox hides | `ChildSandbox.Hidden.hides`, kept from the start by `ProcessRunner.Live.hides`; `LspServer.textFor`; `ChildSandboxTest`, `LanguageServersTest` |
| Order of texts, who holds a file | `LspServer.sending`, `borrowers`; `LspServerTest` (`-Djharness.lsp.races=N` for the number of rounds) |
| Files not searched | `JavaSearch`, `CodeEdits.Uses`; `SearchTest`, `HostApiCodeTest` |
| The project's files first | `HostApi.uses`, `Search.grepOutside`; `HostApiCodeTest`, `SearchTest` |
| Rename | `CodeEdits.rename`, `CodeEdits.Project`; `CodeEditsTest` |
| Version 0 | `WorkspaceEdits.plan`; `WorkspaceEditsTest` |
| Search and read policy, `note`, `unchanged` | `HostApi`; `HostApiCodeTest` |
| Lines and log | `EventPrinter`, `LogFormat`, `app.js`, `contracts/events/events.schema.json`; `CodeLinesTest` |
| Real servers | `RealServersTest` (`-Djharness.lsp.firstUses=N` for the number of sessions) |

## Risks

| Risk | Response |
| --- | --- |
| A first rename takes longer | It waits only until the server's first diagnostics, at most `request`. Later ones wait at most `wait`, for the files they open. A server that published nothing in the first wait isn't waited for until it publishes; its renames then say it may not have finished loading, so one that is only slow doesn't look complete |
| The `note` names a file with an unrelated symbol of the same name | It says to check, not that the rename failed |
| A clock or file time that lags hides a change made just as the server starts | Change times are compared with a margin of 100 ms, towards refusing |
| A user's `JAVA_TOOL_OPTIONS` for jdtls replaces the shipped one | It is one key, so the user's value wins, as for any key |
