# JHarness — Constitution

The rules every feature must follow. A feature's `plan.md` must pass the constitution check below before tasks are written. Changing an article needs a new entry in `decisions.md` that says why.

Version 2.3 · Ratified 2026-11-16 · Amended 2026-12-28 (Article III: a container's memory limit, D-313), 2026-12-27 (Articles I, IV, IX and the check: the local reviewer as a mode of `jharness`, D-311; Article XI, its check and the gates: spec before code again, D-310), 2026-12-25 (Articles I, II, III, V, VI, IX, X, XI and the check: TypeScript on Bun, D-300 to D-304), 2026-12-14 (Article IV: language servers, D-202), 2026-12-05 (Article V: servers the user can open, D-126), 2026-12-01 (Articles I and IV: the local reviewer's model helper, D-108), 2026-11-24 (Articles IV and V: tool definition files, D-066), 2026-11-20 (Article V: Gradle loopback on macOS, D-050), 2026-11-17 (Article VII: reviewer only tightens, D-031; Article III: JS-only hooks, D-022, and configurable limit values, D-003; Article IV: stdio MCP servers, D-023, and `rg`, D-027)

---

## Articles

### I. One program and its engine
JHarness ships as two programs side by side: `jharness`, the host, and `jharness-engine`, which only runs agent code. The host starts one engine process for each run of agent code, locked by the operating system before the code arrives, and ends it with the run. The only other child processes are the host's typed tool operations and `jharness` itself in a mode of its own (Article IV).
*Source: D-001, D-002, D-300, D-301, D-311*

### II. The host owns every side effect
Files, network, processes, model calls and secrets are handled only by host code. Agent JavaScript reaches them only through the `api` facade, and every `api` call goes through permissions.
*Source: D-005, D-007*

### III. Agent code is untrusted
Every run of agent code gets a fresh process and a fresh context in it. The process, not the context, is the wall: we assume that a script can take over the whole process.

- **Linux:** bubblewrap with its own namespaces, no network, an empty environment and no files but the program and its libraries, read-only; two seccomp filters, the second without `open`, `execve` or sockets; a cgroup for the hard memory limit.
- **macOS:** a Seatbelt profile that denies everything, set before the code arrives.
- **Both:** hard limits for CPU time, wall clock, heap and output, watched and enforced from outside by killing the process. Every message from the process is checked as hostile input.
- **In a container** the container's own memory limit holds for JHarness and agent code together.

Agent code needs bubblewrap on Linux and, for the hard memory limit, a systemd user session; without the session JHarness says so and only the host's watch is left. macOS has no hard memory limit. Without bubblewrap or Seatbelt no agent code runs at all. Hooks, plugins and status line scripts are JS only and run under the same rules. Users may change limit values through settings; no feature or setting may remove a limit, unlock the process or run agent code in the host.
*Source: D-003, D-004, D-022, D-301, D-302, D-313*

### IV. No shell
Agent code cannot start processes. The host starts processes only through `ProcessRunner`: typed git and `rg` operations, typed operations from tool definition files (Maven, Gradle, npm and any tool the user or a trusted project defines), stdio MCP servers from the user's own configuration, language servers from the user's own `languageServers` settings or the shipped ones, only in a trusted project, in the OS sandbox with no network unless the user's entry allows it through the proxy and with memory and CPU-time limits from configuration ([D-202](decisions.md#d-202--language-server-diagnostics-after-edits)), and the running `jharness` itself in the mode that runs the optional local reviewer's model, in the OS sandbox with no network and no project folder ([D-311](decisions.md#d-311--the-local-reviewer-is-a-mode-of-jharness)). A tool definition maps typed, pattern-checked fields to fixed arguments; it never passes free-form arguments, and it may not name a shell or a command runner as its executable. Every process gets an argv list: never `sh -c`, never a command string built by concatenation, never an executable from inside the workspace except a wrapper that a definition in the user's own folder names, in a trusted project.
*Source: D-008, D-009, D-023, D-027, D-066, D-202, D-311*

### V. All network traffic goes through the host proxy
Every outbound connection, from the host's own HTTP client and from every command-line tool, goes through the host egress proxy and its rules files. No code may build an HTTP client or open a socket that skips it. Build tools run in an OS sandbox that only allows the proxy port. One exception: on macOS, a tool whose definition sets `loopback` (the shipped Gradle definition, for Gradle's daemon) may also use any loopback port, which also lets it accept connections from the LAN ([D-050](decisions.md#d-050--gradle-on-macos-uses-loopback)). Only definitions in the user's own folder may set it. Connections may also come *in*: an operation whose definition in the user's own folder sets `serves`, running in the background, may accept connections on that one port from the user's computer (on Linux through a forward that listens on loopback only; on macOS, where Seatbelt can't tell loopback from all addresses, the LAN may reach it too). Its outbound traffic still goes only to the proxy ([D-126](decisions.md#d-126--dev-servers-the-user-can-open)).
*Source: D-012, D-025, D-049, D-050, D-066, D-126*

### VI. Strings at the boundary
Only strings and JSON cross between the host and the engine's process, as length-checked frames over its two pipes. Nothing else is shared.
*Source: D-005, D-006*

### VII. Safe by default
State-changing operations ask for approval unless a rule allows them. An automated reviewer may only make a decision stricter, never approve something the rules would not. A project's own code and settings run only after the user trusts the project. Secrets never reach prompts, the guest or the event log.
*Source: D-010, D-011, D-031*

### VIII. Events are the source of truth
Everything that happens is a JSON event with a host-stamped envelope, appended to the session log. UI, hooks, audit and resume read events; nothing reads hidden state instead.
*Source: D-006*

### IX. Bun alone
The programs are TypeScript in strict mode, built with `bun build --compile` for Linux x86-64, Linux ARM64 and macOS on Apple silicon, all from one machine. They have no npm package at run time: use what Bun brings, or write a small client of our own. Development packages are pinned. One part isn't TypeScript: the local reviewer's WebAssembly module, C built by a compiler that is pinned by its checksum and used only in development; the built file is checked in, and CI builds it again and compares the bytes. The Bun version is pinned with its checksum, and a new one is adopted only after the hostile, escape and platform tests pass with it on all three systems. The host is built so that it can't turn text into code and reads neither `.env` nor `bunfig.toml`.
*Source: D-021, D-300, D-303, D-311*

### X. Security is tested, not assumed
Every security rule (Articles III, IV, V, VII) has automated tests, on the built programs too, on all three systems. Every security bug found becomes a regression test before it is fixed.

### XI. Spec before code
No production code without a spec in `specs/NNN-feature/` that has acceptance criteria, a plan that passes the constitution check, and tasks linked to those criteria. Spikes are allowed, but their code is thrown away or rewritten under a spec. What JHarness 0.0.6, the last Java version, did is right until a spec changes it; the port's intended differences from it are in `product/differences.md`, which is closed.
*Source: D-026, D-310*

---

## Constitution check

Copy this into each feature's `plan.md` and answer every line.

| Article | Question | Pass? |
| --- | --- | --- |
| I | Does the change add a process, server or runtime outside the two programs? | |
| II | Does any side effect happen outside host code or skip permissions? | |
| III | Does it change the engine's lock, its limits or how long its process lives? | |
| IV | Does it start a process? Only through `ProcessRunner` with typed arguments? | |
| V | Does it make a network connection? Only through the proxy? | |
| VI | Does it pass anything but strings or JSON between host and engine? | |
| VII | Does it change approvals, trust or secret handling? | |
| VIII | Does every new action emit an event? | |
| IX | Does it add a package at run time, text turned into code in the host, or a built file that CI doesn't build again and compare? | |
| X | Are the security rules it touches covered by tests? | |
| XI | Does every task trace to an acceptance criterion? | |

## Quality gates (every pull request)

- `bun check` and all tests pass; the hostile and escape suites pass on the built programs when the engine changed.
- The comparison with 0.0.6 (`compare/`) passes for the parts that changed, or the spec names the difference.
- No `fetch`, socket, `Bun.spawn` or `node:child_process` outside their owning modules (`bunfig.toml`, `test/lint.test.ts`).
