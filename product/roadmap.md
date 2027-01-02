# JHarness — Roadmap

Features in build order. Each phase ends with a gate it must pass before the next starts. No dates are set yet.
How each phase is built and tested is in `../plan.md`; why each choice was made is in `decisions.md`.

Last updated: 2027-01-01

---

## Phase 0 — Spike

Prove the risky parts before building features.

- [x] Native binary on Linux and macOS that runs JS in a `js-isolate` context under the UNTRUSTED policy and calls a host `api` method
- [x] Measure binary size, start-up time, isolate creation time and memory
- [x] Check memory protection keys on Linux
- [x] Load and run a ModelJars model inside the native binary; measure speed on an 8k-token prompt
- [x] Check that the default local models are available and qualified in the ModelJars catalog
- [x] Repository and MIT license
- [x] CI skeleton, `SECURITY.md`, CONTRIBUTING

Spec: `../specs/001-p0-spike/`

**Gate:** numbers recorded; both OS builds run; go/no-go on ModelJars in the native image.

**Gate passed 2026-11-18:** numbers in `../docs/testing/p0-results.md`; native builds run on linux-amd64, linux-aarch64 and macos-aarch64; ModelJars is a no-go for v0.1 (D-035), so local models use the OpenAI-compatible client.

## Phase 1 — Core loop MVP

- [x] Model providers: OpenAI-compatible (local models through Ollama or llama.cpp), Claude (native) (D-035)
- [x] Model profiles in `settings.json`; `--model` and `/model` (D-032)
- [x] Agent loop: stream reply, extract the JS block, run it, return result or error with line numbers
- [x] Isolate manager: one Engine per agent, fresh Context per run, limits, watchdog
- [x] `api`: readContext, readFile, writeFile, editFile, listFiles, grep, git, emit
- [x] `ProcessRunner` with git and `rg` (search), Java search fallback when `rg` is missing
- [x] `api.d.ts` and examples in the system prompt
- [x] Permissions: ask, accept-edits, read-only (plan), bypass (now auto, D-102); permanent approvals per project
- [x] Approvals inside a running JS block (watchdog pauses while waiting)
- [x] Project trust prompt
- [x] Checkpoints, `/undo`, `/rewind`; diff review; Esc to interrupt
- [x] File policy: workspace read-write, mounted folders read-only, deny list
- [x] Event bus and JSONL session log
- [x] `JHARNESS.md` project memory; layered JSON settings
- [x] JLine TUI
- [x] Secrets from environment variables or a 0600 file
- [x] Replay provider for deterministic tests

**Gate:** fixes a seeded bug in a sample repo end to end, with a local model and with Claude.

The local-model run is recorded in `../docs/testing/p1-gate.md`; the live Claude run is a Phase 4 release check (D-045).

**Gate passed 2026-11-19:** attempt 2 with `qwen/qwen3.6-27b` fixed the seeded bug and committed it in one turn (`../docs/testing/p1-gate.md`); fixes from attempt 1 landed in specs 008–010.

## Phase 2 — Build tools and hardening

- [x] Maven, Gradle and npm typed operations through `ProcessRunner`
- [x] Per-operation timeouts with `timeoutMs` (2 min default, 10 min max for builds) and process-tree kill
- [x] Output returned to the model capped at the last 30,000 characters plus exit code; full output in the session log
- [x] Command-execution checks (no shell, pinned executables, argument validation, git hardening, clean environment, process-tree kill)
- [x] OS sandbox for build tools (bubblewrap or Landlock on Linux, Seatbelt on macOS)
- [x] `api.http` and web fetch
- [x] Egress proxy in the host: every HTTP client and command-line tool goes through it (HTTP clients: spec 011; Maven, Gradle and npm: spec 013; git: spec 017)
- [x] Rules files `~/.jharness/network.rules` (general) and `.jharness/network.rules` (project); DNS pinning; `/network` commands
- [x] OS sandbox allows network only to the proxy port
- [x] Offline mode: network default deny, Maven/Gradle/npm offline flags, no update checks (D-033)
- [x] Injection, malicious-repo and sandbox-escape test suites, on JVM and native (spec 018)
- [x] Retries of build and git runs that the macOS sandbox refuses at the proxy port (spec 019)
- [x] Model profiles; retries and rate-limit handling (spec 020)
- [x] `--debug`, `jharness log <session>`, local crash reports (spec 021)
- [x] Control characters escaped in the TUI and `-p` output (spec 022)
- [x] Typed build parameters: skip tests, Maven profiles, threads and `install`, Gradle parallel and continue, npm omit-dev (spec 023)
- [x] `/` and Tab list and complete the slash commands (spec 024)

**Gate:** every runaway, out-of-memory, injection and escape test is contained on Linux and macOS.

**Gate passed 2026-11-23:** all 35 security cases contained on linux-amd64, linux-aarch64 and macos-aarch64, on the JVM and in the native binary; RUN-08 on macOS is the recorded exception (D-056). Run in `../docs/testing/p2-gate.md`.

## Phase 3 — Extensibility

- [x] Custom JS agents in `.jharness/agents/` (spec 025)
- [x] Subagents via `api.spawnAgent` (spec 026)
- [x] Background subagents, `/agents` and `/stop` (spec 027)
- [x] Follow a subagent live (`/follow sub-N`) (spec 030)
- [x] Switch to an agent, answer its questions and talk to it (spec 032)
- [x] Held background questions: wait for the user with a notice (spec 033)
- [x] Subagents that don't block: no `api.waitAgent`, a finished subagent's reply starts a main turn, `/answer` (D-087, spec 054)
- [x] A main prompt that never blocks: turns behind a live prompt, a queue for messages sent meanwhile, Esc on the prompt, `/answer main` (D-088, spec 055)
- [x] File and folder deletes: `api.deleteFile`, `api.deleteFolder`, undoable, folders always ask (D-089, spec 056)
- [x] Checkpoint cleanup: other sessions' saved files go after `files.checkpointDays` (D-090, spec 057)
- [x] Input at the bottom: the prompt starts on the row above the status line and stays there; resizes keep the status row free (D-091, spec 058)
- [x] Build tools as definition files in `~/.jharness/tools/` and trusted projects; `api.tool` and `api.tools()` (spec 028)
- [x] Prompt examples for small models, each run by a test against a test project; why git and `rg` stay in Java (spec 029)
- [x] JS hooks (pre-tool, post-tool, stop); no shell hooks (spec 034; `examples/.jharness/hooks/guard.js` is the gate's hook example)
- [x] Slash commands (Markdown templates and JS) (spec 035)
- [x] MCP client (stdio, streamable HTTP), called from JS through `api.mcp`; stdio servers started through `ProcessRunner` in the OS sandbox (spec 037)
- [x] Todo list and plan mode (spec 036)
- [x] Optional action reviewer: a System One API decision model (Jev, or a local equivalent such as Laya); only tightens; fails to ask (D-031, spec 038)

**Gate:** one custom agent and one hook ship as working examples.

**Gate passed 2026-11-24:** the shipped reviewer agent and guard hook pass all 13 checks of `scripts/p3-gate.sh` in the native binary on linux-amd64 and macos-aarch64, and CI runs it on every target. Run in `../docs/testing/p3-gate.md`.

## Phase 4 — Context and release (v0.1)

- [x] Token counting and auto-compaction (spec 039)
- [x] Prompt caching, `@file` mentions (spec 040)
- [x] `/quit` and `/q` aliases; Tab completes command arguments (spec 041)
- [x] Status line: built-in items and `~/.jharness/statusline.js` (spec 042)
- [x] Resume and fork sessions (spec 043)
- [x] Headless mode with text, JSON and stream-JSON output; `--mode` (spec 047)
- [x] Read-only web session viewer on `127.0.0.1`, reading the same event stream as headless mode; no approvals from the browser; doesn't gate v0.1 (D-053, spec 048)
- [x] Manual browser and terminal-size checks of the viewer and TUI, never in CI (D-086, spec 053)
- [x] Control the session from the browser on this computer: a watch link and a control link; messages, answers, stop and mode (D-130, spec 097)
- [x] Panels and commands in the browser: agents, todos, processes, model, diff, undo, compact, clear (D-131, spec 098)
- [x] Subagents, commands, rewind and auto mode in the browser (D-132, spec 099)
- [x] Remote access to the browser view through Tailscale Serve, with a QR pairing code (D-133, spec 100)
- [x] Native builds in the sandbox: a private `/tmp` on Linux, the user's temp folder on macOS for operations that opt in (D-134, spec 101)
- [x] Static analysis in CI: all javac lints and Error Prone as errors, more architecture rules, CodeQL, script and workflow linters, Dependabot (D-135, spec 102)
- [x] Property tests and fuzzing for the parsers and policies, nightly fuzzing and mutation testing, coverage in CI, and checks for the environment, thread names, test timing, slow terminals and cancellation (D-136, spec 103)
- [x] Release test on clean machines by a separate tester, with findings in a file (D-137, spec 104); before every tag and after each batch of user-visible changes (D-156)
- [x] Split `Tui.java` into parts by concern, with no behaviour change (D-138, spec 105)
- [x] TUI: `/help` wraps at word boundaries, and a narrower window redraws the lines above the input without stale copies (release test findings F-08, F-10; D-151, spec 117)
- [x] TUI: a taller window keeps the conversation, the waiting line hides while a question waits, closing the terminal writes no crash report, Ctrl-C marks the line it drops, a queued message shows when it goes, long lines wrap at word boundaries, "1 line" (release test round 2 findings F-01, F-02, F-04–F-07, F-10; D-158, spec 123)
- [x] git and diffs: a pull request's per-mode questions documented as spec 114 has them, diffs count lines as git does, a refused `api.github.com` says how to allow it (release test round 2 findings F-03, F-08, F-09; D-159, spec 124)
- [x] Fix: the slow-terminal buffer works again with JLine 4.7.1's system terminal, and a terminal it can't wrap fails the tests (D-136, D-160, spec 125)
- [x] SonarQube Cloud analysis in CI as a report, for one week; then a gate or dropped (D-139, spec 106); dropped after the comparison (D-192, spec 156)
- [x] Dependency and code checks: dependency-check gate, SpotBugs and FindSecBugs reports, minimal Checkstyle gate (D-141, spec 107)
- [x] Anthropic context window from the Models API (D-142, spec 109)
- [x] CI build speed and reliability: `-Ob` native builds on pull requests, a nightly `--future-defaults=all` report, a Maven cache with a fallback and retries for Maven Central's 429s (D-143, spec 108)
- [x] Usage tracking (tokens, cost) (spec 049)
- [x] Evals on real repo tasks (spec 051)
- [x] Go tool: shipped `go.json` and `gofmt.json`, modules only through the egress proxy and proxy.golang.org, no git, no toolchain downloads (D-092, spec 059)
- [x] Tool update notices and write hints: new or changed shipped tools named at the start; refused writes explained to the model (D-093, spec 060)
- [x] Ranged and binary reads: `api.readFile` by lines or bytes, `api.readBytes` as base64, hex or a charset (D-094, spec 061)
- [x] GitHub releases with checksums, build attestations, Homebrew tap, install script; the first release follows the other v0.1 items (D-095, spec 062)
- [x] Capabilities and commands overview in the README and the system prompt (D-096, spec 063)
- [x] `/clear`: empty the conversation, keep the files and the session (D-097, spec 064)
- [x] TUI waiting line: an animated line above the status line says what the agent waits for, with the time and how to stop it (D-144, spec 110)
- [x] Dictation on the prompt: Ctrl+G records, local whisper.cpp transcribes into the prompt (D-145, spec 111)
- [x] TUI: a thin line under each sent message sets it apart from the reply (D-146, spec 112)
- [x] `/events none` shows only the replies: the code the agent runs is hidden too (D-147, spec 113)
- [x] git: create and switch branches, and open GitHub pull requests (D-148, spec 114)
- [x] macOS CI in its own run with a 5-minute queue limit on pull requests; merging after a local macOS run when no runner came (D-149, spec 116)
- [x] Browser view: a collapsible menu on the left, a full-width message box with Send and Stop inside, and a header with the current model and status (D-150, spec 115)
- [x] More build tools: shipped pnpm, Yarn, uv, pip, pytest and Cargo definitions; make and Docker left out (D-152, spec 118)
- [x] macOS code signing and notarization (D-253, spec 218)
- [x] `jharness update` with signature verification (D-253, spec 218)
- [x] Live Claude run of the P1 gate scenario (D-045, `docs/testing/p1-gate.md`)
- [x] User guide, `api` reference, extension authoring guide (D-098, spec 065)
- [x] Compaction for thinking models; the context window from the server (D-099, spec 066)
- [x] TUI polish: a line above the input, the agent in the status line, questions at once (D-100, spec 067)
- [x] TUI polish 2: no streamed chunks as event lines, a row of waiting questions, numbered code blocks and `/copy` (D-101, spec 068)
- [x] Modes and commands: `/mode`, Shift+Tab, `auto`, stricter subagent modes, commands the model writes, `/c-NAME`, `/extensions` (D-102, spec 069)
- [x] Alt+Backspace stops at `/` (D-103, spec 070)
- [x] No `/plan`, no `[plan]` in the prompt (D-104, spec 071)
- [x] `/a-NAME TASK` starts a custom agent in the background (D-105, spec 072)
- [x] Colored event lines, failures in red (D-106, spec 073)
- [x] TUI fixes: no reply text on the input line, a waiting and working count in the status line, a cleared screen at start (D-111, spec 078)

**Gate:** v0.1 tagged; signed binaries for Linux and macOS; the manual browser and terminal checks pass on both (D-086, `docs/testing/manual-checks.md`).

## After v0.1

- [x] Long-lived background processes: watch modes and long builds; a server stays inside its sandbox (D-125, spec 092)
- [x] Dev servers you can open: an operation that `serves` a port is reachable at `http://localhost:PORT` (D-126, spec 093)
- [x] One name per subagent in Tab: the custom agent's name when it's unique, else `sub-N` (D-127, spec 094)
- [x] The same subagent names for /todos and /answer (D-128, spec 095)
- [x] More dev servers, on a port the agent can choose: Spring Boot, Quarkus, `npm run dev`, `npm start` (D-129, spec 096)
- Windows
- Extensions installed from a git URL
- [x] One answer per question across the terminal and the browser (D-154, spec 120)
- Image input and web search
- A Java SDK for embedding JHarness
- In-process local models with ModelJars, when D-035's conditions are met
- [x] Spike a model helper binary with the Rust backend, started over stdio; first for a small reviewer model (D-035, D-031, D-107, spec 074; `docs/model-helper-spike.md`)
- [x] Local reviewer: ship the model helper with Laya, weights through the proxy, a `ProcessRunner` entry, the short question and calibrated thresholds (D-107, D-108, spec 075; thresholds from 16 cases, calibration below)
- [x] Calibrate the local reviewer: measure Laya on a larger case set and set `askBelow` and `denyBelow` from it; thresholds per action kind (D-108, D-109, spec 076; `docs/local-reviewer.md`)
- [x] Checks the model can't make from a summary alone: rule checks before the model ask about CI configuration, setup scripts, build files, deleted tests, pushes and destructive MCP tools the request doesn't mention (D-109, D-110, spec 077; `docs/local-reviewer.md`)
- [x] Functions the model writes once and reuses: saved in the project or the user's folder, loaded into every block as `fn.NAME`, composable (D-112, spec 079)
- [x] Agents the model writes, and continuing a finished subagent instead of spawning a new one (D-113, spec 080)
- [x] `/extensions` as tables, the names in color (D-114, spec 081)
- [x] Mounts without a restart: `/mount`, `/unmount`, `api.requestMount` (D-115, spec 082)
- [x] Code that didn't run gets one correction instead of ending the turn (D-116, spec 083)
- [x] A question takes the prompt however late the prompt starts reading; CI runs once per change (D-117, spec 084)
- [x] The status line's context size follows `/model` at once (D-118, spec 085)
- [x] A smaller system prompt: rarely used types and the user's guide behind `api.help` (D-119, spec 086)
- [x] Command help with an "Actions:" section and headings; a download's progress redrawn in place (D-120, spec 087)
- [x] `/extensions` with headings, tables as wide as the terminal, and each custom agent's model (D-121, spec 088)
- [x] Tab offers folders after `/mount`, and no longer guesses at typos (D-122, spec 089)
- [x] No argument is dropped after a request object (D-123, spec 090)
- [x] `/todos` for any agent, with add, done and remove; the agent is told (D-124, spec 091)
- [x] Themes: six built-in themes (Dracula, Night Owl, Catppuccin Mocha; Catppuccin Latte, Ayu Light, Solarized Light) and your own, for the TUI and the browser view; `/theme` and `ui.theme` (D-155, spec 121)
- [x] Skills: folders of instructions with helpers and files, listed by name and description in the system prompt, read with `api.skill`, invoked with `/s-NAME`, written with `api.saveSkill` after the user's yes (D-157, spec 122)
- [x] Browser view: routine lines (allowed decisions, exit 0, ok api calls) hidden as in the TUI, with a "details" checkbox to show them (D-161, spec 126)
- Possibly: an api that returns objects instead of JSON strings, so calls chain without `JSON.parse` (D-005, D-112)
- [x] Richer summaries for the reviewer: paths for `git add` and `restore`, the commit message and the whole MCP input, each measured on new cases; edit diffs measured and left out (D-110, D-153, spec 119; `docs/local-reviewer.md`)
- Possibly: a GPU kernel for the local reviewer (Metal on macOS, CUDA or Vulkan on Linux), if a slower CPU misses the timeout; ModelJars 0.1.81 has none (D-108, spec 075 plan)
- (No longer planned: the Java helper is to be replaced, see "JHarness on Bun") Drop the model helper's two native substitutions once ModelJars can choose the Rust kernel's arena and vectors-core reads CPU counts with `sysctlbyname` (D-107, D-108)
- Test memory protection keys on a Linux machine that has them; make `auto` the default if it works (D-036)
- IDE integration
- [x] Web companion UI for a running session: prompts and approval answers from the browser; phone and tablet access with real authentication and TLS (D-053; done by D-130, D-131, D-132, D-133 and D-154)
- [x] Syntax highlighting for code blocks in the TUI and the browser view, in the theme's colors (D-162, spec 127)
- [x] TUI prompt history per project, in `~/.jharness/projects/<folder>/history`; the old shared file is left alone (D-163, spec 129)
- [x] Browser view: the menu is resized by dragging its edge (or with the keyboard), remembered per browser; the same helper for the plugins pane (D-164, spec 130)
- [x] Browser view: agent cards with a status pill, elapsed time, the current step and a reply preview (D-165, spec 131)
- [x] An "always for this project" answer to the action reviewer's question takes effect: a saved rule answers before the reviewer's model in every mode; rule checks still ask (D-166, spec 132)
- [x] Plugins: folders with a manifest and JS that follow the session's events, show rows in the TUI and a resizable pane in the browser view, offer actions the user picks, and call the `api` through the gate (D-167, spec 128)
- [x] Browser view: follows the conversation as it streams while the reader is at the bottom; scrolling up stops it, Jump to latest resumes it (D-168, spec 133)
- [x] Git token setup: a missing or refused token says which key to add, where the secret goes, the permissions and the restart; `api.help("jharness")` explains it; tokens per owner or repository, the most specific key wins (D-169, spec 134)
- [x] git: `api.git({op: "pr"})` returns `exitCode` and `output` like every other git op (D-170, spec 135)
- [x] git: `switch` with `update: true` fast-forwards the branch to its upstream, then switches; `.jharness/` is checked against the end state (D-171, spec 136)
- [x] Status line and browser header: the git branch next to the workspace, `menu.stream (master)`, read from `.git/HEAD` without a process (D-172, spec 137)
- [x] Faster CI: each target's build as parallel jobs, `-Ob` for the model helper on macOS pull requests, SonarQube Cloud off the build's path, a macOS watchdog that counts only GitHub's wait, and automatic reruns when no macOS runner came (D-173, spec 138)
- [x] Browser view: todo lists as the terminal shows them, a header with the done count and one row per item with its mark (D-174, spec 139)
- [x] Browser view: each agent card names the model its subagent runs, resolved at its start (D-175, spec 140)
- [x] The terminal's main view shows only the main agent, as the browser's "main" filter: a subagent's start line and questions, its steps and diffs in `/follow sub-N` (foreground ones too) and `/agents sub-N` (D-176, spec 141)
- [x] Browser view: the menu picks the font, size and line spacing, remembered per browser (D-177, spec 142)
- [x] Reviewer timing in `review.verdict` and `review.failed` (`durationMs`, `waitedMs`, `inputChars`) and a read-only `/reviewer` status (D-178, spec 143)
- [x] Instruction files: `AGENTS.md` by default, then `JHARNESS.md` last; an `instructions` list per model profile; a profile switch rebuilds the prompt (D-179, spec 144)
- [x] Browser view: dictation from the control link with live text, local whisper.cpp, a configurable key (D-180, spec 145)
- [x] Browser view: a Settings panel from the header's gear holds the theme, font, size and line spacing and their reset; the menu keeps what's used while working (D-181, spec 146)
- [x] Terminal dictation: a configurable key (`ui.dictationKey`) and live text while recording (D-182, spec 147)
- [x] Closing idle subagents: `api.stopAgent` closes an idle one, `api.agents()` gives `idleMs`, `/close sub-N|idle` and a Close button on finished browser cards (D-183, spec 148)
- [x] Build tools: `add` and `remove` packages in npm, pnpm, Yarn, uv and Cargo with checked names and versions, no package code run and still no `npx`; unedited shipped tool files update at the start, `jharness tools update NAME` for edited ones (D-184, spec 149)
- [x] Build tools run in a folder of the project: `folder` on every shipped tool but gofmt, so each app of a monorepo builds in its own folder (D-185, spec 150)
- [x] TUI: plugin rows (and every status row) are drawn when the area grows under an unchanged row or after the screen was cleared (D-187, spec 151)
- [x] Terminal: a subagent that runs as a custom agent goes by its name, name first: the `tester (sub-27)> ` prompt, the `/switch` line, the status line, its start and done lines; the line after `/switch` shows the end of its last reply (D-188, spec 152)
- [x] Local reviewer: input sized for about 3 s per review on each machine (calibrated after each load), a restart instead of a timeout cascade, a helper stop that says how, and a helper sandbox without the project folder (D-189, spec 153)
- [x] No typed key lost when a question takes the prompt or after its answer, nor while a watched subagent's turn runs: the Esc watcher keeps the keys for the next prompt (D-190, spec 154)
- [x] Nightly green again: the future-defaults job on CI's native smoke host setup, reporting each outcome; tests for the permission gate's and the egress proxy's newer code (D-191, spec 155)
- [x] SonarQube Cloud dropped; every action pinned to a commit SHA with a lint check; the hook isolate, Unix proxy socket, context probe interrupt and reviewer timeout fixes it found (D-192, spec 156)
- [x] Property tests as plain JUnit tests with seeded tries; jqwik removed (D-193, spec 157)
- [x] Performance benchmarks in CI: start-up, isolate creation and run, a replayed turn's time and peak RSS against a baseline per target; fails on a clear regression or a product limit (D-194, spec 158)
- [x] Soak test: a long native TUI session with recorded replies, sampled for memory, file descriptors, threads, child processes, session log and temporary files; fails on growth after warm-up or leftovers at exit; nightly on Linux and macOS (D-195, spec 159)
- [x] SpotBugs and FindSecBugs as a gate on every pull request: each finding fixed or excluded with its reason; the requirements check and the code-line check bounded (D-196, spec 160)
- [x] A written threat model with the test behind each mitigation, its gaps as follow-ups, and a test that keeps it current (D-197, spec 161)
- [x] Testing docs in one place: `docs/testing/` with an index of every test type, CI job and check script, what isn't done and why, kept current by a lint check; the macOS watchdog reports an API failure as unknown (D-198, spec 162)
- [x] Chaos tests: model, MCP, proxy, process, file system and subagent faults, in every build and in the native binary, with the bugs they found fixed (D-199, spec 163)
- [x] Checks after edits and before done: `checks.afterEdit` and `checks.beforeDone` run tool calls and hand their failures to the agent; `postTool` hooks return a message; `/checks` (D-200, spec 164)
- [x] Instruction files in subfolders: read once per agent when it first works in a folder, as a labelled message with that step's result; the root files' checks and caps; `/context` lists them; `folderInstructions` turns it off (D-201, spec 165)
- [x] Language-server diagnostics after edits: jdtls, typescript-language-server, gopls and pyright (or the user's own) start on the first edit in a trusted project, in the OS sandbox without network and within limits; their errors and warnings follow the step's result; `/lsp` (D-202, spec 166)
- [x] `/hook-from-rule`: a rule from the instruction files becomes a hook the model drafts, the host tests against its cases in the hook sandbox and saves after the user's yes; project hooks only when trusted (D-203, spec 167)
- [x] Contract tests: model providers, MCP, the event stream and GitHub pinned to the published protocols as data, checked against the code and every fake, with the mismatches found fixed (D-204, spec 168)
- [x] Load tests: the most background subagents at once and more, large outputs, 8 viewers during a burst, an MCP server with 500 tools and several plugins; native TUI, measured against bounds; nightly on Linux and macOS (D-205, spec 169)
- [x] Differential tests: the same recorded sessions through the JVM build and the native binary in every PR, and through the Linux and macOS binaries nightly, with an allow-list of expected differences; session logs of earlier releases read through today's `jharness log` and viewer against golden files (D-206, spec 170)
- [x] Model errors in plain words: one retry line in place, `/model` during a failing request's retries switches at once, a queued `/model` after a turn, a stop notice for every state Esc stops, the unanswered message kept (D-207, spec 171)
- [x] Pull requests on GitHub Enterprise Server, GitLab (merge requests, subgroups, `Draft:` titles) and Gitea/Forgejo behind one adapter interface; self-hosted hosts named in the user's `git.hosts`; https, ssh and scp-like remotes (D-208, spec 172)
- [x] Browser view: every menu section collapses the same way, closed until opened and remembered per browser; the dictation key in Settings; a cog for the gear; a Todos list per running agent with icon buttons; a Text width setting (D-210, spec 174)
- [x] Extensions changed while running: `/plugins reload` and `/extensions reload` (plugins, MCP servers, tools, instruction files, the status line script; after the turn where needed), "not loaded yet" messages that say why and what loads it, `/c-` commands read when their folder changes, a Reload button in the browser's plugins pane (D-211, spec 175)
- [x] One event level list on both sides (`none · steps · details · all`), each event stamped with its `level` by the host; `/follow all` in the terminal; the browser's Events select (D-212, spec 176)
- [x] The OS sandbox hides more credential files and the deny-listed workspace files from children; a user tool can give one back read-only; others-writable agents, skills and functions are refused (D-213, spec 177)
- [x] `install.sh` checks the release's build attestation with `gh` and refuses a failing one; every Maven artifact is pinned by SHA-256 and checked by every build; CI checks that two builds give identical jars (D-214, spec 178)
- [x] One owner check for every user extension (owned by the user or root, not writable by others; group write allowed), `rg` without the workspace walk, a keychain check for macOS children, the browser's Reload plugins with no plugin loaded, and merging a conflict-free PR without merging master first (D-215, spec 179)
- [x] The macOS sandbox keeps every child from the keychain (securityd and `~/Library/Keychains`), with TLS trust still working and a hint for tools that kept a token there (D-220, spec 184)
- [x] Ubuntu's own npm 9 downloads through the proxy: on Linux the sandbox's bridge adds a run's own credentials to a request that has none; every 407 and other proxy refusal is logged as `network.refused`, an unreachable allowed host as `network.failed` (D-221, spec 185)
- [x] Children can't reach services outside the sandbox: on Linux `/run` is empty and the sockets bound outside it when a child starts are covered (session and system buses, container engines, agents), on macOS only the Mach services the tools need (D-226, spec 194)
- [x] On Linux a child's root is built from an allowlist instead of `/` read-only, so sockets bound outside the allowed folders are out of reach whenever and wherever they were bound; the listing-based covers stay for the folders inside; the F-09 to F-11 tests drop their known-gap skip and fail hard (D-226, D-227, Q238, spec 197)
- [x] Bitbucket Cloud and Data Center pull requests on the adapter interface: their URL forms (`/scm/`, SSH port 7999), Cloud API tokens and Data Center access tokens, drafts where the version has them; fake-server and contract tests (D-228, spec 173)
- [x] Syntax-tree edits through the language servers: `api.code` rename, organize imports and quick-fixes (D-229, spec 180)
- [x] Model-based tests of the turn, question, queue, Esc and subagent flow as seeded JUnit tests, and a TLA+ model of it checked by TLC in CI (D-217, spec 181)
- [x] An unused-code check, a formatter gate, and golden tests for the event stream and TUI frames (D-218, spec 182)
- [x] Deterministic simulation: a controllable clock and scheduler for the session and TUI tests (D-219, spec 183)
- [x] Maven runs with a hidden `~/.m2/settings.xml` (the session's settings, or the user's through `reads`) and a hidden file reads as empty on Linux; release test round 3's low findings: no crash report when the terminal closes, no "Still waiting" between questions, command output cut at a line not mid-word, hidden files on Linux and the `tools reset` hint, a plain `/events details` line for a failed git call; small hardening: the viewer drops its token from the address bar after load, an architecture test keeps the isolate classes free of process, network and MCP imports, and the refusal summary for requests without proxy credentials names a few hosts, with a test pinning the fixed refusal reasons (D-222, spec 186)
- [ ] The model knows what the host runs for it: the system prompt names each active language server, after-edit check and hook (host-run, not tools; servers listed once configured and installed); a subagent's reply carries a host-written line of what ran on its edits; a golden test pins the wording (spec 188)
- [ ] Browser view, session explorer and playback: live and past sessions with search, filter and sort, the subagent tree and timeline, event detail; a Model calls filter listing each model request with tokens, cache hits and cost, opening its body in the detail pane; playback re-shows a recorded session or part of it with its recorded replies, no model calls and no tools (spec 189)
- [ ] Browser view, context inspector: what the model saw at step N and how full the context was, tokens and cost over time, an audit view (permissions, egress allowed and denied, sandbox refusals), the diff of each step; a request/response link on each `model.request`/`model.response` event that opens the logged body (spec 206) read-only in the right detail pane, request headers and foldable JSON, response as assembled text or raw stream, loaded on demand, long strings collapsed, shown as plain text, nothing when there is no body log (spec 190)
- [ ] Re-run from step N: change the context, a subagent's prompt, the model, the mode or the step limit; it runs in a throwaway worktree copy deleted afterwards, writes outside it refused, approvals fresh, no network unless turned on for that re-run, its cost shown (spec 191)
- [ ] Compare two runs side by side, including a diff of two turns' model requests to show where a prompt changed, and save a run or part of one as a test case; warnings for loops, the step limit, repeated failures and a nearly full context; bookmarks and notes; a redacted export (spec 192, after 182 and 183)
- [x] Test gaps from the outside analysis: process output redacted before any cut (results, background reads, live stderr, `process.completed`), the proxy's `Host` and `Content-Length` checks, a deny-all sweep of every `api` method, every git op against a hostile config (no merge signature checks, `core.alternateRefsCommand` refused), unattended decisions per kind and mode, unit tests where none existed, CI failing on skipped sandbox tests and on coverage drops in the security packages (D-225, spec 193)
- [x] Colors in every slash command's output, from the theme's roles: `/help`, `/context` (a nearly full context in the warning color), `/model`, `/events`, `/diff` (as colored as diffs in a turn), `/todos`, `/mode`, `/thinking`, `/clear`, `/compact`, `/undo`, `/rewind`, `/stop` and `/close`; plain text with color off, a test per command (spec 195)
- [x] Fewer requests to Maven Central from CI: the Maven cache keyed on the pins, one per OS and architecture saved by one job; no build reads Maven metadata (a guard fails the job); every plugin called with a fixed version, checked in lint; no prefix list download; Google's copy of Maven Central first in CI, Central as the fallback (D-223, spec 187)
- [x] Browser view: the message box's To select and placeholder name a custom agent's subagent as the Agent select does, `adversarial-reviewer (sub-1)`; the terminal's `/switch` lines name it as its prompt does (spec 196)
- [x] Ten more built-in themes: SynthWave '84, Vue Theme High Contrast, Slack Theme Dark Mode, Solarized Dark, Best Themes Darcula Darker, Poimandres; PowerShell ISE, GitHub Light, Gruvbox Material Light, Firefox Light, each MIT; FlatUI left out (CC BY-NC-SA 4.0) (D-155, spec 198)
- [x] License notices for every third-party library in the release binaries: `THIRD-PARTY-NOTICES.md` lists each bundled dependency with its license and copyright, generated from the Maven build and checked in CI so a new or changed dependency can't ship without its notice (D-230, spec 199)
- [x] Listing and viewing pull requests from `api.git` on every forge adapter (GitHub, GitHub Enterprise Server, GitLab, Gitea/Forgejo, Bitbucket Cloud and Data Center): open pull requests for the repository and one pull request's state, checks and review status, with fake-server and contract tests (spec 200)
- [x] A small native helper opens a `reads` path without following links and hands bubblewrap the open descriptor, so a link swapped in between the check and the mount can't expose a hidden file; closes threat-model gap F-13; built without a helper, by starting those runs with `posix_spawn` through FFM (spec 201)
- [x] Hide deny-listed workspace files by descriptor, so a sandboxed child can't move a hidden file's folder and plant a link between runs (threat-model gap F-15; after spec 201; spec 210, D-247: the folders on the way are pinned)
- [x] Keep the agent out of the JHarness home: no path call reads, lists, writes, stages, deletes or moves anything in `~/.jharness`, whatever the workspace is, the home, a folder above it or `/` included (threat-model gap F-22) (D-248, spec 212)
- [x] Build and dependency folders out of the deny list's hiding: deny-listed files in a real `node_modules` or `target` folder inside the workspace are neither hidden from children nor held in place, so builds and package managers rename, remove and remake those folders; `deleteFolder` removes one that holds such files; D-247's cost stated as measured on Linux and macOS (D-249, spec 213)
- [x] Flaky tests fixed at the cause, not retried: `ModelHelperTest`'s timing tests, spec 170's differential test, `LanguageServersTest.aServerThatNeverAnswersFailsItsStart` ("Failed to close extension context" in teardown) and any other test that failed on CI and passed on a rerun; waits on events or a controllable clock instead of sleeps; a CI report of tests that failed and then passed in the same run (spec 202, after #313 and #288)
- [x] Non-blocking file opens via FFM (openat O_NONBLOCK + fstat, per-platform constants), removing BoundedOpen's stuck-open cap — D-229 / #312 D2 (spec 203)
- [x] Compaction below a price tier: a profile's `price` lists its tiers (`above`, `input`, `output`, `cacheRead`, `cacheWrite`); compaction keeps requests under the first tier unless the profile opts out; the cost of each request uses the tier its prompt reached; a profile's own `compactAt` (D-233, spec 204; after the non-blocking file opens spec)
- [x] One-hour prompt cache: a profile's `promptCacheTtl` (`5m` default, `1h`) sets the TTL of both cache breakpoints; the default cache-write price follows it (1.25 or 2 times input); the default cache-read price comes from a small table of Anthropic's multipliers instead of a flat tenth (D-234, spec 205; after spec 204)
- [x] Logging model-call bodies: a profile's `logBodies` or `--log-model-bodies` writes each model request and its raw streamed response, secret headers removed, to `<session>.bodies.jsonl` (mode 0600) beside the session log; size caps; `jharness log --bodies` shows them beside their events; off by default (D-235, spec 206; after spec 205)
- [ ] Stray tool markup in model replies: a reply's text that carries `<invoke …>` or similar tool-call markup before its code block is handled so neither UI prints it as text, with a regression test from the Sonnet 5.5 demo takes (D-241)
- [ ] Measuring the macOS benchmark's replayed turn: where its time goes on hosted runners when it runs about 3.3 times its baseline, before any bound changes (D-239)
- [ ] Missing folders made through the parent folder's descriptor (`mkdirat`), checked to be the folder made, closing spec 180's race where an empty folder may be made (D-242, after spec 203)
- [ ] Every folder step through the folder's descriptor (`fstatat`, `openat` with `O_CREAT|O_EXCL`, `renameat`, `unlinkat`), so spec 203's opens don't need `/proc` on Linux or the JDK's folder stream (D-242, after the folders spec)
- [x] The jharness.dev website: one static page in `website/` (HTML, CSS, a little JavaScript, no build), black and white with light and dark, sections for the binary, sandboxing, the proxy, the reviewer, models, extensions and themes, kept in step with the repository by a CI check (D-236, spec 207)
- [x] A video of the terminal UI and the Web UI doing the same task, in two tabs on jharness.dev, made by scripts kept in the repository (`scripts/demo/`, Claude as the model, on request, never in CI) (D-237, D-238, spec 208; after spec 207)
- [x] The website's step flow and api list: "How a step runs" as six lanes (Write, Run, Call, Decide, Act, Result) with the next-step loop, the no-code exit, the denied stop and the binary's box; a "What the model can call" section kept in step with `docs/api.md` by the website check; one sentence for the models (spec 211)
- [x] Website fixes before the preview: the quick start writes a model profile; "Open source (MIT) · v0.0.4 preview · Linux and macOS"; the installer from `releases/latest/download/install.sh`; six claims corrected; full-width install commands with Copy; "No shell. One typed `api`." in the hero; Open Graph, canonical URL, favicon fallback, 404 page and sitemap; the phone header, themes grid, tap targets and labels (D-254, spec 219)
- [ ] Editors through the Agent Client Protocol: `jharness acp` speaks ACP over stdio, so Zed, JetBrains editors and others can run JHarness as their agent; prompts, streamed replies, tool calls with diffs, and questions answered in the editor; JHarness's own trust, sandbox, proxy and rules unchanged; no port opened (D-244, spec 209)
- [ ] A VS Code extension on top of `jharness acp`: starts the native executable, shows diffs and questions; nothing of the agent in the extension (D-244, after spec 209)
- [x] A real-model signal: 24 eval tasks (multi-file changes, failing Maven, Gradle and npm builds, larger repositories, multi-step work, compaction, subagents, MCP), each with a hidden check and a replay; a live eval job on linux-amd64, weekly with Sonnet 5.6 and on release branches with Opus 5.6 too (the 5.6 models replace 5.5, the user 2026-12-21), capped at $5 a Sonnet run and $8 an Opus run by a new `jharness --max-cost`, $50 a month at most, results on the `eval-results` branch and a regression failing the run; a real model required in the release test before a tag (D-252, spec 214)
- [ ] An `effort` setting per model profile (`low` to `max`), sent as Anthropic's `output_config.effort` and shown by `/model`; unset keeps the model's default; the evals report the effort they ran at (spec 215, after spec 214)
- [x] Git output keeps hidden files out: `api.git` show, diff, log and status leave out `~/.jharness` and deny-listed files (spec 212's Q-1); with the home as the workspace, home credential files (`~/.aws/credentials`, `~/.netrc`, `~/.config/gh/hosts.yml`, `~/.git-credentials`) are hidden like the deny list (D-250, spec 216, after spec 213)
- [x] Build folders fully open to the agent: inside a real `node_modules` or `target` folder the api reads, writes, edits, moves and deletes deny-listed files, and listings, searches and git output show them, as children already may (user, 2026-12-21, overturning spec 213's Q-2 default; amends D-249); a deny pattern reaching into a build folder still hides nothing there (Q-1 kept); `~/.jharness` and home credential files stay hidden (D-251, spec 217, after spec 216)
- [x] A folder a `files.deny` path glob names (`a/vault`) is denied with everything in it, for every call that names a path in it, and `vault/`, `/vault`, `./vault` and `**/vault` work as in `.gitignore` (user, 2026-12-22; spec 222, after spec 217, before 0.0.4)
- [x] macOS findings of release test 4: no process JHarness starts can read the environment or arguments JHarness was started with; `.jharness` and the home's protected names are refused in every spelling a file system takes for them, before they exist too; the user's keychain folder and App Store Connect key folders are hidden and can't be mounted; a session whose window closes or that gets SIGTERM ends as a normal one does, its temp folder with it (F-M01 to F-M04; Q273 as a proposal; spec 228, before 0.0.4)
- [x] Language server fixes from release test 4: a rename right after a server starts reaches every file or says which it missed, gopls edits files that aren't open and sees Go's module cache, jdtls starts in the sandbox and checks Maven projects offline, and a server that can't start or load a project says why (spec 225, before 0.0.4)
- [x] Git and file safety from release test 4: `api.git` `add` and `restore` of a folder leave out the files the agent can't see and say how many, a commit says when it holds some the user staged, `/undo` brings back what a folder `restore` changed, `switch` and `pull` keep ignored files, a moved or restored file keeps its permission bits, and the questions for add, commit and restore say what they act on (F-L01, F-L02, F-L04, F-L09; F-L10 as a proposal; spec 227, before 0.0.4)
- [x] A project's configuration loads only from a real `.jharness` folder with real entries: of linked settings and network rules only deny entries, a stricter mode or default, offline and folder instructions off count, with one notice at start; the agent's calls and git operations change no `.jharness` folder at any depth (user, 2026-12-23; D-263, F-32; spec 229, before 0.0.4)
- [x] The two paths macOS shows a folder at are one to JHarness, for the workspace, mounts, the home's hidden files and what processes can't read; `switch` and `pull` are refused when a name they add is, on this disk, the name of something with a `.jharness` or uncommitted changes (F-M31, F-M32; spec 230, before 0.0.4)
- [x] A canary leak test: plant secret files the deny list and the home rules hide, run every api call, child process and git operation against them, and search all output, events and logs for their names and contents, so leaks show up without a reviewer thinking of them; first step of the file-hiding redesign (user, 2026-12-21, assessment proposal 3; spec 220, after spec 217)
- [x] A model reply whose JavaScript lacks the opening ```js line no longer ends the turn as done with nothing run: a reply that ends with a closing ``` and reads as JavaScript runs as code (with an event saying so); the model gets up to two reminders; a turn whose last reply still holds code that never ran ends with stop reason `no_action` and headless exit 1; a plain answer stays `done` (user, 2026-12-21 and 2026-12-25, from a live Sonnet 5.5 eval run where rename-function ended done after 0 steps; spec 221, after spec 220)
- [x] A `--max-time` option: jharness ends its run shortly before the limit and reports what it really spent, so one eval task that times out no longer counts as most of a run's budget; with it, the live eval's packing survives a named pipe or an unreadable folder an agent left (that model's run at worst), and a damaged results file on `eval-results` is an error, not skipped (user, 2026-12-22; spec 223, after 0.0.4)
- [x] Release test 4's findings outside the language servers, git and file safety: Stop in the browser sends the queued messages as Esc does; the user's own `~/.jharness` never counts as the project's, for every kind of file in it; a notice printed while a reply streams leaves the reply whole and in order; `--offline` says that offline mode refused the model and what it allows; start-up notices wrap at words, and the one about an old bubblewrap shows; a refused API key is said at once, without retries; a headless denial says no one could answer (spec 226)
- [x] `/undo` and `/rewind` name a file the user changed before the agent moved it, or between two turns that both changed it, instead of replacing the user's text (left by spec 227's review; first after 0.0.4) (spec 231)
- [x] A git call that runs out of time says so and what state it left, and leaves no lock file behind (F-A31, F-L31, F-L32, F-L33) (spec 232)
- [x] Messages of git operations and the events of searches no longer name a hidden file, and a deny glob with many choices or stars can't hold up a start (F-35) (spec 233)
- [ ] The 0.0.4 findings: the smaller findings of the 0.0.4 release test that `findings/v0.0.4.md` marks as `later` (after 0.0.4)
- [x] The 0.0.5 findings: a `files.deny` pattern that isn't valid is named with its file and key, exit code 2, instead of a crash; Esc during a git `switch`, `pull` or `restore` says what it left, as running out of time does; Esc works sooner while a large `restore` saves its copies; the hint after a failed build says on macOS that hidden files are refused, not empty; `/undo` on macOS no longer loses a file whose name got another letter case (`findings/v0.0.5.md`; after 0.0.5) (spec 234)
- [ ] The 0.0.6 findings: the smaller findings of the 0.0.6 release test that `findings/v0.0.6.md` marks as `later`, among them a message that names the network rule when `network.rules` deny the model server, the reason of a failed HTTPS connection, and an undo that never writes over a text that couldn't go back (after 0.0.6)
- [x] The egress proxy's own answers always reach the client, also while it is still sending its request, so a model server that isn't running is always named as that (`SessionChaosTest.refusedConnection` under load) (spec 239)
- [ ] JHarness tells the user when a process changed a repository's hooks or settings (user, 2026-12-23; D-261, F-29; after 0.0.4)
- [x] An Enter typed before the first prompt is ready sends the message instead of adding a new line to it; v0.0.3 does it too (found by the 0.0.4 manual checks, 2026-12-22; the terminal check `checks` failed once on it; after 0.0.4)
- [ ] Rootless containers on Linux: Podman through `ProcessRunner`, `podman unshare` as an Article IV exception, the user-namespace step in spec 201's helper, typed `api` operations (pull, build, run, ps, logs, stop) with events, memory, CPU and PID limits, refused in LXC/Incus (D-232, after the current queue)
- [ ] Compose on Linux: JHarness's own Compose parser, an allow-list check of every field and bind, services run as typed Podman commands (D-232, after the Linux runtime)
- [ ] Rootless containers on macOS: a user-installed Podman machine, one VM per session on first use, `gvproxy` under Seatbelt reaching only the proxy (D-232, after Compose)

---

## JHarness on Bun

JHarness goes on in TypeScript on Bun (D-310). Rows above that are still open and speak of Java are read again when their turn comes.

- [x] JHarness on Bun moves into this repository: the port's code with its history, the Java code to branch `java`, every check that doesn't depend on the language kept (spec 240)
- [x] The first release on Bun, tested like the others, with an installer and a Homebrew formula that update 0.0.6
- [x] JHarness works in containers and Kubernetes pods with its full sandbox: a seccomp and an AppArmor profile that let bubblewrap start in a pod under the `restricted` standard, a container image, limits that respect the pod's memory. The guide documents as a requirement what an administrator installs on each node, how to check it, and what JHarness says where it is missing (user, 2026-12-27: the nodes are under our control for now)
- [ ] JHarness in containers without those profiles: agent code locked by Landlock and system call filters alone, then processes too, and plain words about what is weaker there. Only if clusters whose nodes we don't control come up; it changes Articles III and IV (user, 2026-12-27)
- [x] The findings of the 0.0.7 release test: the input row that some terminals lose after a resize, answers of sessions open at once that overwrite each other, the reviewer's check for deleted tests in folders above them, and the small ones but for the empty rows above the status line after a change of width (F-A06) (spec 246; `findings/v0.0.7.md`)
- [x] CI runs the tests on Linux x86-64, Linux ARM64 and macOS for each pull request with code, in parallel parts (came with spec 240)
- [x] Code checks for TypeScript: linter, promises nobody awaits, unused code, rules over the syntax tree for what each module may do, the fields that the browser page reads checked against the events' contract again, CodeQL (spec 249)
- [x] A formatter for TypeScript, or none: none, the compact style stays (D-315; the user, 2026-12-29)
- [x] Test strength: coverage floors, nightly fuzzing, mutation tests for the security code, and a gate for tests that are skipped where they should run (D-225, spec 250)
- [x] Nightly and weekly runs: soak, load, Linux against macOS, live evals; bounds measured with the Bun programs, engines included (spec 251)
- [x] An alert when a new Bun version is out (spec 251); Dependabot watches the actions and development packages
- [x] Speed: benchmarks with limits, and a small turn that doesn't take twice as long as in 0.0.6 (spec 252)
- [x] The local reviewer without a Java program: a mode of `jharness` runs Laya with the same scores, three times as fast and in a quarter of the memory; 54 MB less in each install, and nothing to download for whoever doesn't use it (D-311, spec 244)
- [x] The system prompt in blocks that the prompt cache keeps apart: a session's first subagent and a session soon after another read what they share from Anthropic's cache instead of paying for it again (D-312, spec 245)
- [x] Letting go of old results: file texts and command output that the agent has used are replaced by a short note that says how to get them again, rarely and in large steps, as each time loses the cache from there on (D-314, spec 248)
- [ ] Message threads for Claude: only new messages are sent while Anthropic keeps the conversation for a short time, with a full resend when it is gone (Anthropic's beta). Not for now: a thread keeps the thinking that JHarness leaves out, and saves no money (D-316)
- [x] The file rules agree everywhere: a home, a folder above it or `/` in `files.mounts` is refused as `/mount` refuses it; deny-listed links that lead upwards or to the system's programs don't stop processes; an unreadable folder is named as that; a test that all places agree on what is hidden (from spec 236; spec 253)
- [x] A deny-listed link and the file it leads to are one: the file stays hidden from the agent and from processes whatever happens to the link (user, 2026-12-22; D-257, F-26; specs 236 and 237 as planned for Java, in one; spec 254)
- [x] Deny globs ignore case on Linux too, as on macOS: `.ENV` is hidden when the list says `.env`; a tool's `reads` and the build folders keep case (user, 2026-12-26; D-317, spec 256)
- [x] The built-in list of protected files moves to a file that the user can edit, with exceptions and one more file for each project; `.env.example` is open (user, 2026-12-30; D-318, spec 258)
- [x] One check for every word of git's that may name a hidden file, with the word tables of spec 235's tests (spec 255)
- [x] Colors in the rest of the slash commands: `/checks`, `/lsp`, `/network`, `/plugins`, `/processes`, `/reviewer` and `/view` show states, names and the control link's warning in the theme's roles; the same text without color (user, 2026-12-27; spec 243)
- [x] `/reviewer on|off`: the reviewer's scores can be switched off and on during a session; the rule checks stay on (user, 2026-12-30; spec 257)
- [x] Colors in `/agents` and `/usage`, and tasks in `/agents` as long as the window allows (user, 2026-12-30; spec 259)
- [x] `/diffs show|short|hide`: a changed file shows its diff, one line or nothing, at every `/events` level (user, 2026-12-30; spec 260)
- [x] A model's reply ends where a second code block or a made-up result begins, as only the first block runs; a reply that is all thinking up to its limit says so; empty code blocks in a row show as one line (user, 2026-12-31; spec 264)
- [x] A live row says that the main agent waits for its subagents, or that it won't go on by itself, in the terminal and the browser; a filter for subagents in both (user, 2026-12-31; spec 263)
- [x] The browser view's line that says which link this is can be closed, for each link by itself; a label in the header says it always (user, 2026-12-31; spec 261)
- [x] JHarness's own git lookups around a call show as one line that opens to the single ones, and an add or a commit makes less than half as many (user, 2026-12-31; spec 262)
- [ ] The findings of the 0.0.8 release test: a question about a host that Esc leaves standing, and whose wait uses up a web call's time; an MCP server that fails at the start without a word; lines lost when a window changes its size and straight back; 5 seconds of waiting at each JavaScript edit; the message without bubblewrap's AppArmor profile in a system container; and the small ones (spec 265; `findings/v0.0.8.md`)
- [x] Two more pages on jharness.dev: "JHarness message flow", recorded with 0.0.9, and "How JHarness is built", in the website's design with color in the diagrams (user, 2027-01-01; D-319, spec 266)
- [x] `/extensions reload` also reads the model profiles and their keys, and says in one line what changed (user, 2027-01-01; D-320, spec 267)
- [x] `api.savePlugin`: the agent saves a plugin, or the fix of one, after a yes to the full change, and the plugin starts again (user, 2027-01-01; D-321, spec 268)
- [x] The line that says that the main agent goes on with its subagents' replies names them and how each ended, in the terminal and the browser view, also when the replies come with the user's message (user, 2027-01-01; spec 269)
- [x] The questions of `saveCommand`, `saveAgent`, `saveSkill` and `saveFunction` show all that they save and say what it may do, as that of `savePlugin` does (the review of spec 268; spec 270)
- [x] A clone is made where no other process writes, and then moved into the workspace (spec 271)
