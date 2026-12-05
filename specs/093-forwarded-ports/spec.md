# Spec 093 — Dev servers you can open

Status: In progress · Phase: After v0.1 · Created: 2026-12-05

## Summary

A server the agent starts in the background (spec 092) was reachable only inside its sandbox, so `mvn spring-boot:run` ran but you couldn't open it. Now a tool operation can declare the port it serves (`"serves": 8080`, in your own definitions only). Started in the background, it is reachable at `http://localhost:8080` on your computer, from your browser or `curl`. The approval question says so.

- **Linux.** The sandbox keeps its private network. JHarness listens on `127.0.0.1:8080` and forwards each connection through a Unix socket to the bridge inside the sandbox, which connects to the server there. Only your own computer can connect.
- **macOS.** Seatbelt lets the server listen on that one port and accept connections. Seatbelt can't tell a loopback address from all addresses, so a server that listens on all addresses (Spring Boot's default) can also be reached from your network, as with Gradle (D-050). The approval question says so on macOS.

Everything the server sends out still goes through the proxy. The agent can't reach the server; only you can.

## Roadmap items

- Dev servers you can open from your browser (D-126)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The agent starts my Spring Boot app with `mvn spring-boot:run` and I open it in my browser | User question, 2026-12-05 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | An operation in a tool definition may set `"serves": PORT` (1024–65535). Only the user's own definitions may set it; a project's is refused with a message naming the key. `api.tools()` shows each operation's port under `serves`. The shipped Maven definition gains `spring-boot:run` serving 8080. |
| AC-02 | Started with `background: true`, the approval summary adds `serving http://localhost:PORT` (on macOS: `, which your network may reach too`). `process.started` carries `serves`; the process JSON carries `serves` and `url`. A foreground run of the operation serves nothing. |
| AC-03 | Linux: before the start, JHarness listens on `127.0.0.1:PORT` (a port in use is an error naming it, and nothing starts); the bridge in the sandbox listens on a Unix socket in a folder bound only into that run and connects each connection to the server's port inside. The listener closes when the process ends or is stopped. The sandbox stays without network beyond the proxy. |
| AC-04 | macOS: the Seatbelt profile adds `network-bind` and `network-inbound` for `localhost:PORT` only, and nothing for other ports. |
| AC-05 | `/processes` and the TUI's start line show the URL. |
| AC-06 | Tests: definition parsing, sandbox arguments and profile, a real forward on Linux (a server in the sandbox answers on the host's port; it closes with the process), the summary. Full build on Linux and macOS. Docs: constitution Article V (v1.8), D-126, Q137, roadmap, user guide, extensions, `docs/api.md`. |

## Out of scope

- **The agent reaching the server.** It has no socket, and `api.http` goes through the proxy; tests the agent runs reach it inside the sandbox.
- **Another host port** than the one served, or a port chosen per call.
- **Opening the browser** for the user.

## Dependencies and assumptions

- Spec 092 (background processes), D-049 (proxy bridge), D-050 (macOS loopback), D-066/D-067 (tool definitions), Article V.

## Open questions

None.
