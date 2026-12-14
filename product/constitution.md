# JHarness — Constitution

The rules every feature must follow. A feature's `plan.md` must pass the constitution check below before tasks are written. Changing an article needs a new entry in `decisions.md` that says why.

Version 1.9 · Ratified 2026-11-16 · Amended 2026-12-14 (Article IV: language servers, D-202), 2026-12-05 (Article V: servers the user can open, D-126), 2026-12-01 (Articles I and IV: the local reviewer's model helper, D-108), 2026-11-24 (Articles IV and V: tool definition files, D-066), 2026-11-20 (Article V: Gradle loopback on macOS, D-050), 2026-11-17 (Article VII: reviewer only tightens, D-031; Article III: JS-only hooks, D-022, and configurable limit values, D-003; Article IV: stdio MCP servers, D-023, and `rg`, D-027)

---

## Articles

### I. One process, one binary
JHarness ships as one native executable. Agent isolates run inside that process (`engine.IsolateMode=internal`). The only child processes are the host's typed tool operations (Article IV). One exception: `jharness-model-helper` ships next to it and runs only for the optional local reviewer, as a child process with no network ([D-108](decisions.md#d-108--local-reviewer-laya-in-a-shipped-helper-binary)). Everything else works with `jharness` alone.
*Source: D-001, D-002, D-108*

### II. The host owns every side effect
Files, network, processes, model calls and secrets are handled only by Java host code. Agent JavaScript reaches them only through the `api` facade, and every `api` call goes through permissions.
*Source: D-005, D-007*

### III. Agent code is untrusted
Every agent context runs under `SandboxPolicy.UNTRUSTED` and `HostAccess.UNTRUSTED`, with hard memory and CPU limits, one thread and a wall-clock watchdog. One `Engine` per agent; a fresh `Context` per run. Hooks are JS only and run under the same rules. Users may change limit values through settings; no feature or setting may remove a limit, change the policy or isolate mode, or allow more than one thread.
*Source: D-003, D-004, D-022*

### IV. No shell
Agent code cannot start processes. The host starts processes only through `ProcessRunner`: typed git and `rg` operations, typed operations from tool definition files (Maven, Gradle, npm and any tool the user or a trusted project defines), stdio MCP servers from the user's own configuration, language servers from the user's own `languageServers` settings or the shipped ones, only in a trusted project, in the OS sandbox with no network unless the user's entry allows it through the proxy and with memory and CPU-time limits from configuration ([D-202](decisions.md#d-202--language-server-diagnostics-after-edits)), and `jharness-model-helper` from the folder of the running `jharness` binary. A tool definition maps typed, pattern-checked fields to fixed arguments; it never passes free-form arguments, and it may not name a shell or a command runner as its executable. Every process gets an argv list: never `sh -c`, never a command string built by concatenation, never an executable from inside the workspace except a wrapper that a definition in the user's own folder names, in a trusted project.
*Source: D-008, D-009, D-023, D-027, D-066, D-108, D-202*

### V. All network traffic goes through the host proxy
Every outbound connection, from the Java `HttpClient` and from every command-line tool, goes through the host egress proxy and its rules files. No code may build an HTTP client or open a socket that skips it. Build tools run in an OS sandbox that only allows the proxy port. One exception: on macOS, a tool whose definition sets `loopback` (the shipped Gradle definition, for Gradle's daemon) may also use any loopback port, which also lets it accept connections from the LAN ([D-050](decisions.md#d-050--gradle-on-macos-uses-loopback)). Only definitions in the user's own folder may set it. Connections may also come *in*: an operation whose definition in the user's own folder sets `serves`, running in the background, may accept connections on that one port from the user's computer (on Linux through a forward that listens on loopback only; on macOS, where Seatbelt can't tell loopback from all addresses, the LAN may reach it too). Its outbound traffic still goes only to the proxy ([D-126](decisions.md#d-126--dev-servers-the-user-can-open)).
*Source: D-012, D-025, D-049, D-050, D-066, D-126*

### VI. Strings at the boundary
Only strings and JSON cross into and out of isolates. No live host object is handed to the guest.
*Source: D-005, D-006*

### VII. Safe by default
State-changing operations ask for approval unless a rule allows them. An automated reviewer may only make a decision stricter, never approve something the rules would not. A project's own code and settings run only after the user trusts the project. Secrets never reach prompts, the guest or the event log.
*Source: D-010, D-011, D-031*

### VIII. Events are the source of truth
Everything that happens is a JSON event with a host-stamped envelope, appended to the session log. UI, hooks, audit and resume read events; nothing reads hidden state instead.
*Source: D-006*

### IX. Native Image first
Every dependency must build and run under GraalVM Native Image on Linux and macOS before it is adopted. Prefer small libraries and our own thin clients over large SDKs.
*Source: D-001, D-021*

### X. Security is tested, not assumed
Every security rule (Articles III, IV, V, VII) has automated tests, on the JVM and on the native binary. Every security bug found becomes a regression test before it is fixed.

### XI. Spec before code
No production code without a spec in `specs/NNN-feature/` that has acceptance criteria, a plan that passes the constitution check, and tasks linked to those criteria. Spikes are allowed, but their code is thrown away or rewritten under a spec.

---

## Constitution check

Copy this into each feature's `plan.md` and answer every line.

| Article | Question | Pass? |
| --- | --- | --- |
| I | Does the feature add a process, server or runtime outside the binary? | |
| II | Does any side effect happen outside host code or skip permissions? | |
| III | Does it change sandbox policy, limits, engine or context lifetime? | |
| IV | Does it start a process? Only through `ProcessRunner` with typed arguments? | |
| V | Does it make a network connection? Only through the proxy? | |
| VI | Does it pass anything but strings or JSON across the isolate boundary? | |
| VII | Does it change approvals, trust or secret handling? | |
| VIII | Does every new action emit an event? | |
| IX | Does every new dependency build and run under Native Image? | |
| X | Are the security rules it touches covered by tests? | |
| XI | Does every task trace to an acceptance criterion? | |

## Quality gates (every pull request)

- All tests pass on the JVM; security suites also pass on the native binary for Linux and macOS.
- No new dependency without a Native Image check (Article IX).
- No new `HttpClient`, `Socket`, `ProcessBuilder` or `Runtime.exec` outside their owning modules (enforced by an architecture test).
