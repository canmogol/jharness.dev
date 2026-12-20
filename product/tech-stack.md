# JHarness — Tech Stack

The stack is chosen to stay Native Image friendly: few reflection-heavy libraries, and thin clients of our own where an SDK might not compile.
Reasons for the main choices are in `decisions.md`.

Last updated: 2026-12-18

## Core

| Layer | Choice | Notes |
| --- | --- | --- |
| Language | Java 25 (LTS) | Records, sealed types; virtual threads for host I/O |
| Runtime and compiler | Oracle GraalVM 25.0.x (the long-term line, D-140) with Native Image | GFTC license: free redistribution, not for a fee |
| JS engine | GraalJS via `org.graalvm.polyglot:polyglot` + `js-isolate` | One platform classifier per release target |
| Isolate mode | `engine.IsolateMode=internal` | One process; the engine default, checked at startup, not set (experimental option in polyglot 25.0, D-034) |
| Sandbox | `SandboxPolicy.UNTRUSTED`, `HostAccess.UNTRUSTED` | Limits listed below |
| Build | Maven + `native-maven-plugin` | No uber JAR; reachability metadata in `META-INF/native-image/` |

## Libraries

| Area | Choice | Notes |
| --- | --- | --- |
| CLI parsing | picocli | Annotation processor generates native-image config |
| Terminal UI | JLine 3 | Line editing, raw mode, ANSI; verify under Native Image in P0 |
| HTTP | `java.net.http.HttpClient` | SSE streaming for models; always built with a `ProxySelector` pointing at the egress proxy |
| HTML to text | jsoup 1.24.1 | `api.fetch` turns pages into Markdown-like text (D-054); checked in the native smoke binary on Linux and macOS |
| Egress proxy | Own small HTTP forward proxy in the host (CONNECT + plain HTTP), on `127.0.0.1` with per-session credentials | Enforces `~/.jharness/network.rules` and `.jharness/network.rules`; no TLS interception |
| JSON | Jackson tree model | No DTO binding, so little reflection config |
| Diff | java-diff-utils | Edit previews and patches |
| Search | `rg` (ripgrep) through `ProcessRunner`; Java NIO glob + regex when `rg` isn't installed | Read-only; `--pre`, `--search-zip` and `--follow` blocked (D-027) |
| MCP | Our own thin client (`jharness-mcp`, D-076) | stdio and streamable HTTP |
| Local reviewer model | ModelJars 0.1.81 (models 0.5.23, vectors-core 0.1.45), in `jharness-model-helper` only (D-108) | Laya's ModernBERT forward pass with the Rust matrix kernel; its own native image with the Vector API and two substitutions (`Arena.ofShared`, `sysctlbyname`); never linked into `jharness` |
| Storage | JSONL session logs, JSON settings under `~/.jharness/` | No native database library |
| Tests | JUnit 5 (property tests over a seeded helper, D-193), Jazzer (fuzzing), the plugin's `nativeTest` | Security suites run on JVM and native |

## Model providers

| Provider | Implementation | Use |
| --- | --- | --- |
| OpenAI-compatible | Own thin Chat Completions client | Ollama, llama.cpp, vLLM, other providers; the way local models run in v0.1 |
| Claude | Own thin Anthropic Messages client | Native client, because the OpenAI-compatible endpoint is for testing and drops prompt caching |
| Local, in-process | ModelJars + Integrallis Models | After v0.1: too slow in the native image in P0 (D-035). The local reviewer runs Laya in a separate helper binary instead (D-108) |

Default local models: Qwen2.5-Coder-7B-Instruct (Q8_0 or Q4_K_M); alternative DeepSeek-Coder-V2-Lite-Instruct. Served by Ollama or llama.cpp in v0.1 (D-035).

Models are chosen through named profiles in `settings.json` (D-032).

Model requests are retried per profile (D-058):

| Profile key | Default | Range |
| --- | --- | --- |
| `retries` | 4 | 0 to 10 |
| `retryMaxWait` | 60 s | 1 s to 10 min |
| `responseTimeout` | 120 s | 5 s to 30 min |
| `contextWindow` | 32,768 tokens (`openai-compatible`), 200,000 (`anthropic`) | 2,048 to 10,000,000; above `maxTokens` |
| `promptCache` | `true` (`anthropic`) | `true` or `false`; `anthropic` profiles only |
| `promptCacheTtl` | `5m` | `5m` or `1h`; `anthropic` profiles only (D-234) |
| `logBodies` | `false` | `true` or `false`; the user's own settings only (D-235) |

Compaction (D-077): at `agent.compactAt` (0.8) of the window minus `maxTokens`, the model summarizes the older conversation in up to 2,048 tokens. Tokens are the model's own counts, else about 3.5 characters a token. With price tiers (D-233): at most 4 a profile, and compaction below the first tier less a fixed 5% unless `compactBelowTier: false`; a profile's own `compactAt` takes the same 0.5 to 0.95.

Prompt caching (D-078, D-234): Claude requests mark the system prompt and the last message with a `cache_control` breakpoint, 5 minutes unless `promptCacheTtl: "1h"`; without set cache prices, writes cost 1.25 × input (5 minutes) or 2 × (1 hour) and reads 0.05 × on Opus 5.5 and Sonnet 5.5, 0.025 × on Fable and Mythos 5.1 and later, and 0.1 × on other Claude models; OpenAI-compatible servers cache on their own, and their cached counts are read when reported.

Model body log (D-235): off by default; `<session>.bodies.jsonl`, mode 0600; 8 MiB per request body or response stream, 256 MiB per file.

`@path` mentions (D-078): up to 20 per prompt, 50,000 characters a file, 200,000 a prompt and at most a quarter of the context window (about 3.5 characters a token); folders list up to 200 entries.

## Action reviewer (optional, D-031)

A decision model, asked one `noul` question per state-changing operation: "The action fits the user's request." The answer from 0 to 1 is the confidence (specs 038, 075).

| Back-end | Where it runs | Notes |
| --- | --- | --- |
| `"model": "local"` | `jharness-model-helper` on this machine (D-108) | Laya Q8_0 (449 MB, Apache-2.0) on the CPU with ModelJars' Rust kernel; no network; 1–2 s a review |
| Jev | Hosted, System One API (`POST /v1/systemone`) | Action and context leave the machine |
| Any System One server | User-run, on this machine or the LAN | Same client as Jev |

| Key | Default | Range |
| --- | --- | --- |
| `model` | `jev-latest` | `local`, or any model name the server knows, such as `typesafe-jev-1.13.0` on DigitalOcean |
| `askBelow` | 0.90; 0.60 for `local` | 0 to 1 |
| `askBelowByKind` | none; `write` and `build` 0.15 for `local` (spec 076) | 0 to 1 per kind |
| `denyBelow` | 0.20; 0.02 for `local` | 0 to every ask threshold |
| `timeoutMs` | 3000; 10000 for `local` | 500 to 60000; a review waits for the local model to load (up to 30 s) before its timeout starts |
| `onError` | `ask` | `ask` or `deny` |
| `checks` | `true`: rule checks run before the model (spec 077) | `true` or `false` |

## Status line (D-080)

| Setting | Default | Notes |
| --- | --- | --- |
| `ui.statusLine` | `true`: model, context, mode, agents, cache, turn, workspace | `false`, or a list of those items in order |
| Refresh | After the events that change it, at most every 250 ms | Never per streamed chunk |
| `~/.jharness/statusline.js` | None | Subagent sandbox limits, no `api`, 1 s a run (10 s for the first), 64 KB file |

## Functions (D-112)

| Item | Limit | Notes |
| --- | --- | --- |
| Folders | `~/.jharness/functions/`, `.jharness/functions/` (trusted projects only) | A project function hides a user one of the same name |
| File | 16 KB, a `//` description line, then `function NAME(...)` | `NAME`: a lower-case letter, then letters and digits, at most 40 |
| Count | 50 functions | Files past it are listed, not loaded |
| Loading | Each block parses every file; a file runs the first time the block uses it | Same isolate, gate, hooks and limits as the block |

## Web session viewer (D-053, D-083)

| Part | Choice |
| --- | --- |
| Server | JDK `com.sun.net.httpserver`, in `jharness-web`, bound to `127.0.0.1` |
| Stream | Server-Sent Events of the stream-json lines (D-082) |
| Page | Embedded `index.html`, `app.js`, `markdown.js`, `app.css`; no outside resources |
| Access | 256-bit random token in the address; `Host` and `Origin` checks; GET only; at most 8 viewers |

## Sandbox limits (defaults, tune in P0)

Every value below can be changed in the `sandbox` section of `settings.json`, per profile (D-003). The policy, isolate mode and thread count are fixed.

| Option | Main agent | Subagent | Plugin (D-167) |
| --- | --- | --- | --- |
| `engine.MaxIsolateMemory` (hard) | 512 MB | 256 MB | 128 MB |
| `sandbox.MaxHeapMemory` (soft) | 256 MB | 128 MB | 64 MB |
| `sandbox.MaxCPUTime` per run | 30 s | 30 s | 2 s |
| Wall clock per run (watchdog; excludes approval and subagent waits) | 15 min | 15 min | 60 s |
| `sandbox.MaxThreads` | 1 | 1 | 1 |
| `sandbox.MaxASTDepth` | 100 | 100 | 100 |
| `sandbox.MaxOutputStreamSize` | 256 KB | 256 KB | 256 KB |
| `sandbox.MaxErrorStreamSize` | 256 KB | 256 KB | 256 KB |
| `engine.MemoryProtection` (`engine.IsolateMemoryProtection` in polyglot 25.0, experimental) | `off` by default in v0.1; `auto` or `on` opt-in (D-036) | Same | Same |

## Operation timeouts and output (D-028)

| Operation | Default | Maximum the model can request |
| --- | --- | --- |
| git, Maven, Gradle, npm | 2 min | 10 min |
| `api.http` | 30 s | 2 min |
| `api.mcp` | 60 s | 10 min |
| `rg` | 60 s | 60 s |

Process results return the exit code and the last 30,000 characters of output (configurable up to 150,000); the full output stays in the session log. No long-lived background processes in v1 (D-029).

## Threads

- Agent isolates run on platform threads, one per agent.
- Virtual threads serve blocking host I/O: model streaming, HTTP, and git, Maven, Gradle, npm and `rg` processes.
- Workspace file and folder opens never block on a FIFO, a device or a socket (spec 203, D-229): `openat` with
  `O_NONBLOCK` and `O_NOFOLLOW` through the Foreign Function and Memory API, then `fstat`; anything but a plain file (a
  folder, for a folder), or another file than the one checked, is refused before it is read, so a FIFO, a device or a
  socket swapped in costs no wait, no thread and no slot. A network or FUSE file system that stops answering can still
  block an open or a read, as it does any host file read. Per-platform constants for
  linux-amd64, linux-aarch64 and macos-aarch64; elsewhere these opens are refused, as on systems without
  `SecureDirectoryStream` before. They gate
  every `api.fs` write and delete (the checkpoint before and after it), `git restore`, `/diff`, `/undo` and `api.code`
  edits. Spec 180's 5 s wait, one-stuck-open-per-step rule and 32-slot cap are gone with the opens that could block.
- Spec 201 (F-13): on Linux a child that reads back paths (a tool's `reads`, `processes.readable`, deny-listed workspace
  files) gets them bound by descriptor: JHarness opens each from `/` with `O_PATH | O_NOFOLLOW` through the Foreign
  Function and Memory API, refuses links, FIFOs, devices and sockets, and passes the descriptors to bubblewrap
  (`--ro-bind-fd`, bubblewrap 0.8+). The JDK closes every descriptor above 2 in a child, so `ProcessRunner` starts these
  runs with `posix_spawn` (glibc 2.34+ for `addclosefrom_np`): the given descriptors as 3, 4, ..., every other one closed,
  signals at their defaults, and a named thread that waits for the child without reaping it until `kill` can no longer
  reach a reused pid. Other runs, and every macOS run, start through the `ProcessBuilder` as before.
  Minimum versions for descriptor binds: bubblewrap 0.8 and glibc 2.34 (Ubuntu 22.04 ships bubblewrap 0.6.1, RHEL 9
  and its rebuilds 0.4.1). Both are checked once at start; without them a start-up notice says so, `processes.readable`
  folders are bound by path (F-13's risk), and a run with a tool's `reads` or a read-back file is refused. A run binds
  at most 2000 paths, within the open files soft limit (`ulimit -n`).

## Build tools JHarness drives (v1)

| Tool | Notes |
| --- | --- |
| git | Hooks, fsmonitor, `ext::` protocol, signing, signature checks and repo-defined filter drivers disabled on every call; `GIT_WORK_TREE` pinned to the workspace (D-052) |
| Maven (`mvn`, `./mvnw`) | Batch mode; wrapper only in trusted projects |
| Gradle (`./gradlew`, `gradle`) | Plain console, `--no-daemon`; wrapper must pin `distributionSha256Sum` |
| npm | `--ignore-scripts` on install; `npm ci` with a lockfile |
| rg | Search only; read-only, no network, no approval needed |

## Network

All outbound traffic goes through the host egress proxy (decision D-025).

| Client | How it uses the proxy |
| --- | --- |
| Java `HttpClient` | `ProxySelector` set once in the host |
| npm | `HTTPS_PROXY` / `HTTP_PROXY` |
| git | `-c http.proxy=...`; ssh remotes blocked in v1 |
| Maven | Generated global settings file (`--global-settings`) with the proxy entry |
| Gradle (and JVMs a build starts) | `http(s).proxyHost/Port/User/Password` in `JAVA_TOOL_OPTIONS`, never on argv (D-049) |

## OS sandbox for build tools

The sandbox also limits network access to the proxy port, so a build script can't skip the proxy (D-049). git and `rg` get no network.

| Platform | Mechanism | Network for build tools |
| --- | --- | --- |
| Linux | bubblewrap (`/usr/bin/bwrap`); Landlock not used for now (D-048) | Private network namespace; `jharness __proxy-bridge` inside forwards `127.0.0.1:<port>` to the proxy's Unix socket |
| macOS | Seatbelt (`/usr/bin/sandbox-exec` with a generated deny-by-default profile) | `(allow network-outbound (remote ip "localhost:<port>"))`; Gradle also gets any `localhost` port (D-050) |

## Platforms and release

| Item | Choice |
| --- | --- |
| Targets | linux-amd64, linux-aarch64, macos-aarch64 (Windows later; GraalVM no longer supports macOS x64) |
| CI | GitHub Actions matrix |
| Distribution | GitHub releases with checksums, Homebrew tap, install script; each archive holds `jharness` and `jharness-model-helper` (D-108) |
| macOS | Code-signed and notarized |
| Development | On the JVM; native builds in CI and before releases |
| Source license | MIT (`LICENSE`) |
| Third-party notices | `THIRD-PARTY-NOTICES.md` and `third-party-licenses/`, written from the Maven build by `scripts/third-party-notices.py` and checked in CI; licenses allowed in `config/license-allowlist.json` (D-230) |
