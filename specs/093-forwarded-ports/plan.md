# Plan 093 — Dev servers you can open

Spec: `spec.md`

## Approach

- **Definition (AC-01).** `ToolDefinition` accepts `serves` in an operation (an integer, 1024–65535, user-only like `loopback`); `serves(op)` returns it; `describe()` adds a `serves` map. The shipped `maven.json` gains `spring-boot:run`.
- **Grants (AC-03, AC-04).** `ChildSandbox.Grants` gains `serves` (0 for none) and `serveSocket`. Seatbelt adds bind and inbound rules for `localhost:PORT`. Bubblewrap binds the socket's folder into the run, and the bridge is started when the run has network or serves.
- **Bridge (AC-03).** `ProxyBridge` takes `--serve SOCKET PORT` before `--` (and `-` for no proxy). It listens on the Unix socket and connects each connection to `127.0.0.1:PORT`, then `::1`.
- **Host listener (AC-03).** A new `PortForward` in `jharness-process` listens on `127.0.0.1:PORT` and pipes each connection to the Unix socket. It is the third file allowed to open sockets (`ArchitectureTest`), and it only listens on loopback. On macOS it only checks that the port is free.
- **Runner and registry (AC-02, AC-03).** `ProcessRunner.startBackground` creates a private folder for the socket, opens the `PortForward` before the start and closes it at the end; `process.started` carries `serves`. `BuildOperations` gives a background run's grants the operation's port, and `info()` adds `serves` and `url`; `summary`'s caller adds the serving text.
- **TUI (AC-05).** The start line and `/processes` show the URL.
- **Docs (AC-06).** Constitution Article V and version 1.8, D-126, Q137, roadmap, user guide, `docs/extensions.md`, `api.d.ts` and `docs/api.md`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | The bridge is the same binary | Yes |
| II Host owns side effects | The host opens the listener and the forward; the agent only asks for a run | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | Typed operations only; `serves` is a number from the user's own file | Yes |
| V Proxy | Changed, with the user's go-ahead (2026-12-05): an exception for connections *into* a declared port from the user's own computer. Outbound traffic still only reaches the proxy. On macOS the LAN may reach it too, as with D-050; the question says so | Yes, amended |
| VI Strings | JSON only | Yes |
| VII Safe by default | User-only key; asked with the URL in the question; closed when the process ends | Yes |
| VIII Events | `process.started` carries `serves` | Yes |
| IX Native first | JDK sockets only, as the proxy and bridge use | Yes |
| X Tested | `ToolDefinitionTest`, `ChildSandboxTest`, `BackgroundProcessesTest` (real forward), `ArchitectureTest`, `BackgroundProcessApiTest` | Yes |
| XI Spec first | This spec | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets
