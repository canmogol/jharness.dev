# Spec 194 — Socket escapes

Status: Draft · Phase: After v0.1 · Created: 2026-12-15

## Summary

The OS sandbox (D-048) stops a child's writes and network, but a child could still ask a service outside the sandbox to
act for it. On Linux, bubblewrap binds `/` read-only, and a read-only bind doesn't stop `connect()` on a Unix socket: a
child could reach the user's session bus under `/run/user/<uid>`, the system bus, container engines and agent sockets,
and have them run commands or write files outside the sandbox. On macOS, the Seatbelt profile allows every Mach lookup,
so a child could ask any user service (for example a container service) to act for it. This spec closes both: every
Unix socket bound outside the sandbox is out of a child's reach on Linux, and macOS children may look up only the Mach
services the shipped tools need.

## Roadmap items

- Children can't reach services outside the sandbox: on Linux no Unix socket bound outside it (session and system buses, container engines, agents), on macOS only the Mach services the tools need (D-226, spec 194)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A trusted project's build or a user's MCP server can't ask the user's session manager, a container engine or an agent outside the sandbox to run a command or write a file | Lead, 2026-12-15 |
| — | Builds, git over https, package managers and MCP servers keep working | Lead, 2026-12-15 |

## Design

| Part | Choice |
| --- | --- |
| Runtime folders (Linux) | Every bubblewrap child gets an empty `/run`, and an empty `/var/run` when it is a real folder rather than the usual link. This removes the session bus, the system bus, systemd's sockets, container engines, Wayland, PulseAudio and PipeWire, agent sockets and whatever a later service puts there. Put back read-only: NixOS's system links (`current-system`, `booted-system`, `wrappers`, `opengl-driver`, `opengl-driver-32`), the file `/etc/resolv.conf` leads to, and what a run names there, as for `/tmp` (spec 101) |
| Bound sockets (Linux) | Each run reads `/proc/net/unix`. Children have their own network namespace, so every socket with a path listed there was bound outside every sandbox. Each that the child would see (anywhere outside the emptied folders, or inside a folder bound back, the workspace included) gets `/dev/null` bound over it read-only; the session's proxy socket is the one exception. More than 2,000 refuse the run; an unreadable `/proc/net/unix` makes the sandbox unavailable |
| Abstract sockets (Linux) | No change: each child's network namespace has its own abstract names; a test proves a host one is out of reach |
| Mach services (macOS) | The profile's bare `(allow mach-lookup)` becomes a list of the services the tools were seen to look up (traced on the Mac, `plan.md`); every other lookup is denied |
| Suites | `ESC-09`: a trusted repo's npm script connects to Unix sockets the host made outside the workspace, in the workspace and in the home, and to the user's session bus and the system bus when they exist (Linux); on macOS it looks up user services outside the list |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A bubblewrap child sees `/run` empty but for the listed links, and can't connect to a listening socket in a runtime folder (a test-made one, and the real session bus and system bus when they exist); `ChildSandboxTest` shows it with a real child. |
| AC-02 | A bubblewrap child can't connect to a stream or datagram socket the host bound outside the sandbox: in a folder outside the workspace, in the home and in the workspace; the proxy socket stays connectable; more than 2,000 refuse the run. |
| AC-03 | A host abstract socket is out of a bubblewrap child's reach, and a scan of every socket a child can see finds none connectable but the proxy socket. |
| AC-04 | Builds keep working on Linux: git, Maven, npm and the proxy route pass their tests with the change; DNS goes through the proxy as before. |
| AC-05 | A Seatbelt child can look up only the listed Mach services: a test with real Seatbelt shows a user service outside the list refused, and git over https, Maven, Gradle, npm, the JDK, Node and an MCP server still work on the Mac. |
| AC-06 | Each fix has a regression test written first that failed on the old code; `ESC-09` passes on the JVM and in the native smoke on Linux and macOS. |
| AC-07 | `docs/threat-model.md` (a new threat for services outside the sandbox, with its tests), `docs/security-suites.md`, `docs/user-guide.md`'s sandbox section, D-226, Q237 and the roadmap say so. |

## Out of scope

- Sockets the host's `/proc/net/unix` doesn't name when a child starts: bound with a relative path or moved after binding (F-08), bound after the child started (F-09), bound in another network namespace (F-10), or listed under another mount's path (F-11). Found in review; spec 197 closes them with a root built from an allowlist (Q238), and their tests report them as known gaps until it lands.
- Filtering what a reachable service may be asked (D-Bus or XPC message filtering).
- Windows.

## Dependencies and assumptions

- No new dependency.
- bubblewrap can bind `/dev/null` over a socket, and its `--tmpfs` hides a folder's sockets.
- Spec 184 (PR #296) edits the same Seatbelt profile; the macOS part lands after it.
