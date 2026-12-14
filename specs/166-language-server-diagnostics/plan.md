# Plan 166 — Language server diagnostics after edits

Spec: `spec.md` · Status: Done · Created: 2026-12-14

## Approach

- Read Article IV, D-023 and D-076 (stdio MCP servers), D-048 and D-213 (the OS sandbox), D-066, `McpClient`, `McpServers`, `ProcessRunner.Live`, `AgentLoop`'s step loop and spec 164's open PR (#275) for its feedback path.
- Spec 164 isn't merged: a small seam, `AgentLoop.StepFeedback` (`beginStep`, `afterStep`), appends text after the capped result; 164's checks can join it when both are in.
- Config first (`LanguageServerSettings`, the project layer in `Settings.layered`), then the client (`LspConnection`), one server (`LspServer`), the session's servers (`LanguageServers`), the process-tree reading (`ProcessUsage`), then the session, the terminal and the browser.
- Tests against a fake server in Python (`fake_lsp_server.py`) through the real `ProcessRunner` and OS sandbox, like the MCP session tests.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Language servers are child processes of the host's Article IV kind, not part of the binary; nothing new ships | Yes, with the Article IV amendment (D-202) |
| II Host owns side effects | Servers are started by host code only; agent code can't start, call or address them; they only report diagnostics, and a server's `workspace/applyEdit` is refused | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | `ProcessRunner.start` with an argument list; the command is a program name resolved on `PATH` outside the workspace, never a shell or command runner (`Executables.resolve`); amended to name language servers | Yes (amended by D-202, user's decision of 2026-12-13) |
| V Proxy | No network by default (a private network namespace); `network: true` in the user's own entry goes only through the egress proxy | Yes |
| VI Strings | Nothing crosses the isolate boundary; the step's result text grows | Yes |
| VII Safe by default | Only in a trusted project; a project can only turn the user's servers on or off; no approvals change | Yes |
| VIII Events | `lsp.started`, `lsp.stopped`, `lsp.diagnostics`, `lsp.toggled`; `process.started` and `process.completed` as for every child | Yes |
| IX Native first | No new third-party dependency; FFM for `proc_pid_rusage` with its downcall in reachability metadata; the native build on Linux | Yes |
| X Tested | The sandbox (hidden files, no network), the limits, trust and the project layer have tests | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Settings, shipped entries, ranges, project layer | `jharness-config/.../LanguageServerSettings.java`, `Settings.java` |
| Framing and JSON-RPC | `jharness-lsp/.../LspConnection.java` |
| One server: start, sync, diagnostics, stop | `jharness-lsp/.../LspServer.java` |
| The session's servers: changes, roots, wait, report, restart, limits, idle, `/lsp` | `jharness-lsp/.../LanguageServers.java` |
| Memory and CPU time of a tree | `jharness-lsp/.../ProcessUsage.java`, `META-INF/native-image/.../reachability-metadata.json` |
| The process handle | `ProcessRunner.Live.handle()` |
| The seam | `AgentLoop.StepFeedback`; `Session` and `SubagentRunner` wire it |
| Events | `EventTypes`, `LogFormat` |
| Terminal | `EventPrinter` (step lines), `TuiCommands.lsp`, `CommandRouter`, `Completion`, `Tui.HELP` |
| Browser | `app.js` (`jharnessLspLine` and the cases) |
| Docs | `docs/user-guide.md`, `docs/extensions.md`, `README.md` and `guide.md`, `product/constitution.md`, `CLAUDE.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -B -ntp -pl jharness-config,jharness-lsp,jharness-agent,jharness-cli -am test`
- [x] `mvn -B -ntp -pl jharness-testkit -am test -Dtest=ArchitectureTest,ThreatModelTest -Dsurefire.failIfNoSpecifiedTests=false`
- [x] Native build of `jharness-cli` on Linux
- [x] macOS arm64: the lsp and session tests pass, `RealServersTest` with pyright and typescript-language-server (gopls and jdtls not installed, skipped), and the native build succeeds
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A server exits at once because it watches a parent process id it can't see in the sandbox | `processId` is null |
| bubblewrap's `--die-with-parent` ends a server when the thread that started it ends | One start thread for the session; tasks catch everything so it is never replaced |
| A server blocked writing while the client holds a lock | Messages are built under the lock and sent outside it |
| jdtls imports for minutes | Its step waits at most `wait`; later steps get its diagnostics; `/lsp` shows it starting |
| A server needs the network (Maven dependencies in jdtls) | Off by default; it uses `~/.m2` as it is; `network: true` in the user's entry |
| Stale diagnostics for the old text | Newer than the change and not for an older version, then `settle` |
| macOS memory reading | `proc_pid_rusage` as the model helper does; checked on the Mac |
