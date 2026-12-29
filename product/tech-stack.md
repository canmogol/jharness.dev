# JHarness — Tech Stack

What JHarness is made of. The Java version's stack (Java 25, GraalVM, GraalJS, JLine, Jackson) is [at tag v0.0.6](https://github.com/canmogol/jharness.dev/blob/v0.0.6/product/tech-stack.md). Reasons for the main choices are in [decisions.md](decisions.md), D-300 on; which folder holds what is in [architecture.md](architecture.md). Settings with their defaults and ranges are in the [user guide](../docs/user-guide.md).

Last updated: 2026-12-27

## Core

| Layer | Choice | Notes |
| --- | --- | --- |
| Language | TypeScript, strict, erasable syntax only | ES modules; `bun check` |
| Runtime | Bun 1.5.0, pinned by checksum (`scripts/setup.sh`) | One thread for the whole host; work that takes long goes in slices |
| JS engine for agent code | JavaScriptCore in `jharness-engine`, a program of its own | A locked process for each run (D-301); a bare `node:vm` context inside it, which isn't what safety rests on |
| Build | `bun build --compile` (`build.sh`) | `jharness`, `jharness-engine`, and `jsbox` for tests (D-303) |
| Packages at run time | None | `@types/bun` for the type check only |

## Our own instead of libraries

| Area | Where | Notes |
| --- | --- | --- |
| Command line | `src/cli/options.ts` | Behaves as picocli did |
| Terminal and line editor | `src/cli` | Behaves as JLine 4.7.1 did (D-308) |
| HTTP client | `src/net/httpclient.ts` | HTTP/1.1 on `node:net` and `node:tls`; connects only to the session's proxy (D-307) |
| Egress proxy | `src/net/egressproxy.ts` | CONNECT and plain HTTP on `127.0.0.1`, credentials for each session; enforces the network rules; no TLS interception (D-025) |
| JSON | `src/events/json.ts` | Reads and writes as Jackson did |
| Regular expressions from outside | `src/events/javapattern.ts` | Java's syntax in linear time; none becomes a `RegExp` in the host |
| HTML to text, diffs, globs | `src/net`, `src/host`, `src/events` | As jsoup, java-diff-utils and Java's globs did |
| Model providers, MCP and language server clients | `src/llm`, `src/mcp`, `src/lsp` | Thin; no SDK |
| Search | `rg` through the process runner; `src/process/walksearch.ts` when it isn't installed | `--pre`, `--search-zip` and `--follow` never (D-027) |
| System calls | `bun:ffi` (`src/events/libc.ts`, the engine's lock, sound) | Files opened by descriptor, no link followed, nothing waited for |
| Storage | JSONL session logs, JSON settings under `~/.jharness/` | No database |
| Local reviewer model | `src/reviewer`, a mode of `jharness` | Laya's forward pass in TypeScript over Workers; its matrix products in a WebAssembly SIMD module, C built by Zig 0.17.1 during development and checked in (D-311) |
| Tests | `bun test`; `compare/` runs 0.0.6's Java classes on the same input (D-304) | Python scripts for hostile code, terminals and whole programs |

## Limits for agent code

Each can be changed in the `sandbox` section of `settings.json` (D-003). The names are those of the Java version, so that settings stay valid (D-306).

| Setting | Main agent | Subagent | Plugin |
| --- | --- | --- | --- |
| `engine.MaxIsolateMemory` (hard on Linux with a systemd user session; on macOS JHarness watches it, by all that the process has in memory; at least 64 MB) | 512 MB | 256 MB | 128 MB |
| `sandbox.MaxHeapMemory` (watched by the host) | 256 MB | 128 MB | 64 MB |
| `sandbox.MaxCPUTime` for a run | 30 s | 30 s | 2 s |
| `wallClock` for a run, without waits for the user and subagents | 15 min | 15 min | 60 s |
| `sandbox.MaxOutputStreamSize`, `sandbox.MaxErrorStreamSize` | 256 KB each | 256 KB each | 256 KB each |

`engine.MemoryProtection`, `sandbox.MaxASTDepth` and the two `watchdog` settings are accepted and have no effect.

## Sandboxes

| | Agent code | Processes: git, `rg`, build tools, MCP and language servers |
| --- | --- | --- |
| Linux | bubblewrap with every namespace of its own, two seccomp filters, an empty environment and no files but the program and its libraries; a cgroup for memory (D-302) | bubblewrap with a root of what the run needs; its own network namespace, from which `jharness __proxy-bridge` leads to the proxy's Unix socket |
| macOS | Seatbelt, "deny default" | Seatbelt (`/usr/bin/sandbox-exec`) with a generated profile; only the proxy's port on `localhost` |

- **bubblewrap 0.5 or later** for agent code (`--clearenv`).
- **`--ro-bind-fd`** for runs that read back what is hidden (spec 201): bubblewrap 0.10, or an older one with the security update that Debian 12 (0.8.0), Ubuntu 22.04 (0.6.1) and Ubuntu 24.04 (0.9.0) have. Without it `processes.readable` folders are bound by path, and the other such runs are refused.
- The program asks `bwrap --help` for both options, once, as the version doesn't tell.
- git and `rg` get no network, but for git's `fetch`, `pull` and `push`, which go through the proxy.
- Every process starts through `src/process/runner.ts` or `src/engine/engine.ts`, with an environment made for it. A guard process ends what a killed jharness left.

## Platforms and release

| Item | Choice |
| --- | --- |
| Targets | Linux x86-64, Linux ARM64, macOS on Apple silicon (D-303) |
| CI | GitHub Actions |
| Distribution | GitHub releases with checksums, attestations and an SBOM; `scripts/install.sh`; the Homebrew tap `canmogol/jharness` |
| License | MIT; notices in `THIRD-PARTY-NOTICES.md` |
