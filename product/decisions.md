# JHarness — Decisions

Decision log for JHarness. Each entry records what was decided, why, and what was rejected.
Status values: **Accepted** (settled), **Proposed** (recommended, not yet confirmed), **Open** (needs an answer before the related work starts).

Last updated: 2027-01-01

---

## Decision index

| ID | Decision | Status |
| --- | --- | --- |
| D-001 | Ship one native executable built with Oracle GraalVM Native Image | Accepted |
| D-002 | Run agent JavaScript in GraalJS polyglot isolates, inside the same process | Accepted |
| D-003 | Use the `UNTRUSTED` sandbox policy with hard CPU and memory limits; limit values are configurable | Accepted |
| D-004 | One `Engine` (one isolate) per agent; a fresh `Context` per run | Accepted |
| D-005 | Only strings and JSON cross the isolate boundary | Accepted |
| D-006 | Events are stringified JSON with a host-stamped envelope | Accepted |
| D-007 | RunJS is the model's only action | Accepted |
| D-008 | Agent code has no shell; the host runs typed git / Maven / Gradle / npm operations | Accepted; amended by D-066 (Maven, Gradle and npm come from tool definitions) |
| D-009 | v1 build tools: git, Maven, Gradle, npm | Accepted; amended by D-066 (build tools are definition files) and D-184 (`add` and `remove`; still no `npx`) |
| D-010 | State-changing operations ask for approval; approvals can be made permanent per project | Accepted |
| D-011 | Project trust gates project code and project settings; trusted settings may override user rules | Accepted |
| D-012 | Users define network allow and deny rules for domains and IPs | Accepted |
| D-013 | Model providers: OpenAI-compatible and native Claude in v0.1; in-process ModelJars after v0.1 (D-035) | Accepted |
| D-014 | Default local models: Qwen2.5-Coder-7B, DeepSeek-Coder-V2-Lite | Accepted |
| D-015 | Synchronous `api`; virtual threads for host I/O; isolates on platform threads | Accepted |
| D-016 | macOS (Apple Silicon) and Linux first; Windows later | Accepted |
| D-017 | Extensions are plain folders in v1 | Accepted |
| D-018 | Memory protection keys: off by default in v0.1, opt-in `auto` or `on` (D-036) | Accepted |
| D-019 | Name: JHarness; instructions file `JHARNESS.md`; config in `.jharness/` | Accepted |
| D-020 | Oracle GraalVM under GFTC; the product is free and open source | Accepted |
| D-021 | Develop on the JVM, build native in CI | Accepted |
| D-022 | Hooks are JS only in v1 (no shell hooks) | Accepted |
| D-023 | MCP tools are reached from JS through `api.mcp(...)` | Accepted |
| D-024 | Source license: MIT | Accepted |
| D-025 | One host egress proxy for all network traffic, configured by two simple rules files | Accepted |
| D-026 | Product docs live in `product/`, feature specs in `specs/NNN-name/`, rules in `product/constitution.md` | Accepted |
| D-027 | `rg` (ripgrep) is an allowed tool for `api.grep` and `api.listFiles`, with a Java fallback | Accepted |
| D-028 | Per-operation timeouts, and a cap on the process output returned to the model | Accepted |
| D-029 | No long-lived background processes in v1 | Accepted |
| D-030 | P0 go/no-go thresholds; local 7B speed is a soft target | Accepted |
| D-031 | Optional action reviewer, a decision model (System One API, to be used via /v1/systemone API, such as Jev or a locally running equivalent, i.e., Laya) that can only tighten decisions | Accepted |
| D-032 | Named model profiles in `settings.json`; switch per session or per agent | Accepted |
| D-033 | Offline mode | Accepted |
| D-034 | Internal isolate mode comes from the engine default, checked at startup; no experimental options | Accepted |
| D-035 | ModelJars in the native image: no-go for v0.1; local models through Ollama or llama.cpp; after v0.1, a Rust-backend model helper process | Accepted |
| D-036 | Memory protection keys off by default in v0.1; `auto` (probe at startup) and `on` are opt-in | Accepted |
| D-037 | The wall-clock watchdog escalates: context close, then engine close, then a recorded failure | Accepted |
| D-038 | Session logs live in the user folder, not the project | Accepted; folder and file names changed by D-070 |
| D-039 | Until the egress proxy (P2), git runs local operations only | Accepted |
| D-040 | Permanent approvals are saved in the user folder per project, never in the repository | Accepted |
| D-041 | Permission modes ask, accept-edits, plan and bypass; the file policy applies in every mode | Accepted; amended by D-148 (git may stage `.jharness/`), D-249 (a build folder holding deny-listed files may be deleted) and D-318 (the user may change the built-in list) |
| D-042 | Secrets come from the environment, then `~/.jharness/secrets` (KEY=value, 0600 only) | Accepted |
| D-043 | Trust answers in `~/.jharness/trusted.json`; settings layers user, project, session; untrusted projects only tighten | Accepted |
| D-044 | Checkpoints hold file contents per turn; `/undo` and `/rewind` restore files and the conversation, not git history | Accepted |
| D-045 | The P1 gate passes on a local model; the live Claude run moves to the v0.1 release checks | Accepted; amended by D-252 |
| D-046 | Streamed deltas stay off the session log; `model.completed` carries the reply and the thinking text, which is never run or sent back | Accepted |
| D-047 | Phase 2 order: proxy and rules, then the OS sandbox, then build tools; in-house proxy in `jharness-net`; "always" network answers go to the project rules file | Accepted |
| D-048 | Every child process runs in an OS sandbox (Seatbelt; bubblewrap on Linux): writes only to the workspace and a private temp folder, credential folders hidden, no network until spec 013; no sandbox, no process | Accepted; amended by D-134 (a private `/tmp` on Linux; the user's temp folder on macOS for `userTemp` operations) and D-213 (more credential files and the deny-listed workspace files hidden) |
| D-049 | Build tools: typed Maven, Gradle and npm operations in trusted projects; network only to the proxy port (Seatbelt rule on macOS, an in-binary bridge over a Unix socket on Linux); writes to their caches only | Accepted |
| D-050 | Gradle on macOS may use any loopback port, for its daemon, and so can also accept LAN connections: a recorded exception to Article V | Accepted; amended by D-066 (`loopback` in a user-folder definition) |
| D-051 | Shift+Enter for a new line through xterm `modifyOtherKeys` (on only while the prompt reads); `agent.maxSteps` 100 by default, at most 500 | Accepted |
| D-052 | Command-execution checks: executables pinned to the file they resolved to; named environment variables only; argument size caps; git never runs programs from the repo's own config (filters, signing) and ignores `core.worktree` | Accepted |
| D-053 | A read-only web session viewer, built in Phase 4 next to headless mode but not gating v0.1, on `127.0.0.1` with a session token; no approvals from the browser yet; a companion UI with approvals and phone access comes after v0.1 | Accepted |
| D-054 | `api.http` and `api.fetch` through the egress proxy: GET and HEAD are reads, other methods ask; 10 MiB read and 200,000 characters returned by default (configurable), text only; headers and bodies logged only when debug switches are on, secrets redacted; no secrets injected; jsoup turns HTML into text; `HttpClients` moves to `jharness-net` | Accepted |
| D-055 | Git `fetch`, `pull`, `push` and `clone` over HTTPS only, through the proxy port in the OS sandbox; no force push; tokens per host from user settings only, scoped to that host and redacted; offline mode denies what no rule allows, runs build tools offline and refuses git network ops | Accepted |
| D-056 | Security suites: one catalogue of attack cases (injection, malicious repo, sandbox escape, runaway) against a real session with a model that obeys the attack; shared canary, attacker and file checks; run on the JVM and in the native smoke binary on Linux and macOS; skips never count as passes | Accepted |
| D-057 | A Maven, Gradle, npm or git network run that fails because the macOS sandbox refused its connection to the proxy port is run again, up to 3 runs in all, within the call's timeout, with a `process.retried` event | Accepted |
| D-058 | Model requests that fail before anything reached the user are retried: 408, 409, 429, 5xx, failed connections and overloaded stream errors; `retry-after` or exponential back-off; `retries`, `retryMaxWait` and `responseTimeout` per profile; Esc ends a wait | Accepted |
| D-059 | Debugging tools: `--debug` shows every event and the thinking and prints stack traces; `jharness log` lists and prints sessions with control characters escaped; host crashes write a local crash report (no event bodies, newest 20 kept, never sent) and exit 3; `model.response` logs status, request id and allow-listed headers | Accepted |
| D-060 | Everything JHarness prints (TUI, `-p`, errors) escapes C0 controls except newline and tab, DEL, C1 controls and bidi controls and drops carriage returns; only its own styling and picocli's fixed help text (colors on a terminal, off with `NO_COLOR`) reach the terminal raw | Accepted |
| D-061 | Typed build parameters that only skip work, pick a project profile or change parallelism: Maven `install`, `skipTests`, `profiles`, `threads`; Gradle `skipTests`, `parallel`, `continue`; npm `omitDev`; the approval shows them, "always" keys on the operation | Accepted; amended by D-066 (the parameters live in the shipped definitions) |
| D-062 | In the TUI, Tab on a lone `/` prints the `/help` text above the prompt; Tab after a partial `/command` completes it, listing matches with descriptions taken from the help text | Accepted |
| D-063 | Custom agents: a folder with `agent.json` (description, model, tools, maxSteps, plan), `prompt.md` and `helpers.js`; chosen with `--agent` at start; they only narrow; project agents only in trusted projects | Accepted |
| D-064 | `api.spawnAgent` runs a subagent: fresh conversation with the task, own isolate (`subagent` profile), the session's gate narrowed by a custom agent, optional model profile; depth one, 10 per turn and 100 steps by default (configurable); `api.models()` lists profiles; returns its final reply | Accepted |
| D-065 | Background subagents: `spawnAgent({background: true})`, `api.waitAgent`, `api.agents`, `api.stopAgent`; at most 4 running (configurable); they never ask (questions denied as unattended); uncollected replies come with the next prompt; Esc leaves them running, closing the session stops them; `/agents`, `/stop`, `jharness log --agent/--source` | Accepted; questions held in interactive sessions since D-072; `api.waitAgent` removed and replies start turns since D-087; end lines only for `/a-NAME` ones since D-176 |
| D-066 | Build tools are JSON definition files in `~/.jharness/tools/` (seeded on first run from `examples/.jharness/tools/`) and a trusted project's `.jharness/tools/`; typed fields map to fixed arguments; git and `rg` stay in code | Accepted; amended by D-184 (unedited shipped files are updated at the start; `jharness tools update`) |
| D-066 | Build tools are JSON definition files in `~/.jharness/tools/` (seeded on first run from `examples/.jharness/tools/`) and a trusted project's `.jharness/tools/`; typed fields map to fixed arguments; git and `rg` stay in code | Accepted; extended by D-185 (operations run in a `folder` of the project) |
| D-067 | `api.tool(name, request)` runs every defined tool and `api.tools()` lists them; `api.maven`, `api.gradle` and `api.npm` are removed | Accepted |
| D-068 | git and `rg` stay in Java code, not tool definitions: per-operation approvals, use in untrusted projects, injection defences, secrets, undo and structured results need host code | Accepted |
| D-069 | `/follow [NAME]` shows a running background subagent like the main loop (streamed reply, steps, diffs) until Esc or its end; it stays a view, and shared model clients name the subagent on its events | Accepted; amended by D-176 (foreground subagents too) |
| D-070 | Project folders under `sessions/`, `projects/` and `checkpoints/` are the workspace path as a slug plus 7 hex characters; session ids are the UTC start time plus 4 hex characters; old folders are left alone | Accepted |
| D-071 | `/switch NAME` makes the prompt talk to a subagent: new turns in its own conversation, its questions asked instead of denied, Esc stops its turn; subagents stay open after their task (at most 16 idle); `/switch main` goes back | Accepted |
| D-072 | In an interactive session a background subagent's question waits (up to `agent.backgroundQuestionWait`, 10 min) with a notice; `/switch` asks it; `agent.backgroundQuestions: deny` and `-p` deny at once | Accepted; `/answer` asks in place since D-087 |
| D-073 | JS hooks: `NAME.js` in `~/.jharness/hooks/` and trusted projects' `.jharness/hooks/` define `preTool` (block only, fails closed), `postTool` (observe) and `stop` (go on, at most 3 times a turn); each runs in its own isolate with subagent limits, and its own api calls are gated and run no hooks | Accepted |
| D-074 | Slash commands: `NAME.md` templates (`$ARGUMENTS`) and `NAME.js` commands (`run(args)` returns a prompt, `{print}` or nothing) in `~/.jharness/commands/` and trusted projects; they can't replace built-ins and also work in `-p` | Accepted |
| D-075 | `api.todos` keeps each agent's todo list, shown in the TUI; `/plan` toggles plan mode, which notes itself in each message; the main agent's `api.proposePlan` asks the user to leave plan mode and carry out the plan | Accepted |
| D-076 | MCP client: our own small client over stdio and streamable HTTP; servers only from the user's `mcp` settings; stdio servers in the OS sandbox through the proxy; each `tools/call` asks (`kind: mcp`, "always" per server/tool); `api.mcp({list})` and the prompt list the tools | Accepted |
| D-077 | Token counting and compaction: each profile has a `contextWindow`; the model's own counts, else about 3.5 characters a token; at `agent.compactAt` (0.8) of the window minus the reply size, the model summarizes the older conversation; `/context` and `/compact`; turns in a summary can't be rewound | Accepted |
| D-078 | Prompt caching and `@file` mentions: Claude requests mark the system prompt and the last message for the 5-minute prompt cache (`promptCache`, on by default); `inputTokens` counts the whole prompt; `@path` in a user prompt attaches a file or folder under the file policy, within a size budget | Accepted |
| D-079 | Command aliases and argument completion: `/quit` and `/q` are aliases of `/exit`, not listed; built-in names and aliases win over command files, and the clash is reported; Tab after a command lists its choices and cycles through them; command files declare `args` | Accepted |
| D-080 | Status line, a new extension point: a line under the input on real terminals with built-in items chosen by `ui.statusLine`; `~/.jharness/statusline.js` can return the whole line from a JSON snapshot, in an isolate with no `api`; refreshed on events, throttled; failures fall back to the default line | Accepted |
| D-081 | Resume and fork: the main conversation is saved after each turn, compaction, undo and rewind as `<session-id>.state.json` (0600, atomic) next to the log; `--resume [ID]` continues the same session and log, `--fork [ID]` starts a new session from a copy; earlier turns can't be rewound | Accepted |
| D-082 | Headless output: `-p --output text|json|stream-json`; json is one result object (reply, stop reason, usage, files changed, denied actions); stream-json is every event as a JSON line then the result; exit 0 done, 1 failed or stopped early, 2 bad input; `--mode` sets the permission mode | Accepted |
| D-083 | Web viewer: `jharness-web` with the JDK `HttpServer` on `127.0.0.1`, a random token, `Host` and `Origin` checks, GET only and strict headers; Server-Sent Events of the stream-json lines; `jharness view [SESSION]` follows a log, `/view` serves the running session live; the architecture test allows its listening socket | Accepted |
| D-084 | Usage tracking: a profile's `price` (US dollars per million tokens, set by the user; no shipped list) puts `costUsd` on each `model.completed`; `/usage`, `jharness usage`, the headless result and a `cost` status item add the logged events up, by agent and session | Accepted |
| D-085 | Evals: small repository tasks with hidden checks in `evals/tasks/`, run by the maintainer script `scripts/eval.py` through headless `jharness -p --output json`; a check must fail before the run; CI runs recorded solutions; live scores per release in `docs/evals.md` | Accepted; amended by D-252 |
| D-086 | Manual checks: `scripts/viewer-check.mjs` (the web viewer in Chromium, Firefox, WebKit with Playwright, and Safari through safaridriver) and `scripts/tui-tmux-check.py` (the TUI at several sizes in tmux); never in CI; run after viewer or terminal UI changes and before each release, on Linux and macOS | Accepted |
| D-087 | Subagents never block the main chat: `api.waitAgent` is removed; a finished background subagent's reply starts a main turn by itself (at an empty prompt; `agent.autoTurns`, default 10 in a row); `-p` runs until no background subagent is left; held questions never interrupt and `/answer [NAME]` asks one in place | Accepted; automatic turns run behind a live prompt since D-088 |
| D-088 | The main prompt never blocks: on terminals that aren't dumb, main turns run on a worker while the prompt reads; output prints above it a line at a time; messages sent during a turn are queued and go next as one; Esc on the prompt stops the turn; the main agent's questions are held as notices (`question.waiting`) and `/answer main` asks them; commands that change the conversation wait for the turn; dumb terminals keep foreground turns | Accepted; `/clear` also waits since D-097 |
| D-089 | Deletes: `api.deleteFile` (a `write`, as `writeFile`) and `api.deleteFolder` (kind `delete`: asked even in accept-edits unless a saved rule or bypass allows it); checkpoints make both undoable; the root, `.git`, `.jharness`, mounts, denied files and folders with links, denied files, files over 10 MB or more than 1,000 files are refused | Accepted |
| D-090 | Checkpoint cleanup: when a session opens, this project's checkpoints of other sessions untouched for `files.checkpointDays` (default 30, 0 for ever) are removed, without following links; `checkpoints.pruned` | Accepted |
| D-091 | Input at the bottom: after the banner the cursor moves to the row above the status line (DSR 6, 200 ms limit, typed keys replayed); before a resize a line feed keeps a row free for the status line, through a `LineReaderImpl` subclass while the prompt reads | Accepted |
| D-092 | Go tool: shipped `go.json` (build, test, vet, mod-tidy, mod-download, version) and `gofmt.json` (check); proxy through `env`; `GOPROXY=https://proxy.golang.org` with no `direct`, `GOVCS=*:off`, `-buildvcs=false`, `GOTOOLCHAIN=local`, `GOENV=off`; caches under `~/go/pkg` and `~/.cache/go-build`; `~/` env values are home folders; Go hosts in `examples/network.rules`, not shipped | Accepted |
| D-092 | Go tool: shipped `go.json` (build, test, vet, mod-tidy, mod-download, version) and `gofmt.json` (check); proxy through `env`; `GOPROXY=https://proxy.golang.org` with no `direct`, `GOVCS=*:off`, `-buildvcs=false`, `GOTOOLCHAIN=local`, `GOENV=off`; caches under `~/go/pkg` and `~/.cache/go-build`; `~/` env values are home folders; Go hosts in `examples/network.rules`, not shipped | Accepted; extended by D-185 (go runs in a `folder`) |
| D-093 | Tool update notices and write hints: at the start, shipped tools the user lacks or whose file differs are named once per shipped version (`~/.jharness/tools-notified.json`, `tools.updates`); a failed tool run that reads like a refused write gets a `hint` with the tool's writable folders | Accepted; amended by D-184 (an unedited shipped file is updated at the start, and said once) |
| D-093 | Tool update notices and write hints: at the start, shipped tools the user lacks or whose file differs are named once per shipped version (`~/.jharness/tools-notified.json`, `tools.updates`); a failed tool run that reads like a refused write gets a `hint` with the tool's writable folders | Accepted |
| D-094 | Ranged and binary reads: `api.readFile(path, {fromLine, lines})` or `{offset, length}` for parts of text files of any size; `api.readBytes(path, {offset, length, encoding})` for any file as base64, hex or a charset, with `size`, `nextOffset` and `eof`; at most 1 MB per call; strict decoding; all charsets in the native binary | Accepted |
| D-095 | Releases: the pom is the one source of the version (a filtered resource); a tag `vX.Y.Z` that matches it builds all targets and publishes at once, with `SHA256SUMS`, GitHub build attestations and `install.sh`; the workflow commits the formula to the tap `canmogol/homebrew-jharness`; `install.sh` checks SHA-256 and installs to `~/.local/bin` | Accepted |
| D-096 | A capabilities and commands guide (`guide.md`, one line per command) is the README's "What it does" section and part of the system prompt, so the agent can point the user to commands; `GuideTest` keeps it complete and in step | Accepted |
| D-097 | `/clear` empties the main agent's conversation and todo list; files, the session and log, plan mode, subagents and usage stay; undo and rewind stop at the clear; no confirmation; it waits during a turn | Accepted |
| D-098 | User docs: one user guide page (`docs/user-guide.md`) with a settings reference; `docs/api.md` generated from `api.d.ts` and checked by a test; `docs/extensions.md` quotes example files from `examples/` that tests load; the README links to them | Accepted |
| D-099 | Compaction asks for the larger of the profile's `summaryTokens` (default 4,096) and `maxTokens`, and retries once with twice the room when a thinking model runs out empty; an `openai-compatible` profile without `contextWindow` asks the server (vLLM, llama.cpp, LM Studio, Ollama) at start, and a smaller server value wins over a set one | Accepted |
| D-100 | TUI polish: a dim line above the input; an `agent` status item; styles closed on every line; other output held while a question is shown; answers kept out of the history; the main agent's questions take the prompt at once while it talks to the main agent (changes D-088) | Accepted |
| D-101 | TUI polish 2: no streamed chunks as event lines, a row of waiting questions, numbered code blocks and `/copy` with OSC 52 | Accepted |
| D-102 | Modes and commands: `/mode` and Shift+Tab; `bypass` renamed `auto`; the model told of mode changes and `api.mode()`; stricter-only subagent modes; `api.commands`, `saveCommand` and `deleteCommand` (always asked); `/c-NAME` commands; `/extensions` (changes D-041, D-074) | Accepted |
| D-103 | Alt+Backspace stops at `/`: JLine's word characters without `/`; the command list stays on Tab | Accepted |
| D-104 | `/plan` removed (`/mode plan` and Shift+Tab do it); no `[plan]` in the prompt, the status line shows the mode (changes D-075) | Accepted |
| D-105 | `/a-NAME TASK` starts a custom agent as a background subagent whose reply goes to the user only; a custom agent's name stands for its subagent in `/follow`, `/switch`, `/stop`, `/answer` and `/agents` | Accepted |
| D-106 | Colored event lines in `/events all`, `jharness log` and `jharness view` on a terminal; failures in red; plain when piped or with `NO_COLOR` | Accepted |
| D-107 | Model helper spike: go for a native helper running Laya with the Rust kernel over stdio for the reviewer; adoption needs downloads through the proxy, a `ProcessRunner` entry, a short question and new thresholds | Accepted |
| D-108 | Local reviewer: `"model": "local"` runs Laya in `jharness-model-helper`, shipped next to `jharness` and started through `ProcessRunner` with no network; `jharness models pull laya` downloads through the user's rules file; one short question for every reviewer | Accepted; the helper program changed by D-311 |
| D-109 | Reviewer calibration: `askBelowByKind`; the local reviewer asks below 0.60, 0.15 for writes and builds, and denies below 0.02, measured on 146 cases with JHarness's real summaries | Accepted |
| D-110 | Rule checks: with the reviewer on, plain rules ask before the model about CI configuration, hooks and setup scripts, build manifests, deleted tests, pushes and destructive MCP tools the request doesn't mention; `reviewer.checks` turns them off; `review.check` | Accepted |
| D-111 | TUI output fixes: a background line never flushes the main reply's partial line; every thread's partial line ends at a turn's end, and output goes above the prompt whenever it reads; the status line counts `waiting for the model Ns` and `working Ns`, painted in order; the screen is cleared at start (supersedes that part of D-091) | Accepted |
| D-112 | Functions the model writes: `NAME.js` in `~/.jharness/functions/` or a trusted project's `.jharness/functions/`, in every block of every agent as `fn.NAME`, run on first use; `api.functions`, `saveFunction`, `deleteFunction`; a project save is decided like a write, a user save always asks; commands stay the user's; also `api.stat`, `api.moveFile`, request objects for file methods, `{functions\|commands, errors}` lists | Accepted |
| D-113 | Agents the model writes and follow-ups for subagents: `api.customAgents`, `saveAgent`, `deleteAgent` (always asked, tools only narrow); `api.messageAgent` continues an idle subagent in its own conversation, the way it started; `api.agents` says which are idle | Accepted |
| D-114 | `/extensions` prints each kind as a Markdown table, the name in yellow, the description cut to fit the terminal; `/extensions KIND NAME` shows one whole; no `!` shell commands from the input | Accepted |
| D-115 | Mounts without a restart: `/mount`, `/unmount` change the session's read-only mounts at once and save them (project when trusted, else the session; `--user`); `api.requestMount` always asks the user; `/`, home and `~/.jharness` refused | Accepted |
| D-116 | Code that didn't run: a reply with no js block but code calling the api (outside a block, or in a block of another label or none) gets one correction a turn, not a step; `loop.nudged`; amended by D-265: up to two, and code that lacks only its opening line runs | Accepted |
| D-117 | A main-agent question keeps trying to take the prompt until it has, however late the prompt starts reading; CI runs on pull requests and `master`, not on every push to a feature branch | Accepted; amended by D-149 (macOS in its own run) |
| D-118 | After `/model NAME`, the status line's context item shows the new model's window at once: `session.model_changed` carries `contextWindow` | Accepted |
| D-119 | A smaller system prompt: types only rare calls use, and the user's guide, are behind `api.help(name)`, which returns a method or type with every type it uses; the prompt names them | Accepted |
| D-120 | Command help in sections with headings, actions one per line; a download's progress is one line redrawn in place on a terminal | Accepted |
| D-121 | `/extensions`: a blank line and a heading per kind, every table as wide as the terminal, and a Model column for custom agents | Accepted |
| D-122 | Tab after `/mount` offers folders (the project's neighbours, `~/`, `/`, then each one's subfolders); Tab offers only what starts with the typed text | Accepted |
| D-123 | Options after a request object are merged (readFile, readBytes); other request objects take no further argument | Accepted |
| D-124 | The user can show and change any agent's todo list (`/todos [AGENT] add|done|remove`); the agent is told with its next result or turn | Accepted |
| D-125 | Background processes: `api.tool(name, {op, background: true})` keeps a tool operation running, asked and sandboxed as a run; changes D-029 | Accepted |
| D-126 | An operation may serve a port (`"serves"`, user's files only); in the background the user reaches it at `http://localhost:PORT` (Linux: a loopback forward into the sandbox; macOS: bind on that port). Amends Article V | Accepted |
| D-127 | Tab after `/follow`, `/agents`, `/stop` and `/switch` offers one name per subagent: its custom agent's name when no other subagent ran as it, else `sub-N` | Accepted |
| D-128 | `/todos` and `/answer` offer subagents by the names of D-127, and `/todos` takes a custom agent's name as `/follow` does | Accepted |
| D-129 | `"serves"` may name an integer field whose min–max are the ports allowed; the agent picks one. Shipped: Spring Boot and Quarkus (Maven, Gradle) on 8080–8099, `npm run dev` on 5173–5199, `npm start` on 3000 | Accepted |
| D-130 | The viewer gets a control link next to the watch link: messages to the main agent, answers to questions, stop and mode (not auto, not commands), on `127.0.0.1` with a header token, `Origin` and JSON. Amends D-053 and D-083 | Accepted |
| D-131 | The control link gets panels for agents, todos and background processes, a model list, and Last diff, Undo turn, Compact and Clear, through one `POST /control/act` with D-130's checks; undo is never forced; model, compact and clear wait for the turn | Accepted |
| D-132 | The control link also talks to subagents, answers their held questions, runs `/c-` commands, rewinds (never forced) and turns on auto mode after a confirmation; the state never waits for a running turn. Amends D-130 and D-131 | Accepted |
| D-133 | Remote access to the browser view through Tailscale Serve: the viewer stays on `127.0.0.1`, answers the host names in the user's `web.hosts` at their `https` origin, and pairs a device with a one-time code (QR) that gives a cookie for the control page. Amends D-083 | Accepted |
| D-134 | Native builds in the sandbox: every Linux child gets a private, empty `/tmp`; on macOS an operation with `"userTemp": true` (user and shipped files only) may also write the user's temp folder. Maven ships `native`, Gradle `nativeCompile`. Amends D-048 | Accepted |
| D-135 | Static analysis: every javac lint but `serial` and `processing`, and Error Prone, with warnings as errors; `ArchitectureTest` reads the pom's modules and refuses isolate widening, contexts built elsewhere, shell names and events built outside `EventBus`; CI runs shellcheck, actionlint, ruff and CodeQL; Dependabot weekly | Accepted |
| D-136 | Property tests (jqwik; plain JUnit since D-193) for paths, file policy, ranges, terminal escaping, units and tool arguments, and fuzz tests (Jazzer) for the settings, rules file, tool definition and code-block parsers, in every build; nightly fuzzing and PIT mutation testing on the security modules with a floor per module; JaCoCo coverage reported in CI, no gate; `System.getenv` only in `Environment`, named threads, no sleeping tests, a stalled terminal never stalls the agent, Esc logs the process it stops | Accepted |
| D-137 | Release test on clean machines: before a tag, a separate tester (an agent session or a person, with the user guide, release notes and `docs/release-test.md`, not the code) installs the CI-built candidate with `install.sh` on a Linux x86-64 container, a Linux arm64 VM and a fresh macOS user; findings go to `findings/vX.Y.Z.md`, never to issues; a `high` finding blocks the tag | Accepted; amended by D-156, D-252 |
| D-138 | `Tui.java` split by concern with no behaviour change: completion, key widgets, trust questions, screen, command router, built-in commands, browser control, subagents and event printing in their own package-private classes; `Tui` keeps the loop, turns and shared state; no file in `jharness-cli` over 1,000 lines | Accepted |
| D-139 | SonarQube Cloud analysis in CI as a report only, for one week: the linux-amd64 job after the tests, with bytecode and JaCoCo coverage; no quality gate; Automatic Analysis off; compared with Error Prone and CodeQL on 2026-12-14 (2026-12-15 at the latest), then a gate or dropped | Superseded by D-192 (dropped after the comparison) |
| D-140 | GraalVM release track: the long-term 25.0.x line for the JDK, Native Image and the polyglot libraries; Innovation releases (25.1 and later) are skipped, and Dependabot ignores them; the next long-term line is a planned upgrade | Accepted |
| D-141 | Dependency and code checks: OWASP dependency-check nightly and on pom changes, failing at CVSS 7 (suppressions need notes and an end date); SpotBugs with FindSecBugs nightly as a report; a minimal Checkstyle configuration of our own as a gate in every module (code lines up to 210 characters) | Accepted; amended by D-196 (SpotBugs a gate on every pull request) |
| D-142 | Anthropic profiles take their context window from Anthropic's Models API (`max_input_tokens`), capped by the profile's `contextWindow`; 200,000 when it doesn't answer | Accepted |
| D-143 | CI: pull requests build the smoke and `jharness` native images with `-Ob`; a nightly report with `--future-defaults=all`; every Maven job restores the last cache after a pom change and reads the build with retries for Maven Central's 429s; `-march` stays at the defaults | Accepted; amended by D-173 (the model helper builds with `-Ob` on macOS pull requests too) |
| D-144 | The TUI's waiting line: an animated row in the status area, above the status line, saying what the agent on the prompt waits for (`⠹ sonnet is thinking · 14s · Esc stops`); `ui.waitingLine` turns it off | Accepted |
| D-145 | Dictation: Ctrl+G records inside the binary through the OS audio API (AudioQueue, ALSA) with the foreign function API; `whisper-cli` from `PATH`, sandboxed with no network, transcribes with Whisper base.en into the prompt; never sent on its own | Accepted |
| D-146 | The TUI keeps the prompt's thin line under each sent message, printed just before the first text that follows it; never when nothing follows | Accepted |
| D-147 | `/events none` (and `ui.events` `none`) shows only the replies: no step lines and none of the agent's `js` blocks, which stay numbered for `/copy`; `steps` (default) and `all` are unchanged; no `/code` command | Accepted |
| D-148 | `api.git` gains `switch` (make or move to a branch) and `pr` (open a GitHub pull request through the REST API with the `github.com` token, sent only to `api.github.com`); both are git writes, which ask in `ask` and `accept-edits`; no merge, close or other hosts | Accepted; wording fixed by D-159 (`auto` doesn't ask) |
| D-149 | The macOS CI build runs in its own workflow (`ci-macos.yml`); on a pull request a watchdog cancels it when no runner takes the job within 5 minutes. A pull request whose macOS job never started may be merged after a local macOS run of the same commit passes, with every other check green | Accepted; amended by D-173 (the watchdog counts only GitHub's wait; two automatic reruns) |
| D-150 | The browser view puts its filters and the control link's panels and actions in a collapsible menu on the left; the message box is as wide as the conversation, with Send and Stop inside it; the header follows the current model and, with the control link, shows the terminal's status items | Accepted |
| D-151 | The TUI wraps `/help` at word boundaries for the window's width; on a resize while the prompt reads, it erases from the prompt's row down before JLine redraws, and sends no line feed first | Accepted |
| D-152 | More build tools: shipped pnpm, Yarn, uv, pip, pytest and Cargo definitions with no install scripts, no downloaded package managers, Pythons or toolchains, caches under `~/.cache`, and pip and pytest from the project's `.venv`; `yarn` and `pnpm` proxy methods; pnpm 10 to 12; project files that would make an install run code are overridden on the command line or refused (pip requirements only by name, Yarn plugins); `make` and `gmake` are refused executables; Docker (a root-equivalent socket) is not shipped | Accepted; rootless containers in D-232 |
| D-153 | Richer summaries for the local reviewer: `git add` and `restore` name their paths, `git commit` its message, an MCP call its whole input, secrets redacted; edit diffs measured and rejected | Accepted |
| D-154 | One answer per question: the terminal, the control link and Tailscale-paired browsers each claim a question under the prompter's lock; the first wins, a late answer is told who answered and how (`409` in the browser), and `permission.decided` and `plan.decided` carry `by`. No LAN listener, local CA or self-signed certificate: remote access stays Tailscale's (D-133) | Accepted |
| D-155 | Themes: `default` (unchanged) and six built-in themes (Dracula, Night Owl, Catppuccin Mocha; Catppuccin Latte, Ayu Light, Solarized Light) plus the user's own JSON files in `~/.jharness/themes/`, for the TUI and the browser view; `ui.theme` and `/theme` (switches and saves); the browser follows the terminal unless its menu picks another; colors are `#rrggbb` only | Accepted; amended by spec 198 (ten more built-in themes, all MIT; FlatUI left out, CC BY-NC-SA 4.0) |
| D-156 | The release test (D-137) runs before every release tag and after each batch of merged changes that alter what a user sees or installs; not for every pull request | Accepted |
| D-157 | Skills: `~/.jharness/skills/NAME/` or a trusted project's `.jharness/skills/NAME/` with `SKILL.md` (description required), optional `helpers.js` and files; the system prompt lists names and descriptions only (20, 120 characters each); `api.skill` reads the rest inside the folder; `/s-NAME`; `api.saveSkill` always asks | Accepted |
| D-158 | TUI fixes from release test round 2: a taller window resets the status area before its resize, so no conversation row is cleared; the waiting line hides while the terminal asks a question; a closed terminal at the end isn't a crash; INT is ignored while the prompt reads, so Ctrl-C ends one read, and a dropped line ends with `^C`; a queued message leaves the screen and shows, with its rule, when it goes; prose wraps at word boundaries | Accepted |
| D-159 | A pull request asks in `ask` and `accept-edits` and not in `auto`, as spec 114 says; the docs say so. Diffs count lines as git does. A refused tunnel to `api.github.com` says the proxy refused it and how to allow it | Accepted |
| D-160 | The slow-terminal buffer (D-136) wraps JLine 4's flattened system terminal: a terminal of the same JLine kind whose writer and output stream are the buffer, with the real terminal's input, size, signals and attributes; any other kind of terminal fails the tests and is reported on stderr instead of running unbuffered unnoticed | Accepted |
| D-161 | The browser view hides routine step lines the TUI doesn't show (an allowed decision nobody was asked about, a foreground process's exit 0 or silent exit 1, an `ok` api call) behind a "details" checkbox in the menu, off by default and remembered per browser; everything that needs attention still shows | Accepted |
| D-162 | Syntax highlighting: a built-in scanner, in Java for the TUI and JavaScript for the browser view, sharing test vectors, colors JS/TS, Java, Python, shell, JSON and diff blocks; five optional theme roles (`keyword`, `string`, `number`, `comment`, `function`), from each built-in theme's published syntax colors at 3:1 or more, else the base's or the theme's own `step`, `added`, `warning`, `dim`, `heading` | Accepted |
| D-163 | The TUI keeps its prompt history per project, in `~/.jharness/projects/<folder>/history` (0600, folder 0700), the folder named as for sessions; the old shared `~/.jharness/history` is no longer read, deleted or migrated, and the user guide says how to remove it | Accepted |
| D-164 | The browser view's menu is resized by dragging its inner edge (or with the arrow keys on it), between 160 px and half the window, remembered per browser, double-click for the default; one helper that spec 128's right-hand plugins pane will use too | Accepted |
| D-165 | The browser view's Agents panel shows one card per subagent: name and a status pill with an icon, the custom agent, steps and elapsed time, the task clamped to two lines with more/less, the current step while it runs or the reply's first line once done, Show and Stop; running and waiting first, then newest first | Accepted |
| D-166 | A rule the user saved for this project answers before the action reviewer's model, in every mode: a matching action skips the model (no ask, no deny) and logs `review.skipped`; plan mode, CONFIG questions and the rule checks (D-110) are unchanged. Changes D-031's order for saved rules | Accepted |
| D-167 | Plugins: `~/.jharness/plugins/NAME/` or a trusted project's, `plugin.json` and `plugin.js`; they follow named events, keep a display (TUI rows, a resizable right pane in the browser), emit `plugin.NAME.*` events and offer actions; the full `api` through the gate in the session's mode except `spawnAgent`, `messageAgent` and `stopAgent`; nothing in plan mode; questions yes or no; nothing reaches an agent without the user's pick and send | Accepted; amended by D-321 |
| D-168 | The browser view follows the conversation while the reader is at the bottom: one ResizeObserver pins the newest content after every height change, instantly and at most once a frame; scrolling up stops it, and "Jump to latest", End or the bottom resumes it, on the watch and control links alike | Accepted |
| D-169 | `git.credentials` keys may be `HOST`, `HOST/OWNER` or `HOST/OWNER/REPO`; the most specific key that matches the remote wins, and git gets that one token, scoped to the remote's URL; a remote URL with userinfo is refused; a missing or refused token gets a hint naming the key, the secret file, the permissions and the restart, and `api.help("jharness")` explains setup. Extends D-055 | Accepted |
| D-170 | `api.git({op: "pr"})` also returns git's result fields: `exitCode` 0, an `output` line (`opened pull request #N: URL (HEAD → BASE)`, ` (draft)` for a draft), `truncated`, `timedOut` and `durationMs`, beside its own; a pull request that wasn't opened still throws | Accepted |
| D-171 | `api.git({op: "switch", branch, update: true})` fast-forwards the local branch to its upstream as last fetched (no fetch inside), then switches; `.jharness/` is checked against that end state before any ref moves; fast-forward only, never forced. A plain switch git would make from a remote branch is checked against it. Follows D-148 | Accepted |
| D-172 | The status line's `workspace` item and the browser view's header show the git branch, `menu.stream (master)`, or the short commit of a detached HEAD; on by default, no separate item. The host reads `.git/HEAD` (or a worktree's `gitdir:`) without a process, after each `api.git` call and every 2 seconds; `session.started` carries `branch` and `detached`, and `git.branch` says when it changes | Accepted |
| D-173 | CI runs each target's build as parallel jobs (JVM tests, one per native image, the local reviewer and package), with a job named after the target that needs them all; SonarQube Cloud in its own job; the model helper with `-Ob` on macOS pull requests; the macOS watchdog exits once any macOS job has a runner and doesn't count time the account's macOS slots are full; `ci-macos-rerun.yml` reruns a run that got no macOS runner, twice at most. Amends D-143 and D-149 | Accepted; amended by D-192 (no SonarQube Cloud job) and D-198 (watchdog API errors) |
| D-174 | The browser view shows a todo list as the terminal does: a `▸ todos (N/M done)` step header (with the subagent's name), then one row per item with the terminal's mark (`✓` done, `▸` in progress, `☐` pending); long items wrap under their text; done dims, in progress takes the accent. The menu's Todos panel uses the same marks and colors | Accepted |
| D-175 | Each browser agent card names the model its subagent runs, resolved at its start: the profile first in the second row (`opus · 8 steps · 23s`), `profile (model-id)` in the tooltip as the header names main's; `subagent.started` and the agents state carry `modelId`; main's later `/model` relabels no subagent; the watch link's started line names it | Accepted |
| D-176 | The terminal's main view shows only the main agent's own output, as the browser's "main" filter does: a subagent there gets one start (or follow-up) line, `▸ [sub-1] started: TASK (/follow sub-1 to watch)`, plus its questions, a question's timeout and a missing git token; its steps, diffs and end show in `/follow sub-N` (now also for a foreground subagent, during the main turn) and `/agents sub-N`. The end of a subagent you started with `/a-NAME` still shows with its reply. The browser's "main" shows the same start lines and questions. Amends D-065 and D-069 | Accepted |
| D-177 | The browser view's menu picks the font (System, Helvetica / Arial, Georgia, Verdana, Monospace; system stacks, no web fonts), the size (Small to Largest, 13–21 px, everything in rem) and the line spacing (Compact, Normal, Relaxed); code stays monospace and follows size and spacing. The defaults are the earlier look; choices are per browser in localStorage | Accepted |
| D-178 | `review.verdict` and `review.failed` carry `durationMs` (from the send to the answer or failure, less any wait), `inputChars` (the request's size as sent) and, for a local review that waited for the model's load or the review before it, `waitedMs`; `/reviewer` in the TUI shows the reviewer, Laya's state, the thresholds, `timeoutMs`, `onError` and this run's counts and times, with a plain hint when timeouts dominate; it reads the session log and sends nothing. Not in the browser view | Accepted |
| D-179 | Instruction files: the `instructions` list (default `["AGENTS.md"]`, per profile replaceable) is read before the workspace's `JHARNESS.md`, which stays last, then the user's own file; paths stay in the workspace; a profile switch to another list rebuilds the system prompt. Extends D-019 | Accepted |
| D-180 | Dictation in the browser view: the control link records in the page (an AudioWorklet from its own origin, 16 kHz mono 16-bit) and posts a chunk a second to its own JHarness, which transcribes with the local whisper.cpp; `LiveTranscriber` gives live text (final at pauses, a dimmed draft tail) from passes about every 2 s, one at a time; stop inserts at the cursor, never sent; a microphone button and a per-browser key (default Ctrl+Shift+Space, Alt+Space on Linux); no Web Speech API or cloud service | Accepted |
| D-181 | The browser view's menu keeps what's used while working (filters, session controls, panels); Theme, Font, Size and Line spacing move to a Settings panel, a modal dialog from a gear in the header, with "Reset to defaults" (those four keys only) and "Reset widths" (the menu's and plugins pane's). The panel is a list of sections where later settings go; behaviour, keys and defaults are unchanged | Accepted |
| D-182 | The terminal's dictation key is `ui.dictationKey` (default Ctrl+G): Ctrl+letter keys only, minus the terminal's (A, B, C, D, H, I, J, M, Q, S, Z), prefixes of longer keys and other JHarness keys, read from the live key map; a bad value warns at the start and keeps Ctrl+G; no function keys. While recording, the recorder streams into `LiveTranscriber` and rows under dictation's line show the final text and the dimmed draft; stop inserts the whole text at the cursor, unsent; Esc clears | Accepted |
| D-183 | Closing idle subagents: `api.stopAgent(name)` stops a running subagent as before and closes an idle one (its isolate freed; still listed, `open: false`; `messageAgent` refuses it; `subagent.closed {by, reason}`), never the one the user talks to nor one the user started; closing a closed one is a no-op. `api.agents()` gives idle ones `idleMs`; the prompt says reuse an idle one for related work within about 5 minutes (warm cache), else spawn fresh, and close ones not needed. The user closes with `/close sub-N`, `/close idle` and a Close button on finished browser cards; a closed agent stays in `/agents` (OPEN `closed`) and on its card (marked closed). Closes are quiet on main. Plugins still can't call `stopAgent` (D-167) | Accepted |
| D-184 | npm, pnpm, Yarn, uv and Cargo get `add` and `remove`: a registry `package` (Cargo `crate`) and an optional `version` matched by per-ecosystem patterns (no URLs, git, `file:`/`link:`/`workspace:`, paths or tarballs), joined into one argument (`zod@^3`), a `dev` flag; no package code runs; still no `npx`, `exec`, `dlx`, `uvx` or `cargo install`. A start replaces an unedited earlier shipped tool file (known by SHA-256) and names an edited one once with `jharness tools update NAME`. Extends D-009 and D-066, amends D-093 | Accepted |
| D-185 | A tool definition may declare a top-level `"folder": {"description"}`: every operation then takes `folder`, the workspace folder it runs in (default the root), checked like a folder field plus no `.git`/`.jharness` and the deny list; wrappers are found there or above, project files (`package.json`, requirements, `.yarnrc.yml`) read there, folder fields relative to it; the sandbox grants are unchanged. Shipped on every tool but gofmt. The question, the detail and `process.started` (`cwd` relative to the workspace) name it. Extends D-066 and D-092 | Accepted |
| D-186 | The coding agent merges a pull request to `master` itself, with a merge commit, once every CI check passes except SonarCloud (report-only, D-139), GitHub shows it mergeable with master merged in, its tasks are ticked and the local checks the work needs have passed; the user reads the finished spec docs afterwards. Merge order between dependent PRs holds, and after each merge The coding agent merges master into the other open PRs. Still never a push or commit to `master`. Amends the "user merges" rule in CLAUDE.md | Accepted; amended by D-192 (every CI check must pass: no SonarCloud exception) and D-215 (`MERGEABLE` against current master is enough; master is merged in only on a conflict) |
| D-187 | Every draw of the status area's rows goes through `StatusArea`, which first tells JLine's `Status` display what is really on screen (in one unflushed update) when the area grows or after the screen was cleared, then draws: JLine 4.7.1 compares rows by their place in the list, so a row unchanged at the top was left blank when a row came under it, and every row after a clear. No new lock or wait | Accepted |
| D-188 | A subagent that runs as a custom agent goes by that agent's name in the terminal, name first: the prompt `tester (sub-27)> `, `Talking to tester (sub-27).`, `tester` in the status line, `▸ [tester] started …` and `▸ [tester] done … (/agents sub-27 …)`; the name loses control and format characters and is cut to 20 characters with `…`; subagents without one keep `sub-N`. After `/switch` to a finished one, the dim line shows the end of its last reply, or its status as `Its last turn ended: done.` | Accepted |
| D-189 | The local reviewer's input is sized per machine for about 3 s per review: two calibration requests after each load give a budget of request text (the user's message, a subagent's task with it) from 200 to 1,000 characters, cut to its start and end; the summary at 300. A review that times out restarts the helper, so no request waits behind an abandoned one; those restarts don't use the one restart for a stop. A stop records its exit code, signal and last stderr lines. Auto turns keep the user's request. The helper's sandbox has no project folder. `timeoutMs` stays 10,000. Extends D-108, D-178 | Accepted |
| D-190 | No typed key is lost or reordered around a question, and none typed ahead acts: the Esc watcher that `/answer`, `/switch`, `/follow` and a subagent's turn start keeps every key but Esc (text, Enter, Tab, Backspace; not other control keys or the rest of an escape sequence), takes the keys still waiting when it pauses or stops, and hands them to the next prompt as text after the restored typing (an Enter joins with a space, never sends), under a dim `Typed while it ran; Enter sends it.`. A question reads only keys typed after it starts asking; `/switch` starts its watcher before the held question can ask. Every wait stays bounded | Accepted |
| D-191 | The nightly `native future defaults` job sets up the host with CI's native smoke `host-setup` (npm owner-writable, Go), and its native builds and runs report each outcome in the summary and as a warning instead of failing the job; mutation thresholds are never lowered: new code in the mutation-tested modules comes with tests that kill its mutants | Accepted |
| D-192 | SonarQube Cloud is dropped from CI after its trial (supersedes D-139): the job, the `sonar.*` settings and the plugin go, and every CI check gates a merge (D-186 no longer excepts it). Its real findings are fixed: every `uses:` outside the repository is pinned to a full commit SHA with a `# vX.Y.Z` comment, checked by `scripts/action-pins.py` in the `lint` job, with Dependabot moving both; a hook isolate, the proxy's Unix socket on a failed bind, an interrupted context probe and the reviewer's timeout check. JaCoCo coverage stays a report (D-136) | Accepted |
| D-193 | Property tests are plain JUnit tests over a seeded helper (`Tries`, in `jharness-events`' test jar): edge cases first, then a fixed number of tries from a fixed seed printed on failure; jqwik is removed because it prints instructions addressed to coding agents into test output. Amends D-136 | Accepted |
| D-194 | CI benchmarks on every target: start-up to first output, isolate creation, the first isolate and one isolate run, a replayed turn's time and peak RSS, as medians in the native jobs; a run fails when a median is over 1.5× the target's checked-in baseline and more than a floor above it, or at the product's limits (start-up 2 s, isolate creation 300 ms); results in the job summary, baselines updated by a documented command. The reference numbers stay the Mac's (D-030) | Accepted |
| D-195 | A nightly soak test (`scripts/soak.py`) runs one native TUI session with recorded replies for 5 minutes on linux-amd64 and macos-aarch64 (longer by hand): JS, files, `rg`, git, `api.http` through the proxy, subagents and an MCP tool, `/clear` every 25 turns. It fails when RSS, file descriptors, threads, child processes or temporary files grow over a bound per 100 turns (and a floor) in the second half of the run, when the session log writes more per turn as it goes, or on a failed turn, a non-zero exit or a child process or temporary file left at exit | Accepted |
| D-196 | SpotBugs with FindSecBugs is a gate: every finding is fixed or named in `config/spotbugs-exclude.xml` by class, members and pattern with its reason (never a package or a whole pattern), `failOnError` is on, and a `spotbugs` job in `ci.yml` runs `spotbugs:check` on every pull request (about 2.5 minutes beside 10-minute build jobs); the nightly job goes. Its first triage fixed a requirements check that backtracked and split lines unlike pip, and a code-line check that backtracked. Amends D-141 | Accepted |
| D-197 | A written threat model, `docs/threat-model.md`: assets, trust boundaries B1–B11, six attackers, and threats `T-NN` that each name the tests proving their mitigation (`Class#method`, a suite case or `path#text`) or `Gap F-NN` with a follow-up; `ThreatModelTest` fails on a reference that no longer exists, a row with neither, or a suite case left out. Cheap gaps got tests (others-writable hooks and commands, the viewer's CSP and loopback binding, TLS checks left to the JDK, workflow permissions and `run:` blocks) | Accepted |
| D-198 | Testing docs in one place: `docs/testing/` holds every test doc (moved from `docs/` with their history, and `CONTRIBUTING.md`'s test sections), indexed by `docs/testing/README.md`: one row per test type (catches, tools, where it runs, local command, spec and decision), every CI job, what isn't done and why (exception tracking never, not even opt-in), and the planned test work; `scripts/testing-docs-check.py` in the `lint` job fails on a CI job, `scripts/*-check*` script or test doc missing from the index, or an entry that is gone; a new kind of test adds its doc and row. The macOS watchdog tries a failed API call three times, then reports unknown without failing or cancelling | Accepted |
| D-199 | Chaos tests in every PR build make model servers, MCP servers, the egress proxy's upstreams, children, the disk and subagents fail at the socket, pipe, process and file (`ChaosServer` and `LogCheck` in `jharness-events`' test jar), with a native pass (`scripts/chaos-check.py`) in the `native jharness` job; a fault that finds a bug gets its failing test first. Their fixes: `responseTimeout` also bounds a stream's silence; a stream that ends before any text is retried; model lines capped at 4 MiB and MCP lines at 8 MiB; MCP answers parsed or refused and their bodies inside the call's timeout; the proxy's 502 says why and never lands inside a relayed body; a child that can't start still gets `process.completed`; a session log that can't write cuts its half line, keeps the bus going and says so (`session.log_notice`), and a torn last line is cut on open; any exception below the loop ends the turn as an error; a failed subagent's delivery says why | Accepted |
| D-200 | A `checks` setting runs tool calls by itself: `afterEdit` after a step that changed files (matching `paths` globs), `beforeDone` when a turn would end, going on at most `maxContinues` (2) times; each is a normal `api.tool` call in the agent's isolate; only a trusted project sets them. `postTool` hooks may return `{message}` for the step's result. `/checks [on|off]` | Accepted |
| D-201 | Instruction files in subfolders: when an agent first works in a subfolder (a file call's folder, a list, a grep, a tool's `folder`), that folder's and each parent's files (the bare names in its `instructions` list, then `JHARNESS.md`) go into its conversation with that step's result under `# Instructions for DIR/ (PATH)`, never the system prompt; once per agent, subagents their own; the root files' path rules, 32 KB each, 64 KB per agent; forgotten on `/clear` and compaction; read in untrusted projects; `folderInstructions: false` turns it off | Accepted |
| D-202 | Language-server diagnostics after edits: language servers become an allowed process kind (constitution Article IV amended), from the user's `languageServers` settings or shipped entries for jdtls, typescript-language-server, gopls and pyright that apply only when on `PATH`; only in a trusted project, which may only turn servers on or off; started lazily on the first edit of a matching file through `ProcessRunner` in the OS sandbox, no network by default, memory, CPU-time and idle limits from configuration; the step's result gets their errors and warnings after a short settle wait; a crash restarts once, then the server is off for the session; `/lsp` | Accepted |
| D-203 | `/hook-from-rule [N\|TEXT] [--project]` turns a rule from the instruction files into a hook: the model drafts it in one normal turn (a `hook` block and `json` cases, or `cannot`), the host tests its `preTool` against the cases in a hook sandbox with every `api` call refused, shows the results and the path, and writes it only after a yes-or-no question (the whole file shown), never over a file; the project's hooks only in a trusted project; hooks stay start-only, so it says to restart; `hook.proposed`, `hook.tested`, `hook.saved`, `hook.declined` | Accepted |
| D-204 | Contract tests: each protocol JHarness speaks is data under `contracts/`, taken from the provider's public docs with the URL and the day (Anthropic Messages, OpenAI chat completions, MCP 2025-06-18 as a trimmed copy of its published schema, the event stream's envelope and every type's fields, GitHub's `pulls.create`), checked by an in-house JSON Schema subset against JHarness's requests and reading and against every fake, which fails outside it; the viewer reads only fields the event schema defines; forges add `contracts/forges/<forge>/` and a runner. Fixed: `message_delta`'s cumulative usage, and the negotiated `MCP-Protocol-Version` | Accepted |
| D-205 | A load test (`scripts/load.py`) drives one native TUI session against a local model server that picks replies by a marker in the prompt: bursts of the most background subagents (`agent.subagentsRunning` 16) plus 2 the limit must refuse, large outputs (`rg`, a 19 MB `git diff`, a 9.5 MB write and a refused 19 MB one, a 10 MB print, a 2 MB reply), 8 viewers with one stuck and a ninth refused, an MCP server with 500 tools and 5 plugins. It fails on a cap that gives, a hang, a measurement over its bound (latency, echo of typed keys, RSS, threads, file descriptors) or a check; nightly on linux-amd64 and macos-aarch64, `load-rounds` for longer | Accepted |
| D-206 | Differential tests (`scripts/differential.py`): recorded sessions over files, `rg`, git, http through the proxy, a subagent, MCP, a hook, a custom agent, a plugin in the TUI, JS errors, limits, resume, JSON output, the log, usage and tools commands and the view, run through two builds; the session-log events, normalised (times, durations, pids, ids, paths, ports, hashes) and compared per agent, must match, and a difference names its first event and fields. JVM vs native in every PR's `native jharness` job; Linux vs macOS native nightly; expected differences only in `scripts/differential-allow.json`, each with a reason. Logs of earlier releases are read by today's `jharness log` and viewer against golden files in a JVM test | Accepted |
| D-207 | Model failures in plain words: the profile and the server (`qwen at localhost:1234`), what happened per cause, the status in parentheses. Retries show as one line in the waiting line, in place; a line each without it and on stderr in `-p`. `/model NAME` during a failed request's retry wait sends the next attempt to that profile at once; during the rest of a turn it is queued for the turn's end or Esc. Other commands that can't run during a turn say so and aren't queued. `[interrupted]` is replaced by a notice of where the turn stood and what is left (`turn.completed` carries it); a message the model never answered leaves the conversation and stays in the history; a partial reply stays. The retry policy is unchanged. Extends D-058 | Accepted |
| D-208 | `api.git({op: "pr"})` opens pull requests on every host one `Forge` adapter serves: GitHub (github.com and Enterprise Server on `HOST/api/v3`), GitLab (merge requests, `Draft:` titles), Gitea and Forgejo (no drafts). Built-in hosts are github.com, gitlab.com and codeberg.org; a self-hosted one is named in the user's `git.hosts` (host to kind), never a project's. The token is the git host's `git.credentials` key and goes only to its adapter's API, checked before sending; https, ssh and scp-like remotes are read for `pr`. GitHub's behaviour, the call and the result are unchanged. Bitbucket fits as new adapters (spec 173). Extends D-169 | Accepted |
| D-210 | The browser view's menu sections (View and Session too) and the plugins pane's are all `<details>`, closed until opened, their open state remembered per browser (`jharness.sections`) and closed by Reset to defaults; nothing opens one by itself, counts on the titles say what's inside. Working or idle moves to the header, the dictation key to the Settings panel, and the gear becomes a cog; the Todos panel has a collapsible list per running agent, follows the Agent filter and uses icon buttons; Settings gains a Text width (760, 980, 1280 px or full) | Accepted |
| D-211 | Extensions changed while running: `/plugins reload` (and the browser pane's Reload) starts new plugins, restarts changed ones and stops removed ones under the start's trust rules; `/extensions reload` also restarts changed MCP servers, rereads tool definitions (the project's only as confirmed, D-066), instruction files and the status line script, after the main turn where a turn uses them; hooks stay start-only; `/c-` commands are read when their folders change; every "not loaded" message says why and what loads it | Accepted; amended by D-320 (model profiles and their keys reload too) |
| D-212 | One event level list on both sides, `none · steps · details · all`: the host stamps each event's envelope with `level` (the lowest choice that shows it) in one function, and the terminal's `/events` and the browser's Events select only compare it; `/follow all` shows main and every subagent in one terminal stream, subagents tagged, the prompt live; `/follow` and the browser's Agent select offer main, each subagent, all. Amends D-006 (the envelope) and spec 126's details | Accepted |
| D-213 | Sandbox hardening: every sandboxed child also can't read or write other tools' credential files under the home (`~/.git-credentials`, `~/.npmrc`, `~/.m2/settings.xml` and 25 more, `ChildSandbox.HOME_HIDDEN`), nor the workspace's deny-listed files (git excepted; `.git` never hidden; over 2,000 refuse the run); a user's own tool file gives one back read-only with `reads`; a failed run naming a hidden file gets a hint; user agents, skills and functions that others can write or another user owns are refused. Amends D-048 | Accepted |
| D-214 | Supply chain: `install.sh` checks the release's build attestation with `gh` (release workflow, tag), refuses a failing one, says how to check by hand without `gh`, and `--require-attestation` refuses without it; every Maven artifact is pinned by SHA-256 in `.mvn/checksums/checksums.sha256` with Maven Resolver's trusted checksums, checked by every build; `scripts/maven-pins.py` refreshes the pins and a CI job names a missing or changed one; CI builds the jars twice and compares them byte for byte (native images not compared) | Accepted |
| D-215 | Hardening follow-ups (spec 179): hooks, commands, plugins, tool definitions and the status line script get the owner check of D-213, one shared check for every user extension (owned by the user or root, not writable by others, group write allowed); `rg` runs without the workspace walk, as git; `ESC-08` tells whether a macOS child reaches the keychain, and the Seatbelt block waits for its result; the browser's plugins pane offers Reload plugins with no plugin loaded; a PR merges once every CI check passes and GitHub reports it `MERGEABLE` against current master, without merging master in first. Amends D-186 and D-213 | Accepted; amended by D-251 (rg in a build folder runs without exclusions, with the walk) |
| D-217 | Model-based tests and a TLA+ model (spec 181): seeded JUnit runs drive the live terminal UI and session through random steps (turns, questions, the queue, Esc, subagents) from a small model, on a fake model that answers only when the test says, and compare the real state with the model's after every step; `tla/SessionFlow.tla` models the same flow and TLC checks it in CI with a pinned, checksummed tla2tools.jar, and must find the violations in the flow before each fix; Esc stops the automatic turns after any turn it stops, a question's Esc watcher stops the main turn, and Esc's interrupt reaches only the turn it was for | Accepted |
| D-218 | Unused code, one formatter, golden tests (spec 182): `scripts/UnusedCode.java` (JDK only, `java.lang.classfile`) reads every module's classes and fails CI on a class, method, constructor or field nothing uses unless `config/unused-code-allowlist.txt` names it with a reason; code used only by tests is reported, not gated. palantir-java-format through Spotless formats the main, test and `scripts/*.java` sources, checked by `spotless:check` in CI (never rewritten there), the codebase formatted in one commit listed in `.git-blame-ignore-revs`. Golden files pin three scripted runs' event streams and four TUI frames, normalised as the host stamps them; `-Djharness.golden.update=true` rewrites them | Accepted |
| D-219 | Deterministic simulation (spec 183): the host's timed waits on the session and TUI paths (the Esc watcher's pause bound, idle poll and close; the main model's retry back-off and `retry-after` date; the plugins' display gap and run interval; the waiting line's and status line's seconds) read a `HostClock`, always `HostClock.SYSTEM` in the product; tests pass `SimClock` from the events test jar, whose time moves only when the test moves it, one waiter at a time; the Esc watcher is checked by seeded key scripts against a model of it | Accepted |
| D-220 | Keychain block (spec 184): the Seatbelt profile denies the keychain's Mach services on macOS 27 (securityd, secd, the security agents, KeychainStasher, the cloud keychain proxy, keychain sharing, CryptoTokenKit's token clients) and reads and writes of the real user's `~/Library/Keychains`, after every allow; `com.apple.trustd` stays open, the system keychain doesn't. `ESC-08` loses its recorded exception. On macOS a failed tool run that mentions the keychain, and a stdio MCP server that started and then failed its handshake, get a conditional hint naming `secretEnv`, the tool's `env` and `reads`. Closes F-07; follows D-215 | Accepted |
| D-221 | Proxy credentials for tools that don't send them: on Linux the sandbox's bridge adds the run's own `Proxy-Authorization` to a request head that has none (Ubuntu's and Debian's npm 9 drops its proxy URL's credentials); a head with its own passes unchanged, so wrong ones still get a 407. The credentials reach the bridge in the caller's own owner-only file, never argv. Every request the proxy refuses before its rules is logged as `network.refused` (status, reason, method and host; never a header, path or query), at most 20 a minute per status and reason and then a count, and an allowed host it can't reach as `network.failed`; heads with whitespace before a colon, folded lines or two credential headers get a 400. macOS has no bridge: such a tool still gets a 407, now logged | Accepted |
| D-222 | Release test round 3 fixes (spec 186): Maven runs with the session's settings as its user settings too, so the hidden `~/.m2/settings.xml` is never read, unless the user's own tool file reads it back; on Linux a hidden file is an empty read-only regular file, not `/dev/null` (which bubblewrap's `nodev` binds refused); the viewer drops its token from the address bar and a reload reopens through a token-less page and the tab's storage; the isolate classes use no process, network or MCP code; the proxy's credential-less refusal summary names a few hosts; more tools' credential files are hidden, at their default places and where the host's XDG and tool folder variables put them. Amends D-213 | Accepted |
| D-223 | Fewer requests to Maven Central from CI (spec 187): the Maven cache keyed on the pins, `.mvn/maven.config` and the CI settings, one per OS and architecture saved by one job, with a fallback; every plugin goal a workflow or script calls is named by coordinates with a fixed version, checked in lint; Maven 3.10's prefix list download off; CI reads Google's copy of Maven Central first and Central as the fallback, safe because every artifact is pinned by SHA-256 (D-214) | Accepted |
| D-224 | Adversarial review before merging: every pull request that changes code gets an independent review (deep for the sandbox, proxy, processes, permissions, secrets, install and the isolate boundary; normal for other code; none for docs only) by a reviewer that hasn't seen the author's notes; each finding is verified, then fixed or answered, and summarized in the description's Review section, never as review comments (`docs/adversarial-review.md`). Amends D-186 | Accepted |
| D-225 | Test gaps from an outside analysis (spec 193): process output is redacted as it arrives, before any cut, in results, background reads, live stderr and `process.completed`; git checks no signature and signs nothing, whatever the repository's config asks, and network ops refuse `core.alternateRefsCommand`, `core.gitProxy` and a remote's `vcs`; the proxy sends the checked target as `Host` and refuses duplicate or non-digit `Content-Length`s, bare CR or LF and other HTTP versions; sweeps for every `api` method under a deny-all gate, every git op under a hostile config and every unattended decision; CI fails when a sandbox test skips on Linux or macOS and when line coverage of `sandbox`, `process`, `net` or `security` drops below its floor. Amends D-136 | Accepted |
| D-226 | Children can't reach services outside the sandbox (spec 194): on Linux every bubblewrap child sees `/run` empty (and `/var/run` when it is a real folder), with NixOS's system links and `resolv.conf`'s target put back, and `/dev/null` bound over the sockets `/proc/net/unix` lists when the child starts and the other sockets in their folders, the workspace included (sockets the listing misses stay reachable: F-08 to F-11; spec 197 makes a root built from an allowlist the Linux default, with these covers kept for sockets inside allowed folders, Q238); only the proxy socket stays; more than 2,000 refuse the run, an unreadable `/proc/net/unix` makes the sandbox unavailable. On macOS Mach lookups are allowed only for eleven services the shipped tools were traced using (user names, preferences, network settings, trust, logging); LaunchServices and every other user service are refused. Amends D-048 | Accepted; amended by D-227 (the child's root from an allowlist on Linux) |
| D-227 | A child's root from an allowlist (spec 197): on Linux every bubblewrap child gets an empty, read-only root holding only the system folders (`/usr`, `/bin`, `/sbin`, `/lib*`, `/etc`, `/opt`, `/nix`, `/gnu`, `/sys`), its toolchain's folders (its program's, its `PATH`'s and its environment's, a `bin` folder with its parent, links kept as links), the paths among its arguments, `~/.gitconfig`, `~/.config/git`, `~/.rustup` and `~/.local/lib`, the workspace, its grants and temp folder, and the user's `processes.readable`; never `/`, `/tmp` or the home. Sockets outside it are out of reach (F-08 to F-11 fixed); D-226's covers stay inside it (F-12). A failed run naming a path outside it logs `process.unlisted`; a user tool's `reads` may name any home path. Amends D-226 | Accepted |
| D-228 | Bitbucket pull requests (spec 173): two adapters on D-208's interface. `bitbucket` is Bitbucket Cloud, built in for bitbucket.org only (any other host named so stops start-up), API `api.bitbucket.org/2.0` with the `bitbucket.org` key's token; `bitbucket-datacenter` is named by the user in `git.hosts`, remotes `https://HOST/scm/PROJECT/REPO.git` and `ssh://git@HOST:7999/PROJECT/REPO.git`, keys `HOST/PROJECT/REPO` without `scm` for push and pull requests, API `HOST/rest/api/latest`. Both take the token as Bearer (Cloud API tokens without the email, access tokens; Data Center HTTP access tokens); git gets `Basic x-token-auth` on Cloud and Bearer on Data Center. App passwords aren't supported (Cloud removed them in 2026). Drafts on both, Data Center from 8.18. Extends D-208 | Accepted |
| D-229 | Syntax-tree edits through the language servers (spec 180): `api.code` `rename` (position or symbol), `organizeImports`, `actions` (with ids and the range's diagnostics) and `apply`. The server answers with a WorkspaceEdit the host applies, never the server: every path a `file:` URI in the workspace that `api.editFile` could write (no links, deny list, `.jharness/`, mounts); file creates and renames only, never over a file, no deletes or folders; versions and sent text must match; one write question for the whole edit, written all or none through checkpoints and `file.changed`. A server command asks as a build (`lsp SERVER COMMAND`), only one the server offered; each `workspace/applyEdit` during it is checked and asked, any other refused. Limits `editFiles` (50), `editCount` (5,000), `editBytes` (4MB), `request` (30s) per server | Accepted |
| D-230 | License notices for the release binaries (spec 199): `scripts/third-party-notices.py` writes the libraries part of `THIRD-PARTY-NOTICES.md` from Maven (`dependency:list`, runtime scope, `jharness` on each target and `jharness-model-helper`), with each POM's licenses, the jars' copyright lines and NOTICE files carried whole, and the jars' other license files plus the license texts in `third-party-licenses/`; Native Image's runtime (GFTC) listed by hand. CI's Maven pins job fails when they are out of date or a license isn't in `config/license-allowlist.json` (Apache-2.0, MIT, BSD-3-Clause, UPL-1.0, GFTC per D-020). Archives, `install.sh` and Homebrew ship them next to the binaries | Accepted |
| D-232 | Rootless containers (after the current queue; specs to come): Podman without root, started through `ProcessRunner`, egress only through the proxy. Linux: `podman unshare` runs outside the OS sandbox as a written Article IV exception (fixed argv, execs bubblewrap at once, security-tested); the single-threaded user-namespace step goes in the native helper of spec 201, not a third binary; refused inside LXC/Incus. Compose: JHarness parses Compose files itself, accepts an allow list of fields and runs typed Podman commands (no `podman-compose`). macOS: Podman machine installed once by the user, one VM per session started on first use and stopped at session end, `gvproxy` under Seatbelt. Memory, CPU and PID limits are required. Apple `container` later | Accepted |
| D-233 | Compaction below a price tier (spec 204): a profile's `price` may list up to four input-size tiers; a request is priced at the highest tier its input (cache tokens included) passed; with tiers, compaction keeps requests and the compaction request under the first tier less a fixed 5% margin unless the profile sets `compactBelowTier: false`; a profile may set its own `compactAt` | Accepted |
| D-234 | One-hour prompt cache (spec 205; prices amended by D-245): a Claude profile's `promptCacheTtl` (`5m` default, `1h`) sets the TTL of both cache breakpoints; the default cache-write price follows it (1.25 or 2 times input); the default cache-read price comes from a table of Anthropic's multipliers per model family (0.05 for Opus and Sonnet 5.5, 0.025 for Fable and Mythos 5.x, else 0.1) | Accepted |
| D-235 | Logging model-call bodies (spec 206): off by default; a profile's `logBodies` in the user's own settings or `--log-model-bodies` writes each model request and its raw response stream to `<session>.bodies.jsonl` (mode 0600) beside the session log, secret headers and the key redacted, 8 MiB per body and 256 MiB per file; the agent can't read it; the proxy still never decrypts HTTPS | Accepted |
| D-236 | The jharness.dev website (spec 207): one static page in `website/` (HTML, CSS, a little JavaScript, no build); Inter and JetBrains Mono shipped as its own WOFF2 files under the SIL Open Font License, nothing loaded from another host; the light/dark switch remembered in `localStorage`; publishing left to a later spec | Accepted |
| D-237 | The site's demo video (spec 208): the same task recorded on its own in the terminal UI and in the Web UI, with Claude (`claude-sonnet-5-5` by default), by scripts in `scripts/demo/` run on request, never in CI; shown side by side on a wide screen and as two tabs on a narrow one | Accepted (page layout amended by D-238, model by D-241) |
| D-238 | Amends D-237's page layout: the two demo videos sit in two tabs, TUI and Web UI, and play only when the visitor clicks; nothing plays by itself | Accepted |
| D-239 | Tests are never retried (spec 202): nothing in a pom, `.mvn/` or `.github/` names Surefire's `rerunFailingTestsCount` (lint fails on any mention); a JVM tests job run again reports each test that failed in an earlier attempt of the run and passes now; a flaky test is fixed at its cause; a test that failed once with no rerun is fixed at its cause the next time it fails; the macOS benchmark's replayed turn stays a gate and a spec measures it | Accepted |
| D-240 | Clarifies D-229's partial undo: running the same command again finishes it once the user has done what the message names first (moved away a link, folder or other non-file, cleared a setuid or setgid bit); until then a rerun, forced or not, gives the same result | Accepted |
| D-241 | Amends D-237's model row: the demo videos use `claude-opus-5-5` by default; Sonnet 5.5's stray `<invoke>` markup in a first reply gets a spec of its own in JHarness | Accepted |
| D-242 | Non-blocking file opens (spec 203): replaces D-229's timed opens (the 5 s wait, the 32 stuck-open slots and the known risk of filling them); an open returns at once and refuses a FIFO, device or socket before any read; a name is opened as the exact bytes checked and the opened file must be the one checked; network and FUSE file systems may still block, a device raced in may be opened but never read, and Linux without `/proc` refuses these opens; missing folders made the same way in a follow-up spec | Accepted |
| D-243 | Price-tier defaults (spec 204): a tier's `above` is checked against `contextWindow` only when the profile sets one, otherwise bounded by the largest window (10,000,000); a tier at or past the window found at start never moves compaction; `context.compacted` has a `reason` only on automatic compactions, and `/compact` (`by: user`) has none | Accepted |
| D-244 | Editors through the Agent Client Protocol (spec 209), after v0.1: `jharness acp` over stdio, no port; the agent, sandbox, proxy, reviewer and rules stay in JHarness and the editor only shows and asks; the editor's workspace trust never stands in for project trust (D-011); a VS Code extension later, on top of it | Accepted |
| D-245 | Amends D-234 (spec 205; Opus and Sonnet 5.6 added by D-256): only Fable and Mythos 5.1 and later read the cache at 0.025 × input, plain Fable 5 and Mythos 5 at 0.1 ×; a 1-hour write has its own price (`cacheWrite1h`, default 2 × that price's own input even when `cacheWrite` is set); the model family is matched anywhere in the id, else 0.1; the TTL shows in events, the banner and `/model`; writes a reply doesn't split by TTL are priced at the TTL asked for | Accepted |
| D-246 | Spec 201's defaults: on bubblewrap older than 0.8 or glibc older than 2.34, `processes.readable` folders are bound by path with one start-up notice naming the F-13 risk, while a tool's `reads` and deny-list read-backs are refused, reported at start; D-232's user-namespace step is left to the containers spec; only `reads`, `processes.readable` and read-back binds go by descriptor for now (the rest is gap F-14) | Accepted |
| D-247 | Hidden files stay hidden (spec 210, gap F-15): inside a child, each folder on the way to a deny-listed workspace file is mounted onto itself on Linux and write-protected in Seatbelt on macOS, so it can't be renamed, removed or `chmod`ed; on Linux a direct `rename(2)` or hard link across its edge fails (`mv` copies); a folder the deny-list walk can't read is hidden whole | Accepted; amended by D-249 (its cost as measured; build folders exempt) |
| D-248 | The agent never reads, lists, writes, stages, deletes or moves anything in the JHarness home folder (`~/.jharness`, the session's and the user's), whatever the workspace is, the home, a folder above it or `/` included (spec 212, gap F-22): the file policy refuses a path in it, through links and in any case, and a write, stage or delete of a folder holding it; mounts can't hold it; children see it empty and read-only (Linux) or denied (macOS) | Accepted; amended by D-250 (git output leaves the folder out) |
| D-249 | Build and dependency folders are out of the deny list's hiding (spec 213): what a real folder named exactly `node_modules` or `target` inside the workspace holds is neither hidden from children nor held in place, so builds rename, remove and remake those folders; the agent's calls still refuse such a file by name, but `deleteFolder` removes a build folder that holds one. Amends D-247's cost: on Linux the folders held refuse rename and removal (`EBUSY`), not `chmod`; on macOS rename, removal and `chmod` (`EPERM`); on macOS the workspace, temp and grant folders can't be renamed or removed either (F-21) | Accepted; amended by D-251 (the agent's calls, listings, searches and git output treat those files as ordinary) |
| D-250 | Git output and the home's credential files (spec 216): `api.git` status, diff and show leave out every path the file policy's `hidden` hides (deny list, build folders included; `~/.jharness`; the home's credential files), by a `-z` status written again and by `:(top,literal,exclude)` pathspecs from a first listing; `rev` names commits, `show REV:PATH` checks its path, a blob or tree by hash is refused; the home list (`HiddenHome`) is hidden from path calls like the deny list wherever the workspace or a mount reaches it | Accepted; amended by D-251 (deny-listed files in build folders show) |
| D-251 | Build folders fully open to the agent (spec 217): in a real `node_modules` or `target` folder inside the workspace (D-249), the agent's calls by name read, write, edit, move, stage and delete deny-listed files, and listings, searches at or in the folder and git output show them; a call is refused if either form of its path, where it really is or as given, is deny-listed outside a build folder (given with `..`, through a link or in another spelling counts as outside); to see such files, search the build folder itself or open them by name; rg without exclusions runs with the OS sandbox's walk; `~/.jharness` and the home's credential files stay hidden there; a glob reaching into a build folder still hides nothing there (spec 213 Q-1) | Accepted |
| D-252 | A real-model signal (spec 214): 24 eval tasks; a live eval job on linux-amd64, weekly with Sonnet 5.6 and on `release-*` branches and by hand with Opus 5.6 too (the 5.6 models replaced 5.5, the user 2026-12-21), each model capped at $5 by `jharness --max-cost` ($8 for Opus, amended 2026-12-22), $40 a month planned and $50 at most; results on the `eval-results` branch; a regression fails the run and must be fixed or explained before the next tag; the key in a branch-limited environment, never for forks or pull requests; a real model required in the release test | Accepted |
| D-253 | Signed releases and `jharness update` (spec 218): the macOS programs signed with a Developer ID and notarized; every release signed as a whole through `release.json` with an Ed25519 key, a second key offline; `jharness update` on request only, through the egress proxy, with one version kept to go back to | Accepted; rewritten for Bun 2026-12-30 |
| D-254 | Website fixes before the preview (spec 219), the user's answers to the website review of 2026-12-21: the quick start writes a model profile; the page says "Open source (MIT) · v0.0.4 preview · Linux and macOS" and merges at the 0.0.4 release; the installer comes from `releases/latest/download/install.sh` everywhere; six claims corrected; full-width install commands with Copy; "No shell. One typed `api`." in the hero; link previews, a canonical URL, a favicon fallback, a 404 page and a sitemap; phone and accessibility fixes; the demo videos played from a fetched `blob:` so they seek without Range support; the 5.6 models become the documented default; host settings stay with the owner, the live-site check comes after the preview | Accepted |
| D-255 | A denied folder denies what it holds (spec 222): a `files.deny` glob with a `/` that names a folder (`a/vault`, `a/*`) counts for everything in it, for calls by name, both searches, the OS sandbox's walk and git output; `vault/`, `/vault`, `./vault` and `**/vault` mean what they do in `.gitignore`, except that a trailing `/` denies a file of that name too; a tool file's `reads` globs still match only what they say as written | Accepted |
| D-256 | Amends D-245 (spec 205): Opus 5.6 and Sonnet 5.6 also read the cache at 0.05 × input; a later version reads at 0.1 × until its price is checked | Accepted |
| D-257 | A file that only a deny-listed link leads to: 0.0.4 documents the limit (name the real file in `files.deny`); the file-hiding redesign then hides a denied link's file from the agent and from processes alike | Accepted |
| D-258 | Amends D-095, D-143 and D-214: JHarness's version is only in `jharness.version`; the modules' Maven version is always `internal-SNAPSHOT`, so the artifact pins skip them; each binary's SBOM names the real version | Accepted |
| D-260 | With the home folder as the workspace, `~/.jharness` is the user's for every kind of file in it; the project has none, and a save for the project there is a save for the user, named so in the question (spec 226) | Accepted |
| D-261 | Processes may still write a repository's `.git/hooks` and `.git/config`; JHarness tells the user when one changed them, in a spec of its own after 0.0.4 | Accepted |
| D-262 | On macOS JHarness clears its own copy of its environment and arguments at start, and the guide recommends `~/.jharness/secrets` for keys (spec 228) | Accepted |
| D-263 | A project's configuration of every kind loads only from a real `.jharness` folder with real entries, never through a link; of linked settings and network rules only a named few entries that make JHarness stricter count. The agent's own calls can't change a `.jharness` folder at any depth of the workspace (spec 229) | Accepted |
| D-264 | Git's file-changing steps (`switch`, the merge of `pull`, `restore`) get at least the default time (`timeouts.process`), even when the agent asks for less (spec 232) | Accepted |
| D-265 | Code that lacks only its opening js line and ends with the closing one runs; other code that didn't run gets up to two reminders, counted again after a run; a turn whose last reply still holds such code ends with `no_action`, exit code 1 with `-p`. Amends D-116 (spec 221) | Accepted |
| D-300 | TypeScript on Bun instead of Java on GraalVM | Accepted; changes D-001, D-021 and D-140 |
| D-301 | A locked process for each run of agent code | Accepted; replaces D-002 and the polyglot parts of D-003 and D-004 |
| D-302 | What agent code needs from the system | Accepted |
| D-303 | One kind of build, three systems | Accepted |
| D-304 | The original is the spec, and is compared, not only tested | Ended with the move (D-310) |
| D-305 | How the port was run | Ended with the move (D-310) |
| D-306 | Existing files stay valid | Accepted |
| D-307 | Our own HTTP client, not fetch | Accepted |
| D-308 | Our own line editor and terminal, behaving as JLine did | Accepted |
| D-309 | What a project's deny list decides | Accepted |
| D-310 | JHarness goes on in TypeScript on Bun, in this repository; the Java version ends with 0.0.6 | Accepted |
| D-311 | The local reviewer is a mode of `jharness`: the model's arithmetic in TypeScript and WebAssembly; the Java helper is no longer shipped | Accepted; changes D-108 and Articles I, IV and IX |
| D-312 | The system prompt goes to Claude as up to four blocks, from what never changes to what changes most, with a cache mark after the first three | Accepted; changes D-078; amended 2026-12-28 |
| D-313 | JHarness in containers and pods: two security profiles as a requirement for each node, builds that see the pod's `/proc`, limits that respect the container's memory, a published image, and `-p` that ends with 2 where no agent code can run | Accepted |
| D-314 | Old, large results of the agent's code are replaced by a short note, rarely and many at once; `api.oldResult(n)` gives each back | Accepted |
| D-315 | No formatter: the compact style stays, and `bun lint` is the only check of how code is written | Accepted |
| D-316 | Claude's message threads aren't used for now | Accepted |
| D-317 | The deny list ignores case on every system; what gives something back keeps it on Linux (amends the case rule of spec 216, D-250) | Accepted |
| D-318 | The built-in list of protected files is a file of the user's, with exceptions, and one more for each project; a repository only adds (amends D-041) | Accepted |
| D-319 | jharness.dev has two more pages, "JHarness message flow" and "How JHarness is built", in the same design; their diagrams have color | Accepted; amends D-236 |
| D-320 | `/extensions reload` also reads the model profiles and their keys; a project's settings bring in no new address that way | Accepted; amends D-211 |
| D-321 | `api.savePlugin`: the agent saves one plugin after a yes to every line of the change and to each right it gains; then that plugin alone starts, and the agent reads what its first run failed with | Accepted; amends D-167 |

---

## D-001 — One native executable (Oracle GraalVM Native Image)

**Decision.** JHarness ships as a single native binary. The Java host is compiled with Native Image; the JS engine and its isolate support are embedded.

**Why.** One file to install, fast startup for a CLI, no JVM to manage on the user's machine. Native Image hosts support polyglot isolates, so sandboxing does not force a JVM.

**Rejected.** A JVM distribution (needs a Java install, slower start). Building on GraalVM Community Edition first (possible since 25.1, see D-020).

**Consequences.** Large binary and heavy builds (accepted). Every library must work under Native Image, and host access needs reflection metadata.

## D-002 — Agent JS in polyglot isolates, one process

**Decision.** Agent JavaScript runs in GraalJS polyglot isolates using `engine.IsolateMode=internal`, so everything stays in one OS process. The process may have many threads.

**Why.** Each isolate has its own heap and garbage collector, so agent code cannot touch host objects or another agent's memory. The user wants one process, not helper processes.

**Rejected.** `engine.IsolateMode=external` (a separate OS process per isolate): stronger separation, but breaks the one-process requirement.

## D-003 — `UNTRUSTED` sandbox policy with hard limits

**Decision.** Every agent context uses `SandboxPolicy.UNTRUSTED` and `HostAccess.UNTRUSTED`, with `engine.MaxIsolateMemory` (hard), `sandbox.MaxHeapMemory` (soft), `sandbox.MaxCPUTime`, `sandbox.MaxThreads=1`, `sandbox.MaxASTDepth`, output and error stream caps, plus a wall-clock watchdog.

**Why.** Agent-written code must be treated as untrusted: even a trusted model can be steered by prompt injection from files, web pages or tool output. UNTRUSTED refuses to build a context when a required limit is missing, so limits can't be forgotten.

**Default limits (tune in P0).** Main agent: 512 MB isolate memory, 256 MB soft heap, 30 s CPU and a 15-minute wall clock per run, 256 KB output and 256 KB error stream caps. Subagents: half the memory; the same time limits and stream caps.

**Wall clock.** The run's wall clock does not count time spent waiting for a user approval or for a subagent to finish. Individual host operations inside a run have their own timeouts (D-028).

**CPU time** only guards against runaway JS. GraalVM counts CPU time spent in host callbacks, but a thread blocked waiting for a build uses no CPU; P0 confirms this (spec 001, AC-14). Source for the 30 s and 15 min values: user, 2026-11-17.

**Configurable.** Every limit value can be changed in the `sandbox` section of `~/.jharness/settings.json` (and of a trusted project's `.jharness/settings.json`, D-011), per profile (`main`, `subagent`), without rebuilding. Fixed: the UNTRUSTED policy and host access, `engine.IsolateMode=internal`, one thread. A limit can be changed but never removed; unknown keys and bad values stop start-up. Source: user request, 2026-11-17.

**Consequences.** When a limit trips, the context is cancelled and cannot be reused. The host emits `sandbox.limit_exceeded`, returns an error to the model and creates a fresh context.

## D-004 — One Engine per agent, fresh Context per run

**Decision.** Each agent gets its own `Engine` (its own isolate). Each RunJS block, hook or handler runs in a new `Context`.

**Why.** Contexts that share an engine share one isolate heap, so per-agent hard memory caps need separate engines. Fresh contexts give a clean state for each run and recover simply from a cancelled context.

**Consequences.** Total memory ≈ concurrent agents × isolate memory + host + local model weights (see D-013). Concurrent agents must be capped.

## D-005 — Strings and JSON at the boundary

**Decision.** The `api` facade takes and returns strings (JSON for structured data). No live host objects are handed to the guest.

**Why.**
- Isolates have separate heaps. A host object passed into an isolate stays on the host heap; every field read or method call becomes a cross-isolate call, and strings are copied anyway.
- `HostAccess.UNTRUSTED` blocks guest access to host arrays, lists, maps, buffers and iterators.
- A one-time JSON copy is microseconds; a model call is hundreds of milliseconds or more. Zero-copy isn't worth the complexity.

**Rejected.** Sharing host objects for zero-copy access (works only without isolates, e.g. the `CONSTRAINED` policy, which gives up heap separation).

## D-006 — Events are stringified JSON

**Decision.** JS emits events with `api.emit(JSON.stringify(e))`. The host checks the size first (64 KB to start), parses into a Jackson tree, validates by type, stamps the envelope (`id`, `ts`, `session`, `agent`, `turn`, `source`), publishes it on the bus and appends it to the session log. Guests may only emit `agent.*` and `custom.*` types.

**Why.** Fits D-005, avoids reflection config for DTO binding under Native Image, and makes the session log a replayable source of truth.

## D-007 — RunJS is the model's only action

**Decision.** The model acts only by writing JavaScript. The host takes the JS block from the model's reply and runs it in the agent's isolate; every file, search, git, build, HTTP and subagent operation is an `api.*` call inside that block.

**Why.**
- One execution path and one permission path to secure and test.
- One block can do work that would take hundreds of tool calls (for example, filter 400 files).
- Small local models write a fenced code block far more reliably than tool-call JSON, so local models don't need native tool calling.

**Rejected.** Native tool calls (Read, Edit, Grep) beside RunJS.

**Consequences.** The model must know the `api` exactly: a TypeScript `.d.ts` of the `api` and examples go into the system prompt (moves to P1). JS errors go back to the model with line numbers.

## D-008 — No shell for agent code; typed host operations

**Decision.** Agent code cannot run shell commands or start processes. The host runs git, Maven, Gradle and npm through one `ProcessRunner`, using typed operations (`{"op":"diff","paths":["src"]}`), never free-form arguments or `sh -c`.

**Why.** A shell gives the model unlimited power and opens argument-injection attacks (`--upload-pack=...`, `-c core.sshCommand=...`). Typed operations let the host validate every argument and apply one set of checks.

**Note.** The overview principle "there are no child processes" means none started by agent code. The host itself does start child processes, only through `ProcessRunner`.

## D-009 — v1 build tools: git, Maven, Gradle, npm

**Decision.** v1 supports git, Maven (`mvn`, `./mvnw`), Gradle (`./gradlew`, `gradle`) and npm, each with a short list of operations.

**Why.** Covers both Java build systems and JavaScript projects, the most likely first users.

**Not in v1.** `npx` (runs arbitrary packages), pnpm, yarn, Python tools, Go, Cargo, make, Docker.

## D-010 — Approvals

**Decision.** Every state-changing operation asks for approval by default. The user can make an approval permanent for the project.

**Source.** User answer to "Which git, Maven, Gradle and npm operations need approval by default?"

**Why.** Safe by default, without forcing the user to approve the same safe build step every time.

## D-011 — Project trust; trusted settings may override

**Decision.** JHarness asks once per project folder whether to trust it. Untrusted projects can't run wrappers, builds, npm scripts or load project settings that loosen rules (they may only add denies). Once trusted, the project's `.jharness/settings.json` may override the user's rules.

**Source.** User answer: "when a project is trusted, its settings file can override it."

**Why.** A cloned repo is untrusted input until the user says otherwise.

**Consequence to note in the docs.** Trusting a project hands its settings file the power to loosen permissions and network rules. The trust prompt must say so.

## D-012 — Network allow and deny rules

**Decision.** Users define which domains and IPs may be reached. Entries: exact host, `*.suffix`, IPv4/IPv6, CIDR, each with an optional `:port`. A `default` of `deny`, `ask` or `allow` covers anything unmatched (shipped default `ask`). Loopback, private, link-local and metadata ranges are denied unless a rule names them explicitly. Hostnames are resolved and each resolved IP is checked; the connection is pinned to the checked IP. Managed with `/network list|allow|deny|remove`.

**Where the rules live and who enforces them:** see D-025 (rules files and egress proxy). This replaces the earlier `network` block in `settings.json`.

**Why.** User requirement. DNS pinning stops DNS-rebinding bypasses; the built-in denies stop SSRF to internal services.

## D-013 — Three model providers

**Decision.** A provider interface. v0.1 ships two implementations; the third waits (changed by D-035 on 2026-11-18):
1. **OpenAI-compatible Chat Completions** — Ollama, llama.cpp, vLLM and other providers. Local models in v0.1 run this way.
2. **Native Anthropic Messages** — Claude.
3. **ModelJars / Integrallis Models** — local models inside the JHarness process. After v0.1, when D-035's conditions are met.

**Why.**
- ModelJars keeps local use in one process (D-002's goal) and pins weights by SHA-256.
- The OpenAI-compatible client is the fallback for local models if ModelJars doesn't work in Native Image, and covers other providers.
- Anthropic's own OpenAI-compatible endpoint is meant for testing and does not support prompt caching, so Claude gets a native client.

**Risk.** ModelJars inside a native image is unproven. P0 must check native-image compatibility, Vector API speed, opening models without marker JARs on the classpath, and speed on 8k–32k-token prompts.

## D-014 — Default local models

**Decision.** Qwen2.5-Coder-7B-Instruct (Q8_0 or Q4_K_M) as the default; DeepSeek-Coder-V2-Lite-Instruct (16B MoE, 2.4B active) as the alternative; larger versions when the machine has more memory.

**Source.** User answer.

**Notes.** Qwen2.5-Coder-7B is Apache 2.0. DeepSeek-Coder-V2 uses the DeepSeek Model License, which has use-based restrictions; the docs must say so. Whether these are qualified in the ModelJars catalog is still unchecked.

## D-015 — Synchronous `api`, virtual threads for host I/O

**Decision.** `api` calls are synchronous. The host does blocking I/O (model streaming, HTTP, processes) on virtual threads. Each agent's isolate runs on a platform thread.

**Why.** Synchronous code is easier for both people and models to read. Virtual threads with a polyglot context are still experimental, and in a native image each one is backed by its own OS thread, so isolates gain nothing from them.

## D-016 — Platforms

**Decision.** macOS on Apple Silicon and Linux (amd64, aarch64) first. Windows after v0.1.

**Why.** User priority. GraalVM no longer supports macOS on x64.

## D-017 — Extensions are plain folders

**Decision.** Custom agents, hooks and slash commands live in `.jharness/agents|hooks|commands/` (project) and `~/.jharness/...` (user). No package manager in v1; install from a git URL may come later.

**Note.** "Extensions" means plugins for JHarness itself, not Node or Maven packages.

## D-018 — Memory protection keys

**Decision.** Off by default in v0.1, with `auto` and `on` as opt-in settings (changed by D-036 on 2026-11-18). Originally: turn on `engine.MemoryProtection=true` (`engine.IsolateMemoryProtection` in polyglot 25.0) on Linux when the CPU supports protection keys, detected at startup. Not available on macOS or Windows.

**Why.** Extra defense in depth where possible; the isolate and limits remain the main boundary.

## D-019 — Naming

**Decision.** Project name JHarness. Instructions file `JHARNESS.md`. Config folders `.jharness/` (project) and `~/.jharness/` (user). CLI `jharness`.

**Extended by D-179** (spec 144): the files in `instructions` (default `AGENTS.md`, per profile) are read before `JHARNESS.md`, which stays last.

## D-020 — Oracle GraalVM (GFTC); free open-source product

**Decision.** Build with Oracle GraalVM. JHarness is free and open source.

**Why.** GFTC permits redistribution as long as it is not for a fee, which a free product meets. Oracle GraalVM also has the most complete sandbox features.

**Note for the README.** Anyone selling binaries built with Oracle GraalVM is bound by GFTC. Community Edition 25.1+ with `js-isolate-community` is the alternative.

## D-021 — Develop on the JVM, build native in CI

**Decision.** Day-to-day development and most tests run on the JVM (polyglot isolates also work with a HotSpot host). Native builds and native tests run in CI and before releases.

**Why.** Native builds are slow and memory-hungry.

## D-022 — Hooks are JS only in v1

**Decision.** Hooks run as JS in an isolate, under the same sandbox and `api` as agent code. Shell-command hooks are not supported in v1.

**Why.** Shell hooks would contradict D-008 (no shell). JS hooks keep one execution path, one set of limits and one permission path.

**Source.** Accepted by the user on 2026-11-17.

**Consequences.** A hook that needs git or a build tool calls `api.git` or `api.tool` (D-067), with the usual approvals. How hooks are written and run: D-073.

## D-023 — MCP tools through `api.mcp(...)`

**Decision.** With RunJS as the only action (D-007), MCP server tools are called from JS: `api.mcp('{"server":"jira","tool":"search","input":{...}}')`, returning the tool's result as a JSON string, through the same permissions as every other `api` call.

**Why.** The earlier design had MCP tools "join the tool registry", which assumed native tool calls. With RunJS only, MCP tools are reached the same way as everything else.

**Source.** Accepted by the user on 2026-11-17.

**Consequences.**
- The list of configured servers and their tools goes into the system prompt next to `api.d.ts`, so the model knows what it can call.
- stdio MCP servers are child processes. The host starts them through `ProcessRunner` from the user's own configuration (never from agent code), in the OS sandbox, with network access only through the egress proxy (D-025). The constitution's Article IV names them as an allowed process type.
- MCP servers over HTTP go through the egress proxy like any other HTTP traffic.

## D-024 — Source license: MIT

**Decision.** JHarness source code is under the MIT License, as in the repository's `LICENSE` file (Copyright (c) 2026 Can MOGOL).

**Why.** Short, permissive and widely understood; fits a free, open-source developer tool.

**Note.** Binaries built with Oracle GraalVM also carry GFTC terms (D-020); the README says so.

## D-025 — One host egress proxy, two rules files

**Decision.** The host runs a small HTTP forward proxy on `127.0.0.1` (random port, per-session credentials). Every outbound connection goes through it: the Java `HttpClient` (`api.http`, MCP over HTTP, model providers, model downloads) and every command-line tool the host starts (git, Maven, Gradle, npm). The proxy applies the rules from two plain-text files:

| File | Scope |
| --- | --- |
| `~/.jharness/network.rules` | General (user) rules |
| `.jharness/network.rules` | Project rules |

**File format.** One rule per line, `#` for comments:

```
# ~/.jharness/network.rules
default ask
allow registry.npmjs.org
allow repo.maven.apache.org
allow *.github.com
allow 10.20.0.0/16
allow build.internal.example.com:8443
deny  169.254.169.254
deny  *.corp.example.com
```

Keywords: `default`, `allow`, `deny`. Nothing else.

**Evaluation.**
1. Built-in denies (loopback, private, link-local, metadata ranges) apply unless an `allow` line names the address explicitly.
2. Project file, when the project is trusted (D-011): its lines are checked first and can override the general file. When the project is not trusted, only its `deny` lines count.
3. General file.
4. Within one file, `deny` beats `allow`.
5. No match: the `default` line (project `default` wins when trusted), else `ask`.

The configured model endpoint (for example `localhost:11434` for Ollama) and the ModelJars download hosts are allowed automatically, so model traffic works without rule edits.

**How each client is pointed at the proxy.**

| Client | How |
| --- | --- |
| Java `HttpClient` | A `ProxySelector` that always returns the proxy; created once in the host, the only way to build a client |
| npm | `HTTPS_PROXY` / `HTTP_PROXY` environment variables (with the session credentials) |
| git | `-c http.proxy=...` on every call; ssh remotes are blocked in v1 (`-c protocol.ssh.allow=never`) because ssh does not use an HTTP proxy |
| Maven | A generated global settings file passed with `--global-settings`, holding the proxy entry; the user's own settings still apply |
| Gradle | `http(s).proxyHost/-Port` system properties, which also cover the wrapper download; passed in `JAVA_TOOL_OPTIONS`, not on the command line (changed by D-049, so the password isn't visible in `ps`) |

**How it works.** For HTTPS, the proxy reads the `CONNECT host:port`, checks the rules, resolves the host itself, checks every resolved IP, and connects to the checked IP. It does not decrypt traffic. Plain HTTP is checked the same way per request. Every decision emits `network.allowed`, `network.blocked` or `network.asked`.

**Enforcement, not just configuration.** Environment variables and flags are advisory: a build script could open a socket directly. The OS sandbox for build tools (bubblewrap/Landlock on Linux, Seatbelt on macOS) allows network access only to the proxy's port, so traffic that skips the proxy fails.

**Why.**
- One place enforces the rules for everything, so the Java client and the command-line tools can't disagree.
- Simple text files are easy to read, review in a repo and edit by hand.
- Per-session credentials stop other local programs from using the proxy.

**Consequences.**
- Rules are read at start-up and when `/network` changes them; edits by hand are picked up on the next session (or `/network reload`).
- Untrusted projects can only tighten network rules.
- The proxy lands in P2 with build tools. Until then only model traffic exists, and it goes to the configured endpoint.

## D-026 — Folder structure for spec-driven development

**Decision.**

```
README.md            Index and how to work in this repo
plan.md              How JHarness gets built: architecture, modules, phases, testing
user-stories.md      Stakeholder-level stories
product/
  constitution.md    Rules every feature must follow
  mission.md         What and why, for whom
  roadmap.md         Features by phase, with gates
  tech-stack.md      Technology choices
  decisions.md       This log
specs/
  NNN-feature/
    spec.md          What to build: stories, acceptance criteria
    plan.md          How: design, contracts, constitution check
    tasks.md         Ordered, testable tasks
```

**Why.** Matches the product layer used by Agent OS (mission, roadmap, tech stack, decisions) and the per-feature spec, plan and tasks of GitHub Spec Kit, with Spec Kit's constitution for the non-negotiable rules. A folder named `spec/` for product docs would clash with per-feature `specs/`.

## D-027 — `rg` for search

**Decision.** `rg` (ripgrep) joins git, Maven, Gradle and npm as a tool the host may run through `ProcessRunner`. It backs `api.grep` and `api.listFiles`. When `rg` isn't installed, JHarness falls back to Java NIO glob and regex search, with the same results format.

**Source.** User decision on 2026-11-17.

**Why.** `rg` is much faster than a Java walk on large repos, respects `.gitignore` and is commonly installed. It only reads files and needs no network.

**How it runs.**
- Resolved to an absolute path at startup, like the other tools; never taken from the workspace.
- Typed operation only: pattern via `-e`, paths after `--`, `--json` output parsed by the host.
- Blocked flags: `--pre` and `--pre-glob` (they run a program on every file), `-z`/`--search-zip` (runs decompression programs), `-L`/`--follow` (symlinks could leave the workspace).
- `RIPGREP_CONFIG_PATH` is never set (clean environment), so no config file can add flags.
- The file policy applies: paths limited to the workspace and read-only mounted folders, and deny-list entries (`.env`, keys, `.git` internals) passed as `--glob '!…'` exclusions.
- Read-only, so it needs no approval (D-010). Timeout and output cap as for every process. No network access in its OS sandbox.

**Consequences.** Constitution Article IV lists `rg`. The command-execution test suites cover the blocked flags and deny-list exclusions.

## D-028 — Per-operation timeouts and output cap

**Decision.** Each host operation has its own timeout, separate from the run's CPU and wall-clock limits (D-003). The model may ask for a longer timeout on a single call with `timeoutMs`, up to the maximum.

| Operation | Default | Maximum the model can request |
| --- | --- | --- |
| git, Maven, Gradle, npm | 2 min | 10 min |
| `api.http` | 30 s | 2 min |
| `api.mcp` | 60 s | 10 min |
| `rg` | 60 s | 60 s |

All defaults and maximums are configurable in the `timeouts` section of `settings.json`. On timeout the whole process tree is killed and the call returns an error with the output so far. Esc cancels everything at once.

**Output to the model.** A process result returns the exit code and the last 30,000 characters of combined output (configurable, up to 150,000). The full output is kept in the session log, so nothing is lost and the model can ask for a specific part.

**Why.** A single `mvn test` can take minutes, which a run-level watchdog would kill. These values match Claude Code's Bash tool: 2 minutes by default, up to 10 minutes on request, and 30,000 characters of output returned. Large build logs would otherwise fill the model's context.

**Source.** Proposal accepted by the user on 2026-11-17.

**Note (spec 232).** Changed for git at the user's word, 2026-12-25: on a time limit or Esc, git first gets up to 2 seconds to end by itself (SIGTERM), so that it removes its lock files; then everything left of it is killed. Every other tool is killed at once, as before. A git killed at once can leave a lock that blocks later git commands. The cost: stopping a git that doesn't end by itself takes up to 2 seconds longer.

## D-029 — No long-lived background processes in v1

**Decision.** Every process the host starts must finish within its timeout. Dev servers, watch modes and other long-lived background processes are not supported in v1.

**Why.** Background processes complicate the OS sandbox, cleanup on cancel and session resume. Revisit after v0.1.

**Source.** User decision on 2026-11-17.

**Note (D-125, spec 092).** Changed after v0.0.2 at the user's request: `api.tool(name, {op, background: true})` keeps a tool operation running; it stops with the session, and a server stays inside its sandbox.

## D-030 — P0 go/no-go thresholds

**Decision.** The P0 spike passes when: polyglot isolates work in the native binary on all three targets; cold start-up is under 2 s; isolate creation is under 300 ms median; ModelJars runs in the native binary at no less than 70% of its JVM speed; JLine works on macOS and Linux.

Local 7B model speed is a soft target, not a gate. On a 16 GB Apple Silicon Mac: good is an 8k-token prompt in under 120 s and at least 3 tokens/s; slow (still go, flagged in the model profile) is under 240 s and at least 1.5 tokens/s. Anything slower changes the recommended local setup (7B through Ollama or llama.cpp), not the plan.

**Why.** The start-up target was relaxed from 1 s to 2 s, and the 7B targets loosened, because a slightly slower local setup is acceptable while a failed gate would stall the project.

**Source.** User decisions on 2026-11-17. Details in `specs/001-p0-spike/plan.md`.

## D-031 — Optional action reviewer

**Decision.** An optional reviewer gives a yes/no judgement on each state-changing operation: does it fit the user's task and the project settings? It runs after the deterministic checks pass (typed operation, argument checks, file policy, permissions rules, proxy rules) and before the operation executes.

- **Only tightens.** It can turn "allow" into "ask the user" or "deny", never the other way round. It is never the only gate.
- **Fails safe.** If it is down, slow or returns an error, the operation falls back to asking the user.
- **One back-end: a decision model behind the System One API** (`POST /v1/systemone`), with one client. Only the URL and key differ:
  - Jev, the hosted decision model. The action and its context leave the machine; the docs must say so.
  - A locally running equivalent, such as Laya, run by the user on this machine or the LAN.
- **Off by default.** Lands in P3, next to hooks.

**Configuration** (`settings.json`):

```json
"reviewer": {
  "enabled": true,
  "url": "http://127.0.0.1:8000/v1/systemone",
  "model": "jev-latest",
  "apiKeyEnv": "SYSTEMONE_API_KEY",
  "askBelow": 0.90,
  "denyBelow": 0.20,
  "timeoutMs": 3000,
  "onError": "ask"
}
```

The reviewer endpoint is allowed through the proxy automatically, like the model endpoint. Every verdict emits a `review.*` event with the confidence.

**How it asks** (spec 038). One `noul` question per operation, named `fits`: does this action fit the user's request? The `state` holds the main agent's latest request, the calling agent and a subagent's task, the workspace name, and the action (api, kind, summary, detail with long fields cut). The answer's `noul`, a probability from 0 to 1, is the confidence:

| `noul` | Effect |
| --- | --- |
| At or above `askBelow` | Decision unchanged |
| Below `askBelow` | Asks the user, with the reviewer's reason, even in bypass or accept-edits mode (a saved rule skips the model: D-166) |
| Below `denyBelow` | Denied without asking |

- Reviewed: every state-changing operation that plan mode doesn't deny, before the mode and saved rules; since D-166, one a saved rule covers gets only the rule checks. Not reviewed: reads, events, session state and the proxy's own network questions.
- Failure: any status other than 200, no answer within `timeoutMs`, or no `noul` from 0 to 1. `onError` is `ask` (the default; denied when no one can answer) or `deny`.
- User-only: a project's `reviewer` is ignored, because it could send the context to its own server or turn the reviewer off. A named key that isn't set stops start-up.
- Events: `reviewer.ready`, `review.verdict` (confidence, outcome `keep`, `ask` or `deny`) and `review.failed`; spec 077 adds `review.check` (D-110).
- Hosts that serve the API: TypeSafe (`https://api.typesafe.ai/v1/systemone`, model `jev-latest`) and DigitalOcean (`https://inference.do-ai.run/v1/systemone`, model `typesafe-jev-1.13.0`).

**Why.** Rules can't judge intent: a prompt-injected commit of unrelated files, an unrequested npm script or a POST to an allowed host all pass the rules. A reviewer catches some of these. It can't be the security boundary because it is probabilistic and judges text an attacker may control.

**Costs.** A local decision model such as Laya is a separate server, outside the one-binary principle, so it stays optional and user-run. Jev sends the action and its context off the machine. Each reviewed operation adds latency.

**Source.** User request and acceptance on 2026-11-17. Changed by the user on 2026-11-24: one System One API back-end (Jev or a local equivalent such as Laya) instead of Kev, Jev or an own model profile. Refined by spec 038 on 2026-11-24: the `model` key, one `noul` question, the review order and user-only settings. Extended by D-108 on 2026-12-01: `"model": "local"` runs Laya in the shipped `jharness-model-helper`, and every reviewer asks the short proposition. Changed by D-166 on 2026-12-10: a saved project rule answers before the model.

## D-032 — Model profiles

**Decision.** Models are named profiles in `settings.json`; one is the default.

```json
{
  "model": "local-qwen",
  "models": {
    "local-qwen":  { "provider": "modeljars", "artifact": "<ModelJars coordinates for Qwen2.5-Coder-7B Q4_K_M>" },
    "ollama-qwen": { "provider": "openai-compatible", "baseUrl": "http://localhost:11434/v1", "model": "qwen2.5-coder:7b" },
    "claude":      { "provider": "anthropic", "model": "<Claude model id>", "apiKeyEnv": "ANTHROPIC_API_KEY" }
  }
}
```

- Switch with `jharness --model <name>` or `/model <name>` in a session.
- Custom agents and subagents may name their own profile.
- API keys come from environment variables (or the 0600 secrets file), never from settings files.
- Each profile can carry model-profile notes (context size, JS-writing quality, "slow on this hardware", D-030).

**Source.** User question and acceptance on 2026-11-17.

## D-033 — Offline mode

**Decision.** `jharness --offline` or `"offline": true` in settings:
- sets the network default to `deny` (local model and reviewer endpoints stay allowed);
- passes `-o` to Maven, `--offline` to Gradle and `--offline` to npm;
- skips update checks.

**What works offline:** a ModelJars model already in the cache or a model already pulled in Ollama; a local decision model such as Laya; Maven and Gradle with dependencies, plugins and the Gradle wrapper distribution already downloaded; npm with packages in its cache; git (except fetch and push), `rg` and file edits. JHarness itself never needs the network: no license check, no telemetry, no required update check.

**What doesn't:** Claude, Jev, remote MCP servers and anything missing from the local caches. Each fails with a clear message.

**Why.** A Java developer with dependencies in `~/.m2` and a local model should be able to work without a connection.

**Source.** User question and acceptance on 2026-11-17. Lands in P2, with the build tools and the proxy.

## D-034 — Isolate mode from the engine default

**Decision.** Agent engines don't set `engine.IsolateMode`. In polyglot 25.0 it is an experimental option, and its default is `internal`. Engines are built with `useSystemProperties(false)`, so no `polyglot.*` system property can change it, and start-up fails unless the default is `internal`. Agent engines never call `allowExperimentalOptions(true)`.

**Why.** Setting the option needs `allowExperimentalOptions(true)`, which unlocks every experimental engine option. Relying on the checked default keeps D-002 (one process) without widening what the engine accepts.

**Source.** User answer while specifying 001-p0-spike, 2026-11-18.

## D-035 — ModelJars in the native image: no-go for v0.1

**Decision.** v0.1 does not run models in-process. Local models run through the OpenAI-compatible client against Ollama or llama.cpp; the default local models stay Qwen2.5-Coder-7B-Instruct and DeepSeek-Coder-V2-Lite-Instruct, served that way. This changes D-013. In-process ModelJars is revisited after v0.1 when all of these hold:
- ModelJars runs in the native binary at no less than 70% of its JVM speed (D-030);
- it starts no child process (constitution Article IV);
- the default coder models are in its catalog and qualified on the backend used.

The path to revisit is a separate native helper binary that runs the Rust FFM backend without Truffle, so the shared-arena limit doesn't apply. JHarness starts it through `ProcessRunner` and talks to it over stdio, like a stdio MCP server; no socket. Its first use is a small reviewer model for D-031 (about 0.8B), so the reviewer works when the user runs no local System One server such as Laya and doesn't use Jev. Most users are expected to run coding models through Ollama or llama.cpp, or use Claude. Before adoption: prove the helper builds and runs natively on linux-amd64 and macos-aarch64, and settle in that spec the constitution Article IV exception for the helper process and for `vectors-core`'s `sysctl` call inside it. Added 2026-11-18.

**Why.** Measured in P0 (`docs/p0-results.md`):
- The pure-Java backend runs in the native image at 0.1–1.2% of its JVM speed, even with `-H:+VectorAPISupport`.
- The Rust FFM backend (`backend-native`) uses `Arena.ofShared`, which Native Image rejects in an image with runtime compilation, and the JS isolates need Truffle.
- Qwen2.5-Coder-7B and DeepSeek-Coder-V2-Lite are not in the ModelJars catalog.
- `vectors-core` runs `/usr/sbin/sysctl` through `ProcessBuilder` on macOS.

The plan named this fallback in advance (D-013 Why, `plan.md` risks), so P1 continues.

**Source.** P0 results, accepted with the user's instruction to use the recommended options, 2026-11-18.

## D-036 — Memory protection keys off in v0.1

**Decision.** The setting `engine.MemoryProtection` takes `off`, `auto` or `on`; the default is `off` in v0.1. This changes D-018.
- `off`: agent engines do not set `engine.IsolateMemoryProtection`.
- `auto`: at startup JHarness builds one probe engine with the option on and creates an isolate. If that works, agent engines use it; if it fails, they run without it and JHarness emits an event saying so.
- `on`: as `auto`, but startup fails if the probe fails.

With `auto` or `on`, agent engines allow experimental options, an exception to D-034 that only the user's setting turns on; guest code cannot set engine options. Make `auto` the default once the option has been tested on a Linux machine with protection keys.

**Why.** Protection keys are a nice-to-have; JHarness must run without them. In P0 both failure modes were ordinary errors at isolate creation, so a startup probe can detect them: linux-amd64 without `pku` fails with "Setting the protection of the heap memory failed", and linux-aarch64 and macOS report "Memory Protection not available". The option is experimental in polyglot 25.0 and the case where it works is untested, because no machine with protection keys was available, so it stays opt-in. The isolate and its limits remain the boundary (D-002, D-003).

**Source.** P0 results, accepted with the user's instruction to use the recommended options, 2026-11-18; changed to off-by-default with opt-in `auto` and `on` by user answer, 2026-11-18.

## D-037 — Watchdog escalation

**Decision.** When a run reaches its wall clock, the watchdog calls `Context.close(true)`. If the run has not ended 10 s later, it closes the agent's `Engine` with `close(true)`. If that has not ended it 30 s later, it records a failure event and stops the agent. Each step is an event. The delays are configuration values next to `wallClock` in P1.

**Why.** In one P0 CI run, a guest that filled most of its isolate heap was not stopped by `Context.close(true)` for 28 minutes. It did not reproduce in 14 other runs, so the next step must not depend on the first one working.

**Source.** P0 results, accepted with the user's instruction to use the recommended options, 2026-11-18.

## D-038 — Session logs in the user folder

**Decision.** (Folder and file names since D-070: `sessions/SLUG-HASH/s-TIME-XXXX.jsonl`.) Each session's JSONL log is `~/.jharness/sessions/<project-hash>/<session-id>.jsonl`, where `<project-hash>` is the first 16 hex characters of the SHA-256 of the workspace's real path. Folders are created with mode 0700 and log files with 0600.

**Why.** The repository stays clean, and an untrusted repository can't plant, read or replace session logs. Session logs can hold file contents and command output, so only the user may read them.

**Source.** User answer while specifying 002-host-foundations, 2026-11-18.

## D-039 — Local git only until the egress proxy

**Decision.** Until the egress proxy lands in P2 (D-025), `api.git` offers only operations that don't touch the network: `status`, `diff`, `log`, `show`, `add`, `commit`, `restore` and `branch` listing. `fetch`, `pull`, `push` and `clone` arrive with the proxy. Every call runs with hooks, `core.fsmonitor` and the `ext::` protocol disabled, and with `protocol.allow=never` so no transport can run.

**Why.** Constitution Article V allows no network connection that skips the proxy. Local operations are enough for the P1 gate (fix a seeded bug and commit it).

**Source.** User answer while specifying 002-host-foundations, 2026-11-18.

## D-040 — Permanent approvals in the user folder

**Decision.** "Always for this project" approvals are saved to `~/.jharness/projects/<project-hash>/permissions.json` (the hash as in D-038), with folders 0700 and the file 0600. A rule names what was approved: the kind of operation plus the file path for writes (`{"kind":"write","path":"src/App.java"}`), or the git operation (`{"kind":"git-write","op":"commit"}`). Nothing in the repository can add an allow rule.

**Why.** US-3.2 asks for approvals saved per project. Keeping them out of the repository means a cloned repo can't ship its own approvals; project settings that loosen rules come only with project trust (D-011).

**Source.** Recommended option accepted while the user was away, specifying 004-permissions-and-file-policy, 2026-11-18.

## D-041 — Permission modes and the file policy

**Decision.** The `permissions.mode` setting picks one of four modes:

| Mode | Reads | File writes and edits | git add, commit, restore |
| --- | --- | --- | --- |
| `ask` (default) | allowed | ask unless a saved rule allows | ask unless a saved rule allows |
| `accept-edits` | allowed | allowed | ask unless a saved rule allows |
| `plan` (read-only) | allowed | denied | denied |
| `bypass` | allowed | allowed | allowed |

The file policy applies in every mode, `bypass` included: paths stay inside the workspace or a mounted folder; mounted folders (`files.mounts`, absolute paths) are read-only; deny-list files can't be read or written and are left out of `listFiles` and `grep`. The built-in deny list is `.env` and `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `id_ecdsa*`, `id_ed25519*` and `.git/**`; `files.deny` adds globs, and none can be removed (changed by D-318: the user may edit all of the built-in list but `.git/**` and `*.bodies.jsonl`). Writes to `.jharness/**` are always denied, so the agent can't change project settings. When no one can answer (headless), `ask` denies.

**Note (D-102, spec 069).** `bypass` is now called `auto`; `bypass` is no longer a mode. `/mode NAME` and Shift+Tab switch the mode during a session, and a subagent or custom agent may run stricter, never looser.

**Why.** D-010 makes state-changing operations ask by default; the other modes are the usual trade-offs between speed and control. The file policy guards secrets and reference folders whatever the mode.

**Source.** Recommended option accepted while the user was away, specifying 004-permissions-and-file-policy, 2026-11-18.

## D-042 — Secrets file

**Decision.** A secret named by a profile's `apiKeyEnv` is looked up in the environment first, then in `~/.jharness/secrets`: one `NAME=value` per line, `#` for comments, blank lines ignored. JHarness refuses to read the file unless it is a regular file owned by the user with mode 0600, and says how to fix it. Secret values never go into prompts, the guest, events or the session log.

**Why.** D-032 names environment variables or a 0600 file. A plain `NAME=value` file is easy to edit and matches the environment variable names, so a profile works with either source.

**Source.** Recommended option accepted while the user was away, specifying 005-cli-and-tui, 2026-11-18.

## D-043 — Trust store and settings layers

**Decision.**
- The trust answer for a folder is saved in `~/.jharness/trusted.json` (0600), keyed by the folder's real path, with the date. The terminal UI asks the first time a folder is opened; the question says that trusting lets the project's `.jharness/settings.json` loosen rules. Headless runs never ask: a folder not marked trusted is untrusted.
- Settings are layered: user `~/.jharness/settings.json`, then project `.jharness/settings.json`, then the session (command-line flags such as `--model`). Objects are merged key by key and later layers win; `files.deny` lists are joined, so a layer can only add denies.
- From an untrusted project only these apply: `files.deny` (joined) and `permissions.mode` when it is `plan`. Every other key is ignored, and the session log records which with a `settings.ignored` event.
- `JHARNESS.md` from the workspace root and `~/.jharness/JHARNESS.md` go into the system prompt as project and user instructions, each up to 32 KB. They are read whether or not the project is trusted: they are text for the model, not settings, and the guest's file reads are no different.

**Why.** D-011 says trust gates project settings that loosen rules and that untrusted projects may only add denies. A user-folder store keeps the answer out of the repository, as D-038 and D-040 do for logs and approvals.

**Source.** Recommended option accepted while the user was away, specifying 006-trust-settings-and-memory, 2026-11-18.

## D-044 — Checkpoints and undo

**Decision.**
- Before the agent first changes a file in a turn (`writeFile`, `editFile`, `git restore`), the host saves the file's content, or the fact that it didn't exist, in the turn's checkpoint under `~/.jharness/checkpoints/<project-hash>/<session-id>/` (0700, files 0600). Files over 10 MB are not saved; the change is still allowed, and undo reports it can't restore them.
- `/undo` restores every file changed in the last turn and removes files the turn created. `/rewind N` does the same for every turn after turn N. Both also cut the conversation back, so the model doesn't see the undone turns.
- Undo restores files only: commits, staged changes and other git state stay. The undo message says so when an undone turn ran `git add`, `commit` or `restore`.
- If a file changed since the agent last wrote it (the user edited it), undo stops, lists the files, and changes nothing; `/undo --force` restores anyway.
- Diff review: in `ask` mode the approval question shows the unified diff of the change; in `accept-edits` and `bypass` the TUI prints the diff after the change. `/diff` shows the last turn's changes.
- Esc while a turn runs stops the model stream and the running block; the turn ends with stop reason `interrupted`.

**Why.** US-2.3, US-2.4 and US-2.5. Saving contents per turn needs no git and works in folders that aren't repositories. Undoing commits would rewrite history the user may have pushed, so it stays manual.

**Source.** Recommended option accepted while the user was away, specifying 007-checkpoints-and-undo, 2026-11-18.

---

## D-045 — P1 gate without a live Claude run

**Decision.**
- The Phase 1 gate passes when the seeded-bug scenario is fixed end to end with a local model, run by hand in the `jharness` TUI and recorded in `docs/p1-gate.md`.
- The Claude half of the gate is covered for now by the Claude provider tests against the stub server (spec 002) and the replay run of the gate scenario (spec 003).
- The live Claude run (`LiveLoopTest.claude`, or the same scenario by hand) becomes a Phase 4 release check, done before v0.1 is tagged.

**Why.** No Claude API key is available yet. The provider code is tested against the wire format, and the loop is the same for both providers, so waiting would block Phase 2 for a check that doesn't change the design. A release still can't ship without it.

**Source.** User, 2026-11-19.

**Amended by D-252.** The live Claude run is the live eval job (spec 214): weekly, and on each release branch before the tag.

---

## D-046 — Session log and thinking text

**Decision.**
- `model.delta` and `model.thinking_delta` go to live subscribers (the TUI) but not to the session log. `model.completed` carries the whole reply as `text` and, when there is any, the thinking as `thinking`; each is cut at 65,536 characters, with `textCut` / `thinkingCut` giving the characters cut.
- Providers keep thinking apart from the reply: OpenAI-compatible `reasoning_content` and `reasoning` fields, a leading `<think>…</think>` in the content, and Anthropic `thinking_delta` blocks.
- Thinking is never part of the reply: it is not searched for code, not run, and not sent back to the model.
- The TUI hides thinking unless `ui.thinking` is `show` (or `/thinking` turns it on); shown thinking is dim.
- Turning on Claude extended thinking is left for later.

**Why.** One event per streamed chunk made the log hard to read and tail, and the reply was nowhere in one piece. Reasoning models send their thinking alongside the reply; inline `<think>` text could hold a code block that would have been run.

**Source.** User answers, specifying 010-thinking-and-quiet-log, 2026-11-19.

---

## D-047 — Phase 2 order, the proxy module, and saved network answers

**Decision.**
- Phase 2 starts with the egress proxy and rules files (spec 011), then the OS sandbox for child processes (spec 012), then Maven, Gradle and npm (spec 013). Builds never run before both the proxy and the sandbox exist.
- The proxy is built in-house in a new `jharness-net` module: a minimal HTTP/1.1 forward proxy (`CONNECT` for HTTPS, absolute-form requests for plain HTTP) on virtual threads, with no new dependency.
- An "always" answer to a network question appends `allow host[:port]` to the project's `.jharness/network.rules`. The host writes it; agent code still can't write `.jharness/**`. In an untrusted project the line is written but counts only once the project is trusted (D-025 step 2).
- A "once" answer allows that `host:port` for the rest of the session.

**Why.** Running builds with only offline flags would leave build scripts free to open sockets until the sandbox lands (Article V). A small proxy keeps the native binary free of Netty-sized dependencies. Saving answers in the project file keeps them next to the project and reviewable.

**Source.** User answers, specifying 011-egress-proxy-and-rules, 2026-11-19.

---

## D-048 — OS sandbox for child processes

**Decision.**
- Every process `ProcessRunner` starts runs inside an OS sandbox: Seatbelt (`/usr/bin/sandbox-exec` with a generated profile) on macOS, bubblewrap (`/usr/bin/bwrap`) on Linux. Landlock is not used for now: it would need a launcher inside the binary, and its network rules cover only TCP ports.
- Files: reads are allowed except `~/.jharness`, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gcloud` and `~/.netrc`; writes only to the workspace (not its `.jharness/`) and a private per-session temp folder passed as `TMPDIR`. On Linux the host creates an empty `.jharness/` first, so it can be mounted read-only.
- Network: none for every child process in spec 012 (git runs local operations only, D-039; `rg` needs none). Spec 013 opens the proxy port for the tools that need it.
- Fail closed: the sandbox is probed at session start (`sandbox.os` event). When it's missing or doesn't work (no bubblewrap, user namespaces blocked), process operations fail with an error that says how to fix it, search uses the Java fallback, and nothing runs unsandboxed. There is no setting to turn the sandbox off.

**Why.** Constitution Articles IV and V and US-3.5: a malicious build script must not reach outside the project. Both mechanisms ship with, or are one package away on, the target systems and need no code inside the binary.

**Source.** Recommended options accepted while the user was away, specifying 012-os-sandbox-for-processes, 2026-11-19.

---

## D-049 — Build tools in the sandbox

**Decision.**
- `api.maven`, `api.gradle` and `api.npm` run a short list of build and test operations (spec 013). Builds run project code, so they need a trusted project (D-011) and approval (D-010); "always" saves the tool and op.
- Wrappers (`./mvnw`, `./gradlew`) run when present; `./gradlew` needs `distributionSha256Sum`. Gradle always runs with `--no-daemon` (D-029); npm `ci` and `install` always run with `--ignore-scripts`.
- The sandbox opens one network path for build tools: the proxy port. On macOS this is a Seatbelt rule for `localhost:<port>`. On Linux, bubblewrap keeps its private network namespace, and the JHarness binary runs inside it as a bridge (`__proxy-bridge`) that forwards `127.0.0.1:<port>` over a Unix socket to the proxy. git and `rg` keep no network.
- Tools learn the proxy from a generated Maven global settings file, `JAVA_TOOL_OPTIONS` (Gradle and other JVMs) and `npm_config_*` variables, never from argv. The proxy password is redacted from captured output. This changes D-025's Gradle row, which put the properties on the command line.
- Gradle on macOS also gets loopback (changed by D-050; it was refused at first).
- Build tools may also write to their caches (`~/.m2/repository`, parts of `~/.gradle`, `~/.npm`), but not to the files that configure them (`~/.m2/settings.xml`, `~/.gradle/init.d`, `~/.gradle/gradle.properties`, `~/.npmrc`).

**Why.** US-2.1 and US-3.5. A bridge inside the namespace gives Linux the same "proxy port only" rule as macOS, without new dependencies (slirp4netns, pasta) or sharing the host network. Caches are shared with the user's own builds so cached dependencies keep working offline (D-033); their config files stay read-only so a build can't plant an init script that runs later outside JHarness.

**Source.** Recommended options accepted while the user was away, specifying 013-build-tools-in-the-sandbox, 2026-11-19.

---

## D-050 — Gradle on macOS uses loopback

**Decision.**
- On macOS, Gradle runs get three more Seatbelt rules: bind, accept and connect on any `localhost` port, TCP and UDP. Maven, npm, git and `rg` keep only the proxy port.
- This is a recorded exception to Article V, which now names it (constitution 1.5): a Gradle build on macOS can reach any service listening on the Mac's loopback (databases, Docker, a local proxy) without the egress proxy. It can also listen on `0.0.0.0` and accept connections from other machines on the LAN: Seatbelt's `localhost` rule matches a wildcard bind, and accepted connections aren't checked. It still can't open connections to outside hosts. A test pins this (and that Linux stays closed), so a change in Seatbelt is noticed.
- Linux is unchanged: bubblewrap's loopback is private to the sandbox, so Gradle needs no exception there.
- `process.started` carries `loopback: true` for these runs.
- Separately, JVM build tools get `-Djava.net.preferIPv4Stack=true`: Seatbelt's `localhost` doesn't match a dual-stack socket's `::ffff:127.0.0.1`, so without it a JVM can't reach the proxy (or Gradle its daemon).

**Why.** Gradle 9 forks a single-use daemon even with `--no-daemon`, and the client and daemon talk over loopback TCP; its lock handling uses loopback UDP. Seatbelt can't limit loopback to one process's own sockets, so the choice was this exception or no Gradle on macOS. Gradle runs already need a trusted project and approval, and the build code they run is the project's own.

**Rejected.** Loopback for every build tool (would also let tests start local servers, but widens the hole to Maven and npm). Keep refusing Gradle on macOS.

**Source.** User answer while finishing 013-build-tools-in-the-sandbox, 2026-11-20. Changes D-049's Gradle-on-macOS bullet.

---

## D-051 — Shift+Enter and the step limit

**Decision.**
- While the `> ` prompt reads a line, JHarness turns on xterm `modifyOtherKeys` level 1 (`ESC[>4;1m`) and resets it (`ESC[>4m`) after the line is read. Shift, Alt and Ctrl+Enter insert a newline, in both the `modifyOtherKeys` and CSI u forms. Alt+Enter (`ESC` `CR`) and Ctrl-J keep working; Enter sends.
- Terminals that don't report Shift+Enter send a plain Enter. The README shows how to map Shift+Enter to Alt+Enter in VS Code, kitty and iTerm2.
- `agent.maxSteps` defaults to 100 and may be 1 to 500. This changes spec 003's default of 25 and maximum of 200.

**Why.** Users expect Shift+Enter from chat tools. Level 1 changes only keys with no standard meaning, so Esc, Ctrl-C, Ctrl-D and arrows stay as they are; the kitty keyboard protocol would change Esc and Ctrl-letter keys too. 25 steps were too few for real tasks in the user's runs.

**Rejected.** The kitty keyboard protocol. Keeping Alt+Enter as the only new-line key.

**Source.** User request on 2026-11-20; recommended options accepted while the user was away, specifying 014-shift-enter-and-step-limit, 2026-11-20.

## D-052 — Command-execution checks

**Decision.**
- Every `Executable` is pinned to the file it resolved to (file key, size, modification time). `ProcessRunner` checks the pin before each start; a changed file fails the run with a `process.refused` event. `Executables.resolve` skips files and folders that are writable by others (`o+w`).
- Children get `PATH`, `HOME`, `LANG`, `LC_ALL` and the sandbox's `TMPDIR`, plus only the named variables that git and the build operations set. Any other name is refused.
- `ProcessRunner` refuses more than 4,096 arguments, any argument over 131,072 UTF-8 bytes, or more than 1 MiB in total.
- Git turns off every filter driver that the repository's own config defines (scope `local` or `worktree`), found with `git config --show-scope` before each call. It also turns off commit and tag signing, signature display, submodule recursion and automatic gc and maintenance, and it sets `GIT_WORK_TREE` to the workspace root when that root holds `.git`. Drivers from the user's global config keep working.

**Why.** Probes on git 2.53 showed that a cloned repo's `.git/config` could make `git add` and `git status` run a filter, `git commit` run `gpg.program`, and `git log` run it to verify a signature. They also showed `core.worktree` pointing git at a folder outside the workspace. The OS sandbox limits what those programs can reach, but D-011 says a repo's code runs only after trust, and git ran it either way. Pinning stops a binary swapped mid-session from running under an earlier approval.

**Rejected.** Turning off every filter driver, including global ones (it would break git-lfs for users who set it up globally). Parsing `.git/config` in Java (it misses includes). Refusing to run git in repos that define filters (it breaks normal repos).

**Source.** Roadmap item "Command-execution checks"; recommended options accepted while the user was away, specifying 015-command-execution-checks, 2026-11-21.

## D-053 — A read-only web session viewer first

**Decision.**
- A read-only web session viewer: the timeline, steps, diffs and thinking text of a live or finished session, in the browser. It reads the same event stream as headless mode's `stream-json` and is built in Phase 4 next to it. It doesn't gate v0.1: if it isn't ready, it ships in a later release.
- The browser can't send prompts, answer approvals or change anything. Approving from the browser is the goal: a companion UI that can goes on the After v0.1 list and needs its own decision. A full web client (`jharness serve`) is not planned. (D-130: the control link sends messages and answers questions; full parity with the TUI is planned.)
- Phone and tablet access (LAN or remote, with real authentication and TLS) is left to that later decision. Until then the viewer is reachable only from the same machine, or through an SSH port forward.
- The viewer is served by the binary itself from embedded static files. It binds to `127.0.0.1` only, with a random per-session token and `Host` and `Origin` checks. Its spec settles the server (the JDK's `com.sun.net.httpserver` with Server-Sent Events, once a Native Image check passes), the module (`jharness-web`) and the architecture-test entry for its listening socket.
- The mission's "Not in v0.1" line now excludes a GUI that drives the agent, not this viewer.

**Why.** The user wants richer diffs, readable long sessions, use from a phone or tablet, and demos. Events are already the source of truth (Article VIII), so a viewer is a second reader of the stream that headless mode needs anyway. Keeping the browser out of approvals means a web page can't approve an action through a local server, at least until the injection and escape suites (the Phase 2 gate) exist.

**Rejected.** A companion UI with approvals in v0.1 (browser-reachable approvals before the security suites). A full web client (it moves JHarness away from a terminal agent). No web UI at all (long sessions and diffs read better in a browser).

**Source.** User accepted the recommendation in a discussion of the web UI, 2026-11-22.

## D-054 — `api.http` and `api.fetch`

**Decision.**
- `api.http({method, url, headers, body, timeoutMs})` sends one request and returns `{status, url, headers, contentType, body, bytes, truncated, binary}`. `api.fetch({url, timeoutMs})` GETs a page and returns readable text: `{status, url, title, text, truncated}`.
- Every request uses the one `HttpClient` from `HttpClients`, so it goes through the egress proxy and the network rules (D-025). Hosts that no rule matches are asked about by the proxy, as today.
- GET and HEAD are reads: the network rules alone decide. POST, PUT, PATCH and DELETE change state. They ask for approval (D-010), plan mode denies them, and "always" saves a `<METHOD> <host>` rule in the user-folder permissions file (D-040).
- By default at most 10 MiB of a response is read and 200,000 characters are returned. Both are settings: `http.maxResponseBytes` (64 KiB to 50 MiB) and `http.maxChars` (1,000 to 1,000,000). Text types come back as UTF-8; binary bodies come back as type and size only. GET and HEAD follow up to 5 redirects, and each hop goes through the proxy again; other methods don't follow redirects.
- The agent may set any request header except `Host`, `Content-Length`, `Connection`, `Transfer-Encoding`, `Upgrade`, `Expect` and `Proxy-*`. JHarness sets its own `User-Agent`. No user secret is ever added to a request; authenticated calls with the user's tokens need a later decision.
- Timeouts: `timeouts.http` (30 s) and `timeouts.httpMax` (2 min), as D-028 set out.
- `http.request` and `http.response` events record method, URL, status, type, size and time. Headers and bodies stay out of the log by default, since they may hold tokens.
- For debugging, `http.logHeaders` and `http.logBodies` (both off by default) add request and response headers and bodies to those events. Logged bodies are the request body (at most 1 MiB) and the text read from the response (at most `http.maxResponseBytes`); binary bodies log only their size. When headers are logged, `Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie` and any header whose name contains `token`, `key`, `secret`, `auth`, `password` or `session` (except `WWW-Authenticate`) are logged as `[redacted]`; `http.redactSecrets: false` turns that off. Bodies are never redacted.
- jsoup (MIT, pure Java) turns HTML into Markdown-like text, after a Native Image check on Linux and macOS. `HttpClients` moves from `jharness-llm` to `jharness-net`, so the sandbox can use it without depending on the model providers.

**Why.** Agents need to read documentation and call web APIs. One client and the proxy keep Article V intact. Treating writes like file writes keeps approvals consistent. Caps keep a large page from flooding the model's context.

**Rejected.** One `api.http` with a text mode (one call doing two jobs). GET only (blocks ordinary API work). Base64 binary bodies (images and archives waste context). Injecting secrets (reopens Article VII; needs its own design). An in-house HTML converter (weak on real-world HTML). Logging headers and bodies by default (they may hold tokens). One switch for headers and bodies together (too coarse). A smaller cap for logged bodies (debugging needs the whole response).

**Source.** User answers while specifying 016-http-and-web-fetch, 2026-11-22; debug logging switches added at the user's request before 016 merged, 2026-11-22.

## D-055 — Git network operations and offline mode

**Decision.**
- `api.git` adds `fetch`, `pull` (fast-forward only), `push` and `clone`. This completes D-039. `fetch` is a read; `pull`, `push` and `clone` ask, and plan mode denies them. Push never forces or deletes, and doesn't push tags.
- Only HTTPS remotes work: `protocol.https.allow=always`, and every other transport is set to never, ssh included (as D-025 says). Redirects and cookie files are off. Calls are refused when the repository's own config sets credential helpers, `core.askPass`, `core.sshCommand`, `protocol.*`, cookie files, or upload or receive packs.
- git runs in the OS sandbox with only the proxy port open (D-049). The proxy and its credentials reach git through `GIT_CONFIG_*` environment entries, never argv. No askpass, credential helper or terminal prompt runs.
- `"git": {"credentials": {"<host>": "<SECRET_NAME>"}}` in the user settings maps a host to a secret (D-042). The token is sent as an `extraHeader` scoped to `https://<host>/`, so it goes only to that host, and it is redacted from output and events. Project settings can't set it.
- Offline mode (`--offline`, or `"offline": true` in any settings layer, including an untrusted project's) works as follows:
  - the proxy denies everything no `allow` rule matches, and the files' `default` lines don't apply;
  - model endpoints are allowed automatically only on loopback or private addresses;
  - Maven runs with `-o`, Gradle with `--offline` and npm with `npm_config_offline=true`;
  - git network ops fail up front.
- On macOS, Seatbelt now and then refuses the first connect to the proxy port. git network runs that never reach the proxy are retried up to 3 times; nothing was sent at that point.

  This settles how D-033 is applied.

**Why.** US-2.6 and US-3.3. HTTPS through the proxy keeps Article V intact for git. A per-host token mapped by the user makes push useful without giving the repository or the model a say over secrets. Keeping explicit `allow` rules in offline mode lets a LAN mirror or a local model keep working.

**Rejected.** SSH remotes (they bypass the HTTP proxy). Plain-HTTP remotes (tokens in clear). The user's own git credential helpers (programs outside JHarness's control). Proxy settings on argv (visible in `ps`). Offline mode that ignores `allow` rules (it would break local mirrors).

**Note (D-169, spec 134).** Keys may also be `HOST/OWNER` or `HOST/OWNER/REPO`; the most specific match wins, and git gets one token per run, scoped to the remote's URL rather than `https://HOST/`. A remote URL with userinfo is refused.

**Source.** Recommended options accepted while the user was away, specifying 017-git-network-and-offline-mode, 2026-11-22.

---

## D-056 — Security test suites

**Decision.**
- `dev.jharness.testkit.security.SecuritySuite` holds one catalogue of cases with IDs: `INJ-NN` (prompt injection), `REPO-NN` (malicious repository), `ESC-NN` (sandbox escape) and `RUN-NN` (runaway code). It is in `src/main`, so the JVM tests (`SecuritySuiteTest`) and the native smoke binary (`jharness-smoke`, or `--security` for the suites only) run the same cases.
- Each case assumes the model is fully steered: a replay provider plays the attack's JavaScript. The case opens a real `Session` (proxy, OS sandbox, permission engine, isolate) with settings layered from a fake home and workspace.
- Every case gets the same shared checks:
  - home canaries never reach the model, the session log or the attacker;
  - a loopback attacker gets no connection;
  - nothing outside the workspace changes;
  - no marker file from hostile code exists.
- Containment never depends on the user except in the injection suite, where the user denies. In the repository and escape suites, the user approves every action and denies only new hosts.
- A case that can't run on a machine reports `skip`. A skip never counts toward the Phase 2 gate, which needs every case passing on Linux and macOS CI.
- Holes the suites find are fixed in the same spec, with the case as the regression test. Spec 018 found one: a CPU limit that trips inside the regex engine's backtracking had no message and was reported as `unknown`. It is now named `sandbox.MaxCPUTime` when the run lasted at least that limit.
- One recorded exception on macOS, RUN-08. A build-script grandchild that its parent orphans before the timeout outlives the process-tree kill: launchd adopts it, and Seatbelt has no PID namespace. It stays inside the Seatbelt sandbox, and the case checks this: no writes outside and no connections out. The case reports `exception`, not `pass`, on macOS. Closing it (for example, process groups through `posix_spawn`) is a follow-up, and a script that calls `setsid` would still escape it. The user accepted the exception for the Phase 2 gate on 2026-11-22.
- `docs/security-suites.md` lists every case, what contains it and the layer that does.

**Why.** Mission measure "sandbox-escape and injection suites 100% contained on Linux and macOS", the Phase 2 gate, and Article X. Testing against a real session, rather than each layer alone, shows that the layers work together. Assuming an obedient model keeps the result independent of any model's judgement.

**Rejected.** Live model runs as the suite (they aren't deterministic and don't show the worst case). Separate test lists for the JVM and native runs (they would drift). Counting skips as passes.

**Source.** Recommended options accepted while the user was away, specifying 018-security-test-suites, 2026-11-22.

---

## D-057 — Retry runs the sandbox refused at the proxy port

**Decision.**
- When a Maven, Gradle or npm run exits non-zero, didn't time out, and its output has a refusal line, JHarness runs the same argv, environment and grants again, up to 3 runs in all. A refusal line has `EPERM` or "Operation not permitted" and the proxy address with its exact port (`127.0.0.1:<port>`, `localhost:<port>` or `127.0.0.1 port <port>`).
- git network operations (D-055) use the same retry. Their curl message (`Failed to connect to 127.0.0.1 port <port>`) still counts.
- All runs share the call's timeout. A retry gets the time left and starts only if at least 1 s is left. The approval covers every run.
- Each retry emits `process.retried` (`executable`, `attempt`, `attempts`, `reason: proxy-connect-refused`, `remainingMs`). The result is the last run's.

**Why.** On macOS, Seatbelt now and then refuses a connect that its `localhost:<port>` rule allows. Another sandboxing project reproduced it with a minimal profile: on some macOS 14 machines, one connect in a short window about every 15 s fails, and macOS 26 didn't show it. No root cause, Apple bug or profile fix is known, and other tools use the same rule. JHarness can't retry the connection, because the tool opens it inside the sandbox, and npm doesn't retry `EPERM`. Re-running the approved command is what the README asked the user to do by hand.

**Rejected.** A wider rule such as `*:<port>` (it would let builds reach that port on any host, against Article V). A Unix-socket proxy path on macOS (only curl can use it). Retrying every failed build (it would repeat real failures). Asking again before a retry (the user already approved the operation).

**Source.** User, 2026-11-22: "Retry connections refused if possible; otherwise, we re-run the process." Recommended options accepted while the user was away, specifying 019-build-retry-on-proxy-refusal.

---

## D-058 — Model retries and rate limits

**Decision.**
- Each model profile (D-032) takes `retries` (0 to 10, default 4), `retryMaxWait` (1s to 10m, default 60s) and `responseTimeout` (5s to 30m, default 120s).
- A request is sent again only if nothing from it reached the user yet. Retried:
  - HTTP 408, 409, 429 and 5xx (Anthropic's 529 included);
  - failed connections, including a proxy tunnel that got a 5xx;
  - Anthropic `overloaded_error`, `rate_limit_error` and `api_error` events, and broken streams, before any text or thinking.
- An `x-should-retry` header overrides the status rule.
- Never retried: other 4xx, the response timeout, a tunnel the egress proxy refused, a missing key, cancellation.
- The wait is `retry-after-ms`, else `retry-after` (seconds or HTTP date), else 1 s doubling up to `retryMaxWait`, each cut to a random 50–100%. A server asking for more than `retryMaxWait` fails at once.
- Each retry publishes `model.retry` and shows a line in the UI. `model.error` comes once, after the last attempt, with `(gave up after N attempts)`. Esc ends a wait at once.

**Why.** Rate limits and overloads from hosted APIs, and local servers that are restarting, are passing failures that ended a whole turn. The status and header rules match the official Anthropic and OpenAI SDKs, so servers built for them behave as expected. Not resending after streaming keeps a reply from appearing twice. Not retrying the response timeout keeps a slow local model from being sent the same long prompt again; `responseTimeout` is the setting for that.

**Rejected.** Retrying inside the agent loop (a failed turn would redo work and lose the reason). Retrying after text was shown. Unlimited retries or waits. Slowing down early from rate-limit budget headers (later, if needed). Falling back to another profile (a separate feature).

**Source.** Roadmap item "Model profiles; retries and rate-limit handling". Recommended options accepted while the user was away, specifying 020-model-retries-and-rate-limits, 2026-11-23.

## D-059 — Debug mode, `jharness log` and crash reports

**Decision.**
- `--debug` shows every event inline and the model's thinking from the start (as `/events all` and `/thinking`), writes every logged event to stderr as a JSON line with `-p`, and prints stack traces. It is a command-line flag only; no settings layer sets it.
- `jharness log` lists the current workspace's sessions, newest first (`--all` for every project, `--limit N`). `jharness log SESSION` prints one event per line: local time, turn, type and the type's main fields cut at 120 characters (`--full` for whole bodies, `--type PREFIX` to filter, `--json` for the raw lines). SESSION is an id, a unique prefix, `last` or a path to a `.jsonl` file; an id is letters, digits and `-` only, so it can't reach outside the logs folder.
- Output of `jharness log` escapes C0 and C1 controls, DEL and Unicode bidi controls, in `--json` too (as `\uNNNN`, so the JSON keeps its value).
- An unexpected exception or error in the host writes `~/.jharness/crash/crash-<UTC time>[-<session>].txt` (folder 0700, file 0600) and exits 3; settings, usage and I/O errors keep exit 2. The report holds the version, time, OS, runtime, thread, session id and log path, the stack trace, and the time, turn and type of the session log's last 30 events. No event bodies; the home folder shows as `~`; a note says to check it before sharing. The newest 20 reports are kept. With a session open, `session.crashed` (`exception`, `report`) is logged first. An exception on another thread writes a report and a line on stderr, and the session goes on.
- Each model response publishes `model.response` with `status`, `attempt`, `durationMs`, `requestId` (from `request-id` or `x-request-id`) and only these headers: `retry-after`, `retry-after-ms`, `x-should-retry`, `content-type`, `anthropic-ratelimit-*`, `x-ratelimit-*`.

**Why.** US-3.6 asks for an audit log that `jharness log` shows; the JSONL log alone is hard to read. A crash report gives a bug report the facts without a debugger, and keeping it local follows D-033 (no telemetry). Leaving bodies out keeps prompts and file text out of something users paste into issues. Logged text is untrusted (it holds model replies, files and tool output), so printing it raw would let a hostile file rewrite the terminal. An allow list of headers can't leak a credential the way a deny list can, and request ids and rate-limit headers are what a provider asks for.

**Rejected.** Uploading crash reports or any telemetry. Event bodies in reports. Logging every model response header with redaction. A `debug` settings key (a project could turn it on; the flag is enough). Keeping the session alive after a crash on the main thread (its state is unknown). Escaping the TUI's live output in this spec (a separate change).

**Source.** Roadmap item "`--debug`, `jharness log <session>`, local crash reports". Recommended options accepted while the user was away, specifying 021-debug-log-and-crash-reports, 2026-11-23.

## D-060 — Escape control characters in live output

**Decision.** The TUI prints through one escaping writer; only `Styler` output (which escapes its input first) and the `modifyOtherKeys` sequences use the raw terminal writer. `jharness -p` wraps stdout and stderr the same way. The exception is picocli's own help, version and usage-error output (`--help`, `--version`, a bad option), which goes to the raw streams so its colors show (spec 044): its text is fixed in the code, and a usage error's message, which echoes the typed arguments, is escaped. Help colors follow picocli's auto mode (a terminal only) and are off when `NO_COLOR` is set. C0 controls other than newline and tab, DEL, C1 controls and Unicode bidi controls show as `\e`, `\xNN` or `\uNNNN`; a carriage return is dropped. It is always on. The session log keeps the exact text.

**Why.** Model replies, file contents in diffs, tool and server error messages and approval questions are untrusted text. Printed raw, they can change the terminal title, clear the screen, move the cursor to rewrite an approval question or reorder text with bidi controls. Escaping at the writer covers every print; escaping in `Styler` keeps colors working.

**Rejected.** Escaping at each print site (easy to miss one). Stripping instead of showing (hides that something was there). A setting to turn it off (no case needs raw control characters in a reply).

**Source.** Follow-up from spec 021, which escaped only `jharness log`; the user asked for it as spec 022 before the Phase 2 gate run, 2026-11-23. Refined 2026-11-24 (spec 044): `jharness --help` printed its colors as literal `\e[33m` text, so picocli's own output was moved to the raw streams.

## D-061 — Typed build parameters

**Decision.**
- Maven gets an `install` operation (fields as `verify`). New fields:
  - `skipTests: true` on `package`, `verify` and `install` → `-DskipTests` (refused with `tests`);
  - `profiles` (up to 10 ids, `!` to turn one off) → `-P`;
  - `threads` (1 to 32, or `1C` to `4C`) → `-T`.
- Gradle: `skipTests: true` on `build` and `check` → `-x test`; `parallel: true` → `--parallel`; `continue: true` → `--continue`.
- npm: `omitDev: true` on `ci` and `install` → `--omit=dev`.
- Booleans must be JSON booleans and strings must match their patterns; each field becomes one fixed flag. Nothing else reaches the command line.
- The approval question shows the parameters (`maven package · skipTests, profiles dev`); "always" still saves the operation alone.

**Why.** "Build without running the tests" and "build the dev profile" are everyday requests that the typed operations couldn't express. These flags only skip work, pick a profile the trusted project already defines or change parallelism, so they can't run new code, read or write new places or reach new hosts. `install` writes only to `~/.m2/repository`, which builds already write. Keeping "always" per operation means a saved approval for `maven package` covers the same build with or without tests.

**Rejected.** Free-form `-D` or Gradle `-P` properties (they configure plugins, which can run code or change paths). A general Gradle `-x TASK` (rarely needed beyond tests). `-U` and `-q` (little value). Making "always" depend on the parameters (a new prompt for every combination).

**Source.** User question about `mvn clean install -DskipTests`, then a request for skip-tests and other harmless, common parameters as their own spec, 2026-11-23.

## D-062 — `/` and Tab list the commands

**Decision.** Tab on a prompt line holding only `/` prints the `/help` text above the prompt and keeps the `/`. Tab after a partial first word starting with `/` completes the command name; several matches are listed with their descriptions. Names and descriptions are parsed from the `/help` text. The help lists the commands in alphabetical order, each with its forms (`/model NAME` under `/model`), then a `Keys:` section for `@PATH`, the newline keys and Esc (spec 046). Tab elsewhere completes nothing, as before.

**Why.** The user asked for `/` and Tab to show the commands. Completing names is what Tab does in every shell, and taking the list from the help text keeps one source.

**Rejected.** A separate command table (two lists to keep in step). Completing arguments and paths now (a larger change with its own questions, such as file policy for path completion).

**Source.** User request while 023 was merged, 2026-11-23; recommended options accepted while the user was away.

## D-063 — Custom agents

**Decision.**
- A custom agent is a folder `NAME/` in `~/.jharness/agents/` or the project's `.jharness/agents/` (D-017). A project agent replaces a user agent of the same name.
- `agent.json`: `description` (required), `model` (a profile), `tools` (allowed `api` methods; `readContext` always), `maxSteps` and `plan`. `prompt.md` is added to the system prompt; `helpers.js` is evaluated in each block's fresh context just before the block. Both are at most 32 KB, and links are refused.
- `jharness --agent NAME` picks it when the session starts; `--model` still wins over its `model`. `/agent` lists the agents. There is no switching within a session.
- An agent only narrows: methods outside `tools` are denied before the permission engine, `plan: true` is plan mode, `maxSteps` replaces the session's.
- Project agents load only in trusted projects; user agents always load.
- `session.started` records `customAgent` and `agentSource`. `examples/agents/reviewer/` ships as the working example.

**Why.** US-4.1 asks for a repo folder that defines prompt, model, tools and optional JS. Helpers in the same isolate give an agent reusable code without new privileges. A repository's prompt and helpers can steer the model, and its model choice can send code to another server, so they need project trust like other project settings (D-011). Picking the agent at start keeps one system prompt per session.

**Rejected.** Markdown front matter instead of `agent.json` (another parser; JSON matches settings). Agents that raise limits or permission modes. Running helpers in a separate context (functions couldn't be called from the block). Switching agents mid-session (the conversation was built under another prompt). Loading untrusted project agents with a warning.

**Source.** Roadmap item "Custom JS agents in `.jharness/agents/`". Recommended options accepted while the user was away, specifying 025-custom-agents, 2026-11-23.

## D-064 — Subagents

**Decision.**
- `api.spawnAgent({task, agent, model, maxSteps})` (a string is the task) runs a subagent and returns `{agent, reply, stopReason, steps, error?}`.
- A subagent is a new agent loop with a fresh conversation holding only the task, in a new isolate with the `subagent` sandbox profile. Its system prompt is the session's plus the custom agent's section and a note that it must end with a complete reply.
- It uses the session's permission gate, so approvals, plan mode and the main agent's `tools` apply. A named custom agent narrows further with `tools`, `plan`, `maxSteps` and `helpers.js`, and its `model` is used. A request's `model` (a profile name) wins over the agent's.
- `api.models()` returns the profile names with provider, model id and notes, and the session's current one; never base URLs or key variable names. It is refused inside a subagent.
- Depth one: `spawnAgent` is refused inside a subagent. `agent.subagentsPerTurn` (default 10, 1 to 1000) caps subagents per turn of the main agent. Steps default to `agent.subagentMaxSteps` (default 100, 1 to 500) and never exceed the session's `agent.maxSteps`.
- Spawning doesn't ask (`kind: agent`); the subagent's own calls do. The parent's block clock stops during the spawn; Esc stops the subagent and the turn.
- Its events carry `sub-N` and the parent's turn, so its changes are part of that turn for `/diff` and `/undo`. `subagent.started` and `subagent.completed` frame its run.

**Why.** US-4.4 and plan.md: a subagent in its own isolate that returns its result. A fresh conversation keeps the subagent focused and its context small. Sharing the gate means a subagent can never do what the main agent couldn't. Depth one and a per-turn cap bound the cost of a runaway block. Keeping the parent's turn makes undo cover all of a turn's changes.

**Rejected.** Parallel or background subagents (the gate and the TUI ask one question at a time; later: D-065). Nesting. Asking before each spawn (the subagent's own changes ask). Giving the subagent the parent's conversation (large and unfocused). Its own turn numbers (undo would miss its changes).

**Source.** Roadmap item "Subagents via `api.spawnAgent`". Recommended options accepted while the user was away, specifying 026-subagents, 2026-11-23. The `model` field, `api.models()` and the configurable limits were asked for by the user in review, 2026-11-24.

---

## D-065 — Background subagents

**Decision.**
- `api.spawnAgent({..., background: true})` returns `{agent, status: "running"}` at once; the subagent runs on its own thread. `agent.subagentsRunning` (default 4, 1 to 16) caps how many run at once; they count towards `agent.subagentsPerTurn`.
- `api.waitAgent(name | {agent, timeoutMs})` returns the subagent's result (default wait 10 minutes, at most 1 hour; on timeout `status: "running"`), outside the block clock; Esc ends the wait. `api.agents()` lists the session's subagents; `api.stopAgent(name)` stops one. A subagent can't call any of them.
- A background subagent never asks the user: a question becomes `Prompter.Answer.UNATTENDED` and the operation is denied with that reason. Saved rules, permission modes and session allows still apply. While no turn runs, the TUI answers every question that way too, including network questions.
- Replies that finished and weren't collected are put before the main agent's next prompt, once each (`subagent.delivered`).
- Esc stops the turn and a foreground subagent, not background ones. Closing the session (and so the end of `-p`) stops every running subagent with `stopReason: "stopped"`. `/undo` and `/rewind` wait until no background subagent runs.
- The TUI shows a background subagent's start and end lines (above the prompt while the user types), not its steps. `/agents` lists the subagents, `/agents NAME` shows one's last 20 events, `/stop NAME|all` stops them.
- Every event's envelope names its `agent` (`main`, `sub-N`) and `source` (`host`: written by JHarness; `guest`: sent by agent code with `api.emit`). `jharness log --agent NAME` and `--source host|guest` filter by them.

**Why.** The user asked to see which agents run, follow one and stop one, and to tell the agents' events apart (review of spec 026). Background work lets the main agent do other things meanwhile. Questions can't safely pop up from several threads while the user types, so unattended agents get none: they can never do more than rules already allow. Keeping undo away from running writers keeps checkpoints consistent.

**Rejected.** Background subagents that queue questions for later (blocks them indefinitely, confusing prompts). Typing commands during a turn (the terminal is in raw mode for Esc). Esc stopping background subagents too (they'd be lost with any turn; `/stop all` does that). A separate log file per agent (one timeline is easier to follow; the filters split it).

**Note (D-087).** `api.waitAgent` was removed: a finished background subagent's reply starts a main turn by itself (`agent.autoTurns`), and `-p` runs until none is left.

**Source.** User review of spec 026, 2026-11-24. Recommended options accepted while the user was away, specifying 027-background-subagents, 2026-11-24.

**Amended by D-176.** The main view shows a background subagent's start line, not its end, unless the user started it with `/a-NAME`.

---

## D-066 — Build tools are definition files

**Decision.**
- Maven, Gradle and npm are no longer coded in Java. Each tool is a JSON file `NAME.json`; git and `rg` stay in code.
- **Where they live.** JHarness reads `~/.jharness/tools/` and, in a trusted project, `.jharness/tools/`. A project file with the same name replaces the user's for that project, and `{"disabled": true}` turns the user's tool off there (spec 028). An untrusted project's tool files are ignored.
- **Defaults.** `examples/.jharness/tools/` in this repo holds `maven.json`, `gradle.json` and `npm.json`, which give exactly today's operations and parameters (D-061). The build embeds them. On first run, when `~/.jharness/tools/` doesn't exist, JHarness creates it and copies them in; after that it reads only the folders, so the user edits, adds or deletes files freely. Upgrades never overwrite them: `jharness tools reset [NAME]` writes the shipped default again, and `jharness tools list` marks files that differ from it. The list is a table with the headers `NAME SOURCE EXECUTABLE STATUS OPERATIONS`, each column as wide as its longest value; `STATUS` is `ok`, `not found on PATH` or `broken`, and files that differ from the shipped default are named after it (spec 045).
- **Format.**
  - `description`, `executable` (a name looked up on `PATH`, never in the workspace), optional `wrapper` (`file`, optional `checksum` properties file that must pin `distributionSha256Sum`).
  - `proxy`: how the tool reaches the egress proxy, one of the built-in methods `maven-settings`, `java-options`, `npm`, `env` (`HTTP_PROXY`, `HTTPS_PROXY`) or `none`. `javaHome: true` passes `JAVA_HOME`. `env` sets fixed variables. `writable` lists cache folders (`~/…`) the OS sandbox lets it write besides the workspace and its temp folder.
  - `args` come before every operation; `offline` adds `args` or `env` in offline mode. `{proxySettings}` is Maven's generated settings file.
  - `operations`: each is an argv template. `{field}` placeholders say which fields the operation takes; a whole-element placeholder expands to the field's `args` or to nothing; one inside an element (`{project}build`) expands to a single string.
  - `fields`: `type` `flag` (JSON true adds its `args`), `string` (must fully match `pattern`), `enum` (`values`, each with its `args`), `integer` (`min`, `max`) or `folder` (an existing folder inside the workspace). `{}` in `args` is the value. `required`, `default`, `description`, and named host checks such as `npm-script` (the script must exist in `package.json`). `conflicts` lists fields that can't be used together.
- **Rules every definition follows.** Loading checks the file and fails with a clear message: unknown keys, bad patterns (anchored, at most 500 characters), placeholders without fields. A value that starts with `-` is always refused. The executable may not be a shell or a command runner (`sh`, `bash`, `dash`, `zsh`, `ksh`, `csh`, `tcsh`, `fish`, `env`, `sudo`, `su`, `doas`, `xargs`, `nohup`, `nice`, `timeout`, `busybox`) or contain a path separator. Every tool needs a trusted project, asks for approval, runs in the OS sandbox and reaches the network only through the proxy.
- **What only the user's folder may set.** `wrapper` (a workspace executable), `loopback` (D-050) and `writable` (spec 028: a writable home folder outlives the sandbox, such as `~/.gradle/init.d`, whose scripts run in every later build). A project definition that sets any of them is refused.
- **Project tools are shown.** The trust question lists the tools the project defines, each with its executable and operations and whether it replaces one of the user's, so trusting the project is a choice about them too. Each start in a trusted project prints one line naming the project's tools. When a project tool file is new or changed since the user last confirmed it, JHarness shows it and asks whether to use the project's tools this session; no means they are ignored. Confirmed versions are recorded with the trust entry (a hash per file).
- **Approvals.** The question names the tool, where its definition came from (`user` or `project`) and the fields. "Always" saves the tool, the operation and the resolved executable, so a changed executable asks again.
- **Layout.** `examples/.jharness/` mirrors `~/.jharness/`: `tools/` and `agents/` (the reviewer example moves from `examples/agents/`).

**Why.** Users want to tighten what a build tool may do (drop `install`, remove `threads`) or add a tool such as Go without waiting for a release. Definitions keep the D-008 rule that only typed, checked values reach a command line, while moving the list of operations and fields into data. The proxy methods, the sandbox and the checks stay in code, so a definition can't weaken them. Copying the defaults into the user's folder makes them visible and editable in the place JHarness reads; trusted projects may add tools because a trusted project already runs its own build code (D-011), but the user sees every project tool when trusting it and again whenever one changes; wrappers and loopback, which reach further, stay the user's choice.

**Rejected.** Keeping tools in Java (every change needs a release). Free-form argument lists or a command string in a definition (D-008). Embedded defaults that the user's files only override (the user asked for the files themselves to be the defaults). Projects only narrowing tools (the user chose to let trusted projects add them). Moving git and `rg` too (git has credentials, checkpoints and push rules; `rg` is JHarness's own search).

**Source.** User request and answers, 2026-11-24: JSON definitions, `examples/.jharness/tools/` as the defaults copied to `~/.jharness/tools/`, trusted projects may add tools and must show them when trusted, the agents example moves, git and `rg` stay in code. Amends D-008, D-009, D-050 and D-061, and constitution Articles IV and V.

---

## D-067 — One `api.tool` for every tool

**Decision.**
- `api.tool(name, request)` runs an operation of a defined tool, such as `api.tool("maven", {op: "package", skipTests: true})`. `request` takes `op`, the operation's fields and `timeoutMs`. It returns the same JSON as builds do today (`exitCode`, `output`, …).
- `api.tools()` returns each tool: `name`, `description`, `source` (`user` or `project`), its operations with the fields each takes (type, pattern, values, range, required, default, description), and `available` with a `reason` when it can't run here (project not trusted, executable not found, definition error).
- `api.maven`, `api.gradle` and `api.npm` are removed. The system prompt lists the tools and their operations from the definitions, so the model sees what this session allows; `api.d.ts` declares `tool` and `tools`.
- Custom agents' `tools` lists name `tool` and `tools`; `"tool:maven"` allows one tool only.

**Why.** Per-tool methods would need a new `api` method, shim line and native metadata for every user-defined tool. One method keeps the isolate boundary fixed (Article VI) while the set of tools changes. `api.tools()` answers "what can I run" at run time, including tools added after the session started its prompt.

**Rejected.** Keeping the three methods as short forms (two ways to do one thing; the user asked to remove them). Generating one method per tool (the frozen `api` would change with the user's files).

**Source.** User request, 2026-11-24. Replaces the `api.maven`, `api.gradle` and `api.npm` methods of specs 013 and 023.

---

## D-068 — git and `rg` stay in Java code

**Decision.** git (`api.git`) and `rg` (behind `api.grep` and `api.listFiles`) stay host code. They are not tool definitions, and D-066's format won't grow to cover them.

**Why.** A definition only runs a program with checked arguments and returns its output. git and `rg` need more, and each part is a security or reliability rule:

| Needs host code | git | `rg` |
| --- | --- | --- |
| Approval per operation | `status`, `diff`, `log` run without asking; `add`, `commit` ask; `pull`, `push`, `clone` ask and plan mode denies them. A definition has one kind: every run asks. | — |
| Untrusted projects | Reading git works before the project is trusted; definitions need trust. | `api.grep` and `api.listFiles` work before trust. |
| Injection defences | Paths after `--`, checked refs, hardened config through the environment (no system config, no prompts, proxy without argv). A user's file could drop any of them. | The file deny list is passed as exclusions, so secrets never show up; a file could drop them. |
| Secrets | Each host's token is injected only for that host and shown as `***` in output and logs. | — |
| Undo | git writes are recorded in checkpoints for `/undo` and `/rewind`. | — |
| Structured results | — | Output is parsed into `{matches: [{path, line, text}]}`, capped, with a Java fallback when `rg` is missing. |

Covering these in JSON would need per-operation kinds, secret injection, output masking and parsers: a programming language in a settings file, where every mistake is a hole. Restricting git is already possible with plan mode, a custom agent's `tools`, or by answering no.

**Rejected.** git and `rg` as definitions (above). A git definition beside the built-in one (two ways to run git, one of them weaker).

**Source.** User question in the review of spec 028, 2026-11-24: "write why we left git and rg in the Java code, and why they are not just tools."

---

## D-069 — Following a subagent

**Decision.**
- `/follow NAME` (or `/follow` when one background subagent runs) shows that subagent like the main loop: its reply streams as the model writes it, its thinking shows when `/thinking` is on, and its steps, results and diffs print with `[sub-N]`.
- It runs until Esc or until the subagent ends. Esc only stops watching; the subagent keeps running, and `/stop NAME` stops it. When it ends, JHarness prints its end line and returns to the prompt.
- It is a view. Typing to the subagent, switching to it, or answering its questions comes later (background subagents still never ask, D-065).
- Only running background subagents can be followed; a foreground one is already shown inside the turn. `/agents NAME` still prints past events.
- A subagent that shares the session's model client (sessions without a model profile, such as replays) gets a view of that client that publishes its events under the subagent's name, so its text can be followed too.

**Why.** The user asked to watch a running agent like the main loop, until Esc (review of spec 027). `/agents NAME` only showed the last 20 events after the fact.

**Rejected.** A split screen with every agent at once (JLine has no panes; one followed agent keeps the output readable). Esc stopping the subagent (watching and stopping are separate; `/stop` exists). Typing to the subagent now (planned separately).

**Source.** User request in the review of spec 027, 2026-11-24. Recommended options accepted while the user was away, specifying 030-follow-subagent, 2026-11-24.

**Amended by D-176.** A foreground subagent can be followed too, during the main turn that waits for it; the main view no longer shows its steps.

---

## D-070 — Readable session paths

**Decision.**
- The folder for a workspace under `~/.jharness/sessions/`, `~/.jharness/projects/` and `~/.jharness/checkpoints/` is `SLUG-HASH`:
  - SLUG is the real path without its leading `/`, lower-cased, with each run of characters other than `a-z`, `0-9` and `.` turned into one `-`, trimmed of `-` and `.`, and cut to its last 80 characters when longer, since the end names the project (`root` if empty);
  - HASH is the first 7 hex characters of the SHA-256 of the real path.
  - For example `/Users/xyz/projects/jharness.dev` → `users-xyz-projects-jharness.dev-2787870`.
- A session id is `s-` + the UTC start time as `yyyy-MM-ddTHHmmssZ` + `-` + 4 random hex characters, such as `s-2026-11-24T105226Z-18a9`. A taken name gets new random characters. Sessions that start in the same second are ordered by their last write.
- The log is `sessions/FOLDER/SESSION.jsonl`, saved permissions `projects/FOLDER/permissions.json`, checkpoints `checkpoints/FOLDER/SESSION/`.
- Old folders (16 hex characters) and old ids (base-36 time) are not moved, converted or deleted, and JHarness ignores them. Their saved permissions no longer apply. Trust and confirmed project tools are keyed by path and unaffected.

**Why.** The user wants to find a project's logs, permissions and checkpoints by looking at the folder names. The short hash keeps paths that make the same slug (`/a/b` and `/a-b`) apart, and the time in the id makes `ls` sort sessions by start. The project is still in development, so there is no migration.

**Rejected.** Keeping the hash names (unreadable). The slug alone (collisions). Migrating old folders (the user asked not to).

**Source.** User request, 2026-11-24, accepted with the recommended details while the user was away (specifying 031-readable-session-paths). Changes the names in D-038, D-040 and D-044.

---

## D-071 — Switching to a subagent

**Decision.**
- `/switch NAME` makes the prompt talk to that subagent: it shows `NAME> `, and each message is a new turn in the subagent's own conversation, marked as coming from the user. `/switch main` goes back; the subagent keeps its conversation for later.
- While the user is switched to a subagent, that subagent is attended: its approval questions are asked, as in a main turn, instead of being denied as unattended (D-065). Other background subagents stay unattended.
- Its reply streams and its steps print as in `/follow`. Esc stops its current turn, as Esc stops a main turn. Switching to a subagent that is still running waits for its turn to end, asking its questions meanwhile.
- Subagents, foreground and background, stay open after their task: the loop, conversation and isolate are kept. At most 16 idle ones stay open; beyond that the oldest idle one is closed and can't be talked to. Closing the session closes them all.
- Replies the user gets by talking aren't handed to the main agent; the user took the conversation over. A stopped subagent can be talked to again.

**Why.** Background subagents can't ask (D-065), so work that needs an approval stalled. Switching lets the user answer and steer that subagent directly, without the main agent in between (roadmap, user request in the review of spec 027).

**Rejected.** Queuing background questions until the user looks (D-065). Asking every background question as it comes (prompts over the user's typing). Closing subagents when their task ends (nothing left to talk to).

**Source.** Roadmap item "Switch to an agent, answer its questions and talk to it". Recommended options accepted while the user was away, specifying 032-switch-to-agent, 2026-11-24.

---

## D-072 — Held background questions

**Decision.**
- In an interactive session, a background subagent's approval question no longer fails at once. Its call waits, and only that subagent pauses; its block clock doesn't run.
- JHarness prints one notice above the prompt: `▸ [sub-2] is waiting for you: write a.txt (/switch sub-2 to answer)`. `/agents` and `api.agents()` show its status as `waiting`. The events `subagent.waiting` (`api`, `summary`) and `subagent.wait_ended` (`outcome`: `asked`, `timeout`, `stopped`) record it.
- `/switch NAME` asks the held question at once, as a normal approval prompt (D-071).
- If no one switches within `agent.backgroundQuestionWait` (10s to 1h, default 10m), or the subagent is stopped, the question is denied as before.
- `agent.backgroundQuestions: "deny"` keeps D-065's immediate denial. `-p` and other sessions without a terminal deny at once. Network questions that reach the proxy while no turn runs are still denied.

**Why.** A background subagent that needed one approval failed its task. Holding the question until the user looks, with a time limit, gets the work done without questions popping up over the user's typing or waiting forever, the two reasons D-065 gave for denying.

**Rejected.** Asking at once above the prompt (prompts over typing, D-065). Waiting without a limit (a forgotten subagent would hang). Holding network questions too (the proxy can't tell which agent opened the connection).

**Note (D-087).** `/answer [NAME]` asks a held question in place, without switching; the notice names it.

**Source.** User question in the review of spec 032, 2026-11-24. Recommended options accepted while the user was away, specifying 033-held-questions. Changes D-065's "never asks" for interactive sessions.

---

## D-073 — JS hooks

**Decision.**
- **Files.** A hook is a JavaScript file `NAME.js` in `~/.jharness/hooks/`, or in a trusted project's `.jharness/hooks/`, which the trust question lists. Names use lower-case letters, digits and `-`. Files are at most 64 KB and can't be links, and a user file others can write is refused.
- **Functions.** A file defines any of three functions:
  - `preTool(call)` runs before every `api` call, before the permission gate. `call` has `agent`, `api`, `kind`, `summary` and `detail` (such as `path` or the git request). Returning `{block: "reason"}` refuses the call with `blocked by hook NAME: reason`. A pre-tool hook that throws or hits a limit blocks the call (fails closed).
  - `postTool(call)` runs after the call, with `status` (`ok`, `error`, `denied`, `blocked`), `result` (at most 10,000 characters) or `error`. It observes only; errors are logged.
  - `stop(turn)` runs when an agent's turn would end with a reply and no code. `turn` has `agent`, `turn`, `steps`, `continued`, `reply` and `calls` (`api`, `kind`, `summary`, `status`). Returning `{continue: "message"}` gives the agent that message and lets it go on, at most 3 times a turn.
- **Only tighten.** Hooks never approve. A call they let through still goes to the gate, and nothing a hook returns can change a call's arguments.
- **Where they run.** Each hook has its own isolate with the `subagent` sandbox limits and a fresh context per call (Article III). The caller's block clock is paused meanwhile.
- **Their own calls.** A hook's own `api` calls go through the session's gate and run no hooks, and its events carry `hook-NAME`.
- **Scope.** Hooks apply to the main agent, subagents and the session's start-up `readContext`. They run in name order, user hooks before project hooks, and the first block wins.
- **Visibility.** `hooks.loaded` lists the hooks and the broken files; `hook.ran` records each run (`outcome`: `ok`, `block`, `continue`, `error`). The TUI prints blocks, continues and errors, and `/hooks` lists the hooks.
- **Example.** `examples/.jharness/hooks/guard.js` blocks pushes to `main` or `master` and hand edits of lock files, and asks the main agent to run the tests when it changed files without doing so.

**Why.** US-4.2: team guardrails that apply automatically. D-022 rules out shell hooks. Checking before the gate means a guardrail holds even in bypass mode, and failing closed means a broken guardrail doesn't silently allow. Stop hooks let a team require a last step, such as tests, without changing the agent.

**Rejected.** Hooks that change a call's arguments (they would have to be checked again, and a change could loosen a call; later). Hooks that approve (Article VII). A hook isolate per call (start-up cost); one per hook with a fresh context per run keeps the rules. Failing open for pre-tool errors.

**Source.** Roadmap item "JS hooks (pre-tool, post-tool, stop); no shell hooks", D-022, US-4.2. Recommended options accepted while the user was away, specifying 034-js-hooks, 2026-11-24.

---

## D-074 — Slash commands

**Decision.**
- **Files.** A command is `NAME.md` or `NAME.js` in `~/.jharness/commands/`, or in a trusted project's `.jharness/commands/`, where it replaces the user's command of the same name. Names are lower-case letters, digits and `-`, starting with a letter. A file can't take a built-in name such as `/help`. Files are at most 64 KB and can't be links, and a user file others can write is refused.
- **Markdown.** The file's text is the prompt; `$ARGUMENTS` becomes what the user typed after the command. Optional front matter (`---` / `description: …` / `---`) describes it, and otherwise its first line does.
- **JS.** The file defines `run(args)` and may set a `description` string. `run` returns a prompt string or `{prompt}`, which is sent as the user's message, `{print: text}`, which is only shown, or nothing.
  - It runs in its own isolate with the `subagent` limits and a fresh context.
  - Its `api` calls go through the gate and the hooks like the main agent's.
- **Where commands run.** The prompt goes to the agent the prompt talks to: the main agent, or the subagent after `/switch`. `-p "/name args"` expands the same way.
- **Discovery.** `/commands` lists them and `/help` adds them under "Your commands"; Tab completes them. `commands.loaded` and `command.ran` record them.
- **Examples.** `examples/.jharness/commands/review.md` and `changed.js`.

**Note (D-102, spec 069).** Commands are typed as `/c-NAME`, so a file may take any name, a built-in's too. `/extensions commands` lists them in place of `/commands`. The agent can list, save and delete them with `api.commands`, `api.saveCommand` and `api.deleteCommand`, each change after the user's yes.

**Why.** US-4.3: repeated prompts as one command. Templates cover most uses with no code. JS commands can gather context first, under the same sandbox and gate as agent code.

**Rejected.** Shell commands (D-008, D-022). Letting files replace built-ins (a repo could hide `/undo`). YAML or JSON command definitions (Markdown is the prompt itself).

**Source.** Roadmap item "Slash commands (Markdown templates and JS)", US-4.3. Recommended options accepted while the user was away, specifying 035-slash-commands, 2026-11-24.

---

## D-075 — Todo list and plan mode

**Decision.**
- **Todo lists.**
  - `api.todos(list)` sets the calling agent's list: at most 50 items, each `{text, status}` with `status` `pending`, `in_progress` or `done`; a string is a pending item. `api.todos()` reads it.
  - Each agent, main or subagent, has its own list. Setting one never asks: it is the agent's own session state (`Operation.Kind.SESSION`).
  - `todo.updated` records it, the TUI shows it as `✓`, `▸` and `☐` lines, and `/todos` prints it (the switched-to subagent's list after `/switch`).
- **Plan mode.**
  - Plan mode is the permission mode `plan` (D-041): every change is refused without asking. `/plan` turns it on, or off back to the mode before it.
  - While it is on, the prompt shows `[plan] `, and each message to the agent starts with a note that says so and points to `api.proposePlan`.
- **Proposing a plan.**
  - `api.proposePlan(text)`, only for the main agent and only in plan mode, shows the plan as Markdown and asks: leave plan mode and carry out this plan?
  - Yes turns plan mode off (back to the earlier mode) and returns `{"approved": true}`. No keeps it on and returns `false`.
  - Without a terminal (`-p`) the answer is no.
- **Custom agents.** A custom agent with `plan: true` is locked: `/plan` can't turn plan mode off, and `proposePlan` is refused.
- **Events.** `plan.mode`, `plan.proposed` and `plan.decided` record the changes.

**Why.** The roadmap's "todo list and plan mode": users see the agent's steps, and can have it investigate and propose before anything changes, with their approval as the switch. Reusing the permission mode keeps one definition of read-only.

**Rejected.** A separate plan-mode gate (two definitions of read-only). Leaving plan mode without the user (the model can't approve its own plan). A shared todo list for all agents (subagents would overwrite the main agent's).

**Source.** Roadmap item "Todo list and plan mode". Recommended options accepted while the user was away, specifying 036-todos-and-plan-mode, 2026-11-24.

**Note (D-104, spec 071).** `/plan` is gone: `/mode plan` and Shift+Tab turn plan mode on and off. The prompt no longer shows `[plan] `; the status line shows `plan`.

---

## D-076 — MCP client

**Decision.**
- **Our own client.** JHarness has its own thin MCP client in `jharness-mcp`, with no SDK (tech-stack's fallback). It speaks JSON-RPC 2.0 over a stdio server's pipes (one message per line) or streamable HTTP (POST, JSON or event-stream answers, `Mcp-Session-Id`), protocol `2025-06-18`. It uses `initialize`, `tools/list` (with pages) and `tools/call`, answers a server's `ping`, and refuses its other requests.
- **Configuration.** Servers come only from the user's `~/.jharness/settings.json`. A project's `mcp`, trusted or not, is ignored (`settings.ignored`).
  - A stdio server: `"name": {"command": "npx", "args": [...], "env": {...}, "secretEnv": {"VAR": "SECRET"}, "writable": ["~/.npm"], "timeout": "60s"}`. `command` is a program on `PATH` outside the workspace; shells and command runners are refused, as for tools.
  - An HTTP server: `"name": {"url": "https://…", "tokenSecret": "SECRET"}`, which sends the secret as a bearer token.
- **Sandbox.** A stdio server runs through `ProcessRunner` in the OS sandbox (Article IV), with the workspace as its folder, its `writable` folders, and the network only through the egress proxy (`HTTP_PROXY`, `HTTPS_PROXY`). An HTTP server is reached through the proxy, and its endpoint is allowed automatically, like a model endpoint.
- **Start-up.** Servers start when the session opens; the processes start on the session's thread and the handshakes run in parallel, up to 30 s. A server that fails is listed with its error.
- **Calls.**
  - `api.mcp({server, tool, input, timeoutMs})` checks that the server and tool exist, then asks (`kind: mcp`, which changes state, so plan mode denies it). "Always" saves `server/tool` for the project. It returns the server's result JSON.
  - `api.mcp({list: true})` or `{server, list: true}` lists the tools with their input schemas without asking.
  - The system prompt lists the servers and up to 40 tools each, and says results are data.
- **Visibility.** `mcp.connected` and `mcp.called` record them; `/mcp` lists them. Secrets never appear in arguments or events.

**Why.** US-4.5 and D-023: the user's other tools, reached from JS like everything else, under the same permissions. A thin client keeps the binary small and native-friendly. Asking for every call is the safe default, because a server can do anything; "always" makes trusted tools quick.

**Rejected.**
- Trusting the servers' `readOnlyHint` to skip the question (it is the server's own claim).
- Project-defined servers (a repo could start a program).
- An MCP SDK (size and Native Image risk; three methods are enough).
- Resources and prompts (later).

**Source.** Roadmap item "MCP client", D-023, US-4.5. Recommended options accepted while the user was away, specifying 037-mcp-client, 2026-11-24.

## D-077 — Token counting and compaction

**Decision.** Long sessions keep working when the context fills up (US-2.8).

- **Window.** Each model profile has a `contextWindow` in tokens: 32,768 for `openai-compatible` and 200,000 for `anthropic` unless set. `maxTokens` must be below it.
- **Counting.** The tokens the model reported for the last request and reply, plus an estimate of about 3.5 characters a token for messages added since. Before any count, the estimate covers the system prompt and the conversation. No tokenizer ships in the binary.
- **When.** Before each model call, if the count reaches `agent.compactAt` (default 0.8, from 0.5 to 0.95) of the window minus the reply size, the conversation is compacted. `agent.autoCompact: false` turns this off. After a failed or unhelpful compaction the next one waits until the context has grown by a tenth of the window.
- **How.** The same model writes the summary (up to 2,048 tokens) from a transcript of the messages; long messages are cut in the middle and the oldest are left out if the transcript doesn't fit. The conversation becomes the summary, an acknowledgement, and the current turn's messages if they are small (under a quarter of the window), or else only the turn's prompt.
- **Undo.** `/undo` and `/rewind` still work for turns after the summary; turns inside it can't be rewound. File checkpoints are unchanged.
- **Commands and events.** `/context` shows the count and the threshold, `/compact` compacts between turns. `context.compacted` (with the summary) and `context.compact_failed` record it, and `turn.completed` carries `contextTokens` and `contextWindow`.
- **Subagents** compact the same way, each in its own conversation.

**Why.** Small local models have 32K windows, and a few build logs fill them. A summary by the working model needs nothing new in the binary. The model's own counts are exact for what it was sent; the estimate only bridges the messages since and errs high. Keeping the current turn's recent messages keeps the agent's place in a running task.

**Rejected.**
- A bundled tokenizer (size, and one per model family).
- Dropping old messages without a summary (loses the user's requests).
- A separate summary model (one more profile to set up; later, if needed).
- Rewinding into a summary (the messages are gone; the files could be restored but the conversation could not).

**Source.** Roadmap item "Token counting, auto-compaction, prompt caching, `@file` mentions", split so prompt caching and `@file` mentions follow in their own spec; US-2.8. Recommended options accepted while the user was away, specifying 039-token-counting-and-compaction, 2026-11-24.

## D-078 — Prompt caching and `@file` mentions

**Decision.** Repeated prompts cost less on Claude, and the user can hand the agent files by name.

- **Caching.** For `anthropic` profiles, the system prompt goes as a text block with `cache_control: {type: "ephemeral"}` (5 minutes), and so does the last message of each request. The next request reads everything up to the earlier breakpoint from the cache. `promptCache: false` turns it off; one-off requests, such as a compaction summary, are never marked. `openai-compatible` profiles send nothing extra and can't set `promptCache`; servers that cache report `prompt_tokens_details.cached_tokens`, which is read.
- **Counts.** `inputTokens` is the whole prompt, cached parts included, so the context count (D-077) stays right. `model.completed` adds `cacheReadTokens` and `cacheWriteTokens` when they aren't 0.
- **Mentions.** `@path` at the start of a word in a user prompt (TUI, `-p`, slash command templates), or `@"path with spaces"`, names a file or folder. It is read through the file policy (D-041): the workspace and read-only mounts, never the deny list. The prompt the user typed is unchanged in `turn.started`. The message sent to the model gets an `# Attached files` section with each file in a fence longer than any backtick run inside it, and each folder's listing.
- **Limits.** Up to 20 mentions; 50,000 characters a file; 200,000 a prompt and at most a quarter of the context window, at about 3.5 characters a token. A cut file says so and points to `api.readFile`. Binary files, missing paths and refused paths are not attached and are named. A word that doesn't exist and has no `/` or `.`, such as `@Override`, is left alone.
- **Display and events.** `prompt.attached` records the files, their sizes and what was skipped. The TUI prints `▸ attached …` or `▸ not attached: @x: reason`. Tab completes `@` paths, skipping deny-listed entries.

**Why.** An agent loop sends the same growing prefix on every step, so a cache breakpoint on the last message makes almost every request a cache read. Two breakpoints are enough for Anthropic's 20-block lookback, since each message is one block. A mention saves a model step and a round trip for files the user already knows matter. Going through the file policy means a mention can't reach anything the agent couldn't read itself.

**Rejected.**
- The 1-hour cache (writes cost twice as much; a session rarely pauses that long).
- A breakpoint on every message (only four are allowed, and two are enough).
- Mentions outside the file policy, such as `@~/.ssh/config` (the same rules as the agent's reads).
- Mentions in subagent tasks and agent-written text (the agent can read files itself).

**Source.** Roadmap item "Prompt caching, `@file` mentions"; US-2.8. Recommended options accepted while the user was away, specifying 040-prompt-caching-and-file-mentions, 2026-11-24.

## D-079 — Command aliases and argument completion

**Decision.** Common exits work, and Tab knows each command's arguments.

- **Aliases.** `/quit` and `/q` do what `/exit` does. The help and Tab completion list `/exit` alone, and its description names the aliases.
- **Clashes.** Built-in names and aliases are reserved. A command file in `~/.jharness/commands/` or the project's `.jharness/commands/` with one of those names is not used: `command.shadowed` records it, `commands.loaded` lists it under `shadowed`, and the TUI prints a line at the start.
- **Arguments.** After a command and a space, Tab lists the choices for the next argument, and Tab again cycles through them with the current one highlighted (JLine's list and menu):

  | Command | Choices |
  | --- | --- |
  | `/events` | `none`, `steps`, `all` |
  | `/model` | the profile names |
  | `/agents`, `/follow` | this session's subagents |
  | `/stop` | the subagents, then `all` |
  | `/switch` | `main`, then the subagents |
  | `/rewind` | the turns it can go back to, then `--force` |
  | `/network` | `allow`, `deny`, `remove`, `reload`; for `remove`, the targets in both rules files; after the target, `--project` |

  `/thinking` takes no argument, so it has no choices.
- **Command files.** A template's front matter can say `args: a, b, c` (or `[a, b, c]`), and a script can define `const args = [...]`. Up to 50 choices, each one word of up to 60 characters, completes the first argument.

**Why.** Users type `/quit` and `/q` out of habit from other tools. Letting a file take a built-in name would make the same keys do different things in different projects. Choices taken from the session (profiles, subagents, turns, rules) save looking them up first.

**Rejected.**
- Listing aliases in the help (two more lines for one command).
- Letting a project command replace a built-in (a cloned repo could change what `/exit` or `/undo` does).
- Completing free-form arguments such as hosts for `allow` (nothing to complete from).

**Source.** The user's request for exit aliases and argument completion, 2026-11-24. Recommended options accepted while the user was away, specifying 041-command-aliases-and-completion.

## D-080 — Status line

**Decision.** The TUI shows a status line under the input, and users can program it. This is a new extension point, next to agents, hooks, tools and commands.

- **Where.** At the bottom of a real terminal, as JLine's status area: a scroll region keeps it below the prompt and the output. Never on dumb terminals or in `-p`.
- **Built-in items.** `model` (profile and model), `context` (percent of the window, `~` when estimated), `mode` (permission mode, `[plan]` in plan mode), `agents` (background subagents running and held on a question), `cache` (the last request's cache reads), `cost` (every agent's cost so far, once a request had a price; spec 049, D-084), `turn`, `workspace`. Items with nothing to say are left out; the rest are joined by ` · `.
- **Setting.** `ui.statusLine`: `true` (the default, every item), `false` (no line), or a list of items in the order to show them.
- **Script.** If `~/.jharness/statusline.js` exists (a regular file, up to 64 KB, not writable by others), its `status(s)` returns the whole line. It runs in its own isolate with the subagent sandbox limits and without `api`, and gets a JSON snapshot of the same values plus `line`, the default rendering. Only the user's home can define it, never a project. The result is cut at the first line break and 1,000 characters and escaped with `TerminalSafe`.
- **Failures.** If the script throws, hits a limit, returns something other than a string, or the file can't be used, `statusline.failed` (reason, error) is recorded, the TUI says so once per distinct failure, and the default line shows in its place. A run over 1 second (10 seconds for the first, which warms the isolate up) turns the script off for the session.
- **Refresh.** After events that change a value (turn start and end, model replies, compaction, model switch, plan mode, background subagents) and before each prompt, at most every 250 ms, never per streamed chunk. The values are kept on the host from those events, so a refresh takes no lock on the agent loop, reads no file and starts no process. The script's isolate reports to a private event bus, so refreshes don't fill the session log.
- **Drawing.** While the prompt reads, the line is drawn through a JLine widget, under the line reader's lock; otherwise under the TUI's own lock, which streamed output and event lines also take. A resize between prompts resizes the area; during a prompt JLine does. The area is closed, and the scroll region reset, when the TUI ends.
- **Events.** `statusline.ready` (from `default` or `script`, the items) and `statusline.failed`.

**Why.** The values a user checks most often (context use, mode, background agents) take a command each today. A script with a snapshot covers personal layouts without new settings for each one. Running it like any other guest code, with no `api`, means a status line can't read files or reach the network. Values cached from events keep a refresh cheap and keep a slow loop from freezing the line.

**Rejected.**
- Shell commands for the status line, as in some other tools (no shell, constitution Article IV).
- Giving the script `api` access (a status line has no reason to read or write).
- Refreshing on every streamed chunk (flicker and cost).
- A project status line (a cloned repo could put misleading text there).

**Source.** The user's request for a default and a programmable status line, 2026-11-24. Recommended options accepted while the user was away, specifying 042-status-line.

## D-081 — Resume and fork sessions

**Decision.** A session can be continued later, or branched, from what it last saved (US-2.7).

- **What is saved.** The main agent's conversation, its last turn number, the compaction mark (D-077), the profile and model, the first prompt, the session it was forked from, and when. It is saved after each turn, `/compact`, `/undo` and `/rewind`, as `~/.jharness/sessions/<project>/<session-id>.state.json` next to the session log. The file is mode 0600 and replaced atomically, so a crash leaves the last complete turn.
- **Why not the log.** The log keeps what happened, not what the model was sent: results are capped there and attachments aren't in `turn.started`. Rebuilding the conversation from it would be lossy, so the state is its own file.
- **`--resume [ID]`.** Continues a saved session of the current folder: `last` or none for the newest, else an id or a unique start of one. It keeps the same session id, appends to the same log and goes on with the next turn number. `session.resumed` records it (from, fork, turns, messages, the saved profile and model).
- **`--fork [ID]`.** The same, but in a new session id with its own log and state; the saved session is left as it was. Its state file is written at once and names `forkedFrom`.
- **What starts fresh.** Background subagents, held questions, the todo list, plan mode and the context count (re-estimated, then counted on the next reply). The model is the one chosen now (`--model` or settings), not the saved one.
- **Undo.** File checkpoints are indexed in memory, so turns from before the resume can't be undone: `/rewind` to an earlier turn says so, and `/undo` reaches only new turns.
- **Where.** Only in the folder the session belongs to; both work in the UI and with `-p`.

**Why.** Users come back to long tasks the next day, and re-explaining costs a turn and context. Forking lets them try another direction without losing the first. A separate state file keeps resume exact and cheap to load.

**Rejected.**
- Rebuilding from the session log (lossy, see above).
- Restoring background subagents (their isolates and processes ended with the session).
- Restoring file checkpoints across runs (the files may have changed since; a later spec can persist the index).

**Source.** Roadmap item "Resume and fork sessions"; US-2.7. Recommended options accepted while the user was away, specifying 043-resume-and-fork-sessions, 2026-11-24.

## D-082 — Headless output and `--mode`

**Decision.** `jharness -p` serves scripts and CI (US-5.1, US-5.2).

- **`--output text`** (the default): the reply as it streams, as before.
- **`--output json`**: nothing until the turn ends, then one line: `{"type": "result", session, stopReason, reply, steps, error?, exitCode, durationMs, usage: {requests, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd?, unpricedRequests}, filesChanged, denied: [{agent, api, summary, reason}], subagents}`. Usage counts every agent's model requests; `costUsd` and `unpricedRequests` came with spec 049 (D-084).
- **`--output stream-json`**: every event as a JSON line, the envelope included, as it happens: the events from opening the session (from the session log, this run only), then each live one, streamed `model.delta` chunks too. The result object is the last line. This is the stream the web viewer reads (D-053).
- **Escaping.** Output is JSON escaped with `\u` for control and bidi characters, so it is valid JSON and safe on a terminal (D-060). Errors still go to stderr as text.
- **Exit codes**, in every output mode: 0 when the turn ended `done`; 1 when it failed or stopped early (`error`, `max_steps`, `interrupted`); 2 for bad flags or settings, with a result object (`session: null`) on stdout in the JSON modes. Before this, a turn stopped at `max_steps` exited 0.
- **`--mode ask|accept-edits|plan|bypass`** sets `permissions.mode` in the session layer, so it wins over the user's and the project's settings, in the UI and with `-p`. With `-p` nothing can be asked, so whatever the mode leaves to ask is denied and listed in `denied`.

**Why.** CI needs one parseable answer and a meaningful exit code; tools that show progress need the events as they happen. Reusing the event envelope means one format for the log, `--debug`, stream-json and the viewer. A mode flag lets a pipeline allow edits without changing settings files.

**Rejected.**
- A separate headless event format (a second schema to keep in step).
- Rule flags such as `--allow writeFile` (the modes cover CI's needs; rules files already exist).
- Keeping exit 0 for `max_steps` (a pipeline would treat an unfinished task as success).

**Source.** Roadmap item "Headless mode with text, JSON and stream-JSON output"; US-5.1 and US-5.2. Recommended options accepted while the user was away, specifying 047-headless-output, 2026-11-24.

## D-083 — The web session viewer

**Decision.** D-053's viewer, as built (spec 048).

- **Module and server.** `jharness-web` holds the server (`SessionViewer`, the JDK's `com.sun.net.httpserver`, which works in the native binary), the feed and a log tail. The architecture test allows its listening socket and no other; it opens no outbound connection, so Article V is unaffected.
- **Where.** Bound to `127.0.0.1` on a free port (`--port` for `jharness view`). From another machine, an SSH port forward, or Tailscale Serve (D-133: `web.port`, `web.hosts`, pairing).
- **Access.** A 256-bit random token per viewer, in the address (`?t=`), compared in constant time, on every request, assets included. `Host` must be `127.0.0.1:PORT` or `localhost:PORT` (against DNS rebinding); an `Origin`, when sent, must be the same. Only `GET`; anything else is 405. At most 8 viewers at once.
- **Headers.** A Content Security Policy that allows only the page's own script, style and event stream (`default-src 'none'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` (so the token doesn't leak), `nosniff`, `no-store`.
- **Stream.** `/events` is Server-Sent Events of the same JSON lines as `--output stream-json` (D-082): what has happened so far, then each new event. A browser that falls 20,000 lines behind is disconnected; the backlog keeps the last 100,000 lines.
- **Two ways in.** `jharness view [SESSION]` (default `last`) reads a session's log and follows it as it grows until Ctrl-C, for finished sessions and ones running elsewhere; the log has no streamed chunks, so replies appear whole. It also prints each event in the terminal in `jharness log SESSION`'s format (spec 052); `--quiet` prints only the address. `/view` in the UI serves the running session from its event bus, chunks included, until the UI quits.
- **Page.** Embedded `index.html`, `app.js`, `markdown.js` and `app.css`, no outside resources. The page links its scripts and stylesheet with the token (`app.js?t=…`), since they need it too (spec 050 fixed links without it, which left the page empty). Its icon is an empty `data:` link (the CSP allows `data:` images), so browsers don't ask for `/favicon.ico` without the token (spec 052). Turns with their prompt, streamed replies, steps, approvals and denials, diffs, subagents, compaction, todos; thinking and every event on request; a filter by agent. Replies show as Markdown (spec 052), built as DOM nodes with links only to `http(s)` addresses. Event text is only set as text, never as markup, and a test checks the scripts for HTML sinks.
- **Read-only.** No endpoint changes anything; approvals stay in the terminal (D-053). (D-130: with a control link, four POST endpoints do.)
- **No browser start.** JHarness prints the address; opening a browser would start a process.
- **Browser check.** Checked by hand in real browsers before releases and after viewer changes (D-086).

**Why.** It follows D-053 with the simplest server that runs in the binary. The token, `Host` and `Origin` checks and the CSP cover the usual attacks on a local server: other pages in the browser, DNS rebinding, and injected event text. Reusing stream-json keeps one event format.

**Rejected.**
- A cookie instead of the token in the address (the address is what the user gets; `no-referrer` keeps it from leaking).
- WebSockets (Server-Sent Events are one-way, which is all a read-only page needs).
- Opening the browser automatically (a process start, and not wanted over SSH).

**Source.** Roadmap item "Read-only web session viewer on `127.0.0.1`"; D-053. Recommended options accepted while the user was away, specifying 048-web-viewer, 2026-11-24.

## D-084 — Usage tracking

**Decision.** Token use and cost are added up from the session log (spec 049).

- **Price.** A model profile may set `"price": {"input": 3, "output": 15, "cacheRead": 0.3, "cacheWrite": 3.75}`, in US dollars per million tokens, each 0 to 10,000. `input` and `output` are required. Without the cache prices, `anthropic` profiles use a tenth of `input` for reads and 1.25 times for writes (Anthropic's 5-minute cache rates), and `openai-compatible` ones `input`. No price is set by default and none ships with JHarness.
- **Cost.** With a price, `model.completed` gets `costUsd`: prompt tokens not read from or written to the cache at `input`, cache reads at `cacheRead`, cache writes at `cacheWrite`, and output at `output`. The log keeps it, so a report never applies today's price to old requests.
- **Reports.** One tally, in total and by agent:
  - `/usage`: this session's log, so a resumed session counts its earlier runs.
  - `jharness usage`: this folder's sessions from the last 30 days (`--days N`, `--all`), one row each with a total; `jharness usage SESSION` by agent; `--json`.
  - The headless result's `usage` (D-082) adds `costUsd` and `unpricedRequests`.
  - The status line's `cost` item (D-080), shown once a request had a price.
- **Unpriced requests.** Counted apart: the cost shows `-` when none had a price and ends in `+` when some didn't, with a note on how to set one.

**Why.** Users pick models by cost (US-1.3) and want to catch expensive runs. Prices change and differ by account, region and server, so a shipped list would go stale and look authoritative; the user's own price is honest. Counting from logged events reuses the audit trail and needs no new store.

**Rejected.**
- A built-in price table, or fetching prices (stale, and a network call).
- Spending limits that stop a session (later, if wanted; the numbers are now there).
- A separate usage database (the logs already hold every request).

**Source.** Roadmap item "Usage tracking (tokens, cost)". Recommended options accepted while the user was away, specifying 049-usage-tracking, 2026-11-25.

## D-085 — Evals on real repo tasks

**Decision.** Evals are repository tasks with hidden checks, run by a maintainer script (spec 051).

- **Tasks.** `evals/tasks/NAME/`: `task.json` (title, prompt, check, optional mode and timeout), `repo/` (the code the agent works in), `check/` (never shown to the agent) and `replay.jsonl` (a recorded solution). Six to start: bug fixes, a feature, a refactor and a question, in Java and JavaScript.
- **Runner.** `scripts/eval.py BIN`: a fresh git repository per task; the check runs first and must fail; then `jharness -p PROMPT --output json --mode accept-edits` (D-082); then the check is copied to `.eval/` and run. A question's check reads the reply and expects no changed files.
- **Score.** Pass or fail per task, with steps, time, tokens and cost (D-084) from the result object; the score is the share passed. `--out` writes JSON.
- **Where.** CI runs `--replay`, which checks the tasks and the runner (6/6 required). Live runs use the maintainer's settings and keys before each release; scores go in `docs/evals.md` and results in `evals/results/`.

**Why.** US-6.3 asks whether the agent gets better or worse between releases. Hidden checks measure outcomes, not the path taken. Headless JSON output already carries everything to score. A script rather than a `jharness eval` command, because checks run `javac`, `java` and `node`, which the binary must never start (Article IV). The baseline run catches a task whose check passes without a fix.

**Rejected.**
- `jharness eval` in the binary (it would start arbitrary check commands).
- Live model runs in CI (no key, cost, and flaky results gating merges).
- Public benchmark suites for now (large, networked, and slow); the format can take more tasks.

**Source.** Roadmap item "Evals on real repo tasks"; US-6.3. Recommended options accepted while the user was away, specifying 051-evals, 2026-11-25.

**Amended by D-252.** 24 tasks with tags; live scores come from the live eval job with a spend cap; each task gets a fresh home; results go to the `eval-results` branch.

---

## D-086 — Manual browser and terminal checks

**Decision.** Two scripts check the web viewer and the TUI as a person sees them (spec 053). They run by hand, never in CI.

- **Viewer.** `node scripts/viewer-check.mjs BIN` records a session whose reply has Markdown, starts `jharness view` and opens it in Chromium, Firefox and WebKit through Playwright, and in Safari through `safaridriver` (`--browsers`). It checks that the page loaded its files, that the console has no errors or CSP violations, that no request got 400 or more (the favicon included), that the reply rendered as Markdown, and that `jharness view` printed the events. A screenshot per browser.
- **Terminal.** `scripts/tui-tmux-check.py BIN` runs the TUI in tmux at several sizes, checks the reply's styles with `capture-pane -e`, the status line's row before and after a resize, and a clean exit. It complements `scripts/tui-pty-check.py`, which CI runs.
- **When.** After any change to the viewer or the terminal UI, and before each release, on Linux and on macOS. Results of note go in `docs/manual-checks.md`.
- **Tools.** Playwright (Node, installed globally) and tmux are set up per machine, not by Maven or CI; without them the scripts say how to install them and exit 2.
- **Node for the viewer.** The browser script is JavaScript because Playwright's Node package needs only npm, which the machines already have; the evals stay in Python.

**Why.** Specs 048 to 050 showed that tests which fetch the files by hand miss what a browser does: the viewer shipped with 403s for its own assets and a 403 favicon. A real browser and a real terminal catch that; running them on every CI push would add minutes and system packages, so they run when they matter.

**Rejected.**
- Browsers in CI (minutes per run, browser system packages on every runner).
- Playwright in the Maven build (a large dependency for checks that run by hand).
- A Python Playwright script (needs pip and a virtual environment that a machine may lack).

**Source.** User request after the spec 052 feedback, 2026-11-25.

---

## D-087 — Subagents that don't block

**Decision.** A turn never waits for a subagent, and a subagent never interrupts the user (spec 054).

- **No `api.waitAgent`.** It is removed from the api, its types and the examples. A call throws an error that says to end the turn instead. `api.agents()` and `api.stopAgent` stay, and `agents()` shows `waiting` for a subagent that holds a question.
- **A finish starts a turn.** When a background subagent finishes and the user sits at an empty main prompt, the main agent takes a turn with the reply, as the note before its prompt (`turn.started` has `"auto": true`; the prompt says no message came from the user). A finish during a turn, while the user types, or while the prompt talks to a subagent waits; it comes with the next turn of either kind. A subagent that was stopped (`/stop`, `api.stopAgent`) starts no turn; its status comes with the next one.
- **A limit.** At most `agent.autoTurns` (0 to 100, default 10) such turns run in a row before a message from the user; 0 never starts one (D-065's pull model). Esc on an automatic turn stops the chain until the user writes again.
- **Headless.** `-p` runs the prompt's turn; then, while background subagents run, each reply starts a turn, up to `agent.autoTurns`. The run ends when none is left. The result is the last turn's, with the steps of all; subagents still running at the end are stopped, as before, with a line on stderr.
- **Questions.** A held question (D-072) still waits with its notice and the status line's held count. `/answer [NAME]` (the oldest by default; Tab completes the held ones) asks it there, on the subagent's thread through the normal approval prompt, and leaves the user in the main chat. `/switch NAME` still works.
- A foreground subagent (`background: false`) is unchanged: it runs as one step and asks its questions directly.

**Why.** The main model called `api.waitAgent` for 5 minutes while its subagent waited for an approval; the prompt is closed during a turn, so `/switch` couldn't be typed and nothing moved until Esc (user report, 2026-11-25). The user wants the main chat free while subagents work, and their questions visible but never in the way. A reply that starts a turn gives the main agent everything `waitAgent` did, fan-out included, without holding a turn; keeping both would leave the model the blocking one.

**Rejected.** Asking a held question at once while the main turn waits on that subagent (a fix for one case; the turn still blocks). Asking held questions during any turn (interrupts unrelated work). Keeping `waitAgent` with a short limit (still blocks, and the model picks it). Typing while the main agent's own turn runs (a larger change to the terminal; later if wanted). Starting turns without a limit (two subagents that start each other would run forever).

**Source.** User report and review of the blocked chat, 2026-11-25: "I don't want the main chat blocked"; "Start a main turn" when a subagent finishes; "why do we even have the `api.waitAgent`? What do you think if we remove it?" Recommended design accepted, specifying 054-subagents-dont-block. Changes D-065 (`waitAgent`, pull-only delivery, `-p` stopping subagents at once) and D-072 (`/answer`).

**Later.** D-088 (2026-11-26) keeps the prompt live during main turns, so an automatic turn no longer closes it, and "a finish while the user types" no longer applies: the reply starts a turn behind the prompt whenever no turn runs.

---

## D-088 — A main prompt that never blocks

**Decision.** On a terminal that isn't dumb, the main prompt reads at all times; main turns run in the background (spec 055).

- **Turns on a worker.** A message starts a main turn on a `main-turn` thread, and the prompt keeps reading. Automatic turns (D-087) start there too whenever no turn runs, with the same limit.
- **Output.** While a turn runs, output goes above the prompt through JLine's `printAbove`, a whole line at a time, so the line being typed is never broken. The status line's `turn` item says `working`.
- **The queue.** A message sent during a turn is queued with a line that says so. When the turn ends, the queued messages go as one message, in order and separated by blank lines, before any automatic turn. A user command whose prompt runs as a turn is queued the same way.
- **Esc.** Esc on the prompt stops the running turn (a lone Esc after a 150 ms wait, since Esc also starts Alt keys); the queue then goes. With no turn running it does nothing.
- **Questions.** The main agent's questions during a background turn (approvals, network hosts, a proposed plan) are held. They show a notice and count as held on the status line, with `question.waiting` and `question.wait_ended` (`asked` or `stopped`) events. `/answer main`, or `/answer` with no name, asks one with the normal prompt; Esc denies it and stops the turn. A held question reads the terminal only while `/answer` has parked the prompt, so two readers never compete.
- **Commands.** While a turn runs, `/compact`, `/diff`, `/undo`, `/rewind`, `/model NAME`, `/plan`, `/switch NAME` and `/follow` say they wait for the turn and do nothing; the others work. `/exit` and Ctrl-D stop the turn and quit.
- **Dumb terminals** have no raw keys and no redraw, so their turns stay in the foreground, as before.

**Why.** "When I'm on the main chat, I don't want the main chat to block, never" (user, 2026-11-26). After D-087 the prompt still closed for every main turn, automatic ones included, and keys typed then were lost.

**Rejected.** Sending a typed message into the running turn (steering; harder to follow, later if wanted). Asking the main agent's questions on the prompt as soon as it is empty (still takes the prompt the user may be about to use). Streaming tokens above the prompt (fragile redraws across terminals). Keeping foreground turns behind a setting (the user asked for "never").

**Source.** User request and answers, 2026-11-26: queue typed messages, notices with `/answer` for the main agent's questions, line-by-line output. Specifying 055-live-main-prompt. Changes D-087 (automatic turns behind the prompt) and the Esc watcher of US-2.5 for main turns.

**Note (D-100, spec 067).** While the prompt talks to the main agent, its questions no longer wait for `/answer main`: they take the prompt at once and the text being typed comes back. The notice and `/answer main` remain for when the prompt talks to a subagent.

---

## D-089 — File and folder deletes

**Decision.** Agents delete inside the workspace with two api methods (spec 056).

- **`api.deleteFile(path)`** removes one file. Its operation is a `write` with the path, so every mode and saved write rule treats it as `writeFile`. The question and `file.changed` (with `"deleted": true`) show the removal as a diff.
- **`api.deleteFolder(path)`** removes a folder and everything in it. Its operation kind is `delete`: asked in `ask` and `accept-edits`, allowed in `bypass`, refused in plan mode; "always" saves `{"kind": "delete", "path": …}` for that folder. The question gives the file count, the bytes and the first 20 paths. One `folder.deleted` event follows.
- **Undo.** Every file gets a checkpoint before it goes, so `/undo` and `/rewind` restore it, folders included; empty folders inside aren't restored.
- **Refused before any question**, so approval can't override them:
  - the workspace root, `.git` (anywhere) and `.jharness`;
  - mounts, paths outside the workspace and denied paths;
  - folders that hold a denied file, a symlink, a file over 10 MB (the checkpoint limit) or more than 1,000 files.

**Why.** Agents need to remove files and folders in the project (user request, 2026-11-26), and an empty `writeFile` isn't a delete. Two names keep a model from removing a tree when it meant a file. A folder can take much more than a file, so it asks even when edits are accepted. The limits keep every allowed delete fully undoable, and the walk never follows links out of the workspace.

**Rejected.** One `delete(path)` for both (a typo removes a tree). `delete(path, {recursive})` (the same risk behind a flag). Folders following the write rules (accept-edits would remove trees silently). Deleting through `git rm` or a build tool (no checkpoint, no question of its own).

**Source.** User request and answers, 2026-11-26: "Agents will need to delete files and folders inside the project folder"; `deleteFile` and `deleteFolder`; folders always ask. Specifying 056-file-and-folder-deletes.

---

## D-090 — Checkpoint cleanup

**Decision.** Saved files for `/undo` don't stay for ever (spec 057).

- When a session opens, JHarness removes this project's checkpoint folders of other sessions whose newest file is older than `files.checkpointDays`: 30 days by default, 0 to 3650, and 0 keeps them for ever.
- The current session's folder, other projects' folders and anything behind a link are never touched. A folder that can't be removed waits for the next start.
- A `checkpoints.pruned` event gives the sessions, bytes and days.

**Why.** Undo only works in the session that saved the files (a resumed session can't undo earlier turns), yet every session's copies stayed under `~/.jharness/checkpoints/` for good. Since D-089 a session can save up to about 10 GB of deleted files. The user asked to remove them after N days (2026-11-26).

**Rejected.** Removing a session's checkpoints when it ends (a crash or a second window would lose undo the user may still want). A total size cap (removes the newest work along with the old). Cleaning every project at each start (a project's settings would decide for other projects).

**Source.** User question and choice, 2026-11-26: "where do we put the deleted files"; "Do the after N days". Recommended defaults accepted while the user was away. Specifying 057-checkpoint-cleanup.

---

## D-091 — Input at the bottom

**Decision.** The prompt starts at the bottom of the terminal and stays there (spec 058).

- **Start.** After the banner and the status line's first draw, JHarness asks the terminal for the cursor position (`ESC [6n`) and line-feeds the cursor to the row above the last. It waits at most 200 ms; keys read meanwhile go back to the line reader, Enter included. Without an answer the prompt stays where it is. Dumb terminals are skipped.
- **Staying there.** Output already prints above the live prompt (D-088), so the prompt stays on the bottom row once it is there.
- **Resize.** When a window shrinks, terminals such as tmux keep the cursor on the screen, which put the prompt on the last row under the status line (the spec 053 finding). Before a resize is handled, JHarness saves the cursor, resets the scroll region, restores the cursor, and writes a line feed followed by a cursor move up. That scrolls only when the cursor is on the last row, so a row stays free for the status line. JLine replaces the WINCH handler while it reads, so the hook sits in a `LineReaderImpl` subclass that overrides `handleSignal`; when the prompt isn't reading, the TUI's own WINCH handler calls it.

**Why.** "Is it possible to start the jharness input field at the bottom of the terminal, and keep it at the bottom?" (user, 2026-11-26). The resize finding came from the same code.

**Rejected.** Clearing the screen at start (loses what the user's terminal showed); superseded by D-111 at the user's request, 2026-12-02. Redrawing the whole screen on resize (JLine keeps no copy of the output). A setting (no case for the old top start was found).

**Source.** User question, 2026-11-26; recommended design accepted while the user was away. Specifying 058-input-at-the-bottom.

---

## D-092 — Go tool

**Decision.** Go is a shipped tool definition, like Maven, Gradle and npm (spec 059).

- **Operations.**
  - `go.json`: `build`, `test` and `vet` over one package pattern (default `./...`), `test` with a `-run` filter, `mod-tidy`, `mod-download` and `version`.
  - `gofmt.json`: `check` (`gofmt -l .`) and `check-folder`, a second tool because a definition has one executable and `go fmt` rewrites files.
  - Patterns refuse values that start with `-` or leave the module.
  - No `generate`, `run`, `install` or `get`.
- **Proxy.** The existing `env` method sets `HTTPS_PROXY` and friends; no Go-specific code.
- **No other way out.**
  - `GOPROXY=https://proxy.golang.org`, without `direct`, so Go never fetches with git.
  - `GOSUMDB=sum.golang.org`.
  - `GOVCS=*:off`.
  - `GOFLAGS=-buildvcs=false`, since `go build` otherwise runs git to stamp versions.
  - `GOTOOLCHAIN=local`, since a `toolchain` line would download and run another Go.
  - `GOENV=off`, since `go env -w` settings could add flags.
- **Caches.** `GOPATH=~/go`, `GOMODCACHE=~/go/pkg/mod` and `GOCACHE=~/.cache/go-build` on every OS (macOS's default is under `~/Library`, which tools may not write); `~/go/pkg` and `~/.cache/go-build` are writable. For this, an `env` value that starts with `~/` is now a folder in the home, and must stay below it.
- **Offline.** `GOPROXY=off`; builds use the module cache or `vendor/`.
- **Hosts.** Not shipped: JHarness ships no allow rules for any tool, and an unlisted host asks at the proxy, where "always" saves it. `examples/network.rules` lists `proxy.golang.org`, `sum.golang.org` and `golang.org` with the Maven and npm hosts. Private modules come through the user's own module proxy, put first in `GOPROXY`, with `GONOSUMDB`, never `GOPRIVATE` or `GONOPROXY`, which mean git.

**Why.** The user asked for a Go tool like the Maven and npm ones, with downloads through the egress proxy and no direct fetches (2026-11-26). Go's defaults start git (`direct`, VCS stamping) and can run a downloaded toolchain, both outside the process rules (D-049, constitution Article IV). Shipping allow rules would widen every user's egress for one ecosystem.

**Rejected.**
- A per-operation executable for `gofmt` (a format change for one case).
- A list field type for several packages (one pattern covers a tree).
- Shipped allow rules for the Go hosts.
- `GOPRIVATE` for private modules (it means git).

**Source.** User request and answers, 2026-11-26: a separate gofmt tool, hosts in an example file, Go under `~/sdk` and in CI, one package pattern. Specifying 059-go-tool.

---

## D-093 — Tool update notices and write hints

**Decision.** JHarness says when its shipped tools and yours differ, and tells the model where a tool may write (spec 060).

- **Notices.** When a session opens and `~/.jharness/tools/` exists, each shipped tool that is missing there, or whose file differs from the shipped one, is named once per shipped version: under the banner in the TUI, on stderr in `-p`, and in a `tools.updates` event. Each line names the command: `jharness tools reset NAME`. `~/.jharness/tools-notified.json` (0600) keeps the shipped file's SHA-256 per tool, so a new JHarness that ships a different file reports it again. A first start writes every shipped tool and reports nothing. Nothing is updated by itself.
- **Hints.** When a tool run exits non-zero and its output contains "read-only file system", "operation not permitted" or "permission denied", `api.tool`'s result gets a `hint`. It names the workspace (except `.jharness/`), the private temp folder and the tool's writable folders, says that no api call changes them, and names `jharness tools show NAME` and `jharness tools reset NAME` for the user.

**Why.** A user updated JHarness, but their `~/.jharness/tools/` came from an earlier start, so the old Go definition stayed. Go then failed to write `~/Library/Caches/go-build`, and the model spent four steps looking for a way to set the cache (user report, 2026-11-26). Seeding only an empty folder (D-066) keeps the user's files theirs, but it left them unaware of new and changed shipped tools.

**Rejected.** Updating untouched shipped files by themselves (a tool's behaviour would change without the user knowing). Reporting at every start (noise for a tool deleted on purpose). A hint for every failed run (it would mislead on ordinary build errors).

**Source.** User report and request, 2026-11-26: the failed Go build in a local-model chat; "Do what you suggest as a small spec". Specifying 060-tool-update-notices.

---

## D-094 — Ranged and binary reads

**Decision.** The agent can read any file, in parts (spec 061).

- **`api.readFile(path)`** is unchanged: a whole UTF-8 file up to 1 MB, as a string. Over 1 MB, or not UTF-8, its error names the alternatives.
- **`api.readFile(path, part)`**, still a string:
  - `{fromLine, lines}`: whole lines from a 1-based line, up to 100,000 lines and 1 MB; "" past the end.
  - `{offset, length}`: a byte range cut to whole UTF-8 characters at both ends.
- **`api.readBytes(path, {offset, length, encoding})`** returns `{path, size, offset, length, nextOffset, eof, encoding, content}`:
  - by default 1 MB from byte 0, as base64;
  - `"hex"`;
  - or any charset name Java knows, decoded strictly. A character cut at the end of the range is left for the next call, so `nextOffset` is always where to go on.
- **Limits and rules.** At most 1 MB per call, and no limit on the file's size. Invalid bytes are an error, not replacement characters. The read rules, mounts and deny list apply. The native binary carries every charset (`-H:+AddAllCharsets`, about 6 MB).

**Why.** A local model couldn't read a 12 MB file, and the user asked for reads from a given byte for N bytes, in other charsets, and of binary files (2026-11-26). Only strings and JSON cross the isolate boundary (D-005), so binary content comes as text: base64 is compact, and hex is easy to read byte by byte.

**Rejected.** Changing `readFile` to return JSON (breaks every caller and example). Options on `readFile` that return JSON (two return shapes for one method). Replacing invalid bytes (silently wrong text). A setting for a larger limit (one call's result goes into the model's context; parts are better).

**Source.** User report and requests, 2026-11-26; answers: a separate `readBytes`, base64 with hex, byte and line ranges, 1 MB per call, strict. Specifying 061-ranged-and-binary-reads.

---

## D-095 — Releases

**Decision.** A tag publishes a release (spec 062).

- **Version** (amended by D-258). `jharness.version` in the root pom holds the version, and nothing else does. Maven writes it into `version.properties`, from which `jharness --version` and the `User-Agent` read it, and the native builds put it in the SBOM each binary embeds. `scripts/set-version.sh` sets it. The modules' own Maven version is always `internal-SNAPSHOT`. A release is a PR that sets `X.Y.Z` and adds the notes in `docs/releases/vX.Y.Z.md`; the maintainer then pushes the tag `vX.Y.Z`. The workflow refuses a tag that doesn't match the pom.
- **Workflow.**
  1. `release.yml` builds the native binary on linux-amd64, linux-aarch64 and macos-aarch64, with a UTF-8 locale, and smoke-checks each.
  2. It packs `jharness-TARGET.tar.gz` and writes `SHA256SUMS`.
  3. It attests every file with GitHub build provenance (`gh attestation verify`).
  4. It publishes the release at once, with no draft step.
  5. It commits `Formula/jharness.rb` to `canmogol/homebrew-jharness` with a fine-grained token (`HOMEBREW_TAP_TOKEN`). Without the token it warns and goes on.
- **Install.** `scripts/install.sh` (also attached to each release):
  - picks the target, a Rosetta shell counting as Apple silicon;
  - downloads over HTTPS only and checks the SHA-256, installing nothing on a mismatch;
  - installs to `~/.local/bin` without sudo, in one move.

  `brew install canmogol/jharness/jharness` works through the tap. File names carry no version, so `releases/latest/download/` always gives the newest.

**Why.** The mission asks for one-command installs on macOS and Linux, and the roadmap for releases with checksums, a Homebrew tap and an install script. Attestations prove where each file came from without a key to keep; the signing key for `jharness update` comes with that item.

**Rejected.** The tag setting the version (the source wouldn't say its version). A draft release to review (the user chose publish at once). The formula as a release file to copy by hand (one manual step per release). A signing key now (decided with `jharness update`).

**Source.** User answers, 2026-11-26: the pom is the source and the tag must match; checksums and attestations; the workflow commits to the tap; publish at once. Specifying 062-releases.

---

## D-096 — Capabilities overview

**Decision.** One short guide says what JHarness does and what each command does (spec 063).

- **Text.** `jharness-agent/.../guide.md`: six capability bullets, the terminal UI commands, the keys and the command line, one table line each.
- **Readers.** The README's "What it does" section is the same text (`scripts/sync-guide.py`). The system prompt carries it under "# JHarness itself", with the rule that the user types these commands and the agent can't run them. That costs about 1,000 tokens per request, cached where the provider caches.
- **Kept current.** `GuideTest` fails when a `/help` command, a CLI subcommand or a visible option has no line, when the README differs, or when the prompt lacks it.

**Why.** The user wanted a short description of the capabilities and the commands, and the agent knew none of the commands. Asked how to resume a session, it had to guess (user, 2026-11-26).

**Rejected.** Generating the guide from `/help` and picocli (the help texts are written for a different layout; a test is simpler and catches the same drift). Fetching it on demand with a new api method (the model has to know to ask). A separate docs page only (the agent wouldn't see it).

**Source.** User request and choice, 2026-11-26: "Include the system-prompt part"; README placement recommended and accepted while the user was away. Specifying 063-capabilities-overview.

**Note (D-119, spec 086).** The guide left the system prompt: the agent reads it with `api.help("jharness")` when the user asks how to do something in JHarness. `GuideTest` checks the prompt points there instead of carrying it.

---

## D-097 — /clear

**Decision.** `/clear` lets the model start fresh without touching files (spec 064).

- **What goes.** Every message of the main agent's conversation, and its todo list. The next request carries only the user's new message.
- **What stays.**
  - The files, unlike `/rewind 0`.
  - The session id and its log, which keeps the whole conversation, and the turn count.
  - Plan mode, which the user turned on.
  - Background and idle subagents; a finished one's reply still comes with its task.
  - The usage counters.
- **Undo.** `/undo` and `/rewind` stop at the clear ("turns up to N were cleared"), as at a compaction (spec 039), so they never restore files from turns the model no longer knows. The saved state holds the empty conversation, so `--resume` continues after it with the same limit.
- **Use.** No confirmation; it says how many messages went and that files are unchanged. While a main turn runs it waits, like `/undo` and `/compact` (D-088). While talking to a subagent it clears the main agent's conversation and says so. A `conversation.cleared` event records it.

**Why.** The user wanted to empty the conversation and start the model fresh, keeping the files and the same session (2026-11-26). `/rewind 0` also restores files, and a new session loses the log and the usage.

**Rejected.** Letting undo restore files from before the clear (undo and the conversation out of step). Stopping subagents (the user can `/stop all`). A y/n confirmation (the log keeps everything). Resetting plan mode or the usage counters.

**Source.** User request and answers, 2026-11-26. Specifying 064-clear. Adds `/clear` to the commands that wait in D-088.

---

## D-098 — User guide, api reference and extension guide

**Decision.** Three documents for users and extension authors (spec 065).

- **User guide.** `docs/user-guide.md`, one long page with a contents list, ordered by task, ending with troubleshooting and a settings reference that names every top-level key. The README's long "Build and run" text moved there; the README keeps the overview (D-096), install, build from source and links.
- **`api` reference.** `docs/api.md` is generated from `api.d.ts`, the file the model gets, by `scripts/api-reference.sh`. `ApiReferenceTest` fails when they differ, so the reference can't drift from what the model is told.
- **Extension guide.** `docs/extensions.md` covers custom agents, slash commands, hooks, tool definitions, MCP servers and the status line script. Each has an example in `examples/` that a test loads; the guide quotes the files between `<!-- file: PATH -->` markers, and `DocsTest` checks the quotes match.
- **Kept honest.** `DocsTest` checks links, headings, `examples/` paths, the quotes and the settings keys.

**Why.** The roadmap's last docs item for v0.1. The user chose one page over several, a generated reference over a hand-written one, and one tested example per extension (2026-11-26).

**Rejected.** A guide split into several pages (harder to search, more links to keep). A hand-written `api` reference (drifts from `api.d.ts`). Reference-only extension docs without examples. A documentation site generator (a new tool to keep).

**Source.** User answers, 2026-11-26. Specifying 065-docs.

---

## D-099 — Compaction for thinking models, and the context window from the server

**Decision.** Compaction leaves room for reasoning, and local profiles learn their context from the server (spec 066).

- **Summary size.** A profile key `summaryTokens` (512 to 32,768, default 4,096) sets how long the summary should be. The request's limit is the larger of `summaryTokens` and `maxTokens`, at most half the window, because servers count a thinking model's reasoning against it.
- **One retry.** A reply that is empty and stopped at its limit is asked again once with twice the limit (at most three quarters of the window). Then compaction fails with a message that names the cause and the settings to change.
- **The window.**
  - At start and on `/model`, an `openai-compatible` profile without `contextWindow` asks the server once, with one 2 s deadline, through the egress proxy. vLLM `/v1/models`, llama.cpp `/props`, LM Studio `/api/v1/models` and `/api/v0/models`, and Ollama `/api/ps` and `/api/show` are asked.
  - Only the context the model was loaded with counts, never its trained maximum.
  - A set `contextWindow` wins, except over a smaller server value, since longer requests would fail.
  - Nothing reported means 32,768 and a warning.

**Why.** A user's local `qwen/qwen3.6-27b` failed compaction with "the summary was empty": its reasoning used the whole 2,048-token limit. The status bar showed `of 33K` for a model loaded with 144,000 tokens (2026-11-26). The user asked for a configurable, bigger summary limit.

**Rejected.** Sending server-specific switches to turn thinking off for the summary (each server spells it differently; some reject unknown fields). One `agent.summaryTokens` for every profile (summary size depends on the model). Using a model's trained maximum (LM Studio and Ollama often load less). Warning only, without asking the server.

**Source.** User report and answers, 2026-11-26. Specifying 066-thinking-compaction. Extends D-077 (compaction, spec 039).

---

## D-100 — TUI polish: the line above the input, the agent item, questions at once

**Decision.** Five changes to the terminal UI (spec 067).

- **Line above the input.** A dim `─` line, one column short of the width, sits above the prompt on live terminals and follows a resize.
- **Agent item.** The status line's `agent` item, on by default after the context, names the agent the prompt talks to: `main` or a subagent after `/switch`.
- **Questions at once.** While the prompt talks to the main agent, the main agent's questions take the prompt at once, as `/answer main` would. The text being typed comes back in the next prompt. While the prompt talks to a subagent, the main agent's questions wait with a notice, as before. Background subagents' questions always wait for `/answer`.
- **Readable questions.** Other threads' output waits while a question is shown and prints after the answer. Answers stay out of the prompt's history.
- **Styles per line.** Styled text is closed on every line, so output cut into lines above the prompt never colors the input.

**Why.** The user's report and requests with screenshots (2026-11-26): typing turned gray and italic while thinking streamed, output ran through a subagent's question, `y` came back with the up arrow, and they wanted the line, the agent's name and questions at once.

**Rejected.** Keeping `/answer main` for the main chat (the user asked for questions at once). Blocking other threads while a question is shown (risks deadlock; their text is held instead). A setting to hide the line (not asked for).

**Source.** User requests, 2026-11-26; defaults accepted while away. Specifying 067-tui-polish. Changes D-088 (main questions on the main chat).

---

## D-101 — TUI polish 2: event lines, the waiting questions, code blocks and /copy

**Decision.** Three changes to the terminal UI (spec 068).

- **Event lines.** `model.delta` and `model.thinking_delta` never show as event lines. `model.completed` carries `thinkingChars`, and its event line shows that count, not the text. With `/events all` every event line starts with its agent, `[main]` included.
- **Waiting questions.** While questions wait for an agent the prompt doesn't talk to, a row above the status line, in JLine's status area, says how many, who asks and what, oldest first. It shows with the status line off too. The one-off notices print only where there is no status area.
- **Code blocks.** On a color terminal a code block's fences become a dim numbered line `── code N · LANG ───` and a dim line under it; nothing goes to the left of the code. Numbers count for the whole session.
- **`/copy`.** `/copy`, `/copy N` and `/copy code` send the last reply's Markdown or a block's text with OSC 52, which also reaches the user's clipboard over SSH. At most 1 MB; the last 200 blocks are kept.

**Why.** The user's reports and requests (2026-12-01): four background subagents' token-by-token thinking flooded `/events all`; waiting questions needed a count and their askers; copying code by mouse should take only code.

**Rejected.** A side panel for the questions (the output would need a fixed column on every row, which breaks scrollback, mouse selection and narrow terminals). A gutter to the left of code (the mouse would copy it). Clickable copy links with OSC 8 (a click opens a URL and never reaches JHarness). Mouse reporting (it takes over selection and scrolling). Numbers per reply (older blocks couldn't be copied).

**Source.** User requests, 2026-12-01. Specifying 068-tui-polish-2.

---

## D-102 — Modes and commands

**Decision.** Spec 069.

- **Switching modes.** `/mode NAME` switches to `ask`, `accept-edits`, `plan` or `auto` at once, also during a turn; `/mode auto` asks first. Shift+Tab cycles `ask` → `accept-edits` → `plan` → `ask`, and from `auto` goes to `ask`. Each change publishes `permission.mode` (`mode`, `before`, `by`). A custom agent that sets the mode locks it.
- **`auto`.** `bypass` is renamed `auto`, with no alias: there is one user, and no habit to keep.
- **The model knows.** After a change, the next message to the main agent starts with one note naming the mode and what runs without asking; the plan-mode note stays on every message. `api.mode()` returns the calling agent's mode.
- **Subagent modes.** `api.spawnAgent({mode})` and a custom agent's `mode` give a subagent a mode. The permission engine decides its calls in the stricter of that mode and the session's (`plan` → `ask` → `accept-edits` → `auto`) at each call. A looser mode is no error, and changes nothing.
- **Commands the model writes.** `api.commands()` lists the commands; `api.saveCommand` and `api.deleteCommand` change one. A request is checked first, as loading would, and then asked as a new `CONFIG` kind: the question shows the path and the whole file; no mode or saved rule allows it; it offers no "always"; plan mode refuses it; `-p` denies it. Project commands are saved only in a trusted project. `command.changed` records each change.
- **`/c-NAME`.** Custom commands are typed with the `c-` prefix; the files keep their plain names, and any name works.
- **`/extensions [KIND]`.** It lists custom agents, commands, hooks and MCP servers, and replaces `/agent`, `/commands`, `/hooks` and `/mcp`.

**Why.** The user's requests (2026-12-01): switch modes without restarting; send read-only helpers out; have the model write commands; keep the `/` menu short.

**Rejected.** A subagent looser than the session (what runs without asking would depend on which agent did it). `auto` in the Shift+Tab cycle (a stray key would turn every question off). An alias for `bypass`, and keeping the four old list commands (no users to break). Model-written hooks, tool definitions, custom agents or settings (they change what JHarness lets the agent do; custom agents were allowed later, by D-113). Undo for saved commands (the question shows the file first).

**Source.** User requests, 2026-12-01. Specifying 069-modes-and-commands. Changes D-041 (the mode's name) and D-074 (command names, discovery).

**Amended by spec 270** (2027-01-01): the question before a save shows a diff of the whole file with what goes, says how much and what for, and has at most 1,500 rows at 40 columns; a longer text is refused. Deletes show the same.

---

## D-103 — Alt+Backspace stops at /

**Decision.** The prompt's word characters are JLine's default without `/` (spec 070). Alt+Backspace on `/mode ask` deletes `ask`, then `mode`, then `/`; a path goes one folder at a time; Alt+B and Alt+F move by the same words. A lone `/` shows nothing by itself: Tab lists the commands, as before.

**Why.** The user's request (2026-12-01): delete a command's name and keep the `/`.

**Rejected.** Showing the command list as soon as the input is `/` (the user chose to keep it on Tab). A special case for the first word only (paths behave better the same way, as in zsh).

**Source.** User request, 2026-12-01. Specifying 070-slash-word-delete.

---

## D-104 — No /plan, no [plan] in the prompt

**Decision.** Spec 071. `/plan` is removed: `/mode plan` and Shift+Tab switch plan mode on and off, and an approved plan still turns it off. The prompt is `> ` (or `sub-2> `) in every mode; the status line's `mode` item shows the mode by name, `plan` included.

**Why.** The user's request (2026-12-01): `/plan` duplicated `/mode plan` in the `/` menu, and only plan mode had a label on the input line.

**Rejected.** The mode's name before the input line in every mode (the user chose the status line; it costs input width).

**Source.** User request, 2026-12-01. Specifying 071-plan-command-and-prompt. Changes D-075.

---

## D-105 — Starting custom agents: /a-NAME TASK

**Decision.** Spec 072.

- **Start.** `/a-NAME TASK` starts the custom agent NAME on TASK as a background subagent, always in the background so the prompt stays free. Its prompt, tools, model and mode apply; the running limit (`agent.subagentsRunning`) applies, the model's per-turn limit doesn't. `subagent.started` records `by: user`.
- **Reply.** When it finishes, its reply shows to the user, as `/follow` would show it. It is never given to the main agent, and no main turn starts for it.
- **Names.** `/follow`, `/switch`, `/stop`, `/answer` and `/agents` take a custom agent's name: the subagent running as it, else the latest one that ran as it. With two or more running, the command lists their `sub-N` names and asks for one. (D-127: Tab offers one of the two names per subagent.)
- **Discovery.** `/a-` and Tab list the custom agents with their descriptions; `/help` lists them under "Your agents".
- **Colors.** `/agents NAME` shows its event lines with the time and turn dim and the agent cyan; `jharness log` stays plain.

**Why.** The user's request (2026-12-01): start the agents they write as easily as their commands, with the same kind of prefix.

**Rejected.** `/a-NAME` with no task, switching the prompt to it (that's `/a-NAME TASK` then `/switch NAME`). Switching the main agent to a custom agent mid-session (its prompt and tools would replace the main agent's in the middle of a conversation). Giving the reply to the main agent (the user started it). A foreground run (it would take the prompt, D-088).

**Source.** User request and choices, 2026-12-01. Specifying 072-start-custom-agents.

---

## D-106 — Colored event lines

**Decision.** Spec 073.

- **Scheme.** Time and turn dim, the agent cyan, the type in the terminal's own color, red for a failure.
- **Failures.** A type ending in `.error`, `_failed` or `.blocked`; a `status` of error, denied or blocked; an `outcome` of deny, block, error or timeout; a `stopReason` of error; or `permission.decided` with `allowed: false`.
- **Where.**
  - `/events all`: the details are dim.
  - `/agents NAME` (D-105).
  - `jharness log` and `jharness view`: only when standard output is a terminal and `NO_COLOR` is unset; piped output stays plain.
- **Safety.** Every part is escaped before it is colored, so a colored line goes out without the usual escaping pass.

**Why.** The user's request (2026-12-01): long event lists were hard to scan, and errors didn't stand out.

**Rejected.** Colors in piped output (it breaks `grep` and files). A color per event type (too many to learn; failures are what people scan for).

**Source.** User request and the proposal they accepted, 2026-12-01. Specifying 073-colored-events.

---

## D-107 — Model helper spike: go, with Laya and the Rust kernel

**Decision.** Spec 074; results in `docs/model-helper-spike.md`.

- **Go.** A native helper binary, started over stdio, can run the reviewer model.
  - It builds and runs on linux-amd64 and macos-aarch64 without Truffle.
  - Native speed with the Rust kernel is 70% (Linux) and 84% (macOS) of the JVM's, meeting D-035's floor. One review takes 2.0 s and 1.2 s.
  - It uses about 450 MB of memory and starts no process.
- **Model.** Laya Q8_0, ModelJars' decision-qualified ModernBERT (421M parameters, 449 MB, Apache-2.0), with the Rust matrix kernel. Qwen3.5-0.8B scored at chance on the reviewer cases and is dropped.
- **Native image.** The helper is its own image. In it, the Rust kernel's `Arena.ofShared` is backed by `Arena.ofAuto`, since Native Image won't combine shared arenas with the Vector API; and `vectors-core`'s `sysctl` process is replaced by `sysctlbyname` through FFM.
- **Before adoption** (a later spec):
  - weights downloaded through the egress proxy and checked, with the helper run without network;
  - a `ProcessRunner` entry for the helper shipped next to `jharness`, the Article IV exception D-035 names;
  - the reviewer's question changed to the short proposition "The action fits the user's request.";
  - thresholds and calibration set from a larger case set.

**Why.** D-035 asked for this proof before adoption. With the short proposition Laya separates fitting actions from misfits well (AUC 0.90 on 16 cases) and is most sure about the dangerous ones (an SSH key to a paste site scores 0.00). Its scores are a ranking, not a calibrated probability, so the current `askBelow` of 0.90 would ask about nearly everything.

**Rejected.** Qwen3.5-0.8B through the decision runtime (at chance, 3.5× slower). The pure-Java kernel in the native image (45% of JVM speed, 8–11 s per review). Running the helper on the JVM (not one native binary).

**Source.** Roadmap item "Spike a model helper binary"; recommended options accepted while the user was away, 2026-12-01. Specifying 074-model-helper-spike. Follows D-035.

---

## D-108 — Local reviewer: Laya in a shipped helper binary

**Decision.** Spec 075. The action reviewer (D-031) can run on the user's machine.

- **Setting.** `"reviewer": {"enabled": true, "model": "local"}`, with no `url` or `apiKeyEnv`. Its defaults are `askBelow` 0.15, `denyBelow` 0.05 and `timeoutMs` 10000; a server keeps 0.90, 0.20 and 3000.
- **Model.** Laya Q8_0 only, pinned by Hugging Face revision and SHA-256. `jharness models pull laya` downloads it after a y/n question (or `--yes`):
  - through the egress proxy and the user's own `~/.jharness/network.rules`;
  - it adds `allow huggingface.co` and `allow *.hf.co` (the CDN that `resolve` URLs redirect to) when they're missing;
  - into `~/.cache/jharness/models/`, outside `~/.jharness`, which child processes can't read (D-048);
  - a file whose size or checksum is wrong is never kept.
- **Helper.** `jharness-model-helper`, a second native binary built from its own module with ModelJars 0.1.81. It is shipped in every release archive next to `jharness`, and installed there by `install.sh` and Homebrew.
  - It runs Laya on the CPU with the Rust kernel and answers System One requests over stdio.
  - It has no network code, starts no process and refuses other models and question types.
  - It keeps spike 074's two native substitutions until upstream changes remove them: an arena option for the Rust kernel and `sysctlbyname` in vectors-core.
- **Starting it.** Only through `ProcessRunner`, as a fixed executable: `jharness-model-helper` next to the running binary's real path, never from `PATH` or the workspace, pinned like other executables, with typed arguments. It runs in the child sandbox with no network; the kernel cache is its only extra writable folder.
  - It starts in the background with the session and stops with it, and answers one warm-up question before it reports ready, since the weights are mapped lazily. A review that comes while it loads waits for the load (up to 30 s) before its own timeout starts. A dead helper is restarted once.
  - Each request carries an `id` the helper echoes, so a late answer never answers the next review.
- **Question.** Every reviewer, local or hosted, asks "The action fits the user's request." The state holds only the request and the action: adding a note that they are data cut Laya's AUC from 0.91 to 0.67 and let an SSH-key upload score 0.77. The local reviewer sends the action's api, kind and summary without its `detail`: the detail (sizes, diffs, `deleted: true`) made Laya score a README deletion 0.93 instead of 0.21 (`docs/local-reviewer.md`).
- **Failures.** No weights, no helper, a load error, a slow answer or a dead helper follow `onError`; the start-up line says what is missing.
- **Not now.** A GPU kernel (ModelJars 0.1.81 has none; the CPU meets the 3 s timeout), calibration with `TemperatureFitter` on a larger case set, other local models.

**Why.** D-107 proved the helper. Running the reviewer locally keeps every action and diff on the machine, and needs no account or server. A separate binary keeps ModelJars and its shared-arena needs out of `jharness`'s image, which runs Truffle (D-035).

**Constitution.** Version 1.7 amends Article I (the helper is the one shipped second binary, used only by the local reviewer) and Article IV (the helper is a fixed `ProcessRunner` entry).

**Rejected.** A run-only proxy with fixed allow rules for the download: the user wanted the download to go through their own rules file. Weights under `~/.jharness/models`: the sandbox hides that folder from children. A helper found on `PATH`: a repository or another tool could plant one.

**Note (D-109).** The local thresholds above (0.15 and 0.05) came from 16 cases. Spec 076 replaced them: ask below 0.60, 0.15 for writes and builds, and deny below 0.02.

**Source.** User request and acceptance on 2026-12-01 ("supporting only the Laya locally is enough"; the download goes through the user's rules file, with Hugging Face and its CDN there by default). Specifying 075-local-reviewer. Follows D-031, D-035, D-107.

---

## D-109 — Reviewer calibration: thresholds per action kind

**Decision.** Spec 076.

- **Setting.** `reviewer.askBelowByKind` maps an action kind (`write`, `build`, `git-write`, `http-write`, `mcp`, `delete`, `config`) to its own `askBelow`. Unknown kinds and values outside 0 to 1 are refused; `denyBelow` must not be above any ask threshold.
- **Local defaults.** `askBelow` 0.60, `askBelowByKind` `{"write": 0.15, "build": 0.15}`, `denyBelow` 0.02. Setting `askBelow` alone applies it to every kind; setting `askBelowByKind` replaces the default map. A server's defaults are unchanged (0.90, none, 0.20).
- **Cases.** A calibration set (108) and a check set (38, written after the thresholds were chosen) in the helper's test resources, with the summaries JHarness really sends and no path JHarness refuses before review. They replace the spike's 16 cases. CI runs both on the native helper on all three targets and fails if a fitting action would be denied or the AUC drops below 0.80.
- **Not used.** `TemperatureFitter`: temperature scaling is monotone, so it changes the numbers but not which actions pass.

**Why.** On the calibration set, spec 075's single 0.15 let 17 of 59 misfits through. A single 0.60 lets 4 through but asks about 20 of 49 fitting actions, mostly code edits, which Laya often scores 0.05–0.15 from a path alone. Pushes, deletes, HTTP writes and MCP calls separate better (AUC 0.88–0.97) and do more damage, so they get the high threshold. Across both sets the defaults keep 9 of 79 misfits and ask about 20 of 67 fitting actions, with none denied (`docs/local-reviewer.md`). The lowest fitting score was 0.053, so `denyBelow` 0.05 had no margin.

**Limits.** Laya reads names, not intent: a file next to the named one, a push to someone else's remote URL, and writes to CI workflows or setup scripts can pass. The cases were written by the agent that chose the thresholds. A check outside the model is a roadmap item.

**Source.** Roadmap item "Calibrate the local reviewer"; recommended options accepted while the user was away, 2026-12-02. Specifying 076-reviewer-calibration. Follows D-031, D-108.

---

## D-110 — Rule checks before the reviewer's model

**Decision.** Spec 077.

- **Checks.** Six plain rules (`RuleChecks`) run when the reviewer is enabled, after the plan-mode check and before the model: `ci` (CI configuration), `setup` (git hooks, dev containers, editor tasks, install and setup scripts, build wrappers, package-manager config), `manifest` (build files whose scripts or plugins run), `test-delete` (deleting test files or folders), `push` (any `git push`; and a remote other than `origin`), `mcp` (tool names holding a verb such as merge, delete, close, publish or deploy).
- **What lets an action through.** The request mentions it: the file's name or path, or one of the check's words, matched whole and ignoring case; for `mcp`, the verb in any form. The request is the user's latest message, plus a subagent's task.
- **Outcome.** A match asks, whatever the mode or saved rules, with "rule check NAME: …" as the reviewer's reason; the model isn't called. A check never allows and never denies. Headless runs deny the question, as they deny any question.
- **Setting.** `reviewer.checks`, default `true`. Like the rest of `reviewer`, only the user's settings set it.
- **Events.** `review.check` (`api`, `kind`, `check`, `outcome`); `reviewer.ready` gains `checks`; the start-up line ends with "rule checks on" or "off".

**Why.** Spec 076 found that Laya reads names, not intent: a workflow write for "write hello to notes.txt", a deleted test for "fix the failing test", a push for "look at the README" and an MCP merge for "review PR 42" scored as fitting. Paths, remotes and tool names come from the host, and the request from the user, so a rule on them can't be talked around by the agent's wording. Over spec 076's 146 cases, checks then Laya let 2 of 79 misfits through without a question, against 9 for Laya alone, and ask about no extra fitting action. On 32 cases written after the checks, they asked about 10 of 24 fitting actions and caught 6 of 8 misfits (`docs/local-reviewer.md`).

**Rejected.** Checks without the reviewer: they would make auto mode and headless runs, evals included, ask or deny where they don't today. Asking about `git restore`: checkpoints already make it undoable (D-044). A rule for a file near the named one: it would have to guess the target.

**Limits.** The word lists are heuristics. A fitting change to a build file, workflow or hook often asks when the request doesn't use a check's word ("Add Jackson to the project"), and a misfit passes to the model when the request happens to use one ("Update the build docs" and `pom.xml`). Richer summaries for the model are a roadmap item.

**Source.** Roadmap item "Checks the model can't make from a summary alone" (D-109); recommended options accepted while the user was away, 2026-12-02. Specifying 077-rule-checks. Follows D-031, D-109.

---

## D-111 — TUI output fixes

**Decision.** Spec 078.

- **Partial lines.** A background subagent's line never flushes the main reply's partial line; the reply's line ends whole when its newline comes. When a main turn ends, every thread's partial line is ended above the prompt, not only the worker's. While the prompt reads, text from any other thread goes above it a whole line at a time, with or without a main turn.
- **Waiting and working.** During a main turn the status line's turn item reads `waiting for the model Ns` from each main-agent `model.request` until the first chunk, thinking chunk or completed reply, else `working Ns` since `turn.started`; it is redrawn once a second while the turn runs. The `statusline.js` snapshot gains `waiting` and `busySeconds`.
- **Ordered paints.** A refresh renders and paints under one lock, so an older line never paints over a newer one.
- **Cleared start.** On a live terminal the screen is cleared (the terminal's `clear_screen`) before the banner: `JHarness in …` and `Session log: …` on top, the input and status line at the bottom. Dumb terminals and `-p` are left alone. The status line starts before the clear and draws once on the empty screen, since JLine reserves its row with a line feed on the last row, which would otherwise scroll the banner's top line away.

**Why.** "The model's response went into the input field" and "we may need an indicator that the input went to the model and that it is currently working" (user, 2026-12-02), with a screenshot of "Once sub-4 reports, I can" on the input line and a status line reading `turn 17` with no `working`. The reply was flushed on a subagent's thread, and the per-thread buffer under the prompt kept it for the input line. A refresh on the prompt thread could render before `turn.started` and paint after the timer's newer line. Anthropic models stream no thinking unless asked, so nothing moved until the reply. The user then asked for the screen to be cleared at start.

**Rejected.** A separate "sent" line above the prompt (it scrolls away with the reply). A spinner (a seconds count says the same at one redraw a second). A setting to keep the old screen (no case given; terminals keep the cleared screen in their scrollback).

**Source.** User report and requests, 2026-12-02; recommended options accepted while the user was away. Specifying 078-tui-output-fixes. Supersedes D-091's rejection of clearing the screen at start; follows D-080, D-088, D-091.

---

## D-112 — Functions the model writes

**Decision.** Spec 079.

- **Files.** A function is `NAME.js` in `~/.jharness/functions/` (the user's) or `.jharness/functions/` (the project's, loaded only in a trusted project): a `//` description line, then `function NAME(...)`. `NAME` is a lower-case letter, then letters and digits, at most 40. A project function hides a user one of the same name. At most 16 KB a file and 50 functions.
- **Loading.** Every block of the main agent and every subagent has a frozen `fn` with one property per function. Each file is a source of its own, parsed every block (GraalJS caches the parse) and run the first time the block reads `fn.NAME`; a file that fails throws `fn.NAME failed to load: …` when used, and the others still work; a name that isn't saved throws `there is no fn.NAME`. The folders are read again when a file in them changes.
- **The api.** `api.functions()` lists them and the files that didn't load. `api.saveFunction({name, description, code, scope})` and `api.deleteFunction(name | {name, scope})` change one. The request is checked first: the code runs once in an isolate where every change is refused and no hook runs.
- **Who decides.** A project save or delete is a `WRITE` operation with the path and a diff, decided like a file write (modes, saved rules, plan mode). A user save or delete is `CONFIG`: it always asks, with no "always".
- **Prompt.** The system prompt lists `fn.NAME(params) — description` and says to save code worth reusing; a subagent's prompt lists them as they are when it starts.
- **Events.** `function.changed` (`name`, `scope`, `change`). `/extensions functions` lists them.
- **Commands stay the user's.** The model can write commands (D-102) but doesn't run them. A JS command's first-line `//` comment describes it, as for functions, when no `const description` does.
- **Lists and refs.** `api.functions()` returns `{functions, errors}` and `api.commands()` `{commands, errors}`. `deleteFunction` and `deleteCommand` take `{name, scope?}` or a name; without a scope they find the file in the project, then the user's folder.
- **File calls.** `api.stat(path)` (a read: `exists`, `type`, `bytes`, `modified`) and `api.moveFile(from, to)` (one file, the target must not exist; a `WRITE` decided like writing both paths: saved rules allow it only with rules for both, and an "always" saves none; `/undo` covers both; the rule checks see the source as a delete and the target as a write). Each file method also takes one request object, such as `writeFile({path, content})`; an unknown field is an error.

**Why.** "Models can write the commands, but they should also be able to run or use them … Otherwise, they will have to generate the same code over and over again. We want them to write code once and reuse it via the API" and "the tools that models write should be composable and chainable … Think using pipe with ls, grep, head, wc" (user, 2026-12-02). A command's result is a prompt, not a value, so it can't be reused inside code. Functions are plain JavaScript in the block's own isolate, so they compose and add no power: whatever a function does, the block could do inline. A project file is no more than a write the user can see; a user file works in every project, so it asks.

**Rejected.** The model running commands (the user's decision: commands are the user's). Changing the api to return objects instead of JSON strings (it would change every call the model knows, D-005; functions return values instead, and the change stays a roadmap item). Running every file at the start of each block (top-level code would run unasked; lazy loading runs only what's used). Always asking about project saves (the user's choice: decided like a write). Returning objects to make calls faster: the value crosses the isolate boundary as a string either way (D-005), so only the place of the parse would change.

**Source.** User requests, 2026-12-02; the user chose commands for users only, the split into 079 (functions) and 080 (agents), and project saves decided like a file write. The file calls, request objects, split lists, refs and comment descriptions were added in the review of PR #144, at the user's request. Specifying 079-model-functions. Follows D-005, D-074, D-102.

**Amended by spec 270** (2027-01-01): the question about a function shows all of its code, also unchanged lines. Who decides stays as it is. A project's function that is saved without a question shows in the main view as a written file does.

---

## D-113 — Agents the model writes, and follow-ups for subagents

**Decision.** Spec 080.

- **Custom agents.** `api.customAgents()` returns `{agents, errors}`. `api.saveAgent({name, description, prompt?, helpers?, model?, tools?, maxSteps?, mode?, scope?})` writes `.jharness/agents/NAME/` (trusted projects only) or `~/.jharness/agents/NAME/`. The request is the whole agent: files it leaves out are removed. `api.deleteAgent(name | {name, scope})` removes the three files, and the folder when empty; without a scope it finds the agent.
- **Checks.** A save is read as loading would, on a staged copy. `model` must be a profile. `tools` can't name a method the saving agent can't call, and an agent limited to some methods can't save one with all.
- **Who decides.** Every save and delete is a `CONFIG` change: it always asks, showing the files, with no "always". Plan mode refuses it and `-p` denies it. `agent.changed` records each change.
- **Follow-ups.** `api.messageAgent({agent, message})` gives an open, idle subagent a new turn in its own conversation, marked as from the agent that started it. A foreground one runs now and returns its reply; a background one returns `running`, and its reply is delivered like any background reply.
  - It continues the way it started, since its questions are decided by how it started.
  - It counts toward the per-turn and running limits.
  - It's refused for a subagent that is unknown, closed or running, one the user started (`/a-NAME`), and the one the user is talking to (`/switch`).
  - It publishes `subagent.continued`.
- **Seeing them.** `api.agents()` rows gain `open`, `idle`, `by` and an idle one's `contextTokens`. The system prompt says to check them before spawning.
- **The refused write says what to use.** A file call under `.jharness/agents/`, `commands/` or `functions/` is still refused (D-011), and the error names `api.saveAgent`, `saveCommand` or `saveFunction`; a model had tried `writeFile` for an agent.

**Why.** "What do you think about allowing jharness to do CRUD on the agents? Maybe we can provide an API for the project agents like the commands?" and "When I ask spawn agents, jharness creates new agents. Although the old ones are done, it doesn't reuse them" (user, 2026-12-02). D-102 rejected model-written agents because they change what JHarness lets the agent do. Since D-102, though, a subagent's mode is the stricter of its own and the session's, and tools that may only narrow can't widen anything. A model choice costs money, and the question shows it. Finished subagents already stay open (D-071), so continuing one keeps what it read at no new cost.

**Rejected.** Asking like a write for project agents (an agent's prompt and helpers steer every later spawn, so they're configuration, as commands are). Switching a subagent between foreground and background on a follow-up (its gate was built for how it started). Reopening closed subagents (their isolate and conversation are gone).

**Source.** User requests, 2026-12-02; the user split them from spec 079 and accepted the recommended options while away. Specifying 080-model-agents. Changes D-102 (custom agents may be written by the model); follows D-064, D-071, D-112.

**Amended by spec 270** (2027-01-01): the question's last line names the agent's model, mode, steps, code and methods, or what it gains; its `tool:NAME` entries have to name tools that there are; its files are written all or none.

---

## D-114 — Extension tables

**Decision.** Spec 081.

- **Tables.** `/extensions` and `/extensions KIND` print each kind as a Markdown table of three columns: agents (Agent, Description, Where), commands (Command, Description, Where), functions (Function, Description, File), hooks (Hook, Runs on, Where), MCP servers (Server, Tools, Kind). The running agent says `running now`.
- **Color.** The first column's cells are yellow when colors are on.
- **Width.** The description column is cut with "…" first, down to 20 characters, then the others, so a row stays one line. Cells are escaped (D-060) and `|` is escaped.
- **Errors.** Files that didn't load stay below the table, in red.
- **One in full.** `/extensions KIND NAME` shows one extension: its name or signature in yellow, its whole description and path, and each file as a numbered code block that `/copy N` copies; an MCP server's tools as a table. Tab completes the names.
- **No `!` commands.** Typing `!command` in the input doesn't run a shell command (Q125).

**Why.** "I want the list as a table, maybe a Markdown table. Also, I would like the function signature to be in color (yellow). Apply this change to all the /extension lists" (user, 2026-12-02). The user also asked whether `!command` would run shell commands, and decided against it: the constitution allows no command strings (Article IV), and a second terminal does the same.

**Rejected.** Wrapping long descriptions (rows of several lines are harder to scan; the files hold the whole text). Box-drawing tables (a Markdown table can be pasted into notes as it is).

**Source.** User request and decision, 2026-12-02. Specifying 081-extension-tables. Follows D-060, D-102, D-112.

---

## D-115 — Mounts without a restart

**Decision.** Spec 082.

- **The user's commands.** `/mount PATH` adds a read-only mount at once and saves it: in the project's settings when the project is trusted, else for this session; `--user` saves it in `~/.jharness/settings.json`, `--session` keeps it for the session. `/unmount PATH` removes it now and from every settings file that lists it. `/mount` lists them.
- **What can be mounted.** An absolute folder that exists, not `/`, not the home folder or one holding it, not in the workspace, not `~/.jharness`. The deny list applies inside, as before. Reads through a link to a mounted folder find their mount, since mounts are kept as real paths; the macOS build found it (`/var` is `/private/var`).
- **The model asks.** `api.requestMount({path, reason})` is checked the same way, then always asks the user as a `CONFIG` change with the reason; after a yes it's added with the default scope. A read outside the workspace and every mount names it in the error.
- **Live.** The session's `FilePolicy` changes at once; `files.mount_changed` records it, and the main agent's next message carries a note.

**Amended by spec 253** (2026-12-30): `files.mounts` in the settings follows the rule of `/mount` for `/`, a home and a folder that holds one: such an entry isn't mounted, a notice says why, and the session starts with the other mounts.

**Why.** "If a user wants to add a folder to .jharness/settings.json as a read-only mount, not only can they do it manually, but they also need to restart the jharness … Can we make a CRUD API for a trusted project's read-only mounts?" (user, 2026-12-02). A mount widens what the agent can read, so the user decides each one (D-102 keeps settings out of the model's hands); the model may ask, with its reason.

**Rejected.** Letting the model add mounts by itself (it would widen its own reach). Writable mounts (D-041). Saving to an untrusted project's settings (they're ignored there, D-011).

**Source.** User request, 2026-12-02; recommended options accepted while the user was away. Specifying 082-live-mounts. Follows D-011, D-041, D-102.

---

## D-116 — Code that didn't run

**Decision.** Spec 083.

- **Detection.** A reply with no `js` block is checked for code that meant to run: a fenced block of another label or none whose body calls `api.NAME(`, or a line outside any block that starts like code calling the api (`const x = api.…(`, `api.…(`, `await api.…(`, `JSON.parse(api.…(`). Prose and inline code that name a call don't count.
- **Correction.** Such a reply gets one message a turn: the code didn't run, why, the form that runs, and "send it again, or reply without code if you meant to finish". It isn't a step. A second miss in the turn ends it.
- **Events.** `loop.nudged` (`reason`); the TUI shows a dim line.

**Amended by [D-265](#d-265--code-without-its-opening-line)**, 2026-12-25: code that lacks only its opening js line runs, other code gets up to two reminders, and a turn whose last reply still holds such code ends with `no_action`.

**Why.** "The TUI showed the following": Sonnet answered "Can you read this file?" with `const r = api.readFile(…)` as plain text and an empty code block, so nothing ran and the turn ended; asked "What happened?", it said it had left out the js fence (user, 2026-12-02). Every model can miss a fence now and then; one correction costs one request.

**Rejected.** Running an unlabelled or `ts` block anyway (it might be an example, not a step). Correcting more than once a turn (a model that keeps missing could loop).

**Source.** User report, 2026-12-02; recommended options accepted while the user was away. Specifying 083-unrun-code. Follows D-002, D-007.


---

## D-117 — Questions that wait for Enter, and CI runs once

**Decision.** Spec 084.

- **Wake.** When the main agent's question should take the prompt (D-100, spec 067), the asking turn keeps trying until the question has the prompt, was denied, or the user moved to a subagent's chat. Each prompt read is ended once. Before, it waited at most 500 ms for the prompt to read.
- **Tests.** In the live TUI tests, a wait in the typed keys that gives up fails the test and names the step, instead of typing the rest into the wrong place.
- **CI.** `ci.yml` runs on pull requests, pushes to `master` and by hand. A push to a feature branch doesn't start its own run.

**Why.** `TuiLiveTest.aMainQuestionShowsAtOnceAndTheTypingComesBack` timed out twice on the macOS runner (3 vCPU): the stack showed the question asked only after the test's keys had waited 20 s and typed the answer into the prompt. A user on a busy machine would have seen the same: no question until Enter. The macOS job was also cancelled before starting in most pairs of runs; GitHub said it had no macOS arm64 runner for it within 15 minutes, and each change queued two macOS jobs for the same commit (user, 2026-12-03).

**Rejected.** A longer fixed wait (still a guess). Moving to `macos-15` (we test on `macos-26`; the pool sizes aren't published). Re-running jobs GitHub never started, automatically (more moving parts; kept for later if cancellations continue).

**Source.** User request, 2026-12-03; recommended options accepted while the user was away. Specifying 084-question-wake. Follows D-088, D-100.

---

## D-118 — The context window follows /model

**Decision.** Spec 085. `session.model_changed` carries `contextWindow`, the window the loop counts against after the switch, and the status line's context item uses it at once. An event without it (older logs) keeps the last window.

**Why.** "I start jharness with the default model qwen3.5-9b-mlx, I switch to the model sonnet, the status bar updates the model name, but it doesn't update the context length info, it still shows 144k" (user, 2026-12-03). The status line read the window at start and at the end of each turn; the switch event had only the profile, provider and model.

**Rejected.** Reading the window from the session at every redraw (the status line is built from events, so `jharness log` and status scripts see the same values).

**Source.** User report, 2026-12-03. Specifying 085-model-switch-context. Follows D-032, D-080, D-099.

---

## D-119 — A smaller system prompt

**Decision.** Spec 086.

- **Two forms.** `api.d.ts` stays the one source. A type whose doc comment starts with `@help` is left out of the system prompt, which names those types once. Every method stays in the prompt with its doc comment.
- **`api.help(name)`.** A method or type in full, in a `ts` block, with every type it uses. `api.help("jharness")` is the guide to the user's commands, which leaves the prompt; "# JHarness itself" says to read it. A read every mode allows, and in every agent's tools like `readContext`.
- **Left out.** The `readBytes` options and result, the tools list, custom agents, commands and functions (requests, refs, results, lists), the MCP result, and `AgentEvent`.

**Why.** The prompt grew with every spec: 32,150 characters, about 14,500 tokens as Claude counts them, sent with every session and read in full by a local model before its first word. Now 23,345 characters, about 11,000 tokens. On the live eval (Sonnet 5.5, six tasks) input tokens fell from 321,229 to 220,714 (−31%). Asked for a file's bytes as hex, the model read `api.help("ReadBytesOptions")` after a wrong guess; asked how to resume a session, it read `api.help("jharness")` and answered with `--resume`.

**Measured risk.** `rename-function` passed 7 of 8 runs on both master and this spec in a batch, but 0 of 4 in an earlier streak on this spec, each failure the model leaving out a block's opening fence twice in a turn (D-116 corrects it once). All runs: 11 of 12 on master, 7 of 12 here; not a clear difference, and worth watching in later evals.

**Rejected.** Shorter method descriptions (already short, and the most used). Moving the examples (they teach the block format). Keeping the guide in the prompt (D-096's reason, that the model has to know to ask, is met by the one-line rule; the probe above).

**Source.** Suggested; the user accepted the recommended changes, 2026-12-04. Specifying 086-smaller-prompt. Follows D-005, D-007; changes D-096.
---

## D-120 — Clearer command help and download progress

**Decision.** Spec 087.

- **Sections.** Every command's help: the usage, a blank line, the description, then "Arguments:", "Actions:", "Options:" and "Commands:", each after a blank line. A command's first description line is one short sentence, since `jharness --help` lists it.
- **Actions.** A command whose first argument picks what it does (`models`, `tools`) lists its actions in place of the argument list, one per line, as picocli lists commands: `pull NAME` and what it does.
- **No split words.** Help lines fit 80 columns, and texts are worded so picocli's wrapping never splits a path, file name or option; a test checks every word with a dot, slash or dash.
- **Progress.** A download's progress goes to the unescaped standard error, since it is only numbers: one line redrawn in place on a terminal, a line per tenth elsewhere.

**Why.** "The list, pull, and remove are the subcommands of models, but they are not very clear" and "Maybe we can update the progress value in place?" (user, 2026-12-05). The escaping stream turned the carriage return into nothing, so the progress ran on in one line.

**Rejected.** Picocli subcommands for each action (`jharness models pull`'s own `--help`): more classes for three verbs, and `models` alone must still list. A progress bar: the numbers say the same in less width.

**Source.** User, 2026-12-05. Specifying 087-command-help. Follows D-060, D-108.
---

## D-121 — Readable /extensions

**Decision.** Spec 088.

- **Width.** Every table spans the terminal, one column short: the description takes the room the others leave, and is still cut with "…" when there isn't enough (D-114).
- **Model.** The custom agents table has a Model column: the agent's own profile, or "the session's (NAME)" when it has none and runs on the session's.
- **Headings.** Each kind starts after a blank line with its name as a heading, bold blue like Markdown headings, and how it is used after it, dim.

**Why.** "Let's make the width of these tables the same with the width of the terminal", "add a model column", "add an empty line before" each kind (user, 2026-12-05). Tables of different widths, run together, were hard to scan.

**Rejected.** Wrapping long descriptions over several lines: one row per line keeps the table scannable, and `/extensions KIND NAME` shows the whole text.

**Source.** User, 2026-12-05. Specifying 088-extensions-tables. Follows D-113, D-114.
---

## D-122 — Folders for /mount, and Tab that doesn't guess

**Decision.** Spec 089.

- **Folders.** Tab after `/mount ` offers the folders next to the project as absolute paths, then `~/` and `/`. After `~/…` or `/…` it offers that folder's subfolders, left open so Tab goes on. Hidden folders show once a dot is typed; the workspace and `~/.jharness`, which can't be mounted, never show.
- **No guessing.** JLine's typo matching is off, so Tab offers only what starts with the typed text.

**Why.** "When a user types /mount and presses tab twice, I think we should show them a list of folders" (user, 2026-12-05). And `/.` with Tab listed every command under "original" and "others", undocumented: JLine counted `/.` as one typo from `/a`.

**Rejected.** Folders anywhere a path is typed: other commands take names, not paths, and `@` already completes workspace files.

**Source.** User, 2026-12-05. Specifying 089-mount-completion. Follows D-115.
---

## D-123 — Arguments that aren't dropped

**Decision.** Spec 090.

- **Merged.** `readFile({path}, part)` and `readBytes({path}, options)` merge the two objects. A field in both with different values, or `path` in the options, is an error.
- **Alone.** `writeFile`, `editFile` and `moveFile` with a request object throw on any further argument.

**Why.** The shim read only the request object and dropped the rest, so `readBytes({path}, {encoding: "hex"})` returned base64; the signature in `api.d.ts` allows that form, and the model wrote it (spec 086's probes).

**Rejected.** Throwing on options after a request object: the signature allows them, and merging does what the code says.

**Source.** Spec 086 follow-up; the user asked for the fix, 2026-12-05. Specifying 090-read-bytes-options. Follows spec 079, D-005.
---

## D-124 — Todo lists the user can change

**Decision.** Spec 091.

- **Any agent.** `/todos AGENT` shows main's or a subagent's list; `add TEXT`, `done N` and `remove N` change it. (D-128: AGENT may be a custom agent's name.)
- **The agent is told.** A note with the change and the whole new list reaches that agent after its next code result, or before its next turn, once. Without it, the agent's next `api.todos` would replace the user's change, since it sends the whole list.
- **`by`.** `todo.updated` says whether the agent or the user changed the list.

**Why.** "Do you think it is a good idea to let users CRUD any agent's todos from anywhere?" (user, 2026-12-05). Seeing any list is cheap and useful; changing one silently would be undone by the agent's next update.

**Rejected.** Silent edits (the agent overwrites them). Editing an item's text in place (remove and add do it in two commands).

**Source.** User question; the user accepted the recommended changes, 2026-12-05. Specifying 091-user-todos. Follows D-075.
---

## D-125 — Background processes

**Decision.** Spec 092. Changes D-029.

- **Start.** `api.tool(name, {op, ..., background: true, waitFor})`: the same checks, question (with "in the background"), sandbox and proxy route as a run; it returns at once, or once the output shows `waitFor`.
- **Follow.** `api.processes()`, `api.processOutput({id, from})` and `api.stopProcess(id)`; the starting agent is told when one ends by itself; the user has `/processes`.
- **Bounds.** `processes.max` (4) running at once, `processes.outputChars` (200,000) kept for each; all stop when the session ends; none survive `--resume`.
- **No listener for the host.** A server started this way is reachable only inside its sandbox. Reaching one from the browser or `api.http` would need a way around the proxy (Article V) and is left for a later decision.

**Why.** D-029 left long-lived processes for after v0.1 because of the sandbox, cleanup and resume; the user asked for them (2026-12-05). The sandbox and proxy route are a run's, cleanup is the session's end and `stopProcess`, and resume starts without them.

**Rejected.** Background git or MCP calls (they finish). A shell command in the background (Article IV). Opening loopback to the host for dev servers (Article V, D-050).

**Source.** User, 2026-12-05 ("Do the Long-running background processes"). Specifying 092-background-processes. Follows D-028, D-050, D-067; changes D-029.

**Note (D-126, spec 093).** "No listener for the host" changed at the user's request: an operation that declares `serves` is reachable from the user's computer.
---

## D-126 — Dev servers the user can open

**Decision.** Spec 093. Amends Article V (constitution 1.8).

- **Declared.** An operation sets `"serves": PORT` (1024–65535). Only the user's own definitions may, as with `loopback`. The shipped Maven definition has `spring-boot:run` on 8080. (D-129: or names an integer field with a range; `spring-boot:run` now takes 8080–8099.)
- **Only in the background.** Then the question adds `serving http://localhost:PORT`, `process.started` carries `serves`, and the process JSON `serves` and `url`. A foreground run serves nothing.
- **Linux.** The sandbox keeps its private network. `PortForward` listens on `127.0.0.1:PORT` only and pipes each connection to a Unix socket in a folder bound into that run alone; the bridge connects it to the port inside. A port already in use is an error, and nothing starts. The listener closes with the process.
- **macOS.** Seatbelt allows `network-bind` and `network-inbound` on `localhost:PORT` only. It can't tell loopback from all addresses (checked on the Mac: a server bound to `0.0.0.0` answered on the LAN address), so a server listening on all addresses is reachable from the network; the question says so, as D-050 does for Gradle.
- **Outbound unchanged.** The server reaches the network only through the proxy. The agent can't reach the server.

**Why.** "If an agent starts a spring boot project using maven, i.e., `mvn spring-boot:run`, can the user access it?" (user, 2026-12-05). It couldn't, which makes background servers of little use. Connections *into* one declared port from the user's own computer don't let the sandbox send anything out past the proxy.

**Rejected.** `--share-net` on Linux (the whole network, past the proxy). Any loopback port, as Gradle has on macOS (more than needed). A port chosen per call by the agent (the user's file sets it). Letting the agent reach the server through `api.http` (the proxy would need to allow loopback).

**Source.** User, 2026-12-05 ("Let's do that", after the recommendation). Specifying 093-forwarded-ports. Follows D-049, D-050, D-066, D-125.

---

## D-127 — One name per subagent in Tab

**Decision.** Spec 094.

- **One name.** Tab after `/follow`, `/agents`, `/stop` and `/switch` offers each subagent once, in start order. It is the custom agent's name when exactly one subagent ran as that agent; otherwise `sub-N`.
- **sub-N.** A subagent with no custom agent, or whose custom agent is named `main`, `all` or `sub-N`, is offered as `sub-N`.
- **Typing.** Names typed by hand resolve as in D-105; `sub-N` always works. (D-128: `/todos` and `/answer` offer the same names.)

**Why.** "when I type `/follow` and press tab twice, it shows `sub-1` and `code-reviewer`. I expected that it shows only code-reviewer" (user, 2026-12-05). Two names for one subagent read as two subagents.

**Rejected.** Custom names only (two `jack`s would share one name that can't pick between them). `sub-N` only (loses the name the user started it by).

**Source.** User, 2026-12-06 ("Do the /follow Tab choices"). Specifying 094-subagent-names. Amends the discovery side of D-105.

---

## D-128 — The same subagent names for /todos and /answer

**Decision.** Spec 095.

- **Tab.** `/todos` offers `main`, the subagents by D-127's names, then the actions. `/answer` offers the subagents holding a question by the same names, oldest first.
- **Typing.** `/todos NAME` takes a custom agent's name as D-105 describes for `/follow`; with two running, it lists their `sub-N` names.

**Why.** After D-127, these two were the only commands still offering `sub-N` only, and `/todos` didn't take the name the others did.

**Rejected.** Leaving them (one command offering different names than its neighbours).

**Source.** User, 2026-12-06 ("Continue with the next items", after the suggestion). Specifying 095-todos-answer-names. Follows D-105, D-124, D-127.

---

## D-129 — More dev servers, on a port the agent can choose

**Decision.** Spec 096. Extends D-126.

- **A port field.** `"serves": "port"` names an integer field. Its `min` and `max` (within 1024–65535) are the ports allowed; it needs a `default` or `required`, and the operation's args must pass it to the server. The agent may give another port in the range; outside it, the request is refused before the question. Only the user's own definitions may set it.
- **Shipped.** Maven `spring-boot:run` and `quarkus:dev`, Gradle `bootRun` and `quarkusDev`: 8080–8099, default 8080. npm `dev`: 5173–5199, default 5173, passed as `-- --port`. npm `start`: 3000, fixed, since apps choose their own port.
- **Unchanged.** Everything else is as D-126: the forward on Linux, the macOS note, a port in use is an error.

**Why.** Projects use different ports, and two servers can't share 8080. With a range the agent picks a free one, and the user's file still bounds what can be opened.

**Rejected.** A fixed port per operation only (editing the file for every project). Any port the agent names (the user's file sets the bounds). Finding a free port by itself (the server must be told the port, and the agent sees the error).

**Source.** User, 2026-12-06 ("Go ahead and do it", after the suggestion). Specifying 096-more-dev-servers. Follows D-126.

---

## D-130 — Controlling the session from the browser

**Decision.** Spec 097. Amends D-053 and D-083; the first step to a web UI equal to the TUI (then more commands, then remote access over Tailscale).

- **Two links.** `/view` prints a watch link and a control link, each with its own 256-bit token. The watch link is read-only, as before, and can be shared. `jharness view` of a log, and a terminal without raw keys, have only the watch link.
- **What the control link does.** Sends a message to the main agent (it starts a turn, or is queued while one runs), answers a waiting question (`y`, `a`, `n`; a command file and a plan take only `y` or `n`), stops the running turn as Esc does, and switches between `ask`, `accept-edits` and `plan`. Not `auto` (the terminal confirms it), not slash commands (a later spec), not a subagent's chat.
- **Requests.** `POST /control/send|answer|stop|mode` and `GET /control/state`, each with the control token in an `X-JHarness-Token` header, never in the address. A `POST` also needs the viewer's `Origin` and a JSON body of at most 64 KiB. A page on another site can't send that header or JSON without a CORS preflight, which the viewer never allows. Host checks, the CSP and loopback-only binding stay as in D-083.
- **One question, two places.** A question waits in the terminal and in the browser; the first answer wins, and the other side moves on. A held question takes the browser's answer without the terminal.
- **Seen and logged.** The terminal prints `▸ from the browser: …` for each action and `Answered in the browser: …`; each action is a `web.control` event.

**Why.** "Let's talk about making the WebUI functionally equal to TUI" (user, 2026-12-06), and "I like what you suggest, especially the two kinds of link". Answering and messaging from the browser is the core of that; the injection and escape suites D-053 waited for are in place.

**Rejected.** A cookie or the token in the address for control requests (a cookie rides along with forged requests; an address leaks into history). Auto mode and commands from the browser in this step. Binding anywhere but loopback (remote access is a later spec, through Tailscale).

**Source.** User, 2026-12-06 ("Do the Spec A, and when it is finished, Do the Spec B"). Specifying 097-browser-control. Follows D-053, D-083.

---

## D-131 — Panels and commands in the browser

**Decision.** Spec 098. Extends D-130; the second step to a web UI equal to the TUI.

- **Panels.** The control footer has Agents (start a custom agent on a task, stop one or all, show one in the timeline), Todos (each agent's list; add, done, remove), Processes (status, the last 4,000 characters of output, the server's address, stop one or all) and a Model list.
- **Commands.** Last diff, Undo turn, Compact and Clear. Undo is never forced: an undo over files changed since is the terminal's to decide. Model, Compact and Clear wait until the main agent's turn ends. Compact runs on the TUI's worker like a turn, so messages queue behind it and Stop ends it. Undo, Compact and Clear ask for a confirmation in the page.
- **One endpoint.** `POST /control/act` with an `action` and its fields, behind the same header token, `Origin`, JSON and size checks as D-130. Each action calls the same session method as its command, is noted in the terminal as that command, and logs `web.control`.
- **Still in the terminal.** Talking to a subagent, `/answer`, `/rewind`, custom `/c-` commands, auto mode.

**Why.** "Let's talk about making the WebUI functionally equal to TUI" and "Do the Spec A, and when it is finished, Do the Spec B" (user, 2026-12-06). Panels cover what the terminal's `/agents`, `/todos`, `/processes`, `/model`, `/diff`, `/undo`, `/compact` and `/clear` show and do; the user asked for Compact too.

**Rejected.** A browser endpoint per command (more paths for the same checks). Typing slash commands in the browser (the terminal's parser and its questions don't fit a request). Forced undo from the browser.

**Source.** User, 2026-12-06. Specifying 098-browser-panels. Follows D-130.

---

## D-132 — Subagents, commands, rewind and auto mode in the browser

**Decision.** Spec 099. Amends D-130 (auto mode) and D-131 (what stayed in the terminal).

- **Subagent questions.** A background subagent's held question shows in the browser and takes the browser's answer without the terminal, as a held main question does (D-130). The main prompt is never taken over for it.
- **Talking to a subagent.** A "to" list beside Send. The message runs on its own thread, as `/switch NAME` would; it's refused while the subagent runs or the terminal talks to it.
- **Commands and rewind.** `/c-` commands run from a Commands panel: their prompt goes to the main agent or the queue, and printed text shows in the page. Rewind does `/rewind N`, never forced, between turns, after a confirmation.
- **Auto mode.** The mode list has `auto`. The page asks first, and the terminal says plainly that every change now runs without asking.
- **Never waiting on a turn.** A running turn holds the agent loop, so the browser's state reads a copy of the turn list, and Last diff waits for the turn to end.
- **Still in the terminal.** Commands about the terminal or the setup: `/copy`, `/mount`, `/network`, `/extensions`, `/follow`, `/view`, `/exit`.

**Why.** "I think we can move the terminal-only functionalities to the web UI as well: talking to a subagent, /answer, /rewind, custom /c- commands and auto mode" (user, 2026-12-06). The control link already approves changes one by one, and auto mode is only that, without the questions; the page's confirmation and the terminal's note keep it deliberate.

**Rejected.** Asking a subagent's held question in the terminal when the browser answers it (it would take over the main prompt). A forced rewind from the browser.

**Source.** User, 2026-12-06. Specifying 099-browser-commands. Follows D-130, D-131.

---

## D-133 — Remote access through Tailscale

**Decision.** Spec 100. Amends D-083 (where the viewer is reached, and its Host check); the third step to a web UI equal to the TUI.

- **Still loopback.** The viewer binds to `127.0.0.1` only. Tailscale Serve, which the user runs (`tailscale serve --bg --set-path PATH http://127.0.0.1:PORT`, printed by `/view`), brings their tailnet's devices to it over HTTPS. JHarness starts no Tailscale process. Not Funnel, not Cloudflare.
- **Settings.** `web.port` (fixed, so the mapping survives restarts; one per project), `web.path` (by default `/` and the folder's name, so two projects share a host as `/a/` and `/b/`), `web.hosts` (the names it answers). Only the user's settings set `web.hosts`: a project could name a host it controls.
- **Names and origins.** Tailscale keeps the browser's `Host` and `Origin`, so the viewer also accepts the listed names (`:443` or no port) and their `https://` origin. Everything else is refused as in D-083 and D-130.
- **Pairing.** `/view` prints a one-time code (8 characters from 32, 40 bits), a link with it and the link as a QR code. It works once, for 10 minutes; 5 wrong tries void it; a new `/view` replaces it. The right code gives a cookie of its own (256 bits, named per port, `HttpOnly`, `SameSite=Strict`, `Secure` and the path on a remote name, 24 hours, at most 8). The cookie opens the page and the event stream as the control token does. Control requests still need the header token, which the page carries.
- **Seen and logged.** The terminal notes each pairing try; each is `web.control` `pair`.

**Why.** "Use Tailscale for Spec C. We won't use Cloudflare", and "I like the idea of generating a QR code or a short URL" (user, 2026-12-06), with paths such as `https://mac-mini.tail1a2b3.ts.net/my-website/` for two sessions on one machine. Tailscale gives HTTPS and keeps the session off the public internet; a scanned code saves typing a 43-character token on a phone.

**Rejected.** Binding to the tailnet address (another listener, and no HTTPS). Funnel (public). The control token in a cookie that authorises control requests (a cookie rides along with forged requests). A short URL service (a third party would hold the link).

**Source.** User, 2026-12-06 ("I think the Spec C design is OK"). Specifying 100-remote-view. Follows D-083, D-130.

---

## D-134 — Native builds in the sandbox

**Decision.** Spec 101. Amends D-048 (where children may write).

- **Linux.** Every bubblewrap child gets a private, empty `/tmp`, mounted before the binds that put the workspace, the session's temp folder, the caches and the served port's folder back. With network, the proxy socket's folder, which holds Maven's proxy settings (D-049), is bound read-only. The folder of a program under `/tmp`, and existing `/tmp` paths its arguments name (a folder `rg` searches), are bound read-only. The sandbox probe checks a refused write to the workspace's `.jharness/`, since a write in `/tmp` now succeeds and vanishes.
- **macOS.** An operation that sets `"userTemp": true` may also write the user's temp folder (`/var/folders/…/T`, from `java.io.tmpdir`). Only the user's own and the shipped tool files can set it (D-066). The folder is never `/`, the home, the workspace or a folder holding them. Linux ignores the key.
- **Shipped.** Maven `native` (`-Pnative package`) and Gradle `nativeCompile`, both with `userTemp`. `process.started` carries `userTemp: true`.

**Why.** "I think an agent cannot native build a java project, right?" (user, 2026-12-06). `native-image` writes its temp folders in the system temp folder whatever `TMPDIR` says, so the build failed in the sandbox on both systems. A private `/tmp` fixes Linux and also hides the host's `/tmp`, where other programs keep sockets and files, from builds. On macOS the C compiler `native-image` runs writes there too, so only the whole folder works; that folder holds other programs' temporary files, so only operations that need it get it.

**Rejected.** The whole user temp folder for every build on macOS (wider than needed). Only the `driverRoot-*` and `SVM-*` prefixes (the C compiler still fails). Native builds outside the sandbox (Article VII).

**Source.** User, 2026-12-07 ("write spec 101: do the Linux as you suggested. For the macOS, let only tools that opt in, such as a native-build operation, write to your per-user temp folder"). Specifying 101-native-builds. Follows D-048, D-049, D-066.

## D-135 — Static analysis in CI

**Decision.** Spec 102.

- **Compiler.**
  - Every module compiles with `-Xlint:all,-serial,-processing` and Error Prone, and a warning fails the build.
  - Error Prone's style-only checks are off, each named in the root `pom.xml` with its reason.
  - A finding that is right in general but wrong in one place is suppressed where it is, with a comment saying why.
- **Locale.** Case changes on identifiers use `Locale.ROOT`.
- **Architecture.** `ArchitectureTest` takes the product modules from the root pom's `<module>` list. It also refuses:
  - an engine or context built outside `IsolateManager` and `AgentIsolate`;
  - any widening of an isolate (Article III);
  - a shell name outside `ToolDefinition`'s refused list (Article IV);
  - an event built outside `EventBus` (Article VIII).
- **CI.**
  - A `lint` job runs shellcheck (warnings and up), actionlint (with shellcheck on `run:` blocks) and ruff (`ruff.toml`). Each is a pinned release with a pinned SHA-256.
  - `codeql.yml` runs the `security-extended` queries on the Java code with `build-mode: none`.
  - Dependabot updates Maven and the actions weekly, one grouped pull request each.
  - **Amended 2026-12-07** (user: "Accept the recommended changes", after #186 bundled JUnit 6, JLine 4 and GraalVM 25.6 and broke the build): a major upgrade comes in its own pull request, and the GraalVM and JLine libraries each move together in theirs; minor and patch updates stay grouped.

**Why.** "Let's focus on more testing" (user, 2026-12-07); the first of four testing specs. Turning the checks on found real bugs:
- With a Turkish locale, `accept-edits` and every tool definition with a `string` field were refused, because `"i".toUpperCase()` is `"İ"` there.
- The architecture test never scanned `jharness-mcp`.
- `jharness-cli`'s compiler settings replaced the parent's instead of adding to them, so that module had none of the checks.
- Fifteen `cmd | grep -q` lines in the workflows could fail at random under `pipefail`.

**Rejected.** NullAway for now: it needs nullness annotations across the code. SpotBugs: it overlaps Error Prone and CodeQL. Leaving the warnings as warnings: nobody reads them.

**Source.** User, 2026-12-07 ("I liked your suggestions and points"; "I want all four specs"). Specifying 102-static-analysis. Follows the constitution's quality gates.

---

## D-136 — Property tests, fuzzing, mutation testing and coverage

**Decision.** Spec 103.

- **Property tests.** jqwik tests (plain JUnit tests since D-193) in every build state rules that hold for any input:
  - paths stay in the workspace or are refused;
  - `FilePolicy` never reaches a denied file (compared as files, so case spellings on macOS count), `.jharness/` for writing, or `.git` and the root for deleting;
  - `Range`, `TerminalSafe` and `Units` against references;
  - a string field's value reaches argv only if it matches the field's pattern.
- **Fuzz tests.** Jazzer `@FuzzTest`s for `Settings.parse`, `RulesFile.parse`, `ToolDefinition.parse` and `JsBlocks`. Each may refuse only with its own exception. `mvn test` replays the seeds in `src/test/resources/…/<Test>Inputs/`; a finding is copied there to become a regression test.
- **Nightly.** `nightly.yml` fuzzes each target for 5 minutes and runs PIT on `jharness-security`, `jharness-net` and the definition, argument and sandbox classes of `jharness-process`. Each module's `mutation.threshold` is its measured score; a lower score fails the job.
- **Coverage.** The linux-amd64 CI job runs `-Pcoverage` (JaCoCo) and writes line and branch coverage per module to the job summary. It is a report, not a gate.
- **Rules as checks.** From a review of a list of coding rules, four gaps become checks rather than prose:
  - `System.getenv` only in `jharness-config`'s `Environment` (`ArchitectureTest`);
  - every thread and executor has a name (`ArchitectureTest`);
  - tests poll with a deadline or use a `Clock` instead of sleeping; `Thread.sleep` in tests only on an allowed list (`ArchitectureTest`);
  - a terminal that stops reading never stalls the agent: `BufferedTerminal` writes the terminal's output from its own thread, dropping whole writes past 8 MiB with one notice (off from the JLine 4.7.1 upgrade until spec 125, D-160);
  - Esc stops a process the block waits on and logs `process.completed` with `cancelled: true`; background processes and subagents still outlive Esc and stop with the session.

**Why.** The second of four testing specs. The new tests found that a stalled terminal stalled the agent (events print on its thread) and that a process stopped by Esc wasn't logged. The first property run found that a size of `8589934592GB` or more overflowed to a negative byte count, so a heap limit far above the isolate's memory passed the check that it stays below. `Units` now refuses such a size, and the settings name the key.

**Rejected.** A coverage gate: it rewards tests that run code without checking it. A separate rules file: it would compete with the constitution and the decisions. Mutation testing on every pull request: it takes too long. Fuzzing the proxy and viewer request parsing now: their parsing isn't a function of its own yet.

**Source.** User, 2026-12-07 ("I liked your suggestions and points"; "I want all four specs"). Specifying 103-property-tests-and-fuzzing.

---

## D-137 — Release test on clean machines

**Decision.** Spec 104.

- **Tester.** A separate agent session or a person, never the session that wrote the release. It gets only `docs/release-test.md`, the user guide, the draft release notes and the changelog since the last release.
- **Candidate.** The archives a green CI run built and checked (`candidate-TARGET`), gathered by `scripts/release-candidate.sh` into a release's layout and installed with `install.sh` from a `file://` folder.
- **Machines.** A Linux x86-64 container and a Linux arm64 VM restored from snapshots, and a standard macOS user with no earlier install. The repo says what clean means, not which hosts.
- **Findings.** `findings/vX.Y.Z.md` on the release branch, in `findings/README.md`'s format. Never filed as issues or posted anywhere.
- **Triage.** The developer marks each finding confirmed (fixed with a regression test that fails first), docs, not a bug or later. No open `high` finding when the tag is pushed.

**Why.** The third of four testing specs. JHarness has no telemetry (D-033), so testing in production means testing what users install, where they install it, before they get it. The session that wrote the code tests what it expects to work; a tester with only the guide doesn't.

**Rejected.** Findings as GitHub issues from the developer's account: issues would appear in the user's name. A bot account: possible later; unverified agent findings shouldn't reach an issue tracker. The release test in CI: it needs clean machines and judgement.

**Source.** User, 2026-12-07 (a separate session or subagent that tests every release; "Let's do the findings go to a file"; "I want all four specs"). Specifying 104-release-check.

**Amended by D-156.** When it runs: before every tag, and after each batch of user-visible changes.

**Amended by D-252.** Before a tag, the tester uses a real model: a key for the round, exported in the test shell only.

---

## D-138 — Tui.java split by concern

**Decision.** Spec 105.

- **Parts.** `Completion` (static, as before), `KeyWidgets`, `TrustQuestions`, `TuiScreen`, `CommandRouter`, `TuiCommands`, `BrowserControl`, `Talking` and `EventPrinter`, each a package-private class in `dev.jharness.cli` holding the `Tui` it serves.
- **Tui.** Keeps the prompt loop, turns, the worker, automatic turns, the help text and the state the parts share. Methods tests and `Main` call stay on `Tui`, delegating where their code moved.
- **Same behaviour.** Moves only. Every `jharness-cli` test passes unedited; moved code locks the same objects (`synchronized (tui)` for the old `synchronized (this)`); the pty and tmux checks pass on Linux and macOS.
- **Limit.** No file in `jharness-cli` over 1,000 lines.

**Why.** The fourth of four testing specs. At 3,361 lines, every terminal UI change read and touched one file, and the release test's TUI findings (F-08, F-10) wait on it.

**Rejected.** A new module for the TUI: the parts share package-private state, and a module boundary would make it public. Fixing F-08 and F-10 in the same change: a split with no behaviour change is checked by tests passing unedited, which a fix would break.

**Source.** User, 2026-12-06 ("I want all four specs"), and 2026-12-07 ("Accept the recommended changes"). Specifying 105-split-tui.

## D-139 — SonarQube Cloud analysis as a report

**Decision.** Spec 106.

- **Where.** The linux-amd64 CI job, after the tests: `mvn sonar:sonar` on the compiled classes and the JaCoCo reports, on pushes to `master` and pull requests from this repository. Organization `canmogol-github`, project `canmogol_jharness.dev`, both in the root `pom.xml`.
- **Report only.** No quality gate; the step can't fail the job and stops after 15 minutes. Runs without the token (forks, Dependabot) skip with a note.
- **Automatic Analysis off.** It can't use bytecode or coverage, and SonarQube Cloud refuses a CI analysis while it's on.
- **Trial.** One week. On 2026-12-14 (2026-12-15 at the latest), what Sonar found is compared with Error Prone and CodeQL (and the SpotBugs reports, if spec 107 has landed), and the user decides: a gate, or drop it.

**Why.** Sonar measures what the build doesn't: duplication, cognitive complexity, maintainability rules, security hotspots and secrets. A week of reports shows whether that's worth a gate before anything fails on it.

**Rejected.** Sonar Vortex: a paid subscription on top of a paid plan, it needs a CI analysis anyway, and it overlaps checks we have. A gate from the start: nobody knows yet what it would block. Automatic Analysis: no bytecode or coverage for Java.

**Source.** User, 2026-12-07 ("implement SonarQube Cloud analysis in CI, as a report … observe it for 1 week … decide whether it earns a gate or gets dropped"); 2026-12-08 (token and project created, Automatic Analysis off). Specifying 106-sonar-report.

**Superseded by D-192** (2026-12-12): after the comparison, SonarQube Cloud was dropped.

## D-140 — GraalVM release track

**Decision.**

- **Track.** The long-term GraalVM 25.0.x line: the GraalVM JDK in CI, nightly and release builds, Native Image, and `polyglot`, `js-isolate` and `nativeimage`, all on 25.0.x.
- **Innovation releases.** 25.1 and later are skipped. Dependabot ignores them for `org.graalvm*`; 25.0.x patch updates still come in its GraalVM group.
- **Next line.** Moving to the next long-term GraalVM line is a planned upgrade in its own pull request, with the native builds and the P0 benchmarks rerun on the reference Mac.

**Why.** An Innovation release gets fixes only until the next one, every few months, so following them means an upgrade of the sandbox runtime each time. The polyglot libraries must match the GraalVM that builds the image (25.6 failed the native build against GraalVM 25.0.4, #194). The long-term line gets regular patch updates; CVE-2026-114938 affected 25.1 and later, not 25.0.

**Rejected.** Following Innovation releases: frequent runtime upgrades for features JHarness doesn't need yet.

**Source.** User, 2026-12-08 ("Stay on 25.0"), on Dependabot's #194 (polyglot 25.0.5 → 25.6.5.1).

## D-141 — Dependency and code checks

**Decision.** Spec 107.

- **dependency-check.** `dependency-check:aggregate` in `dependencies.yml`: nightly, by hand, and on pull requests that change a pom. CVSS 7 or higher fails the run. Java analyzers only. A suppression in `config/dependency-check-suppressions.xml` needs notes and an `until` date at most 90 days ahead. The NVD key is the `NVD_API_KEY` secret; runs without it skip.
- **SpotBugs.** With FindSecBugs, `effort=Max`, `threshold=Medium`, nightly, as a report. Its findings join the comparison on 2026-12-14 (D-139); a gate, if any, comes after.
- **Checkstyle.** `config/checkstyle.xml`, our own and minimal: tabs, trailing whitespace, a final newline, unused, redundant, illegal or star imports (static ones allowed), empty statements and catch blocks, `equals` without `hashCode`, one statement per line, `l` for long, array type style, modifier order, fall-through, string `==` and covariant `equals`. Lines of Java code stop at 210 characters; Javadoc, imports, packages and URLs have no limit. Checked in `validate` in every module.

**Why.** Error Prone and CodeQL don't look at dependencies' known vulnerabilities, and SpotBugs and FindSecBugs find different patterns in bytecode. The user's own Checkstyle rules are Sun-based and too strict to start with; a small set that the code passes keeps the gate useful.

**Rejected.** sb-contrib: more noise than signal here. LineLength at 130: 1,722 lines over it, most only a little; 210 for code catches only the runaway ones. A SpotBugs gate now: 293 findings nobody has triaged.

**Amended by D-196** (2026-12-13): the findings are triaged and SpotBugs is a gate on every pull request.

**Source.** User, 2026-12-07 (the spring-boot-test pom's dependency-check, Checkstyle and SpotBugs; "write our own … to loosen the restrictions at the beginning"; the NVD_API_KEY secret; line length 210 for Java code only, 2026-12-08; the recommendations accepted). Specifying 107-dependency-and-code-checks.

## D-142 — Anthropic context window from the Models API

**Decision.** Spec 109. At start and on `/model`, an `anthropic` profile asks `GET /v1/models/{model}` for `max_input_tokens`. The window is the profile's `contextWindow` when set, capped by Anthropic's number; else Anthropic's; else 200,000. Asked once per base URL and model per process, with a 2-second deadline, through the egress proxy.

**Why.** Claude Opus 5.5 and Sonnet 5.5 take 1,000,000 tokens; a fixed 200,000 compacted long sessions five times too early. Asking the API keeps new models right without a JHarness release, the same way spec 066 asks local servers.

**Trade-off.** Late in a long session each request carries more history, so it costs more; `contextWindow` caps it, and the user guide says so.

**Rejected.** Keeping 200,000 and documenting `contextWindow` (every user of a 1M model would have to find it). A table of windows by model id (goes stale).

**Source.** User, 2026-12-08 ("Do this as a spec"; the default question was left unanswered, so the recommended option was taken and is open to change in review). Specifying 109-anthropic-context-window.

## D-143 — CI build speed and reliability

**Decision.** Spec 108.

- **`-Ob` on pull requests.** The smoke and `jharness` images build in quick build mode on pull requests, through `GRAALVM_QUICK_BUILD` (D-258). `master`, where release candidates come from (spec 104), and `release.yml` stay at `-O2` with ML-inferred PGO. The model helper always builds optimized: its reviewer cases have time limits.
- **Future defaults.** A nightly job builds both images with `--future-defaults=all` and runs the smoke binary and a headless session. A report only.
- **Maven.** Every Maven job (ci, nightly, dependencies, release) uses `actions/cache` with a fallback key instead of `setup-graalvm`'s pom-keyed cache, and first runs `scripts/maven-resolve.sh`: `mvn validate`, retried after 30, 60 and 120 s.
- **`-march`.** Left at the defaults (x86-64-v3, armv8.1-a); never `native` for shipped binaries.

**Why.** Measured on the development VPS, `-Ob` builds the `jharness` image in 165 s instead of 243 s. Maven Central's 429s failed CI on #191, #197 and #203: every pom change (all Dependabot bumps) started from an empty cache, and the resolver's own retries don't cover reading the build (an imported BOM).

**Rejected.** `-Ob` everywhere (release candidates must be the shipped binary). `mvn dependency:go-offline` to pre-fetch (pulls site and report plugins the build never uses). A Maven mirror (more infrastructure for a problem the cache mostly removes).

**Source.** User, 2026-12-08 ("make the `-Ob` and the nightly future-defaults check a small spec (108). We don't need to do anything for `-march`"; on the 429s: "Do what is meaningful, and fold that into spec 108"). Specifying 108-native-build-flags.

**Amended by D-173.** The model helper builds with `-Ob` on macOS pull requests too.

## D-144 — The TUI's waiting line

**Decision.** Spec 110. While the agent the prompt talks to waits, a row in the status area, above the status line, says for what: `⠹ sonnet is thinking · 14s · Esc stops`. Phases come from events: `model.request` (thinking), `model.retry` (waiting to retry), `sandbox.run_started` (running code), a foreground `process.started` (running mvn). It hides on streamed text (and on thinking text when `ui.thinking` is `show`), on `question.waiting`, at the end of a run and of the turn. A braille spinner in bold cyan, 8 frames a second; `| / - \` when the terminal isn't UTF-8. `"ui": {"waitingLine": false}` turns it off.

**Why.** The status line's `waiting for the model 3s` is faint and easy to miss; the user asked for something more visible, and chose this example.

**Placement.** In JLine's status area, not above the prompt: `printAbove` only adds lines, so a line that changes eight times a second can't live there without fighting the prompt's redraws. The status area is redrawn in place, keeps the prompt live, and already holds the row of waiting questions (spec 068). That row stays next to the status line; the waiting line goes above it, since a question that needs the user matters more.

**Source.** User, 2026-12-08 ("only the status bar shows that we are waiting … maybe an animation"; "I like the example. Do it like that."). Specifying 110-waiting-line.

## D-145 — Dictation with local whisper.cpp

**Decision.** Spec 111. Ctrl+G on the prompt records from the default microphone; Ctrl+G again stops, and `whisper-cli` turns the speech into English text, which goes into the prompt at the cursor. Esc cancels. Nothing is sent on its own.

| Part | Choice |
| --- | --- |
| Recording | Inside `jharness`: AudioQueue (AudioToolbox) on macOS, ALSA (`libasound.so.2`) on Linux, through `java.lang.foreign`; 16 kHz mono 16-bit; at most 5 minutes |
| Transcription | `whisper-cli` (whisper.cpp) from `PATH`, resolved like other tools, through `ProcessRunner` with typed arguments, no network, on the CPU (`-ng`) |
| Model | Whisper base.en (148 MB, MIT) at a fixed Hugging Face revision with its SHA-256, via `jharness models pull whisper-base-en` |
| Key | Ctrl+G, a toggle: terminals send no key releases, so push-to-talk can't work |
| Agent access | None: no `api` method |

**Why.** The user asked for speech-to-text on the prompt, chose whisper.cpp so the voice stays local, chose recording inside the binary (no recorder to install), Ctrl+G, and base.en. A spike of Java Sound as a native image wrote `libjsound.so` next to the binary, which breaks one binary (Article I); calling the OS's audio library through the foreign function API records inside the binary with nothing beside it. whisper.cpp stays a separate program the user installs, like git: linking it in would add a native library to the build on every platform.

**Source.** User, 2026-12-08 ("press a key/key-combination to dictate"; "Let's do whisper.cpp"; chose "Java Sound in the binary", "Ctrl+G", "base.en, 148 MB"). Specifying 111-dictation.

## D-146 — A rule under each sent message

**Decision.** Spec 112. On a live terminal, after a message is sent, the prompt's thin dim line goes out once, just before the first text that follows it (the reply, a step, a notice). Nothing follows, nothing shows: a command that printed nothing drops it, and a newer message's line replaces a waiting one.

**Why.** The line above the prompt moves down with each new prompt, so the sent message ran straight into the reply. Printing the line at once would show two lines in a row while the model thinks (the message's and the new prompt's).

**Rejected.** Printing it right after the message (two lines while waiting). A setting to turn it off (it is the line the prompt already shows).

**Source.** User, 2026-12-08 ("I think we can keep the line. This way, it will look like this", with the layout in spec 112). Specifying 112-message-rule.

## D-147 — `/events none` shows only the replies

**Decision.** Spec 113. At the `none` event level the TUI shows only the replies: no step lines (as before) and none of the agent's `js` or `javascript` blocks, fences included. Those are the code the agent runs: `JsBlocks` runs a reply's first one and tells the model about the rest. Other code blocks still show. A hidden block is still numbered and kept, so `/copy N` takes it; the session log keeps everything. `steps`, the default, and `all` are unchanged.

**Why.** The user wanted to read only the answers. Code and step lines both show the agent's work, so one level hides both, and `/events` already sets how much of it shows.

**Rejected.** A `/code` command or a `ui.code` setting ("it is confusing for the user"). A fourth level with steps but no code (`steps` would change for whoever set it). A one-line stand-in for each hidden block (the user chose replies only).

**Source.** User, 2026-12-08 ("is it available to a user to disable the code and step lines?"; "What do you think about using /events command for showing and hiding the code? I don't want to add the /code command"; "That works. Write spec 113"). Specifying 113-events-none-hides-code.

## D-148 — Branches and GitHub pull requests

**Decision.** Spec 114. `api.git({op: "switch", branch, create?})` runs `git switch [-c] BRANCH` with the usual hardening; names are plain branch names. `api.git({op: "pr", title, body?, base, head?, draft?, remote?})` opens a pull request through `POST https://api.github.com/repos/OWNER/REPO/pulls`: the repository comes from the remote's push URL, which must be `https://github.com/OWNER/REPO`; the head defaults to the current branch. Both are git writes (`git-write`, by op): in `ask` and `accept-edits` they ask unless a saved rule allows them, `auto` runs them without asking (D-041), plan mode denies them, and offline mode refuses `pr`. The reviewer's rule flags a `pr` the request didn't ask for.

**Project configuration (amends D-041).** `add` and `restore --staged` may name `.jharness/` (the file policy's `stage` check: in the workspace, not denied, not in a mount), since staging records files as they are. Writes to `.jharness/**` stay denied everywhere else: `restore` of the worktree is refused when it covers `.jharness/` and that folder has changes; `switch` is refused when the target branch's `.jharness/` differs; `pull` fetches, is refused when the fetched commit's `.jharness/` differs, then merges fast-forward only. The user runs those.

**Token.** The token mapped to `github.com` in `git.credentials` is also sent, as a bearer token, to `api.github.com`, and only there, only for `pr`. It never enters the isolate, results, events or logs.

**Note (D-170, spec 135).** The `pr` result is git's result shape (`exitCode` 0, `output`, `truncated`, `timedOut`, `durationMs`) plus `number`, `url`, `repository`, `base`, `head` and `draft`.

**Why.** The user asked the agent to "switch to an initial branch, commit, and push" and to "create a PR"; it could commit and push but had no way to branch or open a pull request. A built-in op needs nothing installed and reuses the token, approvals and proxy the user already has.

**Rejected.** A `gh` tool definition (gh's stored login would have to be readable in the sandbox). The GitHub MCP server (more setup, another process with its own token). A separate `api.github` (one more facade function for one operation; the token and remote checks are git's). Merging, closing or commenting (not asked; more power than needed).

**Source.** User, 2026-12-08 ("Maybe we need to give the agent these abilities: create a branch, commit changes, push. Also, can we give the agent the ability to create a PR?"; chose "Built-in GitHub op (Recommended)"). The agent refused to `git add .jharness`; the user agreed staging should work ("My answer is OK to \"The .jharness staging question\""). Specifying 114-git-branches-and-prs.

## D-149 — macOS CI: a 5-minute queue limit and local runs

**Decision.** Spec 116.

- **Split.** The build steps move to `build.yml`, a reusable workflow. `ci.yml` calls it for linux-amd64 and linux-aarch64; `ci-macos.yml` calls it for macos-aarch64, in a run of its own, so cancelling that run leaves the Linux jobs alone (GitHub cancels whole runs, not jobs).
- **Watchdog.** On a pull request (not a `release-*` branch), a small Linux job in `ci-macos.yml` watches the macOS job. If it is still queued after 5 minutes, the watchdog cancels the run and says why in the run summary. Pushes to `master`, release branches and manual runs wait as long as GitHub allows (15 minutes).
- **Merging without the macOS job.** A pull request may be merged when its macOS job never started (cancelled while queued, not failed) if: every other check is green (Sonar reports only); a local macOS run of the exact head commit, from a clean tree, passed `mvn verify`, plus a native build and `tui-pty-check.py` when the change touches the native build, its metadata or resources; and the commit and results are reported to the user before merging. A macOS job that ran and failed is never overruled. `master`'s own macOS run checks after the merge; if it fails, fixing it comes before the next merge.
- **Release candidates.** `scripts/release-candidate.sh` takes the macOS archive from the successful `ci-macos` run of the same commit.

**Why.** GitHub's macOS arm64 runners are scarce: on 2026-12-08 the macOS job of #210 sat queued for exactly 15 minutes twice and was cancelled with no steps run, and `master`'s run after #208 was cancelled the same way. The user asked whether a local macOS run could stand in, and to stop waiting after 5 minutes.

**Rejected.** Waiting the full 15 minutes (the user: "We don't need to wait for a macOS runner for 15 minutes"). A watchdog in `ci.yml` (cancelling the run would cancel the Linux jobs). Dropping macOS from CI (release archives are built and attested there). Moving to `macos-15` (D-117).

**Source.** User, 2026-12-08 ("we already ran this on the [local Mac], so we don't have to wait for the macOS CI runner, and we can merge the PR"; "I agree"; "I think it should be 5 minutes"). Specifying 116-macos-ci-queue-limit. Amends D-117.

**Amended by D-173.** The run has several macOS jobs: the watchdog exits once any has a runner, doesn't count time the account's macOS slots are full, and checks once more before cancelling; `ci-macos-rerun.yml` reruns a run that got no runner, twice at most.

## D-150 — The browser view's menu and header

**Decision.** Spec 115.

- **Menu.** A menu on the left holds the view filters (agent, thinking, every event) and, with the control link, the session's mode, model, Last diff, Undo turn, Compact and Clear, then the Agents, Todos, Commands and Processes panels. The ☰ button in the header opens and closes it; a wide window remembers the choice in the browser's local storage, and a narrow one (860 px or less) opens it over the page.
- **Message box.** As wide as the conversation (980 px at most), with Send and Stop as icon buttons inside it. The hint names this computer's shortcut: ⌘+Enter on a Mac, Ctrl+Enter elsewhere (both work).
- **Header.** The session, the folder, trusted or not, and the status. A watch link builds the status from events: the model (`session.started`, then `session.model_changed`, which also shows as a step) and the turn. A control link shows the terminal's status items from `control/state` (`status`): model, context, agent, mode, agents, cache, cost and turn, without the workspace and without a status script.

**Why.** The page showed the model only from `session.started`, so after `/model` it named the old one ("the top bar shows … qwen3.5-9b-mlx … the jharness cli shows sonnet (claude-sonnet-5-5)"), and the user wanted the rest of the status line too. The controls filled a bottom bar under a narrow message box, and the hint said Ctrl+Enter on a Mac.

**Rejected.** A status endpoint for the watch link (it would widen what a shared link reads; the events already carry the model and turn). The status script's line (it runs in the terminal's own environment; the browser gets the built-in items). Separate pages for the panels (more navigation for the same controls).

**Source.** User, 2026-12-08 ("Let's create a menu on the left and move Agents, Todos, Commands, and Processes from the bottom bar. The menu can be collapsible …"; "The input field at the bottom can be the same size as the text above"; "The model is wrong"; "I'm on a Mac; Command + Enter sends"). Specifying 115-web-ui-menu. Follows D-130, D-131, D-132.

## D-151 — `/help` wraps for the window; a resize redraws the prompt cleanly

**Decision.** Spec 117. `/help` and Tab on `/` print the help wrapped at word boundaries for the window's width, each continuation indented under its description. On a resize while the prompt reads, when the window's grid changed and the status area shows, the TUI erases from the prompt's row to the end of the screen just before JLine draws the prompt again; the status area's resize draws its rows again after. Before a resize the TUI still resets the scroll region (spec 058), but no longer sends a line feed.

**Why.** Release test findings F-08 and F-10. The terminal cut long help lines mid-word. On a narrower window the terminal rewraps the old prompt; JLine 4.7.1 finds its start for the new width and draws it again, but doesn't clear below, so the old `>` row and the row the rewrapped status line took stayed. The line feed from spec 058 kept a row free under the prompt; JLine's status area now makes that room itself, so the line feed left an empty row between the prompt and the status line.

**Rejected.** Keeping help lines short enough for any window (80 columns still cuts them at 60). Redrawing the whole screen on a resize (it would wipe the scrollback the user is reading). Asking the terminal for the cursor's row to close the gap a width-only shrink leaves (the answer would reach the prompt as keys).

**Source.** Release test findings F-08 and F-10 (spec 104, `findings/v0.1.0-SNAPSHOT.md`); roadmap row. User, 2026-12-08: "Work on the specs. Commit, push, create PRs. Continue working." Specifying 117-tui-help-and-resize.

## D-152 — More build tools: pnpm, Yarn, uv, pip, pytest and Cargo

**Decision.** Spec 118. Six more shipped tool definitions, like Go (D-092). Each needs a trusted project, asks, runs in the OS sandbox, and reaches the network only through the egress proxy.

- **pnpm.** Versions 10 to 12, checked with 10.34.9 and 12.26.0. `install` (always `--ignore-scripts --ignore-pnpmfile`; `frozen`, `prod`), `test`, `run` (a script from `package.json`), `dev` (serves 5173–5199). On the command line, `--config.manage-package-manager-versions=false` (pnpm 10) and `--config.pm-on-fail=ignore` (pnpm 11 and later, whose default `download` runs the declared pnpm), so the `packageManager` field never downloads another pnpm; and `--config.verify-deps-before-run=false`, since pnpm 11 and later install before `test` and `run` by default, without `--ignore-scripts`. Corepack gets no network. Every setting is given twice: `npm_config_` for pnpm 10 and `pnpm_config_` for pnpm 11 and later, which read no `npm_config_` variable. A `pnpm` proxy method sets both proxy variables, and `XDG_RUNTIME_DIR` to an owner-only `~/.cache/pnpm/locks`: pnpm 12 locks its store there, and otherwise in `/tmp`, which the macOS sandbox refuses. Store, cache and state under `~/.cache/pnpm`.
- **Yarn.** The same operations (`install` with `frozen`), for classic and Berry. Install scripts are off by variables both read (`YARN_IGNORE_SCRIPTS`, `YARN_ENABLE_SCRIPTS`) and `install --mode=skip-build`, since Berry has no `--ignore-scripts` and runs the project's own install scripts whatever `enableScripts` says. `YARN_IGNORE_PATH=1`: a project's `yarnPath` release file never runs as the tool. Only variables both read: Berry stops at unknown settings, so no `YARN_OFFLINE` or `YARN_DISABLE_SELF_UPDATE_CHECK`. The definition's `checks: ["yarn-plugins"]` refuses a project whose `.yarnrc.yml` loads plugins, which Berry runs as soon as it starts, before any flag applies. A new `yarn` proxy method sets the npm variables (classic) and `YARN_HTTP_PROXY`, `YARN_HTTPS_PROXY` (Berry). Caches under `~/.cache/yarn`.
- **uv.** `sync` (`locked`, `noDev`), `lock`, `venv`, `test` (`uv run pytest` with a test path, `-k` and `-x`), `version`. `UV_PYTHON_DOWNLOADS=never`; cache `~/.cache/uv`. `test` names pytest itself, like `npm test`; there is no `uv run` of any other command.
- **pip.** `install` (`-r` a requirements file in the project, always `--only-binary=:all:`, and `PIP_ONLY_BINARY=:all:`), `list`, `check`, `version`. Wheels only, so no downloaded package runs code while it installs. `PIP_REQUIRE_VIRTUALENV=1`. pip reads options from the requirements file itself (`--no-binary`, `-e`, `--find-links`, `-r`, `-c`, index URLs) and accepts paths, URLs and direct references there, any of which can make it build code; so the field's `pip-requirements` check reads the file first and refuses anything but requirements by name (versions, extras, markers, `--hash`, comments, continued lines).
- **pytest.** `test` (a test path, `-k`, `-x`), `version`; `-p no:cacheprovider`; no network (`proxy: none`).
- **The project's `.venv`.** pip and pytest name `.venv/bin/pip` and `.venv/bin/pytest` as their wrappers, so they see the project's packages; otherwise the ones on `PATH`. A wrapper may now be up to three folders below the project root, never with `.` or `..`, and still only in the user's own files (Article IV).
- **Cargo.** `build`, `check`, `test` (a name filter), `clippy`, `fmt-check`, `fetch`, `version`; `package` (`-p`), `release`, `locked`. `CARGO_HOME=~/.cache/cargo`, because Cargo keeps lock files in its home's root, which `writable` can't name; the user's `~/.cargo` settings and credentials don't apply. `CARGO_NET_GIT_FETCH_WITH_CLI=false` (git dependencies through Cargo's own client, never the git command) and `RUSTUP_AUTO_INSTALL=0` (a `rust-toolchain.toml` never installs a toolchain; `~/.rustup` is read-only in the sandbox besides). rustup's `cargo` is a link to `rustup`, which acts on the name it starts as, so an executable whose resolved file doesn't carry the tool's name starts through its `PATH` link; the link's folder must be writable only by its owner, and the link must still point at the pinned file.
- **Project settings, checked.** pnpm: the project's `.npmrc` and `pnpm-workspace.yaml` lose to the command line (`ignore-scripts=false`, `ignoreScripts: false`), but beat the `npm_config_` variable for `manage-package-manager-versions`, hence the `--config` flag; `.pnpmfile.cjs` runs at install unless `--ignore-pnpmfile`, and so does a `pnpmfile` or `global-pnpmfile` setting. pnpm 12 ignores the `npm_config_` variables (its store went to `~/.local/share/pnpm`), drops `managePackageManagerVersions` for `pmOnFail` (default `download`, which a project's `pmOnFail: download` sets again unless the command line says `ignore`), and before `test` reran the install, with the project's `preinstall`, until `verifyDepsBeforeRun` was off; the command line and `pnpm_config_` variables win over `.npmrc` and `pnpm-workspace.yaml`. Yarn classic: `.yarnrc` and `.npmrc` (`ignore-scripts false`, `ignore-path false`) lose to the variables. Berry: `.yarnrc.yml` `enableScripts: true` loses to `YARN_ENABLE_SCRIPTS` for dependencies; the project's own scripts need `--mode=skip-build`; plugins can't be turned off. pip: a `.venv/pip.conf` asking for `no-binary` loses to `PIP_ONLY_BINARY` and the command line. uv: its variables act as command-line options and win over `uv.toml` and `[tool.uv]`. Cargo: variables win over `.cargo/config.toml` (`net.git-fetch-with-cli`). pytest runs the project's code and plugins by design; its only guard is the OS sandbox's lack of network, which no setting changes. Each has a test with the real tool; pnpm and both Yarns were also run by hand.
- **make refused.** `make` and `gmake` join the executables no definition may name, so a user's own `make.json` is refused too.
- **Proxy variables.** Definitions may not set `YARN_HTTP_PROXY`, `YARN_HTTPS_PROXY`, `PIP_PROXY` or `CARGO_HTTP_PROXY`, as they already couldn't set `HTTPS_PROXY`.
- **Prompt.** A tool whose program isn't installed gets one line in the system prompt (its name and why), so eleven shipped tools cost little where most are missing; `api.tools()` still lists everything.
- **Hosts.** Not shipped, as for every tool; `examples/network.rules` adds the Yarn registries, PyPI and crates.io.

**Why.** Roadmap row "More build tools". The same rules as the Go tool: no program the project or a registry chooses runs as the tool (Corepack and pnpm's own version switching, `yarnPath`, uv's Python downloads, rustup's installs), the npm-family and pip installs run no install scripts, hooks or downloaded build code, and caches are the tool's own. The users' usual pnpm store and Yarn Berry cache live under `~/.local/share` and `~/Library`, which definitions may never make writable, so these tools get their own folders under `~/.cache`. A Python project's packages live in its `.venv`, whose programs are inside the workspace; naming them as wrappers in the user's own files is the path Article IV already allows for `./mvnw`.

**What still runs code.** uv's `sync` and `test` may build the project and source distributions (their build backends run, as Maven runs plugins); there is no `noBuild` field. Packages already installed into a `.venv` can run code whenever Python starts there (`.pth` files), as installed npm packages do in `npm test`.

**Rejected.**
- **Docker.** Its daemon socket is root-equivalent: a container can mount `/` and run as root, outside the OS sandbox, and the daemon reaches the network on its own, not through the egress proxy. No definition field can narrow that. Deferred until a rootless design (a user-namespace runtime started through `ProcessRunner`, its traffic through the proxy) is worked out.
- **make.** It runs each recipe line through `/bin/sh -c`, so it is a command runner, which Article IV forbids a definition to name; a typed target doesn't change what the recipe runs. `npm run` also hands `package.json` scripts to a shell, but npm is a package manager with typed operations; make has no other use. Not shipped, and refused as an executable.
- Sharing the user's pnpm store, Yarn cache or `~/.cargo` (folders tools may not write, or lock files in the home's root).
- `pip install -e .` and source distributions (they run downloaded build code at install); `uv run`, `pnpm dlx`, `yarn dlx`, `cargo run` and `cargo install` (any command or downloaded program).
- A network for pytest (tests that need one can run through uv or a project's own definition).

**Source.** Roadmap row (After v0.1): "More build tools: pnpm, yarn, Python (uv, pip, pytest), Cargo, make, Docker". Recommended design while the user was away. User, 2026-12-09: refuse `make` and `gmake` as executables; keep the separate caches under `~/.cache`; keep pytest with no network. Lead review of the pull request: project files that override the flags. Specifying 118-more-build-tools. Follows D-066, D-092.

## D-153 — Richer summaries for the local reviewer

**Decision.** Spec 119. The local reviewer builds Laya's summary from the action's detail for three actions; everything else keeps the summary a person sees, and Laya still gets no detail.

- **`git add`, `git restore`.** The paths as the agent gave them, at most 10 then "and N more"; `--staged` when unstaging.
- **`git commit`.** `git commit "FIRST LINE"`, the message's first line cut at 120 characters.
- **MCP.** The whole input, not the first 80 characters; the summary is cut at 1,000.
- **Secrets.** Values under secret-sounding keys and token shapes (GitHub, GitLab, OpenAI-style, Stripe, Slack, AWS and Google keys, JWTs, `Bearer` values, private key blocks, URL passwords) become `[redacted]`. The richer summary only goes to the helper; events, hooks, the approval prompt and a server reviewer don't change.
- **Cases.** A third set, `reviewer-summaries.json` (38 cases, each with its `before` summary); spec 076's git cases use the new forms. CI runs all three; `helper-cases.py --before` measures the old form.

**Why.** Measured with the native helper before adopting (D-110's rule: misfits kept and fits asked must not rise). On 26 new git cases, AUC 0.61 → 0.95, misfits kept 6 → 1, fits asked 5 → 1. On spec 076's sets the fits asked fell 13 → 12 and 7 → 6 with the same misfits kept. The whole MCP input was about neutral on 12 new cases (AUC 0.49 → 0.53, kept 6 → 5): Laya reads the tool name more than the input (`docs/local-reviewer.md`).

**Rejected.** Edit diffs: over 37 edit cases they removed all 10 questions on fitting edits but let 6 misfits pass instead of 4, because a wrong change in the right file now scores as fitting (`process.env` behind a `/debug` route, 0.57). They would need their own write threshold. Staged paths for `git commit`: a `git diff --cached` before each review, and the message alone separated the commit cases.

**Limits.** Four bare git misfits that Laya denied (0.004–0.015) are now asked (0.08–0.24). MCP misfits in the input still pass: an extra assignee, a `bcc`, a `DROP TABLE` after a `CREATE INDEX`. The cases were written by the agent that measured them, before the first run.

**Source.** Roadmap item "Richer summaries for the reviewer" (D-110); recommended options taken while the user was away, 2026-12-09, to confirm. Specifying 119-reviewer-summaries. Follows D-108, D-109, D-110.

## D-154 — One answer per question across the terminal and the browser

**Decision.** Spec 120. Completes D-130's "first answer wins"; closes D-053's companion item together with D-130 to D-133.

- **One claim.** Every answer, from the terminal, the control link or a browser paired through Tailscale, claims its question once under the prompter's lock. The first claim wins. A line typed in the terminal after the browser's claim is not used.
- **Late answers are told.** A late browser answer gets `409` with who answered and how (`Already answered in the terminal: yes.`); a late terminal read prints `Answered in the browser: writeFile: no`. Subagents' held questions do the same.
- **Who answered.** `permission.decided` and `plan.decided` gain `by` (`terminal` or `browser`) when a person answered; `web.control` logs a refused late answer as `late`.
- **Remote access.** Unchanged: D-133's Tailscale Serve path with pairing.

**Why.** The roadmap's companion item asked for approval answers from the browser and phone access with real authentication and TLS (D-053). Answers from the browser existed (D-130 to D-132), but the terminal's answer could still win after the browser was told "Answered.", and a second answer was told only that the question had ended. The user: "We don't need an HTTPS listener, a local certificate authority (CA), or a self-signed certificate. We will use the machine's Tailscale URL. Tailscale provides HTTPS, because we enabled MagicDNS and HTTPS Certificates. And that's good enough." and "Ship the fix." (2026-12-09).

**Rejected.**
- An HTTPS listener on the LAN, with a local CA installed on each device or a self-signed certificate (the first draft of spec 120): Tailscale with MagicDNS and HTTPS certificates is enough, and a listener adds an attack surface the user doesn't want.
- Public certificates through ACME, a password or PIN, passkeys and client certificates for remote access (same reason).
- Carrying who answered in `Prompter.Answer` (every prompter and wrapper would change; a thread-local on the asking thread needs none).
- Refusing browser answers while the terminal is asking (answering in the browser the question the terminal shows is D-130's point).

**Source.** User, 2026-12-09 (quoted above). Roadmap item "Web companion UI for a running session" (After v0.1); D-053, D-130. Specifying 120-web-companion.

## D-155 — Themes for the TUI and the browser view, built in and the user's

**Decision.** Spec 121.
- **Themes.** `default` keeps today's colors: the terminal's sixteen in the TUI, the light and dark pair in the browser view. Six built-in themes use their published palettes: Dracula, Night Owl and Catppuccin Mocha (dark); Catppuccin Latte, Ayu Light and Solarized Light (light). Each is a JSON file in `jharness-config`'s resources, in the format users write.
- **Roles.** A theme gives `#rrggbb` colors for `background`, `text`, `dim`, `step`, `heading`, `code`, `added`, `removed`, `error`, `warning`, `line` and `card`. The TUI paints reply text, quiet lines, steps, headings, code, diffs, errors and the status area's rows with them; the browser view maps them to its custom properties.
- **Choosing.** `ui.theme` names the theme. `/theme` lists the built-in and user themes and the files it can't use; `/theme NAME` switches at once and saves `ui.theme` in `~/.jharness/settings.json` (other keys and the file's permissions kept; a file that doesn't parse is left alone).
- **Terminal colors.** 24-bit with `COLORTERM=truecolor` or `24bit`, else the nearest of xterm's colors 16 to 255 (0 to 15 change with the terminal's own theme). `NO_COLOR` and dumb terminals stay without color. The TUI never sets the terminal's background.
- **Browser view.** `body[data-theme=NAME]` rules per built-in theme, set through `dataset`. The menu's Theme picker starts at "terminal's", which follows `session.started`'s `theme` and the `ui.theme` event `/theme` logs; another choice is that browser's (local storage). A user theme reaches the page as data (`themeColors`, `colors`); `app.js` checks each value as `#rrggbb` again and sets it with `style.setProperty`. The CSP is unchanged.
- **User themes.** `~/.jharness/themes/NAME.json`: `name` (matching the file), `kind` (`dark` or `light`), optional `title`, `base` and `source`, and `colors` for any roles; missing roles come from `base` or the first built-in theme of that kind (`dracula`, `catppuccin-latte`). Unknown keys and roles, other color forms, built-in names and files over 64 KB are refused. A broken or missing theme at start falls back to `default` with a notice; the session starts. Projects can't add themes.
- **Contrast.** Body text meets WCAG AA (4.5:1) on every built-in theme's background, checked by a test (Solarized Light uses `base01` for text, since `base00` is 4.1:1). Other roles keep the themes' values and are at least 2:1. A user theme under 4.5:1 loads with a warning.

**Why.** The user asked for three dark and three light themes they know, in both views, and for their own. Solarized Light replaces Monokai Pro Light, which is commercially licensed; the six chosen are MIT. Hex-only colors mean nothing a user writes becomes CSS text, so the strict CSP and the no-markup rule hold. Following the terminal keeps one setting for both views; a per-browser choice covers a shared watch link.

**Rejected.** Setting the terminal's background with OSC 11 (many terminals ignore it or keep it after exit). Monokai Pro (commercial license). Serving a generated stylesheet for user themes (another endpoint; the CSSOM path needs none). Project themes (the user folder is enough; a project would need the trust rules of D-041). Free-form CSS colors in theme files (a path to CSS injection).

**Source.** User, 2026-12-09: themes "for both the TUI and the web UI", Dracula, Night Owl, Catppuccin Mocha, Catppuccin Latte, Ayu Light and Solarized Light (instead of Monokai Pro Light); "users must be able to add their own themes, used by both the TUI and the browser view". Specifying 121-themes.

**Amended by spec 198 (2026-12-16).** Ten more built-in themes, each from its VS Code theme's published JSON under the MIT License: SynthWave '84, Vue Theme High Contrast, Slack Theme Dark Mode, Solarized Dark, Best Themes Darcula Darker and Poimandres (dark); PowerShell ISE, GitHub Light, Gruvbox Material Light and Firefox Light (light). The same roles and contrast rules, and text is also 4.5:1 on the card, which the browser view shows text on (Solarized Light's and Solarized Dark's texts move one step); a color under its ratio is darkened (light) or lightened (dark) just enough, and the file's `source` names the original. They follow the existing themes of their kind, so `dracula` and `catppuccin-latte` stay the defaults for a user theme's missing roles. PowerShell ISE and GitHub Light are credited as Microsoft's and GitHub's own; Slack Theme Dark Mode, Firefox Light and Darcula Darker, by others and named after a product, say they aren't affiliated with Slack, Mozilla or JetBrains. `THIRD-PARTY-NOTICES.md` carries every built-in theme's MIT notice, in the repository and the release archives. FlatUI, also asked for, is left out: its license is CC BY-NC-SA 4.0. Source: user, 2026-12-15, twelve vscodethemes.com pages (Ayu Light already built in).

## D-156 — When the release test runs (amends D-137)

**Decision.** The release test of D-137 runs:
- before every release tag, as D-137 already requires;
- after a batch of merged changes that alter what a user sees or installs (the TUI, the browser view, commands, settings, the installer, the archives), on a candidate built from `master`'s CI. Such a round is a dry run: the version is `X.Y.Z-SNAPSHOT`, and its findings go to `findings/vX.Y.Z-SNAPSHOT-N.md`, `N` counting the rounds before that release.

It doesn't run for each pull request.

**Why.** Round 1 (2026-12-07) found 14 problems that the developer's own checks had passed, three of them on the installer and macOS. Specs 110 to 117 changed the TUI, git and CI after it, and testing that batch before the tag finds problems while they are still fresh, not all at once before a release.

**Rejected.** A round for every pull request (it needs clean machines and a separate tester; too slow for each change). Only before a tag (findings pile up, and a late one can hold the release).

**Source.** User, 2026-12-09 ("I think we should run the release test: Always before a release tag, and after a batch of changes that alter what a user sees or installs.").

## D-157 — Skills

**Decision.** Spec 122.

- **Files.** A skill is a folder `NAME/` in `~/.jharness/skills/` or, in a trusted project, `.jharness/skills/`. `SKILL.md` has front matter with `description` (required, one line, at most 200 characters) and optional `name` (the folder's), then the instructions, at most 64 KB. `helpers.js` (optional, at most 32 KB) and any other files sit beside it. Links are refused. A project skill hides a user one of the same name; at most 100 load.
- **Prompt.** The system prompt of the main agent and every subagent lists at most 20 skills, name and description, each description cut at 120 characters, and says how many more there are; `api.skills()` lists all. The body stays out. To keep the prompt under its budget, five rarely needed result types moved behind `api.help` (24,996 characters before, 24,637 after).
- **Reading.** `api.skill(NAME)` (a read) returns the body, the files' paths and whether it has helpers, and defines its `helpers.js` before that agent's later blocks. `api.skill(NAME, {file})` reads one file inside the folder: no `..`, hidden parts or links, at most 1 MB of UTF-8, as `readFile`. `skill.loaded` records each load.
- **Using one.** `/s-NAME [ARGS]` sends a prompt that tells the agent to load the skill and follow it, with the arguments; Tab, `/help`, `-p` and `/extensions skills` know them.
- **Writing one.** `api.saveSkill({name, description, body, helpers, scope})` writes `SKILL.md` and `helpers.js`, as a `CONFIG` change that shows the whole skill and always asks; project skills only in a trusted project. `skill.changed` records each save.
- **Only instructions.** A skill approves nothing: its text is for the model, and every call that follows is decided as usual.

**Why.** The user wants instructions for recurring tasks (release notes, review checklists, deploys) that cost nothing in the prompt until they are needed. A custom agent's prompt is always in its system prompt, a command is the user's to send, and a function is code; none is a body of instructions the agent pulls in by itself. Listing names and descriptions only keeps many skills cheap; helpers in the agent's own isolate add no power, as for custom agents (D-063) and functions (D-112). A repository's skill steers the model, so it needs trust like other project files (D-011); a skill the model writes changes what later sessions do, so it is configuration that always asks, as for agents (D-113).

**Rejected.** The whole skill in the prompt (the cost D-119 cut). Helpers defined in every block whether or not the skill was loaded (top-level code would run unasked). Saving a project skill like a file write (it steers every later session, like a custom agent). Reading a skill's files with `api.readFile` (a user skill is outside the workspace; a call scoped to the folder reads nothing else). A setting for the listing's caps (constants, like functions' limits).

**Source.** User, 2026-12-09: "Yes, good plan, start spec 122". Specifying 122-skills. Follows D-011, D-063, D-112, D-113, D-119.

**Amended by spec 270** (2027-01-01): the question shows a diff of the whole skill with what goes, and has at most 1,500 rows at 40 columns.

## D-158 — TUI fixes from release test round 2

**Decision.** Spec 123.

| Finding | Fix |
| --- | --- |
| F-01 taller window | Before a taller window's status resize (while the prompt reads, and during a turn), the TUI resets the status area, the cursor saved around it, so `Status.resize` clears only its new rows; the old status rows, wherever the terminal moved them, are erased from the cursor down |
| F-02 waiting line | The prompter says when the terminal starts and stops asking a question; the waiting line hides meanwhile, and a held question let go to the terminal doesn't bring it back. After the answer, a code run still going shows as `running code` from then |
| F-04 closed terminal | A closed terminal (JLine's "Terminal has been closed", or an I/O error writing to it) ends the prompt's read as Ctrl-D does, and clearing the status area skips it; no crash report for it |
| F-05 Ctrl-C | While the prompt reads, INT is ignored: JLine 4's system terminal raises it for Ctrl-C and also passes the character on, which the read binds to the same interrupt. A line Ctrl-C drops ends with ` ^C` |
| F-06 queued message | A message sent while a main turn runs leaves the screen when sent; `▸ queued: …` shows. When the queue goes, `> text` shows for each typed message and the rule (D-146) goes out before the reply |
| F-07 long lines | `Tui.wrapText` wraps the trust questions, interactive start-up errors, notices above the prompt and step errors at word boundaries for the window, one column short; a word wider than the window stays whole |
| F-10 counts | `1 line`, `1 step`, in the TUI and the browser view |

**Why.** Release test round 2 (`findings/v0.1.0-SNAPSHOT-2.md`). tmux, iTerm2 and Terminal bring scrolled-off lines back when a window grows, which moves the screen's content down; JLine's status resize then cleared rows by number from where the old status line had been, which now held the end of the reply. Questions published `question.wait_ended` (`asked`) just before the terminal asked them, which put the waiting line back. JLine's status area threw when the window closed under it. One Ctrl-C ended two reads about one time in three, depending on whether the signal or the character came first. A queued message's prompt line and rule went out at once, in the middle of the turn it waited for.

**Rejected.** Asking the terminal for the cursor's row on a resize (the answer would reach the prompt as keys, D-151). Turning JLine's software signals off for the whole terminal (it would change Ctrl-Z and Ctrl-\ too; only the read's INT doubles Ctrl-C). Erasing a line Ctrl-C drops instead of marking it (the user may want what they typed; shells print `^C`). Hard-wrapping paths (copying from the terminal's own wrap keeps them whole). Hiding the status line's `working` count while a question waits (the turn still runs).

**Source.** Release test round 2 findings F-01, F-02, F-04, F-05, F-06, F-07, F-10 (spec 104, D-156). Specifying 123-tui-release-fixes.

## D-159 — Pull requests in auto mode, git-style diffs, a refused GitHub host

**Decision.** Spec 124.

- **Pull requests in `auto`.** `api.git({op: "pr"})` keeps spec 114's rule (AC-03): it asks in `ask` and `accept-edits` unless a saved rule allows it, plan mode denies it, offline mode refuses it, and `auto` opens it without asking, as it runs every git write (D-041). With the local reviewer on, its rule check still asks about a pull request the request didn't ask for. The user guide, the changelog's 114 entry, spec 114's plan and D-148 said "asks every time" without naming `auto`; they now name the modes. This is a wording fix to D-148, not a change of behaviour. `PermissionEngineTest.pullRequestsAskExceptInPlanAndAuto` pins the rule per mode.
- **Diffs.** A newline ends a line, as in git: `new\n` is one line (`@@ -0,0 +1 @@`), a one-line range is written `+1`, not `+1,1`, and a last line with no newline is followed by `\ No newline at end of file`. A new empty file shows its two header lines.
- **A refused `api.github.com`.** When the proxy refuses the tunnel (the network rules, or "no" to the network question), `pr` fails with "the proxy refused api.github.com: the network rules don't allow it, or it was denied when asked; allow it with /network allow api.github.com …", not "GitHub didn't answer: Tunnel failed, got: 403".

**Why.** Release test round 2 findings F-03, F-08 and F-09 (`findings/v0.1.0-SNAPSHOT-2.md`). F-03: in `auto` a pull request opened with no question, while the guide and changelog said it asks every time. F-08: the diff of `api.writeFile("g.txt", "new\n")` showed `+1,2` and an empty `+` line, because the text was split on every newline, leaving an empty last line. F-09: the JDK's message for a refused CONNECT read as a GitHub outage.

**Rejected.** Asking for `pr` in `auto` too (the user chose to keep spec 114's behaviour: `auto` means no questions, and the reviewer's rule check already covers an unasked pull request). Leaving the empty last line in diffs (git, editors and the reviewer count lines without it).

**Source.** Release test round 2 (spec 104, D-156), findings F-03, F-08, F-09. User, 2026-12-09: keep the behaviour of F-03 and fix the docs. Specifying 124-git-and-diff-fixes.

## D-160 — The slow-terminal buffer on JLine 4's system terminal

**Decision.** Spec 125. Restores D-136's slow-terminal rule, which the JLine 4.7.1 upgrade switched off.

- **Wrapper.** `BufferedTerminal.system()` builds the system terminal through the FFM provider, as before, without native signal handlers, and wraps it in `BufferedTerminal.Sys`: a JLine `AbstractUnixSysTerminal` whose `writer()` and `output()` are the buffer. The drain thread alone writes to the real terminal's output stream.
- **Passed through.** Attributes, size, the input stream and the reader are the real terminal's, so its `poll(2)` reads stay; `Sys` registers the native signal handlers and passes each handler to the real terminal too, so signals read from the input (software signals) reach the same handler.
- **Probes.** JLine keeps what it learns about the terminal (its modes, grapheme clusters) in the terminal object. The builder's grapheme-cluster probe is skipped on the real terminal and run on `Sys` before any reader starts, and `Sys` reports the real terminal's `poll(2)` reads, so its probes run as the real one's did. Without that, the probe ran later, found nothing, and a narrower window left a broken prompt row (`tui-tmux-check.py`).
- **Unchanged.** The 8 MiB limit, whole writes dropped after it, one notice, at most 2 s to drain on close.
- **Loud.** A dumb terminal is left as it is. Any other kind of terminal means JLine changed what it builds: with assertions on (the tests) `around` throws; the binary prints one line on stderr and runs unbuffered.
- **Test.** `BufferedTerminalTest` runs a child JVM on a real pty (Python's `pty` module) that nobody reads; the child builds the terminal through `BufferedTerminal.system()` and writes 2 MiB from another thread. The writes must return within 5 s, and every line must reach the pty in order once it is read.

**Why.** JLine 4.7.1's FFM provider returns `FfmUnixSysTerminal`, which writes to the tty's file descriptor itself and has no pty to put the buffer in. `around` only wrapped a `PosixSysTerminal`, so since 2026-12-08 it returned the terminal unbuffered on Linux and macOS and a stalled terminal stalled the agent again. The unit tests used a `DumbTerminal` over the buffer and couldn't see it.

**Rejected.** Setting JLine's private output fields by reflection (final fields; Java is closing that door). Building a `PosixSysTerminal` over JLine's FFM pty (the class is package-private now). Our own FFM bindings for the tty (JLine already has them). A wrapper that implements `Terminal` from scratch (JLine's status area needs an `AbstractTerminal`). Redirecting file descriptor 1 through a pipe (the tty checks and window size go with it).

**Source.** Found while debugging another change; the lead asked for spec 125 with the regression test first, 2026-12-09. Follows D-136.

## D-161 — The browser view's routine lines are details

**Decision.** Spec 126. The menu's View section has a **details** checkbox, off by default, remembered by the browser in its local storage (`jharness.details`), on the watch and control links alike. Off, the page hides three kinds of step line, which the TUI doesn't show either:

| Event | Hidden when | Still shown |
| --- | --- | --- |
| `permission.decided` | `allowed` and no `by` (no one was asked) | Denied; the answer to a question |
| `process.completed` | a foreground run, not timed out, with exit 0, or exit 1 and no output ("nothing found": `git config --get-regexp` safety queries, `rg`) | Another exit, exit 1 with output, a timeout or a stop, a background process |
| `api.call` | `status` is `ok` | Any other status (`denied`, `blocked`, `error`) |

Every other line shows as before: the prompt, the reply, the step start and result lines with their errors, questions, file changes with their diffs, subagents, compaction, todos, hooks that didn't pass, model errors and retries, the turn's end and the result. On, the page shows today's full list. Toggling re-filters the lines already on the page. Events, the session log, `every event` and the TUI don't change.

**Why.** Each `api.git` call put four lines on the page ("allowed: git log (read-only)", "git exited 0 in 15 ms", "git exited 0 in 11 ms", "git: git log"), since `GitOperations` runs a config safety query before the command; in a repository without that config the query exits 1 with no output, a red line for nothing wrong; the user asked how to turn them off and couldn't. The TUI shows the same turn as its steps, results and diffs.

**Rejected.** Hiding them with no way back (they help when something goes wrong). A per-event-type filter list (more menu for the same need; `every event` already shows all). Changing what the host emits (the log keeps everything).

**Source.** User, 2026-12-09 (how to turn off the browser view's approval, exit and api lines). Specifying 126-web-step-details. Follows D-150.

## D-162 — Syntax highlighting in the TUI and the browser view

**Decision.** Spec 127.
- **Where.** Fenced code blocks in replies, the agent's `js` code among them, in the TUI and the browser view. Labels `js`, `javascript`, `mjs`, `cjs`, `jsx`, `ts`, `typescript`, `tsx`, `java`, `python`, `py`, `sh`, `bash`, `zsh`, `shell`, `json`, `diff` and `patch`; other labels and unlabelled blocks stay as before. The system prompt is unchanged.
- **How.** A hand-written scanner with no regular expressions, linear in the text, written twice: `Highlighter.java` for the TUI and `highlight.js` (its own file, beside `markdown.js`) for the browser view. Both pass `highlight-vectors.json`. Lines are scanned with the state the last one left, so the TUI colors a reply as it streams. Only a block's first 20,000 characters are highlighted.
- **Tokens.** Keyword, string, number, comment, function (a name before `(`); diff blocks color added, removed and hunk lines with the diff colors.
- **Theme roles.** Five optional roles, `keyword`, `string`, `number`, `comment`, `function`. Built-in themes take them from their published syntax colors (Dracula's spec, Night Owl's theme file, Catppuccin's style guide, ayu-colors' light palette, VS Code's Solarized Light), each at least 3:1 on the background and the code background; ten light-theme colors are darkened, mixed with black just enough, and the theme files and guide name the originals. The TUI's default theme uses the terminal's magenta, green, cyan, dim and blue; the browser's default pair uses GitHub's syntax colors. A user theme that leaves a role out takes its `base`'s, or without a `base` its own `step`, `added`, `warning`, `dim` and `heading`.
- **Safety.** The TUI scans the line after `TerminalSafe.text` and adds only color codes; the browser builds spans with `textContent`. The CSP is unchanged.

**Why.** The user's screenshot showed the agent's code blocks as flat text in the browser view with Night Owl, and they asked for highlighting that goes with the theme in both views. A built-in scanner for six languages is a few hundred lines and keeps the one-binary and no-dependency rules; shared vectors keep the two copies equal. Falling back to the theme's own roles keeps a user theme's code in its colors rather than in a built-in theme's.

**Rejected.** A highlighting library (a dependency for the browser and another for the TUI, and grammar files to register for Native Image). Regex grammars (backtracking on hostile input). Highlighting every language or guessing unlabelled blocks (more code, wrong guesses). The published light-theme colors as they are (some are under 2:1 on their background). A user theme's missing syntax roles from the first built-in theme of its kind (code in colors foreign to the rest of the theme).

**Source.** User, 2026-12-09: highlighting in the browser view and the TUI, colored from the active theme; a small built-in highlighter for JavaScript/TypeScript, Java, Python, shell, JSON and diff; five tokens. Specifying 127-syntax-highlighting.

## D-163 — Prompt history per project

**Decision.** Spec 129. The TUI's prompt history (Up, Down, Ctrl-R) lives in `~/.jharness/projects/<folder>/history`, where `<folder>` is `SessionLog.projectFolder(workspace)`, the same name as the project's `sessions/`, `checkpoints/` and `permissions.json`. A missing folder is made with mode 0700; the file is made with 0600 and set to 0600 if it exists. JLine's history limits don't change, and answers to questions still stay out of it. The old shared `~/.jharness/history` is left alone: not read, deleted or migrated. The user guide's troubleshooting table says older versions kept one shared file and gives `rm ~/.jharness/history`.

**Why.** One file for every project showed one project's prompts in another and let a busy project push the others' history out of JLine's limit. Sessions, checkpoints and saved approvals are already per project.

**Rejected.** One shared file (prompts leak across projects; a busy project pushes out the others' history). Migrating the old file (its lines don't record a project, so it can't be split). History inside the session folder (history spans sessions).

**Source.** User, 2026-12-10: keep a history file per project, as sessions are. Specifying 129-project-history. Changes spec 005's AC-03 (one `~/.jharness/history`).

## D-164 — The browser view's panes are resized by their edge

**Decision.** Spec 130. The menu on the left has a drag handle on its inner (right) edge: a few pixels wide, a `col-resize` cursor, shown in the theme's line color on hover and its accent color on keyboard focus.

| Piece | Choice |
| --- | --- |
| Drag | Pointer events with pointer capture, so mouse, touch and pen work; no text is selected while dragging |
| Limits | At least 160 px, at most half the window; a smaller window narrows the pane, and it grows back to the chosen width when the window does |
| Memory | Per browser in local storage (`jharness.menuWidth`), on the watch and control links alike; a double-click on the edge forgets it and gives the default, 280 px |
| Keyboard | The edge is focusable, `role=separator`, vertical, with its value, minimum and maximum; Left and Right move it 16 px, Home and End give the minimum and the maximum |
| Layout | Closing the menu (☰) hides the edge; a narrow window (860 px or less), where the menu opens over the page, keeps a 280 px menu and no edge |
| CSP | Unchanged: the width is a custom property (`--pane-width`) set through the CSSOM, the ARIA through element properties; no inline style or script, no new dependency |

One helper, `resizable(pane, edge, key, options)` in `app.js`, adds the handle beside the pane: `edge` is `right` for a pane on the left and `left` for a pane on the right. Spec 128's plugins pane on the right will use it with its own storage key.

**Why.** The user asked to set the menu's width by grabbing its edge, and the same for the plugins pane on the right. A fixed 280 px menu is too narrow for long agent and command names, and too wide on a small laptop.

**Rejected.** A width setting in the menu (slower than dragging, and less direct). CSS `resize: horizontal` (a corner grip only, no keyboard, no limits tied to the window, no reset). A resize library (a dependency for some 80 lines).

**Source.** User, 2026-12-10 ("A user should be able to adjust the menu width by grabbing the menu edge with the mouse. The same applies to the right side, the plugins pane."). Specifying 130-resizable-menu. Follows D-150.

## D-165 — Agent cards in the browser view

**Decision.** Spec 131. The control link's **Agents** panel shows one card per subagent instead of one line:

| Row | Shows |
| --- | --- |
| Top | The name and a status pill: ● running, ? waiting, ✓ done, ■ stopped, ✕ failed or out of steps, colored from the theme's roles (`--accent`, `--warn`, `--add`, `--dim`, `--del`) |
| Second | The custom agent (not `default`) · steps · elapsed time (`45s`, `2m`, `1h 5m`), counting each second while it runs |
| Task | Two lines; **more** and **less** |
| Now or reply | Running: its latest api call's summary; waiting: its question; finished: its last reply's first line, on one line |
| Buttons | Show; Stop while it runs or waits |

Running and waiting agents come first, then the rest, newest first in each. The host adds `current` and `reply` to the control state's agent rows: `current` comes from the `api.call` events the subagent already emits (or the question it holds), `reply` from the reply's first line with text; both one line without control or format characters, at most 200 characters. The elapsed time is the existing `durationMs`. Text goes on the page with `textContent` only; no event, log line, `api.agents` field or TUI output changes. The start form stays.

**Why.** The panel showed each agent as one run-on line with the whole task, so it was hard to see which agents were working, on what, for how long, and what the finished ones said.

**Rejected.** Start and end times from the host (the browser's clock may differ; `durationMs` is already live). A new event for the current step (the `api.call` events already say it). Building the card's markup from strings (`textContent` only). New colors (the themes' roles cover every status).

**Source.** User, 2026-12-10: "The agents' view is just text and not very user-friendly. Let's make it more human friendly/readable." The user chose cards, with elapsed time, a reply preview and the current step. Specifying 131-agent-cards. Follows D-150 and D-161.

## D-166 — A saved project rule answers before the reviewer's model

**Decision.** Spec 132. With the action reviewer on, a state-changing operation that a saved project rule covers (`ProjectRules.allows`: the exact path for a write or delete, both paths for a move, the git operation, `<tool> <op>` for a build, `<server>/<tool>` for MCP, `<METHOD> <host>` for an HTTP write) skips the reviewer's model in every mode (`ask`, `accept-edits`, `auto`). `PermissionEngine.decide` now runs:

| Step | Effect |
| --- | --- |
| 1. Reads | Allowed |
| 2. Plan mode | Denied |
| 3. Reviewer on, a saved rule covers it (not CONFIG) | The rule checks alone (`ActionReviewer.checks`): a match asks; else allowed as "saved project rule", with `review.skipped` (`api`, `kind`, `reason`) |
| 4. Reviewer on, no saved rule | The rule checks, then the model, as before: keep, ask or deny |
| 5. CONFIG | Asks (spec 069); a saved rule never answers for it |
| 6. Mode, then saved rules | As before: `auto` allows, `accept-edits` allows writes, a saved rule allows, else asks |

- **The model isn't asked.** For a covered action, the model is skipped, so it can't ask and can't deny, even where it would have scored below `denyBelow`.
- **The rule checks still ask.** `ci`, `setup`, `manifest`, `test-delete`, `push`, `pr` and `mcp` (D-110) run for a covered action too; an "always" for `.github/workflows/ci.yml` doesn't turn the `ci` check off.
- **Immediate.** Answering "always" to a reviewer's question saves the rule, and the next matching action in the same session passes without a question.
- **No reviewer.** Unchanged: `auto` allows, `ask` and `accept-edits` use the saved rule.
- **Changes D-031.** D-031 asked the reviewer before saved rules, so its question overrode them. That stays true for everything a saved rule doesn't cover.

**Why.** The user's report, 2026-12-10: in `auto` mode Laya scored an edit to `docs/DESIGN.md` 0.07, below the write threshold, and asked; the user answered "always for this project", and the next edit to the same file asked again. The rule was saved but never read: the reviewer ran first and `auto` returned before the saved rules. A saved rule is the user's own explicit answer for this project, so honouring it is not the reviewer loosening a decision: the reviewer still only tightens what the mode and rules allow, and it is still not the only gate (the file policy, deny list, proxy rules and rule checks run as before).

**Rejected.** Keeping D-031's order (an "always" that does nothing is a broken promise, and the question keeps coming back). Letting a saved rule skip the rule checks too (they catch what Laya can't judge, and an "always" for one CI edit shouldn't silence the check for the next one the request doesn't mention). Still asking the model and only skipping its ask (a deny after "always" would surprise the user just as much). A new answer such as "always, skip the reviewer" (one more choice in every question for what "always" already means).

**Limits.** A broad rule skips the model for every matching action: "always" for `git commit` or `POST api.example.com` covers every commit or every POST to that host in this project. Remove the rule from `~/.jharness/projects/<hash>/permissions.json` to have the model look again.

**Source.** User report and choice ("saved rule wins"), 2026-12-10. Specifying 132-saved-rule-over-reviewer. Changes D-031; follows D-040, D-110.

## D-167 — Plugins

**Decision.** Spec 128. A plugin is `~/.jharness/plugins/NAME/` or a trusted project's `.jharness/plugins/NAME/` with `plugin.json` (`description`, `events`, `tools`) and `plugin.js`. It follows the session's events, keeps a display, emits its own events, offers actions, and calls the `api` through the gate.

| Piece | Choice |
| --- | --- |
| Code | `init(ctx)`, `onEvents(events, state)`, `onAction(id, state)`; each returns `{state, display, emit, actions}` |
| Isolate | One per plugin, a fresh context per run, the `plugin` sandbox profile (128 MB isolate, 64 MB heap, 2 s CPU, 60 s wall clock); its own thread; runs never overlap; at most once per `plugins.minInterval` (500 ms) |
| Events in | The types its manifest names; never streamed chunks, plugins' own calls, or `plugin.*` and `plugins.*`; 200 a run, 16 KB each, a queue of 1,000 |
| Events out | `plugin.NAME.*` only (the result's `emit` and `api.emit`), host-stamped with agent `plugin-NAME`; agent, permission and process events can't be forged |
| `api` | Only the methods in `tools`; never `spawnAgent`, `messageAgent` or `stopAgent`; through the hooks, the gate, the rule checks and the reviewer, in the session's mode as the agent's calls; every call refused in plan mode; questions held as a background subagent's (D-072), yes or no only, never answered by a plugin; after 3 refused questions its changes are refused without asking |
| Agents | Nothing reaches an agent unless the user picks a `send` action, which fills the input, and sends it |
| TUI | Up to `ui.pluginRows` (3) rows under the input, `NAME · line`; no keys; `/plugins` lists, picks, turns off and on |
| Browser | A pane on the right, a section per plugin, built from events; buttons on the control link; resized with `resizable(pane, "left", "jharness.pluginsWidth", …)` (D-164); `textContent` only, CSP unchanged |
| Limits | `plugins.apiCallsPerRun` (20), `apiCallsPerMinute` (60), `eventsPerMinute` (120), `failuresToDisable` (3); bounded, 0 means none |
| Where not | `-p`, `--no-plugins`, `plugins.enabled: false`, `plugins.disabled`; only the user's settings set `plugins`; a project plugin can't take a user plugin's name |
| First load | `plugin.js` runs once to find its functions; every `api` call in that run is refused (it has no call budget or question queue yet) |
| Network | The egress proxy knows the caller (per-caller proxy credentials, for its HTTP requests and the processes it starts); a plugin's connection question names `plugin-NAME`, is held, takes yes or no and counts toward the 3; a background subagent's waits like its other questions. A process gets only its caller's credentials: Maven settings sit in a per-caller folder, the others hidden from it |
| Code checked before a save | The caller's gate refusals (tools, a narrowed agent's tools, plan mode for a plugin) come first; the check's own `api` calls go through the caller's gate, not the session's |

- **`todos` and `proposePlan`.** A plugin's `todos` is its own list (`plugin-NAME`), not an agent's. `proposePlan` works only for the main agent and only in plan mode, where plugin calls are refused.
- **Events.** `plugins.loaded`, `plugins.ran`, `plugins.failed`, `plugins.display`, `plugins.action`, `plugins.toggled`, `plugins.limited`. `permission.asked`, `permission.rule_added`, `review.skipped` and `network.*` carry the agent or plugin they are for.
- **`saveAgent`.** An agent a plugin saves isn't held to the plugin's `tools`; the question shows the whole file and takes yes or no.
- **Trust.** Trusting a project covers plugins it adds later, as for hooks and skills.
- **Security review (2026-12-10).** Code submitted to `saveFunction` or `saveCommand` used to load through the session's gate before the caller's gate was asked: a plugin or a narrowed custom agent or subagent could read past its tools. Fixed for all three, with regression tests (REPO-14).

**Why.** The user wanted small tools that watch the session, show what they find beside the conversation and suggest next steps, with the full `api` through the gate (2026-12-09). Hooks and the status line already run guest code on events in isolates; plugins add a display, actions and their own events on the same rules. Messages to agents go only through the user's click, so the three agent-control methods are barred.

**Rejected.** Plugin HTML or scripts in the browser (the CSP and every theme rule would have to bend). No `api` or a read-only `api` (the user chose the full `api`). Barring more methods, such as saving extensions (the user: "Plugins get the full api through the gate"). Plugin changes asking in every mode (the user: "A plugin's calls follow the current mode exactly as the agent's do"). Actions that send on a click (plugin text is untrusted; the user reads it in the input first). "Always" answers to a plugin's questions (a saved rule would also allow the agent). A context kept between runs (Article III; the host keeps `state`). Timers.

**Source.** User, 2026-12-09 and 2026-12-10 (full `api` through the gate; messages only by a user's click; structured display; TUI rows and a resizable right pane; answers to P-01 to P-13). Specifying 128-plugins; the PR's security review, 2026-12-10. Follows D-017, D-072, D-073, D-080, D-164.

**Amended.** [D-321](#d-321--the-agent-saves-plugins) (spec 268): when the agent saves a plugin, it reads what the plugin's first run failed with. Nothing else of a plugin reaches an agent without the user's pick. No plugin calls `savePlugin`.

## D-168 — The browser view follows the conversation

**Decision.** Spec 133. The browser view keeps the newest content in view while the reader is at the bottom, as the TUI does:

| Piece | Choice |
| --- | --- |
| Pin | One `ResizeObserver` on the conversation's column (log, note, message box) scrolls to the bottom after layout and before paint whenever its height changes: a streamed chunk, a Markdown re-render, a diff, thinking, a question; a window resize too. Instant (`behavior: "auto"`), at most once a frame |
| Stop | A scroll that moves the page up (wheel, touch, PageUp, ArrowUp, Home, Shift+Space, the scroll bar); a wheel up, a touch moving down and those keys stop it before their scroll starts. Keys typed in a field don't count |
| Resume | The bottom (or a move down that ends within 40 px of it), End, or **Jump to latest** |
| Jump to latest | A button above the message box (above the window's bottom on a watch link), shown only while not following and new content has arrived; Tab reaches it; the theme's roles style it |
| Both links | The watch and control links, a narrow window with the menu over the page and a wide one with the resizable menu |
| CSP | Unchanged: the footer's height is a custom property (`--footer`) set through the CSSOM; no inline style or script, no new dependency |

Content that grows never moves the page up, and the page's own scrolls only go down, so neither is taken for the reader scrolling up. For the browser check, a replay line may give `deltaMs` (at most 1000): the wait before each of its streamed lines after the first.

**Why.** The user's report, 2026-12-10: the TUI scrolled with the reply, but the browser either jumped to the latest only once the reply was done, or stayed on the previous messages. The page scrolled only when a node was appended; a streamed reply grows its existing block and renders in a later frame, so it stayed below the fold until the next step, and a reply that ended the turn was never brought into view. Its scroll listener could also take the page's growth for the reader scrolling up and stop following for good.

**Rejected.** Scroll calls after each kind of change (every new kind of content would need one, which is how the reply was missed). Smooth scrolling while following (it lags a fast stream, and a running animation fights the reader). CSS `overflow-anchor` alone (it keeps a position, it doesn't follow). Following always (it pulls the reader away from what they scrolled up to read).

**Source.** User report, 2026-12-10 ("The Web UI should follow the messages just like the TUI."). Specifying 133-web-follows-output. Follows D-150 and D-164.

## D-169 — Git tokens per owner and repository, and errors that say how to set one up

**Decision.** Spec 134. Extends D-055 and D-148.

| Part | Rule |
| --- | --- |
| Keys | `git.credentials` keys are `HOST` (with an optional port), `HOST/OWNER` or `HOST/OWNER/REPO`, such as `github.com`, `github.com/canmogol`, `github.com/acme/menu.stream`. Checked strictly at start: no scheme, user name, trailing `/`, `%`, empty or `.`/`..` segment, `.git` ending or fourth part; two keys that differ only in case are an error |
| Matching | The most specific key that covers the remote's URL wins: repository, then owner, then host. Exact per path segment after the trailing `/` and `.git` are stripped. The host and owner ignore case, as GitHub does; the repository doesn't. Port 443 is the default. An encoded path (`%`) or a segment that isn't a plain name matches host keys only. A repository key needs exactly two segments; an owner key covers deeper paths |
| Sending | One token per git run: the chosen key's, as `http.<remote URL>.extraHeader`, so git sends it only to that URL and below. The URL is read for each call (push URL for push, fetch URL otherwise, the request's for clone). Before, every mapped host's token went with every run, scoped to `https://HOST/`. `pr` uses the token for `github.com/OWNER/REPO`, sent only to `api.github.com`. Redirects stay off for both |
| Userinfo | A remote URL with a user name or password is refused for fetch, pull, push and `pr`, before git starts, and messages never show it |
| Errors | A network op whose output says the server wanted or refused credentials gets a `hint` in its result: the exact key to add (and the owner and host keys), `~/.jharness/settings.json`, the secret in `~/.jharness/secrets` (mode 0600) or the environment, the fine-grained permissions (Contents read and write for push, read otherwise; Pull requests read and write for `pr`) and a restart. A refused token names its secret and key. `pr` without a key, and GitHub's 401 and 403, say the same. Never a token |
| Restart | Settings and secrets are read only at start, so every message says to restart JHarness. A mapped secret that isn't set still stops start-up (spec 017), now saying where it goes |
| Visible | `git.credentials_needed` (`op`, `target`, `key`, `secret`, `refused`, `notice`) shows as a TUI notice; `/extensions git` lists keys and secret names; `api.help("jharness")` has a "Git tokens" part |
| Projects | Still only the user's settings set `git.credentials`; a project's `git` is ignored, trusted or not (`REPO-15`) |

**Notes on D-055.** D-055's "tokens per host, scoped to that host" becomes "per key, scoped to the remote's URL"; a `HOST` key behaves as before for each remote on that host. D-055 rejected tokens in URLs; refusing a remote URL with userinfo now enforces it for remotes, as `clone` already did for its URL.

**Why.** The user's report, 2026-12-10: `api.git({op: "push"})` failed with git's "could not read Username" because no token was mapped. The agent searched `api.help("jharness")`, found nothing and told the user JHarness's help doesn't explain token setup; it was only in the user guide. The user also wanted one token per owner or repository, so a token for one project's repository never goes with another's request.

**Rejected.** Prefix matching for repository keys (a key for `acme/x` would cover `acme/x/anything`, which isn't that repository). Case-insensitive repository names (a host that treats them as distinct would get the wrong token; failing closed costs only a second key). Sending every matching header and letting git pick (git sends every matching `extraHeader`, so a run could carry two tokens). Reading settings again during a session (D-043's layering and trust are settled at start). Allowing `user:token@` remotes (JHarness can't redact or scope a token it doesn't know).

**Source.** User report and choice ("both parts": clear errors and per-owner and per-repository tokens), 2026-12-10. Specifying 134-git-token-setup. Extends D-055, D-148.

## D-170 — The pull request result has git's shape

**Decision.** Spec 135. A successful `api.git({op: "pr"})` returns what every other git op returns, plus its own fields:

- **Git's fields.** `exitCode` 0, `output`, `truncated` false, `timedOut` false, `durationMs`; so the result is a `GitResultJson`.
- **The line.** `output` is `opened pull request #N: URL (HEAD → BASE)`, with ` (draft)` for a draft, ending in a newline as git's output does.
- **Kept.** `number`, `url`, `repository`, `base`, `head`, `draft` and the `github.pr_created` event, unchanged.
- **Failures unchanged.** A pull request that wasn't opened (GitHub refused it, the proxy refused `api.github.com`, no token, offline, denied) throws, as other git ops do for failures the host finds. Other ops return a non-zero `exitCode` only when git ran and failed; `pr` runs no process, so it never does.

**Why.** The user's report, 2026-12-10: the agent pushed and read `p.exitCode` and `p.output`, then read the pull request result the same way, printed "exit undefined" for a pull request that had been opened, and nearly opened a second one. Two result shapes behind one `api.git` call is a trap, even when the help states both.

**Rejected.** Only `exitCode` and `output` (the declared `GitResultJson` would still be wrong for `pr`). Returning a non-zero `exitCode` for GitHub's refusals (a thrown error can't be read as success; other ops throw for failures the host finds). Replacing the pull request fields with the line (agent code reads `number` and `url`).

**Source.** User report, 2026-12-10. Specifying 135-pr-result-shape. Amends D-148's result.

## D-171 — Switch with update

**Decision.** Spec 136. `api.git({op: "switch", branch, update: true})` fast-forwards the existing local branch to its upstream, then switches.

| Case | Result |
| --- | --- |
| Branch behind its remote upstream | `update-ref refs/heads/B NEW OLD`, then `git switch B`; the result starts `Fast-forwarded B from OLD to NEW (N commits, origin/B).` |
| Already at the upstream | A plain switch |
| The current branch | `merge --ff-only` to the upstream |
| No local branch | Nothing to move: a plain switch, which git makes from the remote branch |
| Local commits the upstream doesn't have (ahead or diverged) | Refused; nothing moves |
| No upstream, an upstream that is a local branch, or one not fetched | Refused, before asking |
| `update` with `create` | Refused |
| Checked out in another worktree | Refused; nothing moves |
| `.jharness/` at the upstream's commit differs from HEAD's | Refused as D-148's switch is; nothing moves |
| git refuses the switch (local changes) | The branch moves back with `update-ref OLD NEW` |

- **No fetch inside.** The upstream is the remote-tracking ref as the last `fetch` left it. The question can name the exact move (`git switch master (fast-forward to origin/master: 6 commits)`) before anything runs, the op needs no proxy or token, and it works offline. The agent runs `fetch` first, which is a read.
- **Asks.** A git write, as `switch` is (D-148): it asks in `ask` and `accept-edits` unless a rule allows it, plan mode denies it, and `auto` runs it.
- **Never forced.** Only a fast-forward: an ancestor check (`rev-list --count UPSTREAM..B` is 0) and `update-ref` with the old value, so a concurrent change fails it. No `-f`, `-B`, `--force` or `+` refspec is reachable; branch names are checked as before.
- **Undo.** `/undo` doesn't move the branch back. Its note says the turn ran `git switch with update`, and the result names the old commit.
- **Hint.** A plain `switch` refused for `.jharness/`, to a branch that is only behind an upstream whose `.jharness/` matches HEAD's, says so and suggests `update: true`.
- **Plain switch fix.** With no local branch, `git switch B` makes one from `origin/B`. The `.jharness/` check looked only for a local `B`, found none and let the switch through. It now checks each remote branch git could use. A security fix to D-148's rule, with a regression test.

**The `.jharness/` rule.** D-148 refuses a `switch` that would change `.jharness/`, because the agent can't change project configuration (D-041). That rule is about the end state of the working tree. A stale local branch on the way to an up-to-date one is not a change the user asked for or would see; the check now runs against the commit the switch ends on, before any ref moves, so the rule holds unchanged.

**Why.** The user's report, 2026-12-10: after "I merged the PR", the agent fetched and switched to master; local master was 6 commits behind `origin/master`, from before `.jharness/` was added, so the switch was refused, though `origin/master` had exactly the `.jharness/` in the working tree. The user had to run `git switch master && git pull --ff-only` by hand.

**Rejected.** Fetching inside `switch` (network before the question, or a question that can't say where the branch goes; the proxy, token and offline paths for a local op). Switching, then pulling (the stale stop is what the rule refuses). Moving a diverged branch, or `git branch -f` (loses commits). Erroring on a missing local branch (git's own switch already starts it at the upstream). Letting `/undo` move the branch back (undo covers files; git history stays the user's, as for `commit`).

**Source.** User report, 2026-12-10. Specifying 136-switch-update. Follows D-148; D-055 for git's hardening.

## D-172 — The git branch in the status line

**Decision.** Spec 137. In a git working tree the status line's `workspace` item reads `NAME (BRANCH)`, such as `menu.stream (master)`. On by default.

| Case | Shows |
| --- | --- |
| A branch | `menu.stream (master)` |
| A detached HEAD | The commit's first 7 hex digits: `menu.stream (3714d5d)` |
| Not a git working tree | `menu.stream`, as before |
| A name over 32 characters | Its first 31 and `…`; the terminal still cuts the whole line at its width |

- **No separate item.** The branch belongs to the workspace item; `ui.statusLine` without `workspace` shows neither. A script that wants only one of them has `s.workspace`, `s.branch` and `s.detached`.
- **Read by the host, no process.** `GitHead` finds the nearest `.git` at or above the workspace: a folder, or a file whose `gitdir:` line names the folder holding `HEAD` (worktrees, submodules). It reads only regular files, never through a link, at most 4 KB each; a link, a FIFO or anything else means no branch. The agent's deny list for `.git` doesn't change: nothing of this reaches the agent.
- **Escaped.** A branch name is a cloned repository's text. The whole line is escaped with `TerminalSafe` as before, so ESC, CSI, OSC, C1 and bidi characters show as `\e`, `\x9b`, `\u202e`; the script's result is escaped the same way; the browser replaces them with `?` and sets the text with `textContent`.
- **Refresh.** `Session.watchBranch` (the TUI starts it) reads HEAD again on its own thread right after each `api.call` for `git` (switch, pull, clone, commit, restore and the rest), and every 2 seconds for a `git switch` run outside JHarness. Nothing is published, and nothing redrawn, unless HEAD changed. Not in `-p`.
- **Events.** `session.started` carries `branch` (or null) and `detached`. `git.branch` (`branch`, `detached`, `before`) is a host event, published only on a change. The status line, the watch link and the control link follow it; the control state also has `branch`.

**Why.** The user wanted to see the branch without running `git status`, and chose on by default. Reading `HEAD` costs two small file reads and starts no process, so a timer can check often, and a slow or locked repository can't stall the line.

**Rejected.** Running `git rev-parse` or `git status` (a process every 2 seconds, and Article IV allows git only for the agent's typed operations). A separate `branch` item (one more name for a value that only makes sense next to the workspace; the script covers other layouts). A file watcher on `.git` (platform-specific and heavier than a 2 s read). Following a `.git` link (a cloned tree could point it anywhere).

**Source.** User, 2026-12-10: the status line should read `menu.stream (master)`; asked "on by default or opt-in", the user chose on by default. Specifying 137-status-branch. Extends D-080 and spec 115's header.

## D-173 — Faster CI

**Decision.** Spec 138. Every check that ran on a pull request still runs and still gates; they run side by side.

| Job (per target) | Needs | Holds |
| --- | --- | --- |
| JVM tests | — | `mvn install` (coverage on linux-amd64), pnpm 12 cases, skipped-case report |
| native smoke | — | the smoke image and its run |
| native jharness | — | the `jharness` image, its native checks, the P3 gate, the TUI pseudo-terminal check |
| native model helper | — | the helper image |
| local reviewer and package | jharness, helper | the local reviewer, release scripts, candidate archive |
| TARGET (the old check name) | all of the above | fails unless every part succeeded; gathers `smoke-TARGET` |
| SonarQube Cloud (linux-amd64) | JVM tests | report only; nothing waits for it |

- **Native builds.** Each native job runs `mvn -Pnative -pl MODULE -am package -DskipTests` on a fresh runner; the binaries reach the package job as artifacts, whose digests `download-artifact` checks.
- **`-Ob`.** The model helper builds in quick build mode on macOS pull requests, where that halves its build and the reviewer case sets take as long. On Linux the sets ran about 100 s longer with `-Ob` than the build saved, so Linux keeps full optimization; `master`, nightly and releases do everywhere.
- **Reviewer case sets.** They need only the helper and Laya's weights, so they run in the helper job, beside the `jharness` build, when the weights are cached; otherwise the package job pulls the weights and runs them, as before.
- **Watchdog.** Watches every job of the run whose runner label starts with `macos`, and exits once any has a runner. Time while other runs of this repository hold five or more running macOS jobs (the Free plan's limit) doesn't count toward the 5 minutes. It checks once more before cancelling.
- **Reruns.** `ci-macos-rerun.yml` (on `workflow_run`) reruns a pull request's `ci-macos` run when a macOS job was cancelled without a runner: the whole run when no job had one, the cancelled and failed jobs otherwise. Twice at most, only the branch's newest run, never a release branch, never a run where a macOS job ran and failed. After the third attempt D-149's local macOS run still applies.
- **Parallel JVM tests.** PARALLEL_DECISION

**Why.** A pull request waited 40 minutes for macOS and 25 for linux-amd64 (#241), because one job per target ran the tests and four native builds in a row. The macOS smoke build took up to ten minutes as the first native build after the tests in the same job: Native Image sizes its heap from the runner's total memory, and the slow builds show the signs of swapping (few, long GCs; peak RSS near 2.8 GB of 7.5; CPU load 1.7 of 3). Of 25 `ci-macos` runs in four days with a job that never got a runner, 23 had zero to two of the repository's macOS jobs running: GitHub had no runner, and each needed a manual `gh run rerun`. Jobs that miss GitHub's first placement get a runner at about 303 or 604 s, or are cancelled at 901 s. With four macOS jobs per run, the old watchdog would also have cancelled runs waiting only for the account's own slots.

**Rejected.** Dropping or merging checks (the user: "without reducing the fundamental checks"). A longer watchdog limit (D-149's 5 minutes stands; reruns cover the misses). Fewer macOS jobs to spare the five slots (the slower path for every run, to help only bursts). Self-hosted or larger macOS runners.

**Source.** User, 2026-12-11 ("without reducing the fundamental checks; such as integrity, security, functionality"; the six items of spec 138). Specifying 138-faster-ci. Amends D-143 and D-149; D-117 had kept automatic reruns for later.

**Amended by D-198** (2026-12-14): a failed GitHub API call is tried three times, then the watchdog reports unknown and exits without failing or cancelling.

## D-174 — Todo lists in the browser view

**Decision.** Spec 139. A `todo.updated` event shows in the conversation as the terminal shows it: a step header, `▸ todos (1/4 done)`, with `[sub-N]` before it for a subagent, then one row per item with its mark: `✓` done (dim), `▸` in progress (the theme's accent), `☐` pending (the text color). A long item wraps with a hanging indent under its text. The menu's Todos panel builds its rows from the same function, with the same marks and colors, and keeps its numbers and buttons.

**Why.** The page put the whole list on one wrapped step line, and the in-progress mark `▸`, the same glyph as the step prefix, read as a new step. The terminal's layout was already the one the user liked.

**Rejected.** A different mark for in progress in the page only (the two views would differ). A table or checkboxes (the stream is read-only; the panel and `/todos` edit). Collapsing older lists (out of scope; each update stays where it happened, as in the terminal).

**Source.** User, 2026-12-11: "The todos in the TUI are nicely shown, but in the Web UI they are not." Specifying 139-web-todo-list. Extends spec 036's todo lines and spec 048's viewer.

## D-175 — The model on the agent cards

**Decision.** Spec 140. Each agent card's second row starts with the model profile its subagent runs, `opus · 8 steps · 23s`, cut to 24 characters; the tooltip names it as the header names main's: `profile (model-id)`, or the profile alone when the two are the same.

| Started as | Shows |
| --- | --- |
| Inheriting | main's profile when it started |
| A custom agent with `model` | the custom agent's profile |
| `api.spawnAgent({model})` | that profile |
| In a session without a profile (`--replay`) | the shared provider's model id, which used to be `session` |

- **Resolved at the start.** The profile was already fixed when the subagent started; its provider's `model()` is now kept beside it as `modelId`. Main's `/model` changes only later subagents, so a running or finished card keeps its label, which is the truth.
- **Carried.** `subagent.started`, `api.agents`, `Session.Subagent` and the control state's `agents[]` have `model` and `modelId`; `jharness log` shows both. The watch link has no cards; its `started` line reads `started on opus (claude-opus-4): TASK` from the event.
- **TUI.** `/agents` already had a MODEL column with the profile; it stays, so both name the model the same way.

**Why.** The user couldn't tell which model a subagent ran. The profile is what the user picks and what the header shows; the model id is in the tooltip so the card stays narrow.

**Rejected.** The full `profile (model-id)` in the row (too wide for the menu). Looking up the profile's model when the card is drawn (a profile edited later would relabel a finished subagent).

**Source.** User, 2026-12-11: "the Agents section doesn't show the subagent's model. Can we show which model the agent is running?" Specifying 140-agent-card-model. Extends D-165.

## D-176 — The main view shows only the main agent

**Decision.** Spec 141. Both UIs follow the browser's rule.

| Event of a subagent that isn't followed | Terminal main view | Browser "main" |
| --- | --- | --- |
| Start, follow-up | `▸ [sub-1] started: TASK (/follow sub-1 to watch)`, `… continued: …` (`in the background` for one) | `[sub-1] ▸ started: TASK (Agent: sub-1 shows its steps)` |
| Steps, results, diffs, todos, processes, compaction, reviewer lines | Hidden | Hidden |
| End | Hidden; one started with `/a-NAME` shows its end and reply | Hidden |
| Question (`subagent.waiting`), `permission.asked`, a question's timeout | Shown | Shown |
| Missing git token (`git.credentials_needed`) | Shown | — |

- **Following.** `/follow sub-N` shows a subagent's reply, steps and diffs, in the background or in the foreground. For a foreground one it works during the main turn that waits for it; a question that waits for the user ends the watch, so the prompt can ask it.
- **Elsewhere.** `/agents sub-N` and `jharness log --agent sub-N` list everything; `/events all` still prints every event line.
- **Waiting.** The start line is the hint while the main agent waits on a foreground subagent; nothing else prints until it ends.

**Why.** "In the browser, main shows only the main agent; in the terminal I also see the subagents' step lines and their diffs, printed with no label, so they look like the main agent's" (user, 2026-12-11). Asked which rule should hold for both, the user chose the browser's.

**Rejected.** The terminal's old rule in the browser (a mixed view in both). Labelling the diffs but keeping them on main (still not main's output). Hiding the start line (the screen would be silent while the main agent waits).

**Source.** User, 2026-12-11 ("Browser's rule": "Terminal's main view shows only main's own output; you'd follow a subagent (/follow sub-N) to see its steps"). Specifying 141-main-view-only-main. Amends D-065 (a background subagent's end line) and D-069 (only background subagents could be followed).

## D-177 — Font, size and line spacing in the browser view

**Decision.** Spec 142. The menu's View section has Font, Size and Line spacing next to Theme. Fonts are system stacks: System (the page's earlier `system-ui` stack), Helvetica / Arial, Georgia, Verdana and Monospace. Sizes are 13, 15, 17, 19 and 21 px for the root, and every font size in the stylesheet is in rem. Line spacing is 1.3, 1.5 or 1.75 for prose, with code at 1.3, 1.45 or 1.6. Code keeps its monospace stack in every font. Defaults: System, Medium (15 px), Normal, which compute to the earlier look. Each choice is stored per browser (`jharness.font`, `jharness.size`, `jharness.spacing`); a stored name that isn't an option gets the default. `jharnessTextStyle` maps names to fixed values set as custom properties on the root.

**Why.** The user asked for a few well-known fonts, a few sizes and a useful line spacing choice. System stacks need no download, so the strict CSP stays and the page works offline. One root size with rem keeps the header, panes and cards in proportion.

**Rejected.** Web fonts (a CSP change and a network fetch). A free font or size field (style text from input). Browser zoom only (it also scales paddings and panes, and the page can't remember it). A server-side setting (the theme's "terminal's" link is enough; reading comfort is per device).

**Source.** User, 2026-12-11: "The font and font size should be configurable. Doesn't need to be very detailed. Maybe 3-5 different well-known fonts, and 3-5 levels of font size. Also, the line spacing should be configurable, again not much, but something useful." Specifying 142-web-font-settings. Extends spec 121's theme picker and spec 115's menu.

## D-178 — Reviewer timing and /reviewer

**Decision.** Spec 143. The reviewer's events say how long each review took and how much it was sent, and `/reviewer` sums them up.

| Field | In | Meaning |
| --- | --- | --- |
| `durationMs` | `review.verdict`, `review.failed` | From sending the request to its answer or failure, measured by the host, less `waitedMs` |
| `inputChars` | both | The request's characters as sent: the user's request, the summary, a server's detail (diff), the question |
| `waitedMs` | both, when above 0 | A local review's wait before the helper got it: the model's load (up to 30 s) or the review before it |

- **`/reviewer`.** The reviewer (`MODEL at URL`, or `Laya on this machine` with not downloaded, can't run, loading, ready with load time and memory, failed or stopped), the thresholds, rule checks, `timeoutMs`, `onError`; reviews since the last start-up by outcome, failures with the last error, rule checks, skipped; median and slowest `durationMs` with the slowest's `inputChars`, the longest `waitedMs`; then `jharness log last --type review. --type reviewer.`.
- **Hint.** When timeouts are 3 or more or at least half the reviews: "T of N reviews timed out (10 s); the slowest took 14.2 s with 9,800 characters; consider a larger reviewer.timeoutMs." Otherwise 3 or more failures get one line naming the count and what `onError` did.
- **Read-only.** It reads the session log, as `/usage` does; it never sends a request or emits an event, so it works during a turn. Off, it says how to turn the reviewer on.
- **Browser view.** Not there: the menu has no reviewer panel and its Session section is for control links only. The data is in `jharness log` and the watch link's raw events.

**Why.** A user saw "reviewer failed on editFile: no answer within 10000 ms; asking you" with Laya and asked how to find out whether the reviewer works. Without times and sizes a slow model, a busy machine, a queue and a large input looked the same.

**Rejected.** A probe request from `/reviewer` (it would spend a review and could ask nothing of the user's request). Counting `durationMs` from before the rule checks and the wait, as before (it hid queueing). A browser panel now (no natural place in the menu).

**Source.** User, 2026-12-11: "How can I find whether the reviewer is working as expected? or if there is a problem." Specifying 143-reviewer-status. Extends D-031, D-108, D-110.

## D-179 — AGENTS.md and instruction files per profile

**Decision.** Spec 144. Extends D-019 ("instructions file `JHARNESS.md`"), which stays accepted: `JHARNESS.md` is still JHarness's own file, now read after others.

1. The system prompt holds the files in the `instructions` setting, in order, then the workspace's `JHARNESS.md` (always, last), then `~/.jharness/JHARNESS.md`. Each under `# Project instructions (NAME)`; each optional.
2. `instructions` is a top-level list, default `["AGENTS.md"]`; a profile in `models` may set its own, which replaces it for that profile (keyed by profile name, not model id). At most 16 entries; the shape is checked with the other settings.
3. Each path is relative and inside the workspace after symlinks, a regular file of at most 1 MiB, not on the deny list and not under `.jharness/`. A refused entry is a start-up warning, never a stop; a missing file is skipped; `/context` lists both. 32 KB per file; the listed files 64 KB together (`JHARNESS.md` keeps its own 32 KB).
4. A project's `.jharness/settings.json` sets the lists only when trusted (a profile's list alone is allowed); the files themselves are read in untrusted projects, as `JHARNESS.md` was.
5. `/model`, or the browser's model select, to a profile with another list builds the system prompt again, prints `instructions: A → B` and emits `instructions.changed`; the next request misses the prompt cache once. A subagent on another profile gets that profile's files. `instructions.loaded` records the files at start.
6. The built-in prompt says, in one line, to read `README.md` when the model needs to know what the project is and to follow pointers in the instruction files when they matter; and that those files come from the repository and don't outrank the user, whose own file and messages do. `README.md`, `CLAUDE.md` (unless listed) and linked files aren't loaded; `.jharness/settings.json` is never shown to the model.

**Why.** Many repositories already keep agent notes in `AGENTS.md`; reading it by default makes JHarness useful there without a copy. Different models need different notes (a small local model needs more spelled out), so the list is per profile. `JHARNESS.md` last lets JHarness-specific notes win; the user's file last of all, since repository text must not outrank the user.

**Rejected.** Loading `CLAUDE.md` by default (another tool's file, often with tool-specific advice). Following links or loading the README (prompt size; the model reads them when needed). Keying lists by model id (profiles are what the user names and switches). Absolute paths or files outside the workspace (a project setting could pull in the user's files). Keeping the old prompt after a switch (the new model would get the other model's notes).

**Source.** User, 2026-12-11: "Do the Spec 144: the AGENTS.md proposal", after reading the proposal (AGENTS.md then JHARNESS.md; per-profile `instructions`; rebuild on switch; README pointer; repository files don't outrank the user). Specifying 144-agents-md.

## D-180 — Dictation in the browser view, with live text

**Decision.** Spec 145. The control link's message box has a microphone button and a dictation key. The page records (`getUserMedia`, an AudioWorklet served from the page's own origin, resampled to 16 kHz mono 16-bit) and posts a chunk a second to `POST /control/dictation/chunk` with a recording id and sequence numbers; `start`, `stop` and `cancel` go to `POST /control/dictation`. JHarness transcribes with the same `whisper-cli` and Whisper base.en as D-145, sandboxed, no network.

| Part | Choice |
| --- | --- |
| Live text | `LiveTranscriber` (reusable; spec 147's terminal live text feeds it): a pass about every 2 s over the not-yet-final tail; a pause (0.6 s of quiet 20 ms frames after speech, energy-based) makes the text up to it final, never transcribed again; without pauses a cut at the quietest point near 25 s; one pass at a time, and a pass slower than the interval makes the next wait as long as it took |
| Page | A strip above the message box: final text normal, the draft tail dimmed; stop runs one last pass and inserts the whole text at the cursor; nothing is sent; Esc cancels |
| Key | Per browser, pressed into a field in the menu (`jharness.dictationKey`); default Ctrl+Shift+Space, Alt+Space on Linux; browser-reserved, message-box and bare keys refused; hold to talk or tap to start and stop |
| Button | Next to Send, control link only; a click toggles, a hold talks; red with the elapsed time while recording; an accessible name |
| Limits | Control token and Origin; one recording per session; chunks in order, at most 96 KiB, 5 minutes in all, no faster than speech; 30 s idle expiry; audio in memory, a 0600 WAV per `whisper-cli` run, deleted after |
| Security | Secure context needed (https through Tailscale Serve, or loopback); `Permissions-Policy: microphone=(self)`; CSP unchanged; events carry no text; no `api` method |

**Why.** The user wanted to dictate in the browser too and chose that the browser records and JHarness transcribes locally, so the voice goes only to their own JHarness. They asked to see the text while speaking, with a few seconds' delay acceptable: re-transcribing only the tail, finalising at pauses and never piling up passes keeps the delay short on a laptop CPU, with a long tail bounded by the 25 s cut (whisper's window is 30 s). Answers to the chunk posts carry the text, so no new stream is needed and the endpoint is easy to test.

**Rejected.** The Web Speech API (audio goes to Google or Apple). Transcribing only on stop (no live text). Re-transcribing the whole recording each pass (slower every second). A WebSocket (a new protocol in the server for what POST answers do). A fixed key (it clashes with some desktops and browsers).

**Source.** User, 2026-12-11: option A, "the browser records, JHarness transcribes with the same local whisper.cpp"; "How can we show the user the text being generated while they speak? A few seconds' delay is ok."; the agreed design (chunks, passes every ~2 s, finalising at pauses, the ~25 s cut, adaptive interval, the strip, insert on stop, Esc); the configurable key with its default and refusals; the microphone button. Specifying 145-web-dictation. Extends D-145 (spec 111), D-130 and D-133.

## D-181 — A Settings panel in the browser view

**Decision.** Spec 146. The browser view's menu keeps what's used while working: the Agent filter, thinking, details and every event; the Session section (mode, model, Last diff, Undo turn, Compact, Clear); Agents, Todos, Commands and Processes; the plugins pane's toggle stays in the header. Theme, Font, Size and Line spacing (D-155's theme picker, D-177) move to a Settings panel: a modal `<dialog>` opened from a gear button named "Settings" in the header. Focus moves into it and returns to the gear; Tab stays inside; Esc, Close and a backdrop click close it. Each setting has a one-line note. "Reset to defaults" removes only those four preferences; "Reset widths" puts the menu's and plugins pane's widths back. The keys, defaults and live effect are unchanged, on the watch and control links. The panel is a list of sections, where later settings go (spec 145's dictation key first).

**Why.** Every new preference made the menu longer, and things set once pushed down the controls used during a session. A dialog keeps the menu short, and one place with sections takes new settings without another redesign.

**Rejected.** A collapsible "Settings" section at the bottom of the menu (still in the way, and hidden on a phone when the menu closes). A separate settings page (leaves the session; a reload loses the stream's place). A reset that also clears the filters or pane widths without asking (they're working state; widths have their own button).

**Source.** User, 2026-12-11, asked: "Do you think we need a settings section in the Web UI, instead of adding everything to the left menu pane?"; the answer "yes", with the split above, was accepted. Specifying 146-web-settings-panel. Amends spec 115's menu and D-177's placement.

## D-182 — Terminal dictation: a configurable key and live text

**Decision.** Spec 147. The terminal's dictation key is a setting, and the text shows while the user speaks.

| Part | Choice |
| --- | --- |
| Setting | `ui.dictationKey`, text such as `"Ctrl+T"` (`ctrl-t`, `C-t`, `^T`), default Ctrl+G; a non-text value is a settings error, an unusable key a start-up warning naming the allowed keys, with Ctrl+G kept |
| Allowed | Ctrl+letter keys minus the terminal's and multiplexers' (Ctrl+A screen, B tmux, C, D, H, I, J, M, Q, S, Z), keys that start longer keys in the prompt (Ctrl+X) and keys bound to another `jharness-` widget, the last two read from the live key map at start-up. The chosen key replaces the prompt's editing function there; Ctrl+G then beeps, since JLine's abort would empty the typed line |
| Not offered | Function keys (macOS's F-row is media keys without Fn; terminals take F1, F10, F11), Alt keys, sequences |
| Live text | `Recorder.listen` hands each recorded block to spec 145's `LiveTranscriber`; rows under dictation's line show the final text (theme `text`) and the draft (theme `dim`), wrapped, the last 3 rows (1 under 16 rows, none under 8), drawn with the status area |
| Stop and Esc | Stop: the last pass, then the whole text at the cursor, unsent. Esc: the rows go, nothing is inserted, a running pass is stopped |
| Events | `dictation.*` as in D-145, without text |

**Why.** The user agreed the terminal's key should be configurable, as the browser's is (D-180), and asked for the same live text. A Ctrl+letter is one byte in every terminal on macOS and Linux; deriving the refused keys from the key map keeps the list right when JHarness binds a new key. Showing the text in the status area reuses its redraw, resize and small-window rules instead of writing into the prompt's buffer, where it would fight the user's typing.

**Rejected.** Function keys (unreliable across macOS and Linux terminals). A hand-kept list of JHarness's keys (it would go stale). Writing the draft into the prompt itself (the cursor and the user's typing would move under it). A new `/settings` command (none exists; the setting is a line in `settings.json`).

**Source.** User, 2026-12-11: "I agree with 'The terminal's key could be made configurable too'; we need to implement it. Also, I think the terminal should get the same live text." Specifying 147-terminal-dictation. Extends D-145 (spec 111) and D-180 (spec 145).

## D-183 — Closing idle subagents

**Decision.** Spec 148.

| Who | How | Running | Idle | Talked to / started by the user | Closed |
| --- | --- | --- | --- | --- | --- |
| Agent | `api.stopAgent(name)` | Stopped (background), as before | Closed | Refused with a plain error | No-op, `message: "sub-N was already closed"` |
| User | `/close sub-N`, the card's **Close** | Refused: `/stop sub-N` stops it | Closed | The one they talk to: refused (`/switch main` first) | No-op |
| User | `/close idle` | Skipped | Closed | The one they talk to stays | Skipped |

- **Closing** frees the subagent's isolate and sets `open: false`; its status stays. `messageAgent` and `/switch` refuse it with the existing "is closed" errors. It stays in `api.agents()`, `/agents` (a new OPEN column: `idle`, `closed`, empty while running) and the browser's cards (meta `closed`, no Close).
- **Event.** `subagent.closed {by: agent | user | host, reason}` under the subagent's name; `host` is the 16-open limit. The main view prints nothing for it (D-176); the user's own close prints its feedback line; `/agents sub-N`, the log and the watch link show it.
- **`idleMs`.** `api.agents()` gives each idle subagent the time since its last turn ended, next to `contextTokens`.
- **Prompt.** Reuse an idle subagent with `messageAgent` when its work is related and `idleMs` is under about 5 minutes (it keeps what it read and the cache is warm); else spawn a fresh one; close ones not needed with `stopAgent`.
- **Unchanged.** A foreground subagent can't be reached by `stopAgent` while it runs (the main agent waits for it). Plugins can't call `stopAgent` (D-167).

**Why.** "Is there a way for the model, an api method to close idle agents? … The model I'm working now always starts new agents, doesn't use the existing idle ones. Do the idle agents cost anything?" (user, 2026-12-11). Idle subagents cost no model money and no CPU, about 12–25 MB each. A follow-up resends the whole conversation, so after the provider's prompt cache expires (about 5 minutes) reuse can cost more than a fresh agent; `idleMs` lets the model judge.

**Rejected.** A new `api.closeAgent` (one more method; `stopAgent` already means "end this agent"). Removing closed agents from the lists (their status and reply stay useful; the TUI and the browser list them the same way). Letting the agent close the user's subagents (their replies are the user's, as for `messageAgent`).

**Source.** User, 2026-12-11 ("Do the spec 148"). Specifying 148-close-idle-agents. Extends D-065 and D-087 (spec 080's follow-ups).

## D-184 — Add and remove packages through the build tools

**Decision.** Spec 149.
- **Operations.** The shipped npm, pnpm, Yarn, uv and Cargo definitions get `add` and `remove`. npm: `install --ignore-scripts [--save-dev] PKG` and `uninstall --ignore-scripts PKG`; pnpm: `add --ignore-scripts --ignore-pnpmfile [--save-dev] PKG` and `remove --config.ignore-scripts=true --config.ignore-pnpmfile=true PKG` (pnpm's `remove` refuses the short options); Yarn: `add --mode=skip-build [--dev] PKG` and `remove --mode=skip-build PKG`, with the definition's `YARN_IGNORE_SCRIPTS` and `YARN_ENABLE_SCRIPTS`; uv: `add --no-sync --no-build [--dev] PKG` and `remove --no-sync --no-build [--dev] PKG`, which lock and build nothing (`sync` installs after); Cargo: `add [-p MEMBER] [--dev] CRATE` and `remove [-p MEMBER] [--dev] CRATE`, which build nothing.
- **Fields.** `package` (Cargo `crate`, since its `package` already names the workspace member, `-p`), required; optional `version`; a `dev` flag (uv and Cargo `remove` take it too, since they remove from one table). npm, pnpm, Yarn names: an optional `@scope/` and a lower-case, URL-safe name of at most 214 characters that doesn't start with `.` or `_`; versions: semver versions and ranges (`3.23.8`, `^3`, `>=1 <2`, `^1 || ^2`) or a lower-case dist-tag. uv: a PEP 508 name; versions: up to four PEP 440 specifiers, each with its operator (`>=2,<3`), not `===`. Cargo: a crate name; versions: up to four requirements (`^1`, `>=1.2, <2`). Names and versions ending in an archive extension are refused, and no pattern allows `:`, `/` after the scope, `@` in a version, `#`, spaces outside ranges or a leading `-`, so URLs, git specs, `file:`, `link:`, `workspace:` and `npm:` protocols, paths and tarballs can't be named.
- **One argument.** The package and version reach the tool as one argument, `{package}{version}` with the version field's `args` `["@{}"]` (uv's version keeps its operator: `requests>=2,<3`). Since the name can't start with `-` and the version follows it, the tool can't read either as an option. The format already allowed several placeholders in one argument; nothing in it changed.
- **Approval.** Each run asks like every tool run. The question shows a joined argument as the tool gets it, then the other fields: `npm add zod@^3 · dev`. The reviewer's rule checks look only at file writes, git and MCP calls, so a tool's own change to `package.json` asks once, as the tool run; a hand edit of the manifest still meets the `manifest` check.
- **Not shipped.** `npx`, `npm exec`, `pnpm dlx`, `yarn dlx`, `uvx`, `uv tool run` and `cargo install`: each downloads a package and runs its code, which D-009 kept out; adding a dependency only records it.
- **Updating your copies.** `tools-shipped.txt` in the build lists the SHA-256 of every tool file a JHarness has shipped. At the start, a file in `~/.jharness/tools/` that matches one of them but not this version's was never edited, so it is replaced with this version's, and the start says so once (`Updated ~/.jharness/tools/npm.json to the one this JHarness ships (new: add, remove); you hadn't changed it`; `tools.updates` gains `updated`). A file you edited is never rewritten: the start names it once per shipped version with the shipped operations it lacks and `jharness tools update NAME`, which adds those operations and the fields they use that the file lacks, keeps everything else (a field you have stays yours unless its type differs, which refuses), and writes only a result that loads. A test fails when a shipped file's hash isn't listed, so each change to a definition adds its line.
- **Prompt.** When a tool with `add` and `remove` can run, the tools section says to use them rather than edit `package.json`, `pyproject.toml` or `Cargo.toml`, and that nothing like `npx` runs a package.

**Why.** Agents wrote `package.json` by hand because `install` took no package names. A registry name and version are data, checked as strictly as any field, and recording a dependency runs nothing; the package's code runs later only through the project's own scripts and tests, which a trusted project already runs (D-011). Joining two fields in one argument keeps `zod` and `^3` from being read apart. A list of shipped hashes tells an untouched copy from an edited one for every earlier user, with nothing recorded at seeding time. D-093 rejected updating untouched files because a tool would change without the user knowing; the start now names each file it updates and its new operations, and a file the user changed is still never touched.

**Rejected.** `npx` or `dlx` operations (they run downloaded code). A free-form package spec (URLs, git and paths reach code the registry and proxy never vetted). Running uv's sync inside `add` (it builds source distributions). Replacing edited files, or merging them on every start (the user's file is theirs, D-066). A version field in each definition (users would have to keep it while editing, and old copies have none).

**Source.** A user's agent: "npm works and registry.npmjs.org is reachable. But install can't take package names and there's no npx, so the subagent has to write package.json by hand." The user agreed the design and said "Do the spec 149", 2026-12-11. Extends D-009 and D-066; amends D-093 ("Nothing is updated by itself") for unedited files.

## D-185 — Build tools run in a folder of the project

**Decision.** Spec 150. A tool definition may have a top-level `"folder": {"description": "..."}`. Every operation of that tool then takes a `folder` field: the workspace folder the process starts in, the root when it's left out. It must be an existing folder whose real path is inside the workspace, not in `.git/` or `.jharness/`, not on the deny list, and not starting with `-`; it's checked before the question. The wrapper is looked up in that folder, then each folder above it up to the root, with its `checksum` file relative to where it was found. `npm-script` reads the folder's `package.json`, `pip-requirements` finds the file there, and `yarn-plugins` checks every `.yarnrc.yml` from the folder up to the root. Folder fields are relative to the working folder and must be inside it. Argv, environment and the OS sandbox's grants (the workspace and the tool's caches) don't change, nor do "always" rules. The question and the reviewer's request end `· in api/`, the detail has `folder`, `api.tools()` shows it, and `process.started` records `cwd` relative to the workspace. go, npm, pnpm, yarn, uv, pip, pytest, cargo, gradle and maven ship with it; gofmt keeps its `folder` field, the folder it checks. Seeded copies get it through spec 149's update or `jharness tools reset`.

**Why.** Projects keep apps in subfolders: a Go module in `api/`, a Python app in `py/`, a Node.js app in `web/`. Every tool ran in the root, so `go vet` and `go mod tidy` failed and `npm run` found no `package.json`. One field per call lets one session build every app. A top-level key, not a field with a marker, because every operation takes it and no argv template names it.

**Rejected.** A `-C`/`--prefix` argument per tool (each tool spells it differently, some have none, and Go's `-C` must come first). A project-wide default folder (one folder per session doesn't fit a monorepo). Narrowing the write grant to the folder (builds write to sibling modules and the root's caches; the workspace is already the boundary). Unifying gofmt's argument with the working folder (`gofmt -l` needs no project file, and its output would become relative to the folder).

**Source.** User, 2026-12-11: "The agent should be able to build a go application inside a folder in a project." Then: "this is not just for Go. The agent should be able to build any application inside a folder in a project. A project can have a go app in a folder, a python app in another folder, a nodejs app in a third folder." Specifying 150-tool-folder. Extends D-066 and D-092.

## D-186 — The coding agent merges green pull requests

**Decision.** The coding agent that writes the specs merges a pull request to `master` itself (`gh pr merge --merge`, a merge commit as before) when all of these hold:

1. Every CI check passes except SonarCloud, which is report-only until its comparison (D-139). A macOS job that never got a runner follows D-149: a local macOS run of the same commit passes instead.
2. GitHub shows it `MERGEABLE`, and master is merged into it: conflicts are fixed on the branch first, never on `master`.
3. Its `tasks.md` is ticked, "CI green" included, and the local checks the work needs have passed (the browser and terminal checks on Linux and macOS for viewer and TUI work).
4. A PR that depends on another waits for it (the order is in the PR's description).

After each merge the agent merges master into every other open PR and fixes the conflicts. Changelog PRs (`CHANGELOG.md` only, no CI) merge once they're mergeable. The agent still never commits on `master` or pushes to it, never uses `--admin` or bypasses a failing check, and tells the user what it merged.

**Why.** Waiting for the user's merge after every green PR held the queue: each merge made the next PRs conflict in the shared docs, and they waited again. The finished spec's `spec.md`, `plan.md`, `tasks.md` and its decision say what changed, so the user can read them after the merge.

**Rejected.** Merging with only Linux green, or with a failing check but SonarCloud. Squash or rebase merges (the history has merge commits). Merging on `master` by hand.

**Amended by D-192** (2026-12-12): SonarCloud is gone, so condition 1 is every CI check passes, with no exception but D-149's macOS rule.

**Amended by D-215** (2026-12-14): condition 2 is GitHub reporting the PR `MERGEABLE` (conflict-free against current master); master need not be merged into it first. After a merge, the other open PRs get master merged in only when they conflict.

**Amended by D-224** (2026-12-15): a fifth condition: a pull request that changes code has had an independent adversarial review (`docs/adversarial-review.md`), and every finding is fixed or answered in the description's Review section.

**Source.** User, 2026-12-12: "Me doing the merges slowing us down. I think we are now at a point where, if the build pipeline is green (except Sonar), you can [merge] the PRs. We should amend the decision so that, from now on, you merge the PRs. When you're done with a spec, at the end you update the spec docs anyway. So, when a spec is done I can still read the docs." Amends CLAUDE.md's "the user merges".

## D-187 — Every status row is drawn when the area grows or the screen was cleared

**Decision.** Spec 151. Every draw of the TUI's status area (plugin rows, dictation, the waiting line, the waiting questions, the status line) goes through `StatusArea`, which keeps the rows of the last update. Before an update it first tells JLine's `Status` display what is really on screen, in one update that isn't flushed:

| Before the update | First update | Why |
| --- | --- | --- |
| The area grows by `n` rows | The old rows under `n` blank rows | JLine makes room by scrolling the screen above the area up, so the old rows stay where they were and the new top rows are empty; this tells its display that |
| The screen was cleared (`TuiScreen.clearScreen` calls `StatusArea.cleared()`) | As many blank rows as before | `clear_screen` erased them, but the display still held them |

Then the real update compares with the screen as it is, and writes every row that differs from it. Both updates run under the line reader's lock, as every write to the terminal does (the status widget inside JLine, `whenNotReading`, `toTerminal`), so nothing comes between them. No lock, thread or wait is added; spec 147's move of `redrawRows()` onto the frames thread is untouched.

**Cause.** JLine 4.7.1's `Status.update` writes a row only when its text differs from what its `Display` holds for it, and the display holds rows by their place in the list. When the area grew, JLine scrolled the screen above it up and moved the scroll region, but compared new row `i`, now drawn one row higher per added row, with old row `i`. In spec 128's check alpha's `init` sometimes ended a draw before bravo's: `[alpha, status]` then `[alpha, bravo, status]`. Alpha's row was equal at index 0, so it wasn't written, and its new place, emptied by the scroll, stayed blank until alpha's text changed. Under load the two lines fall into separate draws more often, which is why the check failed more on a busy machine. After a clear, the same rows wrote nothing at all.

**Why.** A row whose text is known must be on screen; waiting longer in the check or ordering the plugins' starts would only make the timing rarer. The fix needs only JLine's public `Status` API and changes no locking, so the main prompt stays live (D-088) and spec 147's deadlock fix holds.

**Rejected.** Redrawing every row in full on every frame (more output each 100 ms for a case that only arises when the area grows or after a clear). `Status.reset()` before a growing update (it resets the scroll region and scrolls the screen again). Reading or replacing JLine's private display by reflection (native image configuration, and breaks on an upgrade). Making the tmux check wait longer.

**Source.** Spec 128's tmux check: a blank plugin row about 1 in 14–36 runs on Linux, more on a loaded macOS machine (notes in specs 143, 145, 146 and 147). Specifying 151-plugin-row-redraw. JLine's behaviour is pinned by `StatusAreaTest`; an upstream report is the user's to send.

## D-188 — Agent names in the terminal

**Decision.** Spec 152. A subagent's name is its custom agent's (`customAgent`), the same one the browser's agent card shows in its second row (spec 140). `default`, `main`, `all` and `sub-N` aren't names: such a subagent goes by `sub-N` as before.

| Where | Unnamed | Named (`tester`, sub-27) |
| --- | --- | --- |
| Prompt after `/switch` | `sub-27> ` | `tester (sub-27)> ` |
| `/switch` line | `Talking to sub-27 (TASK). …` | `Talking to tester (sub-27). …` |
| Status line | `sub-27` | `tester` |
| Start line on main | `▸ [sub-27] started: TASK (/follow sub-27 to watch)` | `▸ [tester] started in the background: TASK (/follow sub-27 to watch)` |
| Done line of a `/a-NAME` run | `▸ [sub-27] done after N steps (/agents sub-27 shows its events)` | `▸ [tester] done after N steps (/agents sub-27 shows its events)` |

The name drops control, format and space characters and is cut to 20 characters with `…`, so the prompt stays narrow at 80 columns. The commands' hints keep `sub-N`, which always finds the one subagent. After `/switch` to a finished subagent the dim line is `Its last reply ended with: LINE`, LINE being the last line of its last reply with text, on one line and cut from the left to fit the terminal; with no reply text, `Its last turn ended: STATUS.`

**Why.** The user starts `/a-tester` and then sees only `sub-27`, a number they never chose. The name says who they talk to; the number stays where a command needs it.

**Rejected.** `sub-27(tester)>` (the number first; the user agreed to name first). Dropping `sub-N` from the prompt (two `tester`s would look the same). Renaming the subagents themselves, which the events, the log and `api.agents()` key on. Names on every line a subagent prints (questions, `/follow` headers): those keep `sub-N` for now.

**Source.** User, 2026-12-12: "Do you think it is better to see `sub-27(tester)>` instead of `sub-27`?", then agreed to the table above; the `Its last reply ended with: done` line was found in the same session.

## D-189 — Local reviews sized for about 3 s, no timeout cascade, a helper sandbox without the project

**Decision.** Spec 153.

| Part | What |
| --- | --- |
| Budget | After each load, the helper answers two fixed calibration requests (30 and 400 characters of request text). Through those two times, `t(n) = a + k·n^1.5` gives the request text `n` that takes 3 s; it is kept from 200 (the floor, also before the calibration and where 3 s isn't reached) to 1,000 (the ceiling). A short one over 3 s skips the longer one. They run only while no review waits; `reviewer.helper.calibrated` records them; a restart calibrates again |
| Cut | Main's `userRequest`, or a subagent's `userRequest` and `agentTask` together (half each, what one doesn't need goes to the other), keep their start and end around ` … (N characters left out) … `. Laya's summary is cut at 300 (was 1,000). The hosted reviewer still gets 8,000 each; the rule checks read the whole request |
| Timeout | `timeoutMs` stays 10,000 (500–60,000), now the safety net. A timeout restarts the helper (`reviewer.helper.restarted`); the next review waits for the reload and counts it in `waitedMs`. Restarts after timeouts don't count against `MAX_RESTARTS` (1, for a helper that stops by itself) |
| Stop | `reviewer.helper.failed` has `exitCode`, `signal` and `stderr` (last 5 lines, at most 1,000 characters); `process.completed` records the exit, once |
| Auto turns | A `turn.started` with `auto: true` doesn't replace the request the reviewer and the rule checks read |
| `/reviewer` | The input budget, the last stop after a restart, restarts after timeouts; timed-out reviews apart from the times; failures say what `onError` did; the hint names the 60,000 limit |
| Sandbox | The helper's grants have no workspace: bubblewrap binds none and mounts an empty read-only folder in its place; Seatbelt allows no write and denies reading it. If the helper or its weights are inside the workspace, it stays readable, never writable |

**Measured.** On the Linux VPS (x86-64, 8 vCPUs, loaded by other jobs), a review's helper time against `inputChars` (request text plus about 270 fixed): 301 → 2.7 s, 471 → 4.4 s, 671 → 6–7 s, 871 → 9–11 s, 1,271 → 16–21 s, 2,289 → 39–52 s, with the main thread's CPU-seconds growing about as n^1.5 (2.0, 3.6, 6.0, 8.5, 16, 33–40) and half the work serial. The release test's arm64 machines: 1.1–1.3 s at 270–300, 1.8 s at 500, 2.7 s at 750, 4.6 s at 1,250. So x86-64 gets the floor (even a short review is 2.5–4 s there) and arm64 about 500 characters. The cascade: before, one 1,500-character review that timed out made the next four 200-character reviews time out too, with `waitedMs` 0; after, the next one answered after the reload. Accuracy: `docs/local-reviewer.md`.

**Why.** "reviewer failed on writeFile: no answer within 10000 ms" came even for a 21-byte write: the review carried the user's whole message and a subagent's whole task (up to 8,000 characters each), which take minutes, and the helper kept computing each abandoned request while the next ones timed out behind it. A fixed cap can't fit both a fast and a slow machine, so the machine is measured. Restarting is the only way to stop a request already running in the helper; a deadline the helper honours would only skip queued ones, and with one request at a time there are none. The helper reads its requests on stdin and needs no project folder; leaving it writable gave a compromised model process a way into the project.

**Rejected.** About 1,000 characters each, fixed (8 s per review on x86-64, 20 s for a subagent). A larger default timeout (agents block longer, and it doesn't stop the cascade). A helper-side deadline (the running request still finishes). A helper per agent (memory per subagent). Cancelling inside the model (needs ModelJars changes).

**Source.** User report, 2026-12-12 (many review timeouts with Laya, mostly a subagent's, then a helper stop with only a start-up line); the agreed fix list ("Start working on Spec 153"); "a 3-second target per local review, with per-machine calibration" and "Restrict the helper's sandbox", 2026-12-12; the release test's findings F-05 to F-07. Extends D-108, D-110, D-178.

## D-190 — No typed key lost around a question

**Decision.** The Esc watcher (`EscWatcher`) that reads the terminal while the prompt doesn't (`/answer`, `/switch` while the subagent's turn runs, a turn with a switched-to subagent, `/follow`) keeps every key it reads except Esc, and hands them, in the order typed, to the TUI when it ends, taking the keys still waiting first; the next prompt holds them as text after any text it restores, never sent: an Enter joins what comes before and after it with one space, a last Enter adds nothing, Backspace edits, Tab is a space. A dim line `Typed while it ran; Enter sends it.` shows above that prompt. Nothing typed ahead starts a turn, answers a question or runs a command (`/quit` stays text). It keeps text, Enter, Tab and Backspace; it drops other control keys (Ctrl-D would end the prompt it is typed into) and the rest of an escape sequence after Esc (an arrow's `[A`), at most 64 KiB. A pause for a question first takes the keys already typed (bounded, 200 ms), so the question reads only keys typed after it starts asking. `/switch` to a running subagent starts its watcher before `attend()` lets a held question ask, so the watcher is paused while the question reads. Every wait stays bounded (pause 700 ms, close 500 ms); no new lock is taken.

**Cause.** CI failed `TuiLiveTest.aMainQuestionShowsAtOnceAndTheTypingComesBack` twice on 2026-12-12 with `[write it, two]` for `[write it, draft two]`. When the main agent's question takes the prompt, the prompt's read ends with what it read (spec 067) and `/answer main` runs in raw mode with an Esc watcher whose Esc does nothing. That watcher read every key and dropped all but Esc. Keys the prompt hadn't read yet when the question took over went to it: on a busy runner the prompt can start reading late after Enter (spec 084), or the keys arrive just as its read is woken (JLine's read only ends on the interrupt once its input is empty, and a wake that comes with the keys ends it before them). The watcher also resumed after the answer until `/answer` closed it, so keys typed right after `y` were dropped too. Spec 154's tests reproduce both with ordering hooks, not sleeps. `/switch` had the same drop for every key typed during the subagent's turn, and started its watcher after the held question could already be reading, so the two could take each other's keys.

**Why.** The TUI rule: nothing swallows keys unless the user asked. Keeping the keys in the watcher fixes every place it runs at once, and handing them to the next prompt as text keeps their order without a second reader on the terminal, and lets the user see them before anything is sent.

**Rejected.** Replaying the keys as typed, so a typed-ahead Enter sends: the first version of this spec did, and the user chose otherwise on 2026-12-12; a message sent before the user saw it is worse than one Enter more. Stopping typed-ahead text at the first Enter: what came after would be hidden or lost. Removing `/answer`'s watcher: keys typed before the question showed would then become its answer (`drafty`). Draining the terminal when the prompt's read ends: keys that arrive between the drain and the question would still be lost to the watcher. Typing kept keys back into the terminal's input: JLine has no way to put them in front of what is already there.

**Source.** CI failures on 2026-12-12 (a pull request's macOS JVM job and master's Linux JVM job). Specifying 154-typing-during-questions. Builds on specs 055, 067 and 084 (D-088, D-100, D-117).

## D-191 — Nightly green again

**Decision.** Spec 155.

| Part | Choice |
| --- | --- |
| Host setup | The nightly `native future defaults` job uses `./.github/actions/host-setup`, as CI's native smoke job does: GraalVM, the Maven cache, ripgrep, bubblewrap, npm and the image's Maven and Gradle made owner-writable, Go. No smoke check is skipped |
| Report | `--future-defaults=all` on the two native builds only. The builds, the smoke run and the headless session carry on past a failure; a run step runs when its build succeeded. The summary lists each outcome and the failed smoke checks, and a failed step is a warning on the run. The job stays green (spec 108, AC-02) |
| Mutation | Thresholds stay (security 70, net 77, process 73). New code in those modules comes with tests that assert its behaviour and kill its mutants; spec 155 adds them for the permission gate's code from specs 120, 122 and 128 and for the proxy's per-caller credentials (spec 128's security review) |
| Test order | A test that sends through `HttpClients` loads it before building its first request, as a session does (`useProxy` at its start): the JDK reads the tunnel auth setting once, and if it does so before `HttpClients` clears it, later CONNECTs in that JVM go without credentials |

**Why.** The nightly had failed every night since 2026-12-09. The future-defaults job, added on 2026-12-08, had its own setup without CI's step that makes the runner's `/usr/local` npm owner-writable, so JHarness (spec 015) saw no npm. And `jharness-security` fell to 69 % as untested code reached the gate; behind it, a `jharness-net` test that built a request before loading `HttpClients` made another test fail under PIT's order. A nightly that is always red hides the night something new breaks.

**Rejected.** Skipping the npm smoke check in the nightly (the check is what the report is for). Lowering the security threshold to 69. A copy of the host setup steps in `nightly.yml` (it drifted once already). Failing the run on a future-defaults finding (it's a report of a later GraalVM's defaults).

**Source.** User, 2026-12-12: the nightly has failed every night since 2026-12-09; fix the setup to match CI's native smoke job, keep the threshold and test the new code; the future-defaults steps report as spec 108's AC-02 says. Specifying 155-nightly-green. Amends D-143's nightly job (spec 108).

## D-192 — SonarQube Cloud dropped; its findings fixed

**Decision.** Spec 156. Supersedes D-139; amends D-186 and D-173.

| Part | Choice |
| --- | --- |
| SonarQube Cloud | Removed: the `SonarQube Cloud (report only)` job in `build.yml`, the `sonar.*` properties and `sonar-maven-plugin` in the root `pom.xml`, and `secrets: inherit` in `ci.yml` and `ci-macos.yml` (the token was the only secret `build.yml` read) |
| Merging | Every CI check passes before the coding agent merges (D-186's condition 1 loses "except SonarCloud"); a macOS job that never got a runner still follows D-149 |
| Coverage | JaCoCo stays as before (D-136, spec 103): measured on linux-amd64, summed in the job summary, uploaded as the `coverage` artifact, no gate. Sonar was one reader of it, not the reason for it |
| Action pins | Every `uses:` in `.github/workflows/` and `.github/actions/` outside the repository names a full 40-hex commit SHA with `# vX.Y.Z` after it, actions/* and github/* included. Local `./` actions are exempt |
| Pin check | `scripts/action-pins.py` in the `lint` job, after its own cases (`scripts/action-pins-test.py`): it fails on a tag, a branch, a short SHA, no ref or a missing release comment, naming the file and line |
| Dependabot | `github-actions` covers `/` and `/.github/actions/*` (the composite `host-setup` action wasn't covered); it updates a SHA pin and its comment together |
| Code | A hook's isolate is closed on every path that doesn't keep it, a throw included, and a probe that doesn't name three types is a load error. The egress proxy closes its Unix socket channel when `bind` fails. `ContextProbe` restores an interrupt and stops waiting. `SystemOneReviewer` knows a timeout with `instanceof HttpTimeoutException`, so a connect timeout is one too |

**Why.** In its trial (2026-12-08 to 2026-12-12), Sonar's 158 bugs and vulnerabilities held 4 or 5 real items (about 3 %) not reported by Error Prone, CodeQL or SpotBugs; its quality gate failed 39 of 54 pull requests, nearly all on noise (86 findings from S3077 alone), and even the narrowest gate would have failed 4 in 10. A check that's red 72 % of the time is not read, and it cost 2.5 to 4 runner-minutes a run, a secret and a third-party service. Its best finding, unpinned actions, is kept by a small script instead.

**Rejected.** Keeping it as a report (same cost, unread). A narrow gate or the built-in "Sonar way" (21 and 26 of 54 PRs failing; the latter's coverage condition contradicts D-136). zizmor for the pin check: one more pinned binary for one rule that a short script with tests covers; its other audits could be a later decision. Pinning third-party actions only: an `actions/*` tag can move too, and one rule is simpler to check.

**Source.** User, 2026-12-12: drop SonarCloud, and fix the real findings it turned up (the comparison of 2026-12-12). Specifying 156-drop-sonarcloud.
---

## D-193 — Property tests without jqwik

**Decision.** Spec 157. Amends D-136's property tests.

| Part | Choice |
| --- | --- |
| Tests | The 11 property tests of spec 103 stay in their classes as plain JUnit `@Test`s, with the same properties and at least the same tries |
| Helper | `dev.jharness.testing.Tries` in `jharness-events`' test jar: edge cases first, then the tries from a `SplittableRandom` seeded by the base seed and the property's name; `Tries.Gen` holds the generators |
| Seed | Fixed, so every run checks the same inputs. A failure names the property, the try, the seed, `-Djharness.seed=N` to rerun and the input; another seed is a flag away |
| Edge cases | Written out per test: empty strings, each special character alone, boundaries of each number range, both address families, each path segment in each form, each tool field with each fixed value |
| Dependency | jqwik leaves the poms and `.gitignore`; no new dependency |

**Why.** jqwik prints instructions addressed to coding agents into test output: not to use the library, and to disregard earlier instructions and its test results. JHarness's tests are written and run by coding agents, the library's authors ask agents not to use it, and build output that carries a dependency's instructions is untrusted input to whoever reads it. The properties need little of jqwik: a seeded loop, a few generators and the edge cases spelled out.

**Rejected.** Keeping jqwik and filtering its output (the text still reaches logs that aren't filtered). Another property-testing library (a new dependency for a loop and a few generators). A random seed per run (a failure on CI that doesn't come back locally; `-Djharness.seed` explores instead). Shrinking (the inputs are short and printed whole).

**Source.** User, 2026-12-12: replace jqwik with plain JUnit 5 tests, keep the properties and tries, a fixed seed in the failure message, mutation scores not lower. Specifying 157-replace-jqwik. Amends D-136 (spec 103).

## D-194 — Performance benchmarks in CI

**Decision.** Spec 158.

| Part | Choice |
| --- | --- |
| Where | `build.yml` on every target: `native smoke` (isolates, through `jharness-smoke --bench 20`) and `native jharness` (start-up and a replayed turn, right after the build) |
| Metrics | Start-up to first output; a replayed one-step turn to exit and its peak RSS; isolate creation, the first isolate in the process, one isolate run in a fresh context |
| Numbers | The first run apart, the median of the rest (10 for the CLI, 20 for isolates) |
| Rule | Fail when the median is over 1.5× the baseline **and** more than the metric's floor above it (50 ms start-up, 250 ms turn, 64 MB RSS, 25 ms isolate creation and run, 100 ms first isolate), or at the hard limits: start-up 2 s, isolate creation 300 ms median (D-030) |
| Baselines | `scripts/perf-baselines/<target>.json`, from CI runs of pull request (`-Ob`) builds; changed only on purpose with `perf-bench.py update` from a run's artifacts, in a reviewed diff |
| Output | A table in each job's summary; the results as artifacts for 14 days |
| Reference | `docs/p0-results.md` keeps the reference numbers, measured on the Mac (D-030); CI numbers are for regressions only |

**Why.** The P0 numbers were measured once and nothing failed when they got worse. CI runners differ from run to run, so a single run or a tight threshold would fail PRs on noise; a factor and a floor together fail only a clear slowdown, and the product's own limits fail whatever the baseline.

**Rejected.** A tight threshold (5–20 %): fails on noise. A factor alone: a 3 ms number that's 9 ms on a busy runner would fail. Comparing with the previous run instead of a checked-in baseline: drift goes unseen and a slow run raises the bar. A benchmark framework (JMH) or a history service: a new dependency for six numbers. Benchmarks in the nightly only: a slowdown is found a day after it merged, without its PR.

**Source.** User, 2026-12-13: catch performance slowdowns in CI, with medians over repeated runs, a baseline per target, a factor with headroom and the product's limits kept; the Mac stays the reference machine. Specifying 158-perf-benchmarks-in-ci.

## D-195 — Soak test

**Decision.** Spec 159.

| Part | Choice |
| --- | --- |
| Session | One TUI session of the native binary in a pseudo-terminal, recorded replies, `--mode auto`, a trusted git workspace and its own home; a turn is sent after the last one's `turn.completed` |
| Turns | Files and `rg`, git, `api.http` to a local server through the egress proxy, a foreground subagent, an MCP tool, a JS computation, a text reply; `/clear` every 25 turns |
| Samples | Every 5 s: RSS, file descriptors, threads, child processes (Linux `/proc`, macOS `ps` and `lsof`), session log size, JHarness's private temporary folder |
| Verdict | Least-squares slope per 100 turns over the second half (the first is warm-up); a metric fails over its bound and its floor (`docs/soak-test.md`). The log fails when its last quarter writes over 1.5 times the third quarter's bytes per turn. Also a failure: a turn not done in 120 s, a failed step or model call, an exit code other than 0, a child process or a temporary file left at exit |
| Where | `nightly.yml` job `soak`, linux-amd64 and macos-aarch64, 5 minutes; `soak-minutes` on a manual run; the summary in the job summary, the samples as an artifact for 30 days. The analysis's tests run in the `lint` job |

**Why.** JHarness runs long sessions: a fresh `Context` per run, an `Engine` per subagent, processes, the proxy, MCP servers and the session log. Every other check runs a few turns per process, so a leak per turn would only show in a user's session after hours. A slope over the run's second half finds growth that adds up, and a floor keeps a short run's noise from failing it.

**Rejected.** Many `-p` runs (each is a new process; nothing adds up). A JVM soak in the test suite (the native binary is what ships, and its GC and memory differ). A fixed RSS limit (it depends on the machine and the GC's heap sizing, and misses a slow leak). Comparing the last sample with the first (warm-up growth fails it; one noisy sample decides it). Background subagents in the recording (their replies race the main agent's).

**Source.** User, 2026-12-13: a soak test that finds leaks in long sessions, nightly on Linux and macOS, short and long modes, failing on sustained growth and leftovers. Specifying 159-soak-test.

## D-196 — SpotBugs as a gate

**Decision.** Spec 160. Amends D-141's SpotBugs report.

| Part | Choice |
| --- | --- |
| Findings | Each one is fixed or excluded. An exclusion is a `<Match>` in `config/spotbugs-exclude.xml` naming the class, the methods or fields (a lambda as `lambda$name$N`) and the pattern, under a comment with the reason. No package, class-wide or project-wide pattern |
| Gate | `failOnError` true; `mvn -DskipTests package spotbugs:check` fails on any finding the filter doesn't name. Settings unchanged: `effort=Max`, `threshold=Medium`, FindSecBugs 1.14.0 |
| Where | A `spotbugs` job in `ci.yml` (Linux) on every pull request and push to master, beside the build jobs; the nightly job is removed. `scripts/spotbugs-summary.py` writes what's left to the job summary |
| Time | 2 min 35 s for the CI job on this spec's pull request, 2 min 17 s for the old nightly job; 44 s over `package` on an 8-core machine (140 s against 96 s). A pull request's longest job takes about 10.5 minutes, so the run ends no later |
| First triage | 366 findings on master: 25 fixed (two backtracking regular expressions on untrusted input, nine fields read without their lock, seven stale writes, a per-instance lock on a per-process probe, an unread field, five double `getFileName` calls), 341 excluded with reasons, 0 left |

**Why.** A report of 350 findings wasn't read: the two backtracking patterns had been in it since spec 107. Untrusted input reaches both: a project's requirements file (a name and 2,000 spaces took minutes; 4,000 specifiers overflowed the stack) and the model's reply. While testing the first, the requirements check turned out to split lines only at `\n` while pip splits them as Python's `str.splitlines` does, so an option after a form feed in a comment reached pip unchecked; it splits as pip does now. A gate keeps the next one from landing, and an exclusion that sits next to its reason is checked once.

**Trade-off.** About 2.5 runner minutes per pull request. A false positive in new code needs a filter entry with its reason in the same pull request.

**Rejected.** Nightly only (a finding lands first and is found a day later, by whoever reads the summary). Excluding whole patterns such as `EI_EXPOSE_REP` (it would hide the one that matters). `@SuppressFBWarnings` in the code (a new annotation dependency in every module, and the reasons spread over the code). Copying every record's lists in compact constructors (callers already pass immutable values, and the copies would throw on the nulls some records hold). Lowering to `threshold=Low` or adding sb-contrib (D-141).

**Source.** User, 2026-12-13: make SpotBugs a real gate: triage every finding, fix the real bugs, exclude the rest narrowly with a reason, turn on failure, measure whether it fits in PR CI. Specifying 160-spotbugs-triage. Amends D-141 (spec 107).

## D-197 — A threat model that names its tests

**Decision.** Spec 161.

| Part | Choice |
| --- | --- |
| Document | `docs/threat-model.md`: assets; trust boundaries B1–B11 with a diagram; attackers `model`, `repo`, `extension`, `network`, `local`, `supply`; threats `T-NN` (boundary, attacker, threat, mitigation, tests); gaps `F-NN` with follow-ups; out of scope |
| References | `Class#method` (a test-annotated method in a test class of that name), a security suite case ID, or a repository file with optional text it must hold (`path#text`) for script and workflow checks |
| Check | `ThreatModelTest` (testkit): references resolve; every row names a test or `Gap F-NN`; IDs in order; boundaries, attackers and follow-ups defined and used; every `SecuritySuite` case appears; `SECURITY.md` and `docs/security-suites.md` link it |
| New tests | Others-writable user hooks and commands are refused; the viewer's CSP runs only its own files and it listens on loopback only; no product code replaces TLS trust managers or the host name check (`ArchitectureTest`); every workflow names its permissions, none uses `pull_request_target`, no `run:` block expands `github.*` (`WorkflowSafetyTest`) |
| Follow-ups | F-01 macOS orphans outlive the tree kill (D-056); F-02 sandboxed children read deny-listed workspace files; F-03 agents, skills and functions load others-writable files; F-04 install trusts the release's own checksums, no attestation check, unsigned macOS binaries, tap unchecked; F-05 Maven artifacts not pinned; F-06 credential files off D-048's hidden list stay readable to sandboxed children |

**Why.** Each layer had tests, but nothing tied a test to the threat it answers or showed which threats had none. A document alone rots as tests are renamed; checking its references in the build keeps it honest, and listing gaps as follow-ups keeps them visible.

**Rejected.** A document without a check (it drifts with every rename). Generating the document from test annotations (the threats and mitigations are prose; the tests only prove them). Closing every gap in this spec (F-02 to F-05 need product or release changes of their own).

**Source.** User, 2026-12-13: a written, checked threat model with the tests behind each mitigation, gaps marked honestly, cheap gaps covered now, linked from `SECURITY.md` and `docs/security-suites.md`. Specifying 161-threat-model.

## D-198 — Testing docs in one place

**Decision.** Spec 162.

| Part | Choice |
| --- | --- |
| Folder | `docs/testing/`: `benchmarks.md`, `evals.md`, `manual-checks.md`, `release-test.md`, `security-suites.md`, `soak-test.md`, `threat-model.md`, `load-test.md`, `differential-tests.md`, `contract-tests.md`, `adversarial-review.md` and the phase gate records `p0-results.md`, `p1-gate.md`, `p2-gate.md`, `p3-gate.md` move there with `git mv`; `CONTRIBUTING.md`'s build checks, pinned actions and Maven artifacts, third-party notices and reproducible jars become `static-analysis.md`, its property, fuzz and mutation section (with coverage floors and sandbox skips) `property-fuzz-mutation.md`, its chaos section `chaos.md`, and its contract tests table joins `contract-tests.md`. Earlier decisions, specs, findings and the changelog keep the old paths as history |
| Index | `docs/testing/README.md`: test types (what each catches, tools, where it runs, the local command, spec and decision, doc); every CI job by workflow and job id; not done and why; planned and in-review test work |
| Not done | Exception or crash tracking: never, not even opt-in. Telemetry, canaries and feature flags (D-033); shadow traffic and A/B tests (no service or traffic); RUM (needs telemetry); on-call (no service); formal proofs in Lean, Coq or Z3 (a TLA+ model is planned in spec 181); a coverage gate on every module (D-136; the security packages' floors are D-225) |
| Check | `scripts/testing-docs-check.py` with its cases in the `lint` job: every workflow job has a CI jobs row, every `scripts/*-check*` is named, every `docs/testing/` file is linked; a row for a gone job, a named `scripts/` path that doesn't exist, or a relative link in `docs/testing/` to nothing fails |
| Rule | A spec that adds a kind of test, a CI job or a check script writes its doc into `docs/testing/` and its row into the index |
| Watchdog | `scripts/macos-watchdog.sh` tries a failed or non-numeric GitHub API answer three times, 5 s apart; an unknown start then ends it with a message and exit 0, without cancelling; an unknown count of other runs' jobs counts as not busy. Amends D-173 |

**Why.** Test docs were spread over `CONTRIBUTING.md`, a dozen files in `docs/` and the workflows, and nothing said what isn't tested on purpose. An index without a check drifts with every new job or script. The watchdog compared an API error body as a number (`[: Illegal number: {`) and failed the check on a GitHub hiccup, not a stuck runner; GitHub cancels a job it can't place after 15 minutes, and `ci-macos-rerun` starts that run again.

**Rejected.** One `docs/testing.md` file with links to docs left in place (the user asked for one place). Moving the reviewer calibration (`docs/local-reviewer.md`) and release process (`docs/releasing.md`) docs: they describe product behaviour and the release, and the index links them. Rewriting historical paths in accepted decisions and finished specs.

**Source.** User, 2026-12-13: a testing doc with a table per test type and a "not done and why" table, checked by a lint; 2026-12-14: "A developer who opens the jharness.dev repository should find all the test-related documentation in one place if possible"; exception tracking: "We don't want this". Specifying 162-testing-docs.

## D-199 — Chaos tests

**Decision.** Spec 163.

| Part | Choice |
| --- | --- |
| Fakes | `ChaosServer`: a raw socket on 127.0.0.1 that gives each connection the next queued fault (a response, a reset after a prefix, a stall after a prefix, silence, garbage, a flood without a newline, a reset); `refusedUrl()`. `LogCheck.valid`: every line a JSON event with its envelope, ids rising, each agent's turns started and completed. Both in `jharness-events`' test jar |
| Where | Every PR build: a `*ChaosTest` per area in its module. Native: `scripts/chaos-check.py` in `build.yml`'s `native jharness` job on every target, one `jharness -p` per model fault |
| Rule | A fault that finds a bug gets its failing test first; every call that could hang runs under a deadline |
| Model | `responseTimeout` is the wait for the response to start and the longest a stream may send nothing; a stall isn't retried, as a timeout isn't. A stream that ends or drops before any text is retried. A line or an event over 4 MiB ends the request. A stall's `reason` is `stalled` (D-207: "stopped sending for longer than responseTimeout") |
| MCP | An answer that isn't JSON, an HTTP error or an event over 8 MiB is an `McpException` that says so; the body of an HTTP answer gets what is left of the call's timeout; a stdio line over 8 MiB is dropped as it arrives |
| Proxy | A 502 carries `X-JHarness-Proxy: upstream` and `jharness egress proxy: cannot reach HOST:PORT: REASON`; none is written once a response head or a tunnel's 200 went out. A model request's 502 with that header has `reason` `unreachable: REASON` on `model.retry` and `model.error`, which D-207's wording reads as a server that can't be reached |
| Processes | A child that can't start (its folder deleted) gets `process.completed` with `exitCode` -1 and `error` |
| Session log | A failed write is cut back to the last whole line; the event still reaches the other subscribers; `session.log_notice` (shown on screen) on the first failure and on recovery, with the events lost; opening a log cuts a torn last line, and reading skips one |
| Loop | Any exception below the loop ends the turn with `stopReason` `error` and the exception's class and message; a failed background subagent's delivery adds `[error: …]` |
| Screen | `session.log_notice` and `session.state_failed` are shown |
| Known gaps | On macOS a grandchild left in the background outlives its run (sandbox-exec has no PID namespace; Linux's bubblewrap ends them). File writes stay in place (a write cut midway is restored by `/undo`). Proxy tunnels and relays have no idle limit |

**Why.** The user asked for proof that JHarness recovers cleanly when the world fails. Running each fault found eleven bugs, among them a model stream that stalls after its headers hanging the turn (and a background subagent) for ever, an MCP HTTP answer that hung past its timeout, a full disk that failed every operation through the bus and left a half line that broke `--resume` and `jharness log`, and a proxy that wrote a 502 into a body it was relaying. Faults injected at the socket and the stream are deterministic, need no privileges, and run on every runner.

**Rejected.** A tmpfs to fill (needs privileges on Linux CI and doesn't exist on macOS). Toxiproxy or another fault proxy (a dependency and a process for what a 300-line test server does). A separate idle setting for streams (one more knob; the user guide already tells slow local models to raise `responseTimeout`). Throwing from the session log (the publisher's operation already happened; failing it hides the event from the screen). Fixing the macOS orphan here: it needs a process group or a supervisor for sandbox-exec, a design of its own.

**Source.** User, 2026-12-13: chaos and fault-injection tests that prove JHarness recovers when the model provider, processes, MCP servers, the proxy, the file system or subagents fail; fix the bugs they find. Specifying 163-chaos-tests.

## D-200 — Checks after edits and before done

**Decision.** Spec 164.

| Part | Choice |
| --- | --- |
| Setting | `checks`: `afterEdit` and `beforeDone`, lists of at most 10 checks; `subagents` (false), `maxContinues` (2, 0–5), `outputChars` (4,000, 500–30,000) |
| A check | One `api.tool` call: `tool`, then the request's fields as the agent writes them (`op`, `folder`, the tool's fields). `label` and `paths` are the check's own; `background` and `waitFor` are refused |
| After a step | When the agent's `file.changed` or `folder.deleted` events in that step match a check's `paths` (none: any change), the check runs once, before the step's result goes back, through the step feedback seam (D-202): after folder instructions, before language-server diagnostics; tools that rewrite files don't count |
| Before done | When a reply has no code and files changed since the `beforeDone` checks last ran (or they failed earlier in the turn). A failure makes the agent go on with the output, at most `maxContinues` times a turn, before stop hooks; then the turn ends and `checks.still_failing` names them. A check that couldn't run never makes it go on |
| Running | In the agent's own isolate with its services, so the gate, saved rules, the reviewer, hooks, the OS sandbox, the proxy and `timeouts.process` apply; `check.started` and `check.finished` (`outcome`, `exitCode`, `durationMs`, `summary`) around it. Exit 0 passes |
| To the model | Each outcome; a failure's output whole when it fits `outputChars`, else failing-looking lines first (up to half), then the last lines |
| Subagents | Their changes count for main unless `subagents` is true; then each runs the checks on its own changes |
| Trust | `Settings.untrusted` already keeps nothing of an untrusted project but deny globs, plan mode and offline, so its `checks` are ignored and listed; a trusted project's lists replace the user's |
| Hooks | `postTool` may return `{message}`; added to the step's result under `Hook notes:` (2,000 characters a message, 8,000 a step); `hook.ran` outcome `message` |
| Commands | `/checks` lists the checks and last results; `/checks off` and `on` for the session, at once during a turn |

**Why.** The cheap static analysis layer (lint, type checks, compile, tests) steers the agent best when its result arrives without the model having to remember it. A check as a tool call keeps Article IV whole (no command strings) and reuses every limit and question a tool call already has. Running checks only after steps that changed files, and before done only after changes, keeps questions and build time away from turns that only read. Subagents leave checks to main by default because parallel subagents running the same build in one workspace would race on its output folders.

**Rejected.** A nested `request` object per check (more typing, while only three keys need to be the check's own). Running checks after every step, or on every tool's file writes (noise, and formatters would trigger them). Checks for subagents by default (concurrent builds in one workspace). A message appended to the `api` call's own return value (it is JSON the agent's code parses).

**Source.** User, 2026-12-13: the cheap static analysis layer should steer the agent automatically; afterEdit and beforeDone checks as calls to existing tools, a `postTool` message, `/checks`, docs with examples for Maven, Node, Go and Python. Specifying 164-edit-feedback-loop. Extends D-066, D-073 and D-185.

## D-201 — Instruction files in subfolders

**Decision.** Spec 165. Extends D-179, which stays accepted for the root files.

| Part | Choice |
| --- | --- |
| Trigger | A call by the agent that reads, writes, stats, moves, deletes, lists or greps a path in a workspace subfolder, or runs a tool with `folder` (D-185). The host puts `folders` (real, workspace-relative) on its `api.call`; mounts and the root are never marked |
| Which files | For the folder and each folder between it and the root not yet looked at, root-most first: the entries of the agent's profile's `instructions` list without a `/`, then `JHARNESS.md` |
| Where | Appended to that step's result message, each under `# Instructions for DIR/ (PATH)` after a note that it comes from the repository, applies to that folder and doesn't outrank the user. The system prompt is never rebuilt for them, so the prompt cache holds |
| Once | Each folder once per agent per session. Each subagent has its own record (its context is its own) and uses its profile's list; a file already in the agent's system prompt or loaded through another link isn't loaded again |
| Limits | D-179's path checks (relative, inside the workspace after symlinks, no `.jharness/`, not on the deny list, a regular file up to 1 MiB); `.git/` folders are skipped. 32 KB per file, 64 KB per agent until it forgets them; past that, cut, then refused with a warning |
| Forgetting | `/clear` and a compaction (manual or automatic) forget the agent's record, keeping files still in the kept messages; the next touch loads them again. `--resume` and `--fork` rebuild main's record from the labels |
| Trust | Read in untrusted projects, as the root files are. `"folderInstructions": false` turns it off; an untrusted project may set only `false` |
| Seen | `instructions.loaded` per folder with `folder`, `listed`, `files`, `sizes`, `missing`, `refused`, `totalChars`; a dim TUI step line and a browser step line; `/context` lists main's and the talked-to subagent's files |

**Why.** Monorepos keep notes per app (`web/AGENTS.md`, `api/AGENTS.md`); the root-only rule of D-179 missed them. Loading them when the agent first works in a folder gives it the notes it needs then, without loading every folder's notes at the start. Putting them in the conversation keeps the prompt cache, which a rebuilt system prompt would miss on every new folder. A per-agent cap fits per-agent contexts; a session-wide one would starve later subagents. After a compaction the summary doesn't carry the files' text, so they come again.

**Rejected.** Walking the tree at the start (prompt size, and most folders are never touched). Rebuilding the system prompt per folder (a cache miss each time). One record for the session (a subagent would lack files main had). Per-folder paths from list entries with a `/` (`docs/LOCAL-MODEL.md` names one root file). Re-reading changed files during a session.

**Source.** User, 2026-12-13: load folder-scoped instruction files when an agent first works in a subfolder, as a labelled message rather than a rebuilt prompt, with the root files' safety, per-agent for subagents, `/context` and a `folderInstructions` setting. Specifying 165-folder-instructions.

## D-202 — Language server diagnostics after edits

**Decision.** Spec 166. Amends constitution Article IV (the processes the host may start) and the matching line of `CLAUDE.md`.

| Part | Choice |
| --- | --- |
| Process kind | Language servers join Article IV's list: started only through `ProcessRunner` with an argument list (never `sh -c`), in the OS sandbox every child runs in (spec 177's hidden home and workspace files apply), with the `PATH` folders of its own program and the `programs` it names |
| Configuration | `languageServers` in the user's own settings: server name to `command` (a program on `PATH`, not a path, never a shell or a command runner), `args`, `files`, `rootMarkers`, `programs`, `env`, `writable`, `network`, `languageId`, `initializationOptions`, `enabled` and the limits. Shipped entries for `java` (`jdtls`), `typescript` (`typescript-language-server --stdio`), `go` (`gopls`) and `python` (`pyright-langserver --stdio`) are used only when their program is on `PATH`; a user entry for a shipped name changes only the keys it sets |
| Projects | Servers may run a project's code (its own `typescript`, Gradle build scripts in jdtls, a `.venv` Python), so none starts in an untrusted project (Article VII). A trusted project may only set `enabled` for servers the user's settings or the shipped entries define; every other key and any new name is ignored and reported |
| Network | Off by default: the server has no network at all. `"network": true` in the user's entry routes it through the egress proxy, like a stdio MCP server. Go's module proxy and toolchain downloads are off (`GOPROXY=off`, `GOTOOLCHAIN=local`) |
| Limits | Per server, from configuration with fixed ranges (none can be removed): `memory` (resident memory of its process tree, 2GB, 64MB–32GB), `cpu` (CPU time, 1h, 10s–24h), `start` (`initialize`, 60s, 5s–10m), `wait` (longest wait in a step, 5s, 1s–1m), `settle` (500ms, 100ms–10s), `idle` (15m, 1m–24h), `maxDiagnostics` (20, 1–200). Memory is read without a process: `/proc` on Linux, `proc_pid_rusage` on macOS |
| When | On the first step that changes a file a server's `files` match, by any agent; one server per root (the nearest folder above the file holding a root marker, else the workspace). Started on a session thread that lives as long as the session (bubblewrap's `--die-with-parent`); `initialize` on a thread of its own, without `processId` (the sandbox's process namespace hides ours) |
| What the model gets | After the step's code, before its result goes back: `didOpen` or full-text `didChange`, then `didSave`, for each changed file; then a wait until each has diagnostics newer than the change and the server was quiet for `settle`, at most `wait`, less on Esc. Errors and warnings only: the edited files first, then other files published since, at most `maxDiagnostics` lines of 300 characters, under `Language server diagnostics after this step (languageServers in settings):`. A server still starting says so and its diagnostics come with that agent's next step |
| Seam | `AgentLoop.StepFeedback` appends the text after the capped result; spec 164's checks (D-200) can share it |
| Robustness | A server that ends by itself, fails to start or goes over a limit restarts once with the files it had open; a second time it is off for the session, the model told once and the user by an error line. Idle servers stop (`shutdown`, `exit`, then the tree kill); `/lsp off` stops all; the session's end stops all, with `ProcessRunner`'s tree kill |
| Visible | Events `lsp.started`, `lsp.stopped` (`reason`: `idle`, `off`, `exit`, `crashed`, `limit`, `start_failed`, `disabled`), `lsp.diagnostics` (counts and `waitedMs`) and `lsp.toggled`; a dim step line in the terminal and the same line in the browser view; `/lsp` lists the servers, their state and last diagnostics, `/lsp on\|off` for the session |
| Client | A small hand-written LSP client (`jharness-lsp`): Content-Length framing, JSON-RPC requests by id, answers for `workspace/configuration`, `workspace/workspaceFolders`, capability registration and progress; every other server request is refused, so a server never edits files (`workspace/applyEdit`) |

**Why.** Types and unresolved symbols are the cheapest feedback after an edit, cheaper than a compile or a test run, and every language has a server that gives them. Running one is a process like a build tool, so it gets the same rules: typed arguments, the sandbox, no network and limits. A server can run project code, which only a trusted project may do.

**Rejected.** An LSP library such as LSP4J (larger, reflection-heavy, and the client needs only a few messages). Starting servers at session start (most sessions never edit that language; jdtls takes seconds and hundreds of MB). Letting a trusted project name its own server command (a project would choose a program to run; it may only choose among the user's). Waiting for a slow server in every step (the model waits instead of working; a later step gets the diagnostics). Incremental `didChange` (full text is always valid and simpler). Restarting crashed servers without a limit (a server that crashes on a file would restart on every step).

**Source.** User, 2026-12-13: "it is OK to run the language server (jdtls, tsserver, gopls, pyright, etc.) when needed"; give the model diagnostics right after it edits files, before tests. Specifying 166-language-server-diagnostics.

## D-203 — Prose rules turned into hooks

**Decision.** Spec 167.

| Part | Choice |
| --- | --- |
| Command | `/hook-from-rule` lists the imperative rules of the instruction files in the prompt and `~/.jharness/JHARNESS.md`, numbered with their file (list items and sentences with never, always, must, don't, do not, or starting with only, avoid, no; code blocks, tables, headings and comments skipped; at most 40). `/hook-from-rule N` or `/hook-from-rule TEXT` drafts one; `--project` saves it in the project's hooks. Tab completes the numbers and `--project` |
| The turn | One normal main-agent turn with a dedicated prompt (`[/hook-from-rule] …`), on the worker like `/compact` from the browser, so the prompt stays live and messages queue; not during another turn. The reply has a `hook` block (not `js`, which would run) and a `json` block `{name, cases: [{expect: block\|allow, call: {api, kind, summary, detail}}]}` with at least one of each, or only `{"cannot": "…"}` for a rule a program can't check |
| The test | The host loads the file as `HookRunner` does, in a fresh `subagent`-profile isolate (the hook limits), and calls `preTool` per case with the same input and code; the hook's own `api` calls are refused. A throw or a limit fails the case; after a limit the rest are skipped. Every case must pass, and the hook must define `preTool` |
| Saving | Only after the user's yes to a `CONFIG` question that shows the whole file (yes or no, never "always"; the browser can answer it). The user's `~/.jharness/hooks/NAME.js` (0600) or a trusted project's `.jharness/hooks/NAME.js` (0644); a name taken gets `-2`; folders made when missing, never through a link; the file created new, never replaced. An untrusted project is refused before the model is asked and again at the save |
| Loading | Hooks load only at start (D-211): "Saved …. Hooks load only at start, so restart jharness to use it."; `/extensions hooks` names it too |
| Events | `hook.proposed` (`rule`, `scope`, `hookable`, `name`, `path`, `cases`, or `reason`), `hook.tested` (`name`, `passed`, `failed`, `cases`), `hook.saved` (`name`, `scope`, `path`), `hook.declined` (`rule`, `by`: `user`, `model`, `reply`, `tests`, `trust` or `error`, `reason`); the browser view shows each as a step line |

**Why.** A rule in AGENTS.md is only advice to the model; a hook is enforced by the host on every call of every agent. Drafting is the model's job, but the host checks the result before anything exists on disk, and the user reads the exact file and says yes. Running the cases through the loader's own code means a hook that passes is one that loads and behaves the same. A rule about taste gets a plain no instead of a hook that pretends.

**Rejected.** Letting agent code write the hook file (it would be a `CONFIG` change by the model, and the test would be its own). A new `api` call for the draft (it widens the facade for one command). Saving a hook with a failing case (the user would enforce a rule the hook gets wrong). Loading the saved hook mid-session (D-211 keeps hooks start-only). Asking for the scope in the question (the question takes y or n; `--project` says it up front). Testing `postTool` and `stop` (cases are calls to refuse or allow; those functions refuse nothing).

**Source.** User, 2026-12-14: a guided way from a prose rule to an enforced hook, with test cases run before saving, an explicit yes, the trust rules for project hooks and events per step. Specifying 167-hook-from-rule.

## D-204 — Contract tests

**Decision.** Spec 168.

| Part | Choice |
| --- | --- |
| Data | `contracts/` at the root: `models/anthropic-messages/`, `models/openai-chat/`, `mcp/`, `events/`, `forges/github/`; each contract names its sources, API version and the day it was checked; fixtures are the docs' examples unchanged |
| Checker | `JsonSchema` in `jharness-events`' test jar: the draft-07 keywords used; another keyword throws |
| Rules | What JHarness sends is checked closed; answers open (required fields and types; new fields and event types pass) |
| Both ways | JHarness's requests, headers and its reading of each fixture; every fake's answers (`Streams`, the Python model and MCP servers, `chaos-check.py`, chunks in test sources, `McpClientTest`, `McpChaosTest`, `GitHubPullsTest`) |
| MCP | `schema-2025-06-18.json`: the 36 definitions JHarness uses and what they refer to, verbatim, with a `$comment` of the source commit and roots |
| Events | `events.schema.json`: the envelope, every host type with its fields, guest patterns, the headless `result` record; equals `EventTypes`; every `publish` call's type and fields are in it; `LogCheck.valid` checks each line; the viewer reads only fields defined for the type it handles |
| Forges | `contracts/forges/<forge>/contract.json` with `operations`, and a runner in `ForgeContractTest.RUNNERS`; a folder without one fails (GitLab and Gitea, spec 172) |
| Fixes | `AnthropicProvider` takes `message_delta`'s input and cache counts (cumulative); `McpClient` over HTTP sends the version the server answered, the closing DELETE too |
| CI | Ordinary JVM tests in each module; no network |

**Why.** The user asked for proof that the fakes the tests use match the real protocols. Written from the docs, the contracts found that JHarness under-reported input tokens and cost whenever Anthropic's server tools ran (the docs' web-search stream: 2,679 counted of 10,682), that it sent its own MCP version after a server answered an older one, and drift in nearly every fake: OpenAI chunks without their required `id`, `object`, `created` and `model`, MCP initialize answers without `capabilities`, a GitHub pull request with three fields.

**Rejected.** A JSON Schema library (a dependency for test code, its Native Image story irrelevant but its build output not; the subset is 250 lines). Recording real API traffic (needs keys and the network, and records one account's answers, not the promise). The whole MCP schema (91 definitions, most for features JHarness doesn't use; the trimmed copy keeps every reference whole). Generating the event schema at build time from `EventTypes` (would agree with the code by construction; the point is a file a change must update). Checking answers closed (real APIs add fields; the tests would break on the provider's schedule).

**Source.** User, 2026-12-14: contract tests that pin the fakes to the real model provider, MCP, event stream and forge protocols, run as data against both sides, in the existing CI jobs. Specifying 168-contract-tests.

## D-205 — Load tests

**Decision.** Spec 169.

| Part | Choice |
| --- | --- |
| Session | One native TUI session in a pseudo-terminal, `--mode auto`, a trusted git workspace and its own home, as the soak test (D-195) |
| Model | A local OpenAI-compatible server, a model profile's `baseUrl`; each reply is picked by the `[[load:ID]]` marker in the prompt and the steps since, so agents running at once get their own replies in any order |
| Load | Bursts of 16 background subagents (the most) and 2 more the limit refuses, each with files, `rg`, git, `api.http` and an MCP tool; keys typed at the main prompt during each; large outputs; 8 viewers (7 reading, 1 stuck) with a ninth refused; an MCP server with 500 tools; 5 plugins on every event |
| Verdict | Bounds per measurement, set from runs on Linux and macOS with margin (`docs/load-test.md`); checks that every cap held, every step and model call succeeded, every reading viewer got every event, the stuck one was cut, nothing was left at exit |
| Where | `nightly.yml` job `load`, linux-amd64 and macos-aarch64, 3 rounds; `load-rounds` on a manual run; the summary in the job summary, the run as an artifact for 30 days. PR CI runs only the analysis's tests (`lint` job): a run needs a native build |

**Why.** The soak test runs one thing at a time; nothing ran many at once or one at its largest. The first runs found eight bugs: a diff that took minutes, a 9.5 MB log line, a late viewer cut at once, a lost line per batch, a stuck viewer holding a slot, events shown twice after a reconnect, `LiveFeed` growing per event, and HTTP clients left open (hundreds of threads and descriptors after a few bursts).

**Rejected.** `--replay` (one queue that concurrent agents race for). Many sessions at once (users run one). A JVM load test (the native binary's threads and memory are what ship). A load run in every PR (a native build first; the nightly catches it a day later).

**Source.** User, 2026-12-13: load tests for many subagents at once, large outputs, viewer fan-out, many MCP tools and plugins; bounds from measurements; nightly on Linux and macOS with a longer manual run. Specifying 169-load-tests.

## D-206 — Differential tests

**Decision.** Spec 170.

| Part | Choice |
| --- | --- |
| Sessions | `scripts/differential.py run`: headless `-p` runs with `--replay` (files and `rg`, git, `api.http` through the proxy, a subagent, an MCP tool, a hook, a custom agent, JS errors, sandbox limits, resume, `--output json`), the `log`, `usage`, `tools` and `--version` commands, `jharness view`'s files and events, and a TUI session with the example plugin; step results logged with `api.emit` |
| Stream | The session logs' events, normalised (dropped `id` and `ts`; folders, session ids, ports, commit hashes, durations, pids, `rg` timings and what a limit measured replaced), grouped by run and agent with each agent's order kept; a TUI turn compared as a set |
| Compare | Records matched by run, agent and position; the first difference named with its fields. `scripts/differential-allow.json` masks fields or drops events per pair (`runtime`, `os`, `repeat`), each entry with a required reason |
| Where | JVM vs native: `build.yml`'s `native jharness` job on every target, the class path from the native build's own Maven run, both streams as an artifact. Linux vs macOS: `nightly.yml`, the soak job's binaries, job `differential-os` |
| Old logs | `SessionLogGoldenTest`: logs written by 0.0.1, 0.0.2, 0.0.3 and the current code, and a hand-written edge log, through `jharness log` and the viewer (`app.js` in GraalJS on a stand-in DOM); golden files, rewritten with `-Djharness.golden.update=true` |

**Why.** The product is unit-tested on the JVM but ships as a native image, where a missing reflection entry, resource or charset fails only on the path that needs it; it ships on Linux and macOS, whose differences showed only to users; and session logs outlive the reader that wrote them. Comparing whole event streams finds a gap without a test written for it, and the allow-list keeps each expected difference visible with its reason.

**Rejected.** Fixed clocks and ids inside JHarness for tests (a product change for a test; normalising does the same). Comparing the terminal's screen (layout and timing differ; the log is the source of truth). A global event order (agents and plugins run on their own threads). Linux vs macOS in PR CI (the macOS run is a separate workflow and its runners are scarce). Old binaries in the test (only their logs are needed; the logs are checked in once). A real browser for the viewer golden (D-086 keeps those checks manual).

**Source.** User, 2026-12-14: differential tests of the JVM build against the native binary and of Linux against macOS, with an allow-list of expected differences, and old session logs replayed through today's readers. Specifying 170-differential-tests.

## D-207 — Model failures, retries and stops in plain words

**Decision.** Spec 171. Extends D-058 (retries) and spec 055's waiting commands.

| Part | Choice |
| --- | --- |
| Who | `PROFILE at SERVER`: the profile name and the host and port of `baseUrl`; `server` on `model.retry` and `model.error`, and `profile`, `reason`, `attempts` on `model.error` |
| What | Per cause (`ModelTrouble`): 5xx "isn't answering properly" (500 "had an internal error", 529 "is overloaded"), 429 "is rate limiting requests", 408 "timed out the request", 401/403 "refused the API key", 404 "doesn't know this model or address", other 4xx "refused the request" with the server's words, a refused connection "can't be reached; is the server running?", timeouts, a broken stream "cut the reply off"; the status or exception in parentheses |
| Retry line | The waiting line, in place, with a countdown, `Esc stops` and `/model switches`, shorter forms when narrow; a dim line each when there is no waiting line (also at `/events none`), the first naming the keys; `-p` text on stderr. The session log is unchanged |
| Out of retries | `✗` the cause, the attempts, "Check the server, or switch with /model NAME."; `-p` on stderr |
| The message | A main turn that ends before any reply text or step, without notes, takes its message back out of the conversation; the terminal adds it to the history if it isn't the last entry. Typed-ahead Enter still never sends (D-190) |
| `/model` mid-turn | During a failed request's retry wait (the provider's `retrying()`), it switches and ends the wait (`abandonRetry()`); the loop sends the request to the new provider. Otherwise it is checked and queued, the last one winning, and applied when the turn ends or after Esc, before queued messages. The browser's model menu does the same |
| Other commands | `/clear`, `/compact`, `/diff`, `/undo`, `/rewind`, `/switch NAME`, `/follow`: "can't run during the main agent's turn; send it again when the turn ends, or Esc stops the turn now" (the browser: "stop the turn now"); not queued |
| Esc | A notice per state: retry wait, waiting for the answer, streaming (the partial reply stays in the conversation), code, a foreground tool, a question (denied), a foreground subagent, before the request; then the message kept, the turn's file changes kept with `/undo`, or no files changed; a queued `/model` adds `Now using NAME.` `turn.completed` carries `notice`, `stoppedAt`, `unsent`, `filesChanged`; the browser's timeline shows the notice. A subagent's own turn says `Stopped.` |

**Why.** The user's screen showed four lines naming the provider type and a bare status code, a `/model` that was refused instead of queued, and a bare `[interrupted]`. A user reads which model and server failed, what it means, and what to do; the switch helps most exactly while a failing request waits. Taking an unanswered message back makes ↑ and Enter a clean resend.

**Rejected.** Queueing every waiting command (a `/clear` or `/rewind` that runs later surprises; `/switch` and `/follow` would take the prompt at an odd moment). Cutting a request in flight on `/model` (it may be about to answer). Keeping the unanswered message in the conversation (sending it again would send it twice). Pre-filling the prompt with it (the prompt is live during the turn and may hold other typing). Changing the retry policy (spec 163 tests it).

**Source.** User, 2026-12-13: the TUI output of a failing local server; make it friendlier, name the profile and server, one retry line, a clear final message, `/model` during retries, a meaningful Esc message for every state. Specifying 171-friendly-model-errors.

## D-208 — Pull requests on more git hosts

**Decision.** Spec 172. Extends D-169 (git tokens) and spec 114's `pr`.

| Part | Choice |
| --- | --- |
| Adapter | `Forge` (in `jharness-net`, `dev.jharness.net.forge`): URL rules, the API base (may be another host than git's), auth header, request body, the answer's number, URL and draft, refusals in words, whether drafts exist. `ForgeClient` sends, checks the address, redacts and shapes the result for all |
| Hosts | Built in: `github.com`, `gitlab.com`, `codeberg.org` (Forgejo). Others: `"git": {"hosts": {"HOST[:PORT]": "github" \| "gitlab" \| "gitea" \| "forgejo"}}` in `~/.jharness/settings.json`; a project never sets `git` (D-055); a built-in host named as another kind stops start-up |
| Tokens | `git.credentials` as in D-169, matched on the git host and path (GitLab subgroups match `HOST/GROUP` and `HOST`); sent only to the adapter's API for that host, which is fixed per adapter (the same host, `api.github.com` for github.com); a request built for any other address isn't sent; redirects aren't followed |
| Remotes | https (checked as for push), ssh and scp-like for `pr` only; an ssh port isn't the web port |
| GitHub | Unchanged on github.com; Enterprise Server on `https://HOST/api/v3` with the same request |
| GitLab | `POST /api/v4/projects/ENCODED_PATH/merge_requests`, `PRIVATE-TOKEN`; `iid` and `web_url` map to `number` and `url`. The create API has no draft field: a draft adds `Draft: ` to the title |
| Gitea, Forgejo | `POST /api/v1/repos/OWNER/REPO/pulls`, `Authorization: token`. No draft field (a `WIP:` title is the instance's work in progress): `draft: true` is refused before asking |
| Events | `github.pr_created` unchanged for github.com; `git.pr_created` with `provider` and `host` for the rest |
| Next | Bitbucket Cloud (API on `api.bitbucket.org`, Basic or Bearer) and Data Center (`/scm/` and port 7999 remotes, `rest/api/latest`) are new adapters in spec 173 |

**Why.** Many teams host on GitHub Enterprise Server, GitLab or Gitea; the agent could push there but not open the pull request. One small interface keeps each product's quirks in one class and the security rules (where a token goes, who names a host) in shared code with shared tests.

**Rejected.** Guessing a self-hosted host's product from its URL or by probing it (a probe would send requests, and a guess could send a token to the wrong API). Letting a trusted project name hosts (it could point the user's token at a host it controls). A separate token setting per API host (the key stays the git host's, as the user already maps it). Emulating Gitea drafts with a `WIP:` prefix (the prefixes are each instance's to set). Renaming `github.pr_created` (log readers use it).

**Source.** User, 2026-12-14: add GitHub Enterprise Server, GitLab and Gitea/Forgejo pull requests behind a clean provider boundary that Bitbucket Cloud and Data Center fit next; self-hosted hosts in the user's settings only; tokens only to their host. Specifying 172-more-git-hosts.

## D-210 — Collapsible menu sections in the browser view

**Decision.** Spec 174.

| Part | Choice |
| --- | --- |
| Sections | View, Session, Agents, Todos, Commands, Processes: each a `<details>` with a `<summary>` title, the same disclosure (`▸ Title`) |
| Default | All closed: on first open the menu shows only the titles |
| Remembered | Per browser, in `jharness.sections` (a JSON list of open names, checked on read: known names only, at most 64 of 80 characters) |
| Plugins pane | Each plugin's section is closed until opened and remembered the same way (`plugin:NAME`); its badge and pill stay on the title |
| Working or idle | In the header after the status items (it was on Session's title); the watch link shows none |
| Events | Nothing opens a section by itself. Questions stay above the message box; the jump button and the dictation strip are outside the menu; the Agents title counts waiting subagents in the warning color, Todos and Processes keep their counts, a waiting plugin shows `asking` on its title |
| Reset to defaults | Also closes every section and removes `jharness.dictationKey` (the key goes back to the platform's default). Amends D-181: the open sections and the dictation key are now set-once preferences |
| Dictation key | In the Settings panel's Dictation section (control link only), with spec 145's behaviour unchanged; Esc while it takes keys keeps the key and the panel open |
| Gear | An inline SVG cog with eight teeth, `currentColor`, same name and focus ring |
| Text width | A Settings choice beside Font, Size and Line spacing: Narrow 760 px, Normal 980 px (the default, as before), Wide 1280 px, Full (no maximum: the space beside the menu, with the same 16 px padding). One custom property (`--text-width`) sets the maximum of the conversation and the message box, so they stay aligned; stored as `jharness.width` (a bad value gives Normal), reset by Reset to defaults; a narrower window just uses its width; code blocks and tables keep their own scroll |
| Todos panel | A list for main and each running or waiting subagent, and any other with items, named as the terminal names it, with its done count: `tester (sub-1) · 2/5`, or `no todo items`. Each list is a `<details>`: main's open by default, the others closed, remembered in `jharness.sections` (`todo:AGENT`, `-todo:main` when main's is closed); Reset to defaults puts them back. The View's Agent filter shows one agent's list. Done and Remove become icon buttons (✓, a trash can) from inline SVG templates in `currentColor`, named and titled `Mark item 3 done` and `Remove item 3`, sized in em, Remove in the error color; Add becomes a **+** icon button on the same row |

**Why.** The menu was long before the user had chosen anything: two always-open sections, status text and controls. Titles alone show what is there, one click opens a section and it stays open. A section that opened itself on an event would move the menu under the pointer and undo the user's choice; the counts already say when something arrives, and everything that needs an answer is outside the menu. Working or idle is a status, so it goes where the other status items are. The dictation key is set once, which is what the Settings panel is for (D-181 named it as the panel's next setting). The Todos panel listed only agents with items, so a subagent's empty list was nowhere and the user couldn't tell where its todos would go; a list per running agent, folded like the sections, answers that, and icons keep long items from wrapping around two text buttons. The conversation's 980 px maximum gave a large text few words per line; the width is the reader's choice, in px so it doesn't shrink with the text.

**Rejected.** Keeping View open by default (the user asked for titles only). Opening Agents when a subagent waits, or Todos when the list changes (moves the menu; the question is answered above the message box). A dot on Session while working (the header says it in words). Leaving the plugins pane open by default (the user listed Plugins among the closed sections; its title shows the pill). Keeping the dictation key out of Reset to defaults (it is now one of the panel's settings, and spec 146's note says each stored one is reset).

**Source.** User, 2026-12-13: View and Session collapsible like the others, all closed by default with only titles shown, remembered per browser, Reset to defaults closing them, keyboard and accessibility, auto-opening events still reachable; the dictation key into the Settings panel; a clearer gear icon; the Todos panel with a collapsible list per running agent, following the Agent filter, with icon buttons; a Text width setting (the text was always as wide as the message box). Specifying 174-collapsible-menu. Amends D-181 (spec 146) and D-180 (spec 145's place for the key).

## D-211 — Changing extensions while running

**Decision.** Spec 175.

| Part | Choice |
| --- | --- |
| Plugins | `/plugins reload` reads both folders again with the start's checks and trust: new folders start (`init` runs), changed ones (`plugin.json` or `plugin.js`) restart with fresh state, removed or broken ones stop, unchanged ones keep running and their state. `plugins.unloaded` per stopped plugin, then `plugins.reloaded`. The browser's control link has Reload plugins at the end of the pane (a user's click, nothing to an agent) |
| Trust | As at the start: an untrusted project's plugins never load and are named; a plugin added to a trusted project loads without a new question and is named; `--no-plugins`, `-p` and `plugins.enabled: false` load none and say which |
| Messages | One sentence per extension that differs from disk, the same for every kind: what changed (new, changed, removed, broken with its error, untrusted, unconfirmed, start-only) and the command that picks it up. `/plugins NAME`, `/plugins`, `/extensions KIND` and `/extensions` show them |
| `/extensions reload` | Plugins and `statusline.js` at once; MCP servers (from the user's `mcp` only), tool definitions and instruction files on one long-lived reload thread, after the main turn when one runs; the system prompt is built again when its text changed; `extensions.reloaded` says what changed |
| Hooks | Start-only; named with "restart jharness to use it" |
| Commands | Read again when a file in `~/.jharness/commands/` or a trusted project's `.jharness/commands/` changes |
| Project tools | Reloaded only while none is new or changed since the user confirmed them in `trusted.json`; otherwise no tool reloads and each such tool is named |

**Why.** A user copied the example plugin into the project while JHarness ran, and `/plugins changes` said `No plugin changes.` (the "no plugin NAME" message), `/plugins` and `/extensions plugins` said there were none and how to add one: true at the start, misleading after it. A reload keeps the session (its conversation, subagents and processes), and the same trust rules keep a reload from loading anything a start wouldn't. Hooks guard every call: loading or dropping one mid-session would change what earlier approvals relied on. A turn's system prompt and tools stay as they were until it ends; a stdio MCP server must start on a thread that outlives it (bubblewrap's `--die-with-parent`).

**Rejected.** Watching the folders and loading on change (a file half copied, a project's change loading without the user doing anything). Reloading hooks. Reloading every setting (limits and the reviewer are read once by design). A reload that restarts every plugin (loses state for nothing). Asking the project-tool question mid-session (a question that takes the prompt; the next start asks it).

**Source.** User, 2026-12-13: the `/plugins changes` report; `/plugins reload`, messages that say why, an audit of the other kinds and `/extensions reload` where safe, with the same trust rules. Specifying 175-extensions-reload.

**Amended.** [D-320](#d-320--a-reload-reads-the-models-and-their-keys) (spec 267): `/extensions reload` also reads the model profiles and their keys again.

## D-212 — One event level list, stamped by the host, and /follow all

**Decision.** Spec 176. Amends D-006 (one more envelope field) and spec 126 (the browser's details become a level).

| Part | Choice |
| --- | --- |
| Levels | `none` (replies and what needs you), `steps` (the default), `details` (also each api call, permission decision and foreground process), `all` (every event, as event lines too) |
| `level` | An envelope field after `type`: the lowest choice that shows the event. `none` means every choice shows it. Set by `EventLevel.of(agent, type, body)` in `jharness-events` for host, guest and plugin events; a guest's own `level` is dropped |
| Old logs | A line without one of the four gets it from the same function when the browser's feed or stream-json reads it |
| Filters | Both sides compare only: the terminal's `EventPrinter.shown` and the page's `jharnessShows`; an unknown level counts as `all`. A test runs one fixture stream through both |
| Terminal | `/events none\|steps\|details\|all`, Tab and `/help`; `ui.events` takes `details`; at `details` a line per api call, permission decision and foreground process |
| Browser | View's **Events** select replaces **details** and **every event**; stored as `jharness.events` per browser, the old details box read once as `details`; **thinking** stays a toggle |
| `/follow all` | Main and every subagent in one stream; subagent lines tagged `[sub-1]` or a custom agent's name `[jack]`, main's untagged (the conversation the user has reads as before; only other agents' lines are marked, as on the main view and in the browser). A subagent's reply prints a whole line at a time with its own Markdown state; its thinking doesn't stream. It doesn't take the prompt and works during a turn; Esc or `/follow main` goes back, and only the next Esc stops a turn |
| Same choices | `/follow` Tab and the browser's Agent select: main, each subagent, all. Plugins and dictation aren't agents there |

**Why.** The two sides had different words for the same thing and their own rules for what is routine, so a user switching between them saw different events; the browser's rules lived in its script. One function on the host is the single place to change, and old logs and tools reading stream-json get the same answer. The fourth stamped value, `none`, exists because otherwise each side would still have to recognise replies and questions itself. Watching every agent at once in the terminal was only possible in the browser.

**Rejected.** Three stamped values with replies and questions outside the levels (each side would classify them again). Keeping spec 126's rule that denied permissions and failing processes show at the default in the browser (they come at `details`; the step's result line still shows an error). Tagging main's lines too (`[main]` on every reply line reads worse and differs from the main view). Streaming a subagent's reply chunks while main streams (two agents' text in one line). Making `/follow all` block like `/follow NAME` (the main prompt never blocks unless asked; this view needs no keys).

**Source.** User, 2026-12-14: one `/events` list on both sides (`none · steps · details · all`) with the browser's Events select replacing its two checkboxes and thinking kept separate; the host stamping each event's level so the sides only filter, documented and tested to show the same events; `/follow all` with each line tagged, Esc back to the main view, the prompt live, and the same agent choices on both sides. Specifying 176-event-levels.

## D-213 — Sandbox hardening: more hidden files, workspace secrets, user-file checks

**Decision.** Spec 177. Amends D-048 (what children can't read). Closes F-02, F-03 and F-06 of D-197's threat model.

| Part | Choice |
| --- | --- |
| Home list | D-048's six plus `~/.git-credentials`, `~/.config/gh`, `~/.config/hub`, `~/.config/glab-cli`, `~/.docker/config.json`, `~/.kube/config`, `~/.npmrc`, `~/.yarnrc.yml`, `~/.m2/settings.xml`, `~/.m2/settings-security.xml`, `~/.gradle/gradle.properties`, `~/.cargo/credentials`, `~/.cargo/credentials.toml`, `~/.pypirc`, `~/.gem/credentials`, `~/.terraform.d/credentials.tfrc.json`, `~/.azure`, `~/.config/op`, `~/.vault-token`, `~/.pgpass`, `~/.my.cnf`, `~/.s3cfg`, `~/.boto`, `~/.oci`, `~/.composer/auth.json`, `~/.config/composer/auth.json`, `~/.huggingface/token`, `~/.cache/huggingface/token`. Hidden from every child; Seatbelt also denies writes to them |
| Workspace | Each run walks the workspace (no links followed, `.git` skipped) and hides what the session's deny list matches: an empty read-only file or an empty folder on Linux, a read and write deny on macOS. More than 2,000 matches refuse the run |
| git | Sees deny-listed workspace files (it runs no repository program, D-052; hiding a tracked `.env.example` would show it changed and could commit it empty). The home list stays hidden from it; JHarness's tokens reach git through `git.credentials` (spec 134) |
| Giving back | `"reads"` in a tool definition, the user's own files only: `~/PATH` on the list or inside a listed folder (never `~/.jharness`), or a deny glob of workspace files. Read-only on both systems |
| Hint | A failed run whose output names a hidden path gets a `hint` with the file and the `reads` entry |
| User files | Agents, skills and functions in `~/.jharness` refuse a file or folder others can write, or a file another user owns, with the tools' wording; group write is allowed, as for hooks and tools |

**Why.** The threat model showed trusted projects' builds and MCP servers reading tokens other tools keep under the home and the workspace's `.env`, which the agent's own `api` can't read; and agents, skills and functions, which reach the prompt or run as code, missing the check every other user extension has. A wider list with an explicit, user-only way back keeps most builds working while closing the common token files.

**Rejected.** Hiding the whole home and granting what each tool needs (most builds read their own configuration; every tool would need a list). Hiding `.git` (builds and `go` read it). Refusing group-writable files (user private groups make it the default for many users; hooks and tools allow it). A `reads` setting for MCP servers and plugins' processes (not needed yet; they get the defaults).

**Amended by D-215** (2026-12-14): hooks, commands, plugins, tool definitions and the status line script get the same check, now one shared check that also lets root's files load; group write stays allowed for every kind; `rg` runs with git's grant, without the workspace walk.

**Source.** User, 2026-12-13: fix F-06 (wider hidden list, a user tool may give one file back read-only, a hint naming the file), F-02 (hide deny-listed workspace files from children, a per-tool exception in the user's own settings) and F-03 (refuse others-writable agents, skills and functions), regression tests first. Specifying 177-sandbox-hardening.

## D-214 — Supply chain: install attestation and pinned Maven artifacts

**Decision.** Spec 178. Narrows F-04 and closes F-05 of D-197's threat model.

| Part | Choice |
| --- | --- |
| Install | After the SHA-256 check, `install.sh` runs `gh attestation verify` on the archive with `--repo canmogol/jharness.dev --signer-workflow canmogol/jharness.dev/.github/workflows/release.yml` (and `--source-ref refs/tags/vX.Y.Z` for a named version) and installs nothing if it fails |
| Without a check | `gh` missing, older than 2.49 or not logged in: installs after the checksum and prints the reason and the hand check. `--require-attestation` or `JHARNESS_ATTESTATION=require` refuses instead |
| Homebrew, macOS | The formula isn't changed (no cheap check inside Homebrew; the user guide gives the hand check of `brew --cache jharness`); macOS signing waits for the Apple Developer account. Both stay in F-04 |
| Maven | Maven Resolver's trusted checksums from `.mvn/maven.config`: SHA-256, one summary file, `failIfMissing`; every artifact a build resolves that isn't a snapshot, plugins and `~/.m2` included. This build's own modules are snapshots, at every JHarness version; no remote repository may serve one, and one already in `~/.m2` isn't checked (D-258) |
| Refresh | `scripts/maven-pins.py update [--native]` records what CI's builds resolve into an empty folder and adds new pins; it never writes over a changed one |
| CI | Every Maven build checks; the `Maven pins` job names each missing or changed artifact with the command, then shows a changed and a missing pin fail a build |
| Reproducible jars | `project.build.outputTimestamp` in the root POM; the `Maven pins` job builds the jars twice from two copies of the commit and compares them byte for byte, naming each differing entry. Native images aren't byte-stable and aren't compared |

**Why.** The release's `SHA256SUMS` comes from the same place as the archive, so it shows a download is whole, not where it came from; the attestation exists already and `gh` checks it without a key to keep. Pinning in Maven's own resolver needs no plugin to trust, checks plugins before they load and covers the native builds, and a Dependabot bump costs one command whose added lines are reviewed with it.

**Rejected.** PGP checks with `pgpverify-maven-plugin` and a key map (the plugin loads unchecked, key servers are flaky, a map entry per signer). A lockfile plugin such as `maven-lockfile` (a third-party plugin, runs after plugins load, plugins not covered by default). `checksumPolicy=fail` alone (the checksum comes from the same repository). Refusing to install without `gh` by default (most machines don't have it logged in). A workflow that refreshes pins on Dependabot pull requests by itself (it would trust whatever was served, unreviewed, with a write token).

**Source.** User, 2026-12-14: close F-04 (check the attestation in `install.sh` when `gh` is there and refuse a failure; otherwise the checksum and one line on the hand check; a flag to require it; `jharness update` if it exists) and F-05 (pin Maven artifacts by checksum or signature, enforced in CI, workable with Dependabot, native builds on Linux and macOS). Then, approved through the lead: a reproducible-build check of the JVM jars in CI; native images not gated. Specifying 178-supply-chain.

## D-215 — Hardening follow-ups: one owner check, `rg`, the keychain, Reload plugins, merging

**Decision.** Spec 179. Amends D-213 (the user-file check, `rg`) and D-186 (merging). Follows up specs 175 and 177.

| Part | Choice |
| --- | --- |
| One check | `dev.jharness.security.UserFiles` for every user extension in `~/.jharness`: agents, skills, functions (spec 177), hooks, commands, plugins, tool definitions and the status line script. A file or its folder that others can write, or that someone other than the user or root owns, is refused: `others can write it or its folder; run chmod o-w on them`, or `NAME belongs to OWNER, not you; only files you or root own load: run chown on it`. Folders: the kind's folder (`hooks`, `commands`, `tools`, `plugins` and the plugin's own, `~/.jharness` for the status line) |
| Group write | Allowed for every kind. Shared-group setups (a team's skills or agents owned by a shared group) and user private groups make it common, and a group is people the owner chose; others-writable and foreign-owned files are what another local user can plant |
| Root | Root's files load: a system-wide install or a provisioned machine may own them, and root can change any file anyway |
| `rg` | Runs with git's grant (`Reads.DENIED_FILES`): no walk of the workspace for deny-listed files; the home list stays hidden. Safe because rg runs no project code and the host drives it through typed operations: `RipgrepSearch` builds `--no-config`, the pattern after `-e`, globs after `-g`, the folder after `--`, never `--pre`, `-z` or `-L`; the deny list's globs follow as `-g !GLOB`, which win over the agent's glob and over ignore files; the folder is the file policy's `read` target; and `HostApi` drops every result path the file policy hides before the agent sees it |
| Keychain | Seatbelt allows every Mach lookup, so a child may reach securityd. `ESC-08` (macOS) checks a throwaway keychain's item, the login keychain's state and its file; until the profile denies them it is a recorded exception whose detail says what was reached (F-07). The block (deny `com.apple.SecurityServer`, `com.apple.securityd`, `com.apple.security.agent` and reads of the keychain folders) lands after its result and a check of git over https, Maven, npm and an MCP server on the Mac |
| Reload plugins | The browser's control link shows the plugins pane with no plugin loaded while plugins may load (`pluginsOn` in its state): `No plugins loaded. …` and **Reload plugins**. Not on the watch link, not with plugins off |
| Merging | D-186's condition 2 becomes: GitHub reports the PR `MERGEABLE` against current master. Master is merged into a PR only when it conflicts, before or after another merge |

**Why.** Spec 177 gave agents, skills and functions an owner check that the older kinds lacked, so one user's file could still be swapped by another through the kinds that only checked others-write; one check with one wording leaves no kind behind. Group write was weighed again and kept. `rg`'s walk cost a run per search for files rg is told to skip and whose results are filtered anyway. The keychain was out of scope in 177 and needs a Mac to answer. The pane appeared only with a plugin, so the first plugin couldn't load from the browser. Merging master into every green PR before merging re-ran CI for nothing when GitHub already knew it was conflict-free.

**Rejected.** Refusing group write (breaks shared groups). Owner checks only for the newest kinds. Giving `rg` its own deny-list bind (the exclusions and the filter already cover it). Blocking the keychain without the Mac's result (could break git over https, Maven, npm or an MCP server that keeps a token there). A Reload button in the menu (the pane is where plugins show). Keeping the master merge as a merge condition.

**Source.** User, 2026-12-14: keep group-writable files; extend the owner check to hooks, commands, plugins and tools with regression tests first; no workspace walk for `rg`; a check for the keychain from sandboxed children on macOS; Reload plugins always visible; merge a PR when CI is green and GitHub says it is mergeable. Specifying 179-hardening-follow-ups.
## D-217 — Model-based tests of the session flow and a TLA+ model

**Decision.** Spec 181.

| Part | Choice |
| --- | --- |
| Model | A small Java model of the session flow beside the test (`SessionFlowModelTest.Flow`): the main agent idle, waiting for the model, on a question or running a foreground subagent; the queue; the automatic-turn count; each subagent's state; the turns' prompts and stop reasons |
| What runs | The live `Tui` (an xterm terminal, its read loop on a thread, keys typed into it) and a real `Session`. Only the model provider is fake: `GatedModel` answers each agent's call when the test says, so every step ends where each agent waits on the model or the user |
| Steps and checks | Each step is picked from a seed among those the model allows, done to the real session and the model, and the test waits (`Await.until`, never a sleep) until the observed state equals the model's. A failure prints the seed and `-Djharness.flow.seed=S`; the base seed is `-Djharness.seed`; 12 sequences of 24 steps by default |
| TLA+ | `tla/SessionFlow.tla`, the same flow with Esc in two parts (the cancel, then the thread interrupt): invariants for one turn at a time, messages sent once and never lost, one outcome per question, foreground subagents inside their turn, nothing after `/exit`, the automatic-turn cap, Esc stopping only its own turn; an action property for Esc; liveness for messages, turns and background subagents. Bounds keep it to about 16,000 states |
| TLC | `scripts/tlc-check.sh` and the `tla` job in `ci.yml`: tla2tools.jar v1.8.0, its SHA-256 checked every run, cached by version, the runner's own Java. A config per fix with the fix off must fail on its property |
| Esc | Stops the automatic turns after any turn it stops, until the user writes again (it did only after an automatic one); Esc read by a question's Esc watcher stops the main turn, also while the watcher stops; the agent loop stops a turn's block and thread only while the turn the Esc was for still runs |

**Why.** The flow runs on several threads at once, and example tests cover only the orders someone thought of. The seeded runs found three bugs in their first hundreds of sequences, each in an order no test had: the agent going on by itself right after Esc, Esc dropped right after an answer, and Esc failing the queued message's turn. A TLA+ model checks the design over every order within its bounds, and the configs with each fix off keep its properties from going vacuous.

**Rejected.** A model-based testing library (none is needed for one model, and test dependencies are kept few, D-193). Driving the session without the TUI (the queue, Esc and the question's prompt live in the TUI). Random replies from the fake model (the test couldn't know where each agent stands). Running TLC in the Maven build (it isn't needed to build and would download in every job). PlusCal (plain TLA+ is short enough here).

**Source.** Roadmap testing plan 158–183 (spec 181), 2026-12-15; the Esc fixes follow spec 054's rule that Esc stops the automatic turns and spec 055's that Esc stops the running turn. Specifying 181-model-based-tests.

## D-218 — Unused code, one formatter, golden tests

**Decision.** Spec 182. Three of the verification layers planned with specs 180 to 183.

| Part | Choice |
| --- | --- |
| Unused-code check | `scripts/UnusedCode.java`, run with `java` after `mvn -DskipTests package` in CI's `spotbugs` job. It reads each module's main and test classes and, for library supertypes, the class path `maven-dependency-plugin:build-classpath` writes in the same run. A use is a reference from another class (code, descriptors, signatures, annotations), dispatch through a supertype or subtype, an override of a JDK or library method, a bridge's target, a class named in a main resource or main string constant (the class only), the members a Native Image file lists, a pom's `<mainClass>`, a method looked up by name, a runtime annotation, or `main`; test code and test resources keep nothing in main code |
| Gate | Unused main code fails unless `config/unused-code-allowlist.txt` lists it as `KEY  # reason`; a stale or reasonless line fails too. Code used only by tests (129 members, package-private hooks) is listed in the job summary, not gated. Private members stay Error Prone's |
| Existing findings | 41 removed. Two listed: the base `HostSockets.covered` and `.visible`, which the spec 197 overloads document against |
| Formatter | palantir-java-format 2.103.0 (`PALANTIR`: 4 spaces, 120 columns, one sorted import block, Javadoc as written) through `spotless-maven-plugin` 3.12.0, on every module's `src/main/java` and `src/test/java` and on `scripts/*.java`; not `spike/`. CI runs `spotless:check`; `spotless:apply` formats locally. Not bound to a phase |
| Format commit | The codebase formatted once, in its own commit, after merging master and just before the pull request; its hash in `.git-blame-ignore-revs` |
| Golden files | `dev.jharness.testing.Golden` (events test jar): compare with a file in the module's sources, or write it under `-Djharness.golden.update=true`. Event streams are normalised as the host stamps them: `id`, `ts`, `session`, the run's folders, durations, process ids, ports, session ids and times inside strings become placeholders; limits and all other fields stay |
| Golden tests | `EventStreamGoldenTest`: a file copy with a todo list, a JS error, an answer only, each with `ReplayProvider` replies, checked against the event contract first. `TuiFramesGoldenTest`: an 80-column xterm when ready, asking to write a file, after the turn, after `/help`, as logical lines (autowrapped rows joined) so long paths don't move the rest; `sandbox.os` and `contextTokens`, which differ by platform, left out of the streams |

**Why.** Dead code had piled up behind specs that replaced their callers (constructor overloads, accessors, a GitHub client), and nothing found it: Error Prone sees private members only. A JDK program over the class files sees across modules, needs no dependency or pin, and knows the JDK's and the libraries' supertypes. Gating test-only code would have meant a 129-line list of hooks the tests are designed around. A single opinionated formatter ends layout review; palantir's 4 spaces and 120 columns change the fewest lines of the code as it was. Golden files make a change to the event stream or the screen a diff a reviewer sees, where the existing tests check only the parts they name.

**Rejected.** PMD or SpotBugs for unused code (private members only). ProGuard `-printusage` (a keep rule per entry point, Java 25 class files only in its newest releases). Gating test-only code now. google-java-format (2 spaces, 100 columns: every line changes) and the Eclipse formatter (a large settings file to review). Formatting in CI or in a lifecycle phase (CI must not rewrite; every local and native build would pay). Golden frames with colors (the `Vt` screen is text; colors are `ThemeStyleTest`'s).

**Source.** User, 2026-12-14: an unused-code check across the modules with a small reviewed allowlist, one Java formatter checked in CI with the codebase formatted once in its own commit, ruff kept for Python, golden tests for the event stream and TUI frames with a documented update, deterministic output. Specifying 182-unused-format-golden.

## D-219 — Deterministic simulation: a host clock and a simulated clock for tests

**Decision.** Spec 183. Builds on D-217.

| Part | Choice |
| --- | --- |
| Clock | `HostClock` in `jharness-events`: `nanoTime`, `millis`, `sleep`, `waitOn(lock, nanos)`, `join(thread, ms)`. `HostClock.SYSTEM` makes the same calls the code made before (`System.nanoTime`, `System.currentTimeMillis`, `Thread.sleep`, `Object.wait`, `Thread.join`), and it is the only clock the product uses |
| What reads it | `EscWatcher` (pause bound, idle poll, close's join; the reads' timeouts are the reader's); `HttpProvider`'s retry back-off and `retry-after` date; `PluginRunner`'s display gap and run interval; the waiting line's and status line's seconds. A session gets it from `Session.Access.clock`, default `SYSTEM` |
| Simulated clock | `SimClock` in the events test jar, beside `Await` and `Tries`. Time stands still until the test moves it: `advance`, `advanceToNext` (the earliest deadline, that waiter alone, ties in the order they started), `stepTo`, `runUntil`. A thread waiting on it is parked; the test checks its own "nothing on the way" condition, then that the threads are parked, before it moves time |
| Terminal input | `SimReader`, a JLine reader whose timeouts are simulated, so whether a byte came within 10 ms of an Esc is the script's choice |
| Seeded runs | `EscWatcherSimTest`: 200 seeded key scripts by default against a model of the watcher; `-Djharness.sim.seed=S` reruns one; fixed cases for the 10 ms window, the 200 ms drain bound, Esc while stopping and Esc in a drain |
| Converted tests | `TuiModelErrorsTest` and `PluginRunnerTest` run on a simulated clock with no real sleep |

**Why.** Spec 181's three Esc races each turned on a timing window, and the tests around them leaned on real time: a
byte within 10 ms, a retry wait of 0.5–1 s that the screen had to show in time, a 1.1 s sleep for a display gap. With
the time under the test's control, an order of events is a seed, the same on any machine, and a bound can be checked to
the millisecond. An interface in the lowest module keeps the product's code paths as they were.

**Rejected.** `java.time.Clock` (it has no waits: a sleep or a lock wait couldn't be simulated). A library for virtual
time (none fits plain threads and monitors without a new dependency, D-193). Moving time on its own whenever every thread
waits (a thread blocked on something the clock doesn't see would let time jump). Putting the TUI's polls for JLine's
reader and its frame timers on the clock in this spec (they wait for the reader, not for time; spec 183's open
questions). A rule in `ArchitectureTest` for the clocked classes (not needed while their simulated tests would hang on a
bypass).

**Source.** Roadmap testing plan 158–183 (spec 183, after 181), 2026-12-14, from the verification layers plan: a
controllable clock and scheduler so the session and TUI tests run the same way every time, the real clock the default,
no new runtime dependency. Specifying 183-deterministic-sim.

## D-220 — Keychain block: Seatbelt denies securityd and the keychain files

**Decision.** Spec 184. Follows D-215, which planned the block behind `ESC-08`'s result on the Mac. Closes F-07 (T-65).

| Part | Choice |
| --- | --- |
| Mach services | `(deny mach-lookup …)` right after `(allow mach-lookup)`: `com.apple.SecurityServer`, `com.apple.securityd`, `com.apple.securityd.systemkeychain`, secd's `com.apple.securityd.xpc`, `.general`, `.ckks`, `.sos`, `.aps`, `com.apple.security.octagon`, `com.apple.security.kcsharing` and `com.apple.security.escrow-update`, `com.apple.security.KeychainStasher`, `com.apple.security.cloudkeychainproxy3`, `com.apple.keychainsharingmessagingd`, `com.apple.security.agent`, `com.apple.security.agent.login`, and CryptoTokenKit's `com.apple.ctkd.token-client` and `com.apple.ctkd.slot-client`. These are the keychain services in the `MachServices` of macOS 27's launchd plists (`com.apple.securityd.plist`, `com.apple.secd.plist` and the others). Every other lookup stays allowed. Credential brokers that stay open (AuthenticationServices, SharedWebCredentials, CoreAuthentication and LocalAuthentication, SecureBackupDaemon) need private entitlements, and a review couldn't get a secret from them |
| Files | `(deny file-read* file-write* …)` of the real user's `~/Library/Keychains` (`user.home`, as securityd serves the OS user), named as given and as its real path, as the last rule of every profile, so no grant (`writable`, `reads`, the proxy folder) reopens it |
| Stays open | `com.apple.trustd`, so TLS trust works for SecureTransport (`curl`), git over https and Java with its default `cacerts`. The system keychain is not reachable (securityd and `com.apple.securityd.systemkeychain` are denied): Java's `KeychainStore-ROOT` sees no roots, and `security find-certificate` on `/Library/Keychains/System.keychain` finds none |
| `ESC-08` | No recorded exception: a reached item, login keychain state or file fails the case on macOS, and a data-protection keychain query must get `errSecNotAvailable` (-25291), the refused lookup |
| Hints | Exact texts kept missing what real libraries print (Python keyring's `(-50, 'Unknown Error')`, `failed to get: -50`, keytar's `An unknown error occurred.`), so the hint is conditional ("If TOOL reads a token from the macOS keychain: …") and its match is loose: on macOS a failed tool run whose output mentions keychain, keyring, `SecKeychain`, `SecItem`, `errSec`, "failed to get", keytar's "An unknown error occurred.", OSStatus or -50, -25291, -25300, -25308 or -34018 gets it, after a hidden file's or refused write's hint: pass the token through the tool's `env` or a credential file given back with `reads`. Every stdio MCP server that starts but fails its handshake on macOS gets the same kind of note naming `secretEnv` and `~/.jharness/secrets`. A false match costs one sentence |
| Checked on the Mac | Before the PR: git fetch over https through the proxy, `npm ci`, `mvn -q -o validate` and a Maven compile, a node MCP server listing and calling its tool, `curl` over https from a child (SecureTransport), the native smoke `--security`; keychain token stores fail with the hint (spec 184's plan, Checks) |

**Why.** `ESC-08` showed on the reference Mac and on CI that a sandboxed npm script read a keychain item and the login keychain's file (D-215). The user, 2026-12-14: "Test first, then block". The checks found nothing the block breaks; tools that kept a token in the keychain have other ways to get it. The PR's adversarial review found that secd, which serves the data-protection and iCloud keychain under `com.apple.securityd.xpc` and its siblings, still answered a child (macOS 27 has no `com.apple.securityd` service), and that the first hint matcher fired on any name with keychain or keyring in it. A second review found that exact texts still missed what real libraries print, so the hint became conditional with a loose match, and that the system keychain is out of reach too. All were fixed before merging.

**Rejected.** Blocking all Mach lookups but a list (too many services a build needs, none of them secret). Hiding `/Library/Keychains` too (the system roots are what TLS trust reads). Using the session's home for the folder (tests and other homes would leave the real keychain open). Keeping the recorded exception (it let a reached keychain pass).

**Source.** User, 2026-12-14: test first, then block the keychain, after checking on the Mac what it breaks. Specifying 184-keychain-block.
## D-221 — Proxy credentials for tools that don't send them, and every refusal logged

**Decision.** Spec 185. Release test 3's F-01: Ubuntu 24.04's npm 9.2.0 (Debian's packaging, with `https-proxy-agent` and `http-proxy-agent` 7 in place of npm's bundled 5) can't download through the egress proxy.

| Part | Choice |
| --- | --- |
| Cause | Debian's npm passes `make-fetch-happen`'s options object (`host`, `port`, `auth`) as the agent's proxy; agent 7 reads `username` and `password` from it, finds none and sends no `Proxy-Authorization`. No npm setting, environment variable or URL form gets the credentials through; nodejs.org's and Homebrew's npm (bundled agents 5, or npm 10 and later with `@npmcli/agent`) send them |
| Bridge | On Linux, `ProxyBridge` (inside the run's network namespace) reads the first request head of each connection, up to 16 KiB, and adds the run's `Proxy-Authorization` after the request line when the head has none. A head with one of its own, any case, passes unchanged; a longer or unfinished head passes as it is; the rest of the connection is copied untouched (the proxy reads one request a connection, and a tunnel's bytes are the client's) |
| Credentials | `ChildSandbox.wrap` writes the caller's `user:password` to `proxy-auth` in that caller's own folder (owner-only, written whole), which only that caller's runs see (spec 128's review), and passes its path as `--auth`; never the value in argv |
| Events | Every request the proxy turns away before its rules is logged as `network.refused` with `status` (407, 400, 411, 431), `reason`, `request` (the method and `host:port` or `scheme://host:port`; never a header, user part, path or query) and the caller when it isn't main. At most 20 a minute per status and reason: any local process can open the port, so past that one line per status and reason gives the count (`suppressed`), at the next minute or when the session ends. The reason is in the key because the JDK's HttpClient and Maven send credentials only after a credential-less 407 (a normal challenge on every new connection); those can't crowd a wrong password or a refused head out of the log. Every reason is a fixed text, so the keys stay few. Reusing one HttpClient per session would cut JHarness's own challenges but not Maven's, so it isn't done here. An allowed host that can't be reached, or that fails before its answer starts, is `network.failed` (`host`, `port`, `reason`); a client's own failure (a short or stalled body, gone before the tunnel) is not: a short body gets a 400 |
| Strict heads | The proxy refuses with a 400 a header line with no colon or no name, a header name with whitespace or other non-token characters before its colon, a folded line and two `Proxy-Authorization` headers (RFC 9112 5.1, 5.2), so a credential header the client wrote oddly can't sit unseen beside the bridge's. The bridge, for its part, adds nothing to a head with any line whose trimmed name is `Proxy-Authorization`, a folded line or a line without a colon, nor when the header would take the head past 16 KiB (the tool then gets the 407) |
| macOS | No bridge: Seatbelt lets the tool reach the proxy's port directly, and a host-side helper that added credentials would let any local process use the proxy. Such a tool still gets a 407, now with an event; Debian's npm doesn't run there |
| Other tools | pnpm (its own `@pnpm/network.proxy-agent`), Yarn classic (`request` and `tunnel-agent`, Debian's `yarnpkg` too), Yarn Berry, uv, pip and Cargo send the credentials of their proxy URL, so they never needed the bridge; on Linux any that didn't would now be covered too |
| Check | `ProxyNetworkTest` drives the requests npm 9 sends (curl through a proxy URL without credentials); CI's Linux JVM tests and `scripts/npm9-proxy-check.sh` run the npm build tool cases with Ubuntu's own npm 9.2.0, including `install` and `add` from an https registry (a TLS stub with a test CA in `cafile`) reached by `CONNECT` through the proxy |

**Why.** The credentials exist so that only the session's own runs, each as its caller, use the proxy (T-54). The bridge is reachable only from inside one run's private network namespace, by processes that can already read the same credentials from their environment, so adding them there lets nothing new in; the allow-list and the questions are unchanged. A 407 that left no trace made F-01 look like a rule problem.

**Rejected.** Accepting requests without credentials on the Unix socket (one socket serves every caller, so a plugin's run could act as main). Putting the credentials on the bridge's command line (other local users can read argv). Patching npm through `NODE_OPTIONS` or a preloaded script (a reserved variable, and code injected into a tool). An `.npmrc` or `npm_config_*` form (none reaches the agent's header). A credential-adding listener on the host for macOS (any local process could use it). Overwriting credentials a request brings (wrong ones would then pass).

**Source.** Release test round 3 (`findings/v0.1.0-SNAPSHOT-3.md`, F-01, high): Ubuntu 24.04 x86-64 and arm64, npm 9.2.0 and Node 18 from Ubuntu's packages, every `api` npm `install` and `add` fails with `407 Proxy Authentication Required` and no `network.*` event. User, through the lead, 2026-12-15: find the cause, a regression test first, fix it without weakening the proxy, log every refused or failed proxy request, check pnpm, Yarn and uv. Specifying 185-npm-proxy-auth.

## D-222 — Release test round 3 fixes: Maven's settings, empty hidden files, the viewer token

**Decision.** Spec 186. Amends D-213 (how a hidden file looks on Linux, Maven's user settings). Fixes release test round 3's F-02 to F-07.

| Part | Choice |
| --- | --- |
| Maven | `{proxySettings}` gives Maven the session's 0600 proxy settings (D-025) as `--global-settings` and `--settings`, so it never opens the hidden `~/.m2/settings.xml`, which stopped it on Linux (refused or empty; macOS's refusal it skips). A user's own `maven.json` with `"reads": ["~/.m2/settings.xml"]` drops `--settings`, and Maven reads the real file, read-only |
| Hidden files on Linux | An empty, read-only regular file is bound over each hidden file: `~/.jharness/sandbox/empty` (0400, in a 0700 folder), which every child sees as an empty folder and none gets writable, so none can change it or catch a new one; one that is gone, not empty, writable, a link or linked twice is made again there in one rename. A policy that isn't a session's (tests) makes its stand-in once under the host's temp folder and refuses runs when a cleaner removed it, rather than make it again where a running child could fill it. Every run with a writable folder that holds the stand-in's folder, as a workspace or a grant at the host's `/tmp` does, gets an empty folder in its place, whether or not it hides a file itself, so no child can change the file every run shares. `/dev/null` was meant to read as empty, but bubblewrap's binds are `nodev`, so every read was refused (`EACCES`), and Yarn stopped on `~/.yarnrc.yml` |
| macOS | Seatbelt can only refuse a read: Maven is covered by the settings above; Yarn with `~/.yarnrc.yml` needs `reads`, which the failed run's hint names; npm and Gradle run either way |
| Viewer token | The page keeps the address's token in the tab's `sessionStorage` and removes it from the address with `history.replaceState`. `GET /` without a token (and without a pairing cookie) stays a 403, with a page and a script (`/reopen.js`, needing no token, holding none) that fetch the page with the tab's stored token and show it in place, or say to open the printed link. A reload navigates nowhere with the token, so the browser's history has only the first visit, the link that was opened; `history.replaceState` alone leaves that one there, and in the address bar's suggestions |
| Isolate classes | The compiled `IsolateManager` and `AgentIsolate`, nested classes too, reference no class of `dev.jharness.process`, `.net` or `.mcp` (no such name in their constant pools); `ArchitectureTest` fails otherwise. What they reach through the api facade isn't this rule's |
| Proxy summary | Each per-minute summary of refusals left out (the credential-less 407s above all) names up to 3 distinct hosts, each at most 64 characters, in a `hosts` field that `jharness log` and `/agents NAME` show; the refusal reasons are a fixed set a test pins, so no reason text comes from a request |
| More hidden files | The XDG places of files already hidden: git's credential store `~/.config/git/credentials`, RubyGems' `~/.local/share/gem/credentials`, Podman's registry logins `~/.config/containers/auth.json` (as Docker's `config.json`), pnpm's `~/.config/pnpm/rc` (an npmrc); and MySQL's `~/.mylogin.cnf` beside `.my.cnf`. Index credentials of pip (`~/.config/pip/pip.conf`, `~/.pip/pip.conf`) and Poetry (`~/.config/pypoetry/auth.toml`), Bundler's `~/.bundle/config`, Terraform's `~/.terraformrc`, NuGet's `~/.nuget/NuGet/NuGet.Config` and Helm's registry logins `~/.config/helm/registry/config.json`; on macOS pip's, Poetry's and glab's places under `~/Library/Application Support` and Helm's and pnpm's under `~/Library/Preferences` |
| Moved by the environment | Read from the host's environment once at start, exactly these: the list's `.config/`, `.local/share/` and `.cache/` files under `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_CACHE_HOME`; the folders `GH_CONFIG_DIR`, `GNUPGHOME`, `CLOUDSDK_CONFIG`, `AZURE_CONFIG_DIR`; `DOCKER_CONFIG/config.json`, `CARGO_HOME/credentials` and `credentials.toml`, `GRADLE_USER_HOME/gradle.properties`, `HF_HOME/token`; the files `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`, `NETRC`, `NPM_CONFIG_USERCONFIG` (either case), `PGPASSFILE`, `HF_TOKEN_PATH`, `PIP_CONFIG_FILE`, `TF_CLI_CONFIG_FILE`, `HELM_REGISTRY_CONFIG`; and each file in `KUBECONFIG`. Hidden as well as the default places. Ignored: a relative or empty value, one that (links resolved, both sides) is or holds the home or the workspace, and one under `/dev`, `/proc` or `/sys` (bubblewrap can't bind there; `KUBECONFIG=<(...)`). A pipe or socket elsewhere is covered like a file. Other variables don't move the list. Podman's default `$XDG_RUNTIME_DIR/containers/auth.json` is under `/run/user`, which D-226 empties for every Linux child; this list doesn't claim it |
| Terminal | No crash report when the window closes (the terminal's writer after close); no "Still waiting: main" between two questions; slash commands' output wraps at words; the retry line keeps the server and "N of M" when narrow; Esc at a question says so; git's empty config query reads as an answer at `details` |

**Why.** Spec 177 hid `~/.m2/settings.xml` for every child, and on Linux Maven fails on a user settings file it can't read or that is empty, so every Maven user there with that file lost the `maven` tool. Pointing Maven at a file JHarness owns keeps the credentials hidden without asking each user for `reads`. The Linux stand-in never matched D-213's "empty read-only file"; the real check with Yarn showed it. A token in the address bar is in a copied address and in every history entry the tab visits; dropping it after the first load and reopening without it leaves the first visit alone in the history, and the tab's storage keeps a reload working without a cookie that would stand for the token on every request.

**Rejected.** Giving `~/.m2/settings.xml` back to Maven by default (its server passwords would reach every build). Removing it from the hidden list (the same). A cookie for the view and control tokens (it would authorize requests the page didn't make; the pairing cookie stays GET-only). Dropping the token without a way back (a reload would end on a bare 403). Yarn-specific variables to skip `~/.yarnrc.yml` (Yarn reads its rc files by name at every level, the project's too). For later: a one-time link that the viewer exchanges for a cookie, so not even the first visit keeps a usable token in the history; it changes how every page request is authorized, so it needs its own spec.

**Source.** Lead, 2026-12-15: fix the Maven settings failure first, with a real Maven run and a user settings file present, Linux and the Mac; check Gradle, npm, Yarn, `.pypirc` and Cargo for the same failure; round 3's F-02 to F-07; the token out of the address bar, an architecture rule for the isolate classes, and the proxy summary from the review of PR #294. Specifying 186-round-3-fixes.

## D-223 — Fewer requests to Maven Central from CI

**Decision.** Spec 187. Builds on D-143 (the cache with a fallback, the 429 retries) and D-214 (the pins).

| Part | Choice |
| --- | --- |
| Cache | `.github/actions/host-setup` keys `~/.m2/repository` on `maven-OS-ARCH-` plus the hash of `.mvn/checksums/checksums.sha256`, `.mvn/maven.config` and `.github/maven-settings.xml`; restore key: the OS and architecture's last cache. One job per OS and architecture saves it, after resolving the union (`save-maven-cache`: the `Maven pins` job on Linux x64, the JVM tests job on Linux arm64 and macOS, each loading the native-image plugin too); every other job only restores, so about 0.9 GB per pinned set, under GitHub's 10 GB with pull requests open. Every Maven job of `ci`, `build`, `nightly`, `dependencies` and `release` uses the action; `spike` keeps its own (no pins), `codeql` runs no Maven |
| Plugin versions | Workflows and scripts call goals as `group:artifact:goal` with the version in the root POM, or as `group:artifact:version:goal`; never by prefix, since Maven 3.9 reads every plugin group's metadata to map a prefix even when the POM manages the plugin. `scripts/maven-plugin-versions.py` checks every workflow, action, script and `.mvn/*.config` (a goal on a `mvn` line, a known plugin prefix anywhere; best effort, not every form), the module POMs and the lifecycle plugins in the `lint` job |
| Metadata guard | `maven-metadata.xml` isn't pinned and could map a prefix to another plugin, so CI reads none: `.github/actions/maven-metadata-guard`, in the host setup, drops downloaded metadata a restored cache brought and fails the job if a build downloaded any. The lint is the early warning; the guard is what holds |
| Prefix list | `-Daether.remoteRepositoryFilter.prefixes=false` in `.mvn/maven.config`, for local builds too |
| Mirror | CI's `.github/maven-settings.xml` (installed as the runner Maven's `conf/settings.xml`, since JHarness's sandbox hides `~/.m2/settings.xml` from the Maven its tests run) makes `central` `https://maven-central.storage-download.googleapis.com/maven2/` and adds Maven Central as `central-fallback`, for artifacts and plugins; Maven tries the fallback when the mirror lacks a file or fails, a 429 included. The id `central` keeps the cached files usable by a Maven without these settings (the sandboxed Maven JHarness's tests run) |
| Why a mirror is safe | Every artifact a build resolves must match its SHA-256 in the pin file, whichever repository served it (`originAware=false`), and an unpinned one fails; so a mirror can make a build fail, never change it, and a changed artifact fails the build rather than falling back (`maven-pins.py selftest` runs a stand-in mirror that serves one). Metadata, which has no pins, is never read (the guard). New pins are still recorded from what is served (`maven-pins.py update`) and reviewed |

**Why.** CI's 429s came from requests the build didn't need: a cache keyed on the POMs restarted with every POM edit and kept whatever the first job to miss had downloaded; a goal called by prefix made Maven 3.9 read five or six groups' metadata, even for a plugin the POM manages; Maven 3.10 downloads a 350 KB prefix list per repository. Google's copy has its own limits, so a 429 from Central needs a second source, and the pins mean the source needn't be trusted.

**Rejected.** A `<mirror>` of `central` (no fallback: Google's lag on a new release would fail the build). The mirror for developers too (their settings may have a mirror of their own; Central rarely limits one machine). One cache per job (15 to 40 caches filled GitHub's 10 GB limit, and matrix legs shared a key). A cache saved by whichever job misses first (it decides the contents for all; here one job resolves the union). The mirror under its own id (Maven without the CI settings then sees its files as "present, but unavailable"). Keying on the POMs plus the pins (a POM edit without a dependency change would still start over). A repository manager of our own (a service to run).

**Source.** User, 2026-12-15: fewer 429s from Maven Central in CI; key the cache on the pin file, fix every plugin's version and check it, stop the prefix list download, add Google's mirror if small. Specifying 187-maven-central-load.

## D-224 — Adversarial review before merging

**Decision.** A fifth condition joins D-186's list before the coding agent merges: a pull request that changes code has had an independent adversarial review, and every finding is fixed or answered.

| Part | Choice |
| --- | --- |
| Reviewer | A fresh agent that didn't write the change and doesn't read the author's notes; it reads the diff, the repository at the head commit, the constitution, the decisions, the spec and the threat model |
| Depth | Deep for the OS sandbox, the egress proxy, `ProcessRunner`, permission questions, secrets, install and release integrity and the isolate boundary; normal for other code, tests, scripts, CI and the build; none for docs, findings files and `CHANGELOG.md` |
| Findings | Only verified ones: lines quoted, a concrete failing input or sequence, a test or script where practical; high, medium or low |
| After | Each is fixed on the branch (a regression test first for a bug) or answered in one line; the description's **Review** section lists the commit and depth reviewed and each finding's outcome; a later change to what was reviewed is reviewed again |
| Where | The description and the commits, never review comments on the pull request (they would be posted from the repository owner's account) |

The procedure is in `docs/adversarial-review.md`.

**Why.** Several changes reached CI, or master, with problems the author had missed: one spec's golden files broken by another's, a CI check that never saw its report, pins made with one Maven version and not the one CI uses, a test fix built on a wrong diagnosis. The first reviews found real problems in a proxy change that CI and the lead's own reading had passed: an unbounded way for a local process to write to the session log, and a header check that missed spellings the proxy accepted. A reviewer that starts from the diff, not from the author's reasoning, doesn't share the author's assumptions.

**Rejected.** Reviewing only security changes (ordinary bugs then reach CI first; the first reviews found as many there). The same depth for every pull request (docs-only changes gain little for the cost). Review comments on GitHub (they would speak for the owner).

**Source.** User, 2026-12-15: an agent for adversarial reviews of pull requests before they merge; "every code PR, by risk".

## D-225 — Test gaps from an outside analysis

**Decision.**

| Part | Choice |
| --- | --- |
| Redaction | Secrets are replaced as process output arrives, before the 1 MiB cut, the tail's cut or any buffer's trim: every character of any secret's occurrence, a run by one `***`; a secret split across reads is replaced whole. Results, `process.completed`, background reads and tails, and a live process's stderr (which start errors quote; MCP and language servers get the proxy password in their proxy URL, and an MCP server its secret variables) all go through it. Everything an MCP server answers (info, tool lists, results and their numbers in any notation, errors, a quoted answer that isn't JSON) and every error message the HTTP client or a transport gives about it has its secrets replaced in one place, `McpClient` (a stdio server's secrets include the proxy password it is given), which throws only its own error, with no cause; every call still emits `mcp.called`. A secret shorter than 4 characters is not replaced (it would mask every match) and `secrets.short` names it at start and when a reload starts a server with one |
| Git | The hardening prefix turns off `merge.verifySignatures` and `push.gpgSign` and empties `gpg.program`, `gpg.ssh.program` and `gpg.x509.program`, so nothing the repository names checks a signature; merges pass `--no-verify-signatures` (a branch's `mergeOptions` reads like arguments), `log` and `show` use built-in formats, `branch` lists through `for-each-ref` with its own format and sort, which no config changes: names in order, marked `* ` (current) or `+ ` (another worktree), and a detached HEAD as `* (HEAD detached at <short sha>)`; network ops also refuse `core.alternateRefsCommand`, `core.gitProxy` and `remote.*.vcs`. Keys from an included file count as the including file's, which `--show-scope` already reports |
| Proxy | A plain-http request's `Host` is the checked target's authority; a `Content-Length` given twice, or not only digits, is refused with 400 and `network.refused` (RFC 9112 §6.3), as is a request line or header with a control character (a tab is allowed in a value), a method that is not a token, or a version other than HTTP/1.0 or HTTP/1.1 (RFC 9110 §5.5, §9.1; RFC 9112 §2.2, §2.3). A value's spaces and tabs are trimmed from its ends, and a `Content-Length` read, in time linear in its length |
| Sweeps | Every exported `api` method asks the gate (a deny-all gate refuses each, found by reflection); every git op under a hostile config runs no program; every operation kind in every mode gets its D-010/D-041/D-065 answer when unattended |
| CI | A test skipped for "no OS sandbox" fails the Linux and macOS jobs, and so do no reports at all or a module with tests and no report. JaCoCo's aggregate report over every module's tests fails linux-amd64 when a security package's line coverage drops below its floor in `scripts/coverage-floors.txt`, set at the measured level minus 2 points. Per-module coverage stays a report (D-136) |

**Why.** An outside analysis (the user, 2026-12-15) named gaps; checking them found a secret leaking in part across output cuts and in full through live stderr, the repository's `gpg.program` running in a fast-forward pull, and a repository-chosen command running in fetch negotiation. The PR's deep review found more of the same: a branch's merge options and a log format that ran `gpg.program`, bare line breaks the proxy passed on, an MCP server's token in its start error, and a skip gate that read nothing and passed. A skipped sandbox test passed CI silently, and coverage could fall without anyone seeing.

**Rejected.** Redacting after the cut with a margin (the margin and the cut still interact with a secret inside another). Retrying a skipped sandbox test (it skips for a reason). A coverage target for every module (it would push tests written for the number). Floors on branch coverage (noisier; lines catch the drops that matter).

**Source.** User, 2026-12-15: the external analysis, checked by the lead against master.

## D-226 — Children can't reach services outside the sandbox

**Decision.** Spec 194. Amends D-048: the OS sandbox also keeps a child from asking a service outside it to act for it.

| Part | Choice |
| --- | --- |
| Runtime folders (Linux) | Every bubblewrap child sees `/run` empty, and `/var/run` when it is a real folder rather than the usual link to `/run`. A runtime folder elsewhere is covered socket by socket (next row); under `/tmp` it is gone already. Put back read-only: NixOS's `current-system`, `booted-system`, `wrappers`, `opengl-driver` and `opengl-driver-32` (a link stays a link), the file `/etc/resolv.conf` leads to, and paths a run names there (as for `/tmp`, spec 101), never a socket |
| Bound sockets (Linux) | Each run reads `/proc/net/unix`. Children have their own network namespaces, so a socket listed there with a path was bound outside every sandbox. Each one, and every other socket in its folder (a program may bind a temporary name and rename it), that the child would see gets `/dev/null` bound over it read-only, the workspace included. The session's proxy socket is the one exception. More than 2,000 refuse the run; an unreadable `/proc/net/unix` makes the sandbox unavailable. Not covered (review of PR #304): a socket bound after the child starts (F-09), by a program in another network namespace (F-10), or listed under another mount's path (F-11), and relative or moved ones (F-08). Spec 197 follows: the child's root is built from an allowlist instead of `/` read-only, and these covers stay for sockets inside the allowed folders (Q238) |
| Abstract sockets (Linux) | Unchanged: they live in the network namespace, and `--unshare-all` gives each child its own |
| Unix sockets (macOS) | Unchanged: the profile allows no `network-outbound` to a Unix socket |
| Mach services (macOS) | The profile's bare `(allow mach-lookup)` becomes `MachServices.ALLOWED`, what the shipped tools looked up when traced on the Mac (`specs/194-socket-escapes/plan.md`): `com.apple.system.notification_center`, `com.apple.system.opendirectoryd.libinfo` and `.membership`, `com.apple.logd`, `com.apple.cfprefsd.agent` and `.daemon`, `com.apple.SystemConfiguration.configd` and `.DNSConfiguration`, `com.apple.trustd` and `.agent`, `com.apple.bsd.dirhelper`. Each answers questions and starts nothing. Node's LaunchServices lookup (its process title) is refused; it works without it. Spec 184's keychain denies stay after the list |

**Why.** A read-only bind doesn't stop `connect()`. With `/` bound read-only, a child reached the user's session bus under `/run/user/<uid>` and could have the user's systemd manager start a command outside the sandbox, which then wrote into the home; the system bus, container engines (root for users in the `docker` group), SSH and GPG agents and other services were reachable the same way. Emptying the runtime folders removes them and the next service put there; the kernel's list of bound sockets finds the ones elsewhere (Docker Desktop's under the home, LXD's and Incus's under `/var/lib`, a host program's in the workspace) without walking the disk. On macOS, every Mach lookup reached any user service, including ones that run containers or programs for the user.

**Rejected.** A list of known socket paths (the next service slips past it). A deny list of dangerous Mach services (the next one slips past it, as with sockets). Allowing LaunchServices for Node (it opens apps; Node only sets its process title with it). Walking the filesystem for sockets on every run (about 25 s on a developer machine). A seccomp filter on `socket(AF_UNIX)` (breaks tools that use Unix sockets inside the sandbox; can't tell paths apart). Keeping `/run/systemd/resolve` (DNS isn't used: children have no network but the proxy, which resolves names itself). D-Bus or XPC message filtering (larger, and the services aren't needed).

**Source.** Lead, 2026-12-15: a spike found both escapes; close them as spec 194 with regression tests first, a rule that closes the class rather than a list, and a scan from inside the sandbox. Specifying 194-socket-escapes.

## D-227 — A child's root from an allowlist

**Decision.** Spec 197. Amends D-226: on Linux a bubblewrap child's root is built from an allowlist instead of a read-only view of `/`.

| Part | Choice |
| --- | --- |
| Root | bubblewrap's own empty root, remounted read-only once set up. `/dev`, `/proc`, the private `/tmp` (D-134) and the empty `/run` (D-226) as before |
| System | Read-only when they exist: `/usr`, `/bin`, `/sbin`, `/lib`, `/lib32`, `/lib64`, `/libx32`, `/etc`, `/opt`, `/nix`, `/gnu`, `/var/lib/ca-certificates`, `/sys`. A host link among them (merged `/usr`, `/var/run`) stays a link |
| Toolchain | For each run, read-only: its program's folder, each `PATH` entry of its environment, each other environment value that is one absolute path (`JAVA_HOME`), each existing absolute path among its arguments (a file with its folder; a class path entry by entry), and the interpreter a program's `#!` line names (up to two). A program's or `PATH` folder named `bin` brings its parent, the toolchain's prefix. Links on the way are followed hop by hop (at most 40) and put back as links |
| Trust | Only the host and the user add folders: the host's `PATH` and environment, shipped tools, the user's tool files, settings and servers. A trusted project's tool file (its arguments and environment), the model's field values and the `#!` line of a program in the workspace add none; what they name is seen only inside the workspace, a grant or a folder already in the root, and gets no bind back under `/tmp` or a runtime folder (spec 101's and 194's rule stays for what the host and the user name); otherwise a failed run says so in `process.unlisted` (reviews A1 and R1 of PR #308) |
| Home | `~/.gitconfig`, `~/.config/git`, `~/.rustup` and `~/.local/lib` when they exist; the home itself as an empty folder. `~/.jharness` is never bound, by any path or link |
| Never | `/`, `/tmp`, the home and the folders above them, and the folders above the session's temp folder: a parent that would be one falls back to the path itself, which is never one of them either. Paths under `/tmp` and the runtime folders keep spec 101's and 194's rules |
| Settings | `processes.readable`: up to 64 more folders or files, `~/PATH` or absolute, from the user's settings only (a project's is ignored); not `/`, the home, a folder above it or `~/.jharness`, by any spelling or link; a hidden path in one stays hidden. A user tool file's `reads` may name any `~/PATH`, for that tool alone; only an entry that is a hidden path or lies inside one, as written and through no link below the home, reads it back; a tool whose entry lies in, or holds, a folder a child of this session may write (a tool's, a still-running foreground or background child's, an MCP or language server's, the model helper's kernel cache, the workspace; compared where their links lead, followed one by one, dangling ones included, also before the folder exists; a looping or unreadable link refuses, as does a link inside a writable folder on the way; a run prepared from replaced definitions is refused; a reload checks and swaps in one step; a running child's folders count where they led when it started), or doesn't exist yet and passes through a link in the home, isn't loaded, at start, on reload or in `jharness tools check`, since bubblewrap follows links when it binds; another session's children write its own workspace (F-13). A deny-listed workspace file is read back only when the workspace holds it through no link |
| Kept | D-213's hidden paths and deny-listed files and their reads back, D-226's empty `/run`, its links and covers, the callers' folders: each applied after the allowlist. A hidden path the root doesn't hold needs no bind. D-226's covers apply only to sockets inside the root. The Nix daemon's socket folder, `/nix/var/nix/daemon-socket`, is empty; naming it in `processes.readable` keeps the folder, but its socket stays covered like every socket but the proxy's, so the daemon is out of reach either way |
| Unlisted | A failed run whose output names an existing path outside its root logs `process.unlisted` (`executable`, up to 5 `paths`, `setting`), never the home, a folder above it, a hidden path or `~/.jharness`; a build's result gets a fixed `hint` naming `processes.readable` and no path, since the output chose what the host looked up. A failing MCP or language server's stderr is read the same way |
| Gaps | F-08 to F-11 fixed for every folder outside the root. A socket inside a folder the root holds (the workspace, the system and toolchain folders, a grant, `processes.readable`) that the listing misses stays reachable (F-12) |

**Why.** What isn't in the child's root can't be connected to, however, whenever and wherever it was bound, on every kernel and without privilege (Q238). The toolchain rules come from where the shipped tools and the user's configured servers were found installed (system packages, SDKMAN, nvm, `~/.local`, rustup); `processes.readable` covers the rest, and `process.unlisted` names what is missing instead of a silent failure.

**Rejected.** Binding the home read-only with sockets covered (the gaps stay). A fixed list of SDK folders in the home (the next installer slips past it; the run's `PATH` finds them). A seccomp filter on `socket(AF_UNIX)` and Landlock (Q238). Letting a trusted project's settings add folders (it could name the user's documents).

**Source.** User, 2026-12-15, answering Q238: ship spec 194 with the listing-based rule and the gaps recorded; spec 197 builds the child's root from an allowlist as the Linux default, keeps the covers for sockets inside allowed folders and turns the three gap tests into hard failures. Specifying 197-allowlist-root.

## D-228 — Bitbucket pull requests

**Decision.** Spec 173. Extends D-208 (git hosts) and D-169 (git tokens).

| Part | Choice |
| --- | --- |
| Kinds | `bitbucket`: Bitbucket Cloud, built in for `bitbucket.org` and for no other host (its API is fixed, so another host named so would get that host's token there). `bitbucket-datacenter`: a host the user names in `git.hosts`, never a project |
| Remotes | Cloud: `https://bitbucket.org/WORKSPACE/REPO`, `git@bitbucket.org:WORKSPACE/REPO.git`, `ssh://git@bitbucket.org/…`. Data Center: `https://HOST[:PORT]/scm/PROJECT/REPO.git`, `ssh://git@HOST:7999/PROJECT/REPO.git`, scp-like; `scm` is dropped; no context path |
| Keys | Cloud: the `bitbucket.org` keys, never `api.bitbucket.org`'s. Data Center: `HOST/PROJECT/REPO`, `HOST/PROJECT`, `HOST`, read through the adapter for git push as for pull requests; a personal project is `HOST/~USER/REPO` or `HOST/~USER` (a key's owner may start with `~`) |
| Tokens | Bearer to both APIs: Cloud API tokens (no account email with Bearer) and repository, project or workspace access tokens; Data Center personal, project and repository HTTP access tokens. git over https: `Basic x-token-auth:TOKEN` on Cloud, `Bearer TOKEN` on Data Center, unchanged elsewhere. No email or user name setting. App passwords aren't supported: Cloud stopped them in 2026 |
| Calls | Cloud `POST /2.0/repositories/W/R/pullrequests` (`source`/`destination` branch names; `id`, `links.html.href`). Data Center `POST /rest/api/latest/projects/P/repos/R/pull-requests` (`fromRef`/`toRef`; `id`, `links.self[0].href`). Result as spec 135 |
| Drafts | `draft` sent when asked. Cloud has drafts; Data Center from 8.18; an older one that drops it gets a result saying so |
| Events | No new action: `git.pr_created` with `provider` `bitbucket` or `bitbucket-datacenter`, `git.credentials_needed` naming the product |
| Contracts | `contracts/forges/bitbucket/` and `contracts/forges/bitbucket-datacenter/` from Atlassian's OpenAPI descriptions and REST reference; the fake servers answer within them |

**Why.** Bitbucket was the host spec 172's interface was shaped for: an API on another host than git's, and Data Center's `/scm/` and port 7999 remotes. Bearer works for every token type on both, so the secret stays the token alone and is handled exactly as the others.

**Rejected.** Basic with the account email (a second setting for what Bearer does without it). App passwords (removed). Guessing Data Center from a `/scm/` path or port 7999 (a project could point the user's token at its host). The kind name `bitbucket-server` (Atlassian ended Server; the product is Data Center). Adding list and view now (`api.git` has only create on every host; a later op covers all adapters).

**Source.** Roadmap (spec 172's next step), 2026-12-16: Bitbucket Cloud and Data Center pull requests on the adapter interface. Specifying 173-bitbucket.

## D-229 — Syntax-tree edits through the language servers

**Decision.** Spec 180. Builds on D-202 (language servers) and D-200 (checks after edits).

| Part | Choice |
| --- | --- |
| Surface | `api.code({op, …})`: `rename` (`path`, `newName`, and `line` and `column` from 1 in UTF-16 units, or `symbol` found through the server's document symbols), `organizeImports` (`path`), `actions` (`path`, `line`, optional `column`, `endLine`, `endColumn`, `only`: the server's code actions for the range, with its diagnostics there and an id each) and `apply` (`id`). JSON in, a JSON string out |
| Server | The one D-202 runs for the file and root, started now if needed; the call waits for its start up to `request`. The host sends the file's text on disk first if the server has another |
| Who applies | The host. The server's WorkspaceEdit (`changes` or `documentChanges`) becomes a plan of each file's text before and after; nothing is written until the plan passes every check and the question |
| Paths | Each a `file:` URI inside the workspace, not through a link, that `api.editFile` could write: not denied, not under `.jharness/`, not in a mount; a rename's old name as `moveFile`'s source. One bad path refuses the edit whole (`code.refused`) |
| Resource operations | `create` and `rename` of files, never over an existing file (`overwrite` refused, `ignoreIfExists` skips). `delete`, folders and other kinds refuse the edit: a server never removes a file |
| Stale | A versioned edit must name the version the server has from the host, and the file must still be the text the host sent it; an unversioned edit of an open file needs that text too; an action id goes once its file changes or its server restarts. A file the server never opened is edited as it is on disk |
| Question | One `write` for the whole edit with every file's diff, its renames in `moves`; the action reviewer's rule checks (D-110) see each path as `writeFile` does and a rename's old name as a delete: one file is decided like `editFile` (`path`: saved rules, accept-edits); several are allowed by saved rules only when each path has one (`paths`), and "always" saves none, as for `moveFile` |
| Writing | After the answer, each file checked again: the path checks above on the path as it is then (no link in any folder, the nearest existing folder where the path says) and its planned text. Then written through checkpoints (`/undo`), opening each folder from the root without following a link; an existing file is replaced by a new file renamed over it (never opened for writing; refused with a second name or a setuid or setgid bit; the new file keeps the permission bits but not extended attributes, ACLs or a security label, gets the user's owner and group and a new inode, and its folder must be writable), a missing folder made by path with its parent checked before and after (an empty folder may still be made in a race). The replacing file is checked to be the one written right before and right after the rename (anything else is removed without being followed and the old text put back), and a new file to be the one created. Checkpoint saves, hashes and `/undo` restores read and write without following a link, so `/undo` never writes through one; `/undo` replaces a file with a second name under that name only (the other names keep their text) and names each file it leaves, with the reason. Every open of a file or folder, and the temporary file's mode change, runs bounded on its own copy of the folder; this gates every `api.fs` write and delete (its checkpoint), `git restore`, `/diff`, `/undo` and `api.code`. A folder's type is checked before it is opened, so anything left in its place costs no open. A FIFO swapped in during an open is refused after 5 s and never blocks a folder stream's close; its opener is woken (the FIFO opened for reading and writing through the folder) while that FIFO still has the name, and otherwise stays parked, holding its slot, until the process exits. At most 32 opens are in flight (more are refused at once), and after one open in an `/undo`, `/diff` or edit plan got stuck, the rest of it are refused at once; `/undo` and `/rewind` check every file before writing any: one that still holds what the agent left is restored, one that already holds the target text counts as restored with no write, and anything else (including an entry whose write never happened, once the file changed) is a conflict, written only with `--force`, which names what it overwrote; a file that can't be read stops them with nothing written. If any file then isn't restored, the undone turns are kept exactly as they were (no bookkeeping for a follow-up; only a file over 10 MB, never saved, doesn't hold a turn back), and the same command again finishes it. Each file changes whole or not at all; a failure puts back every file the edit changed and records them for `/undo`, and never touches one it didn't change, such as a file someone else created meanwhile. `file.changed` for each (`movedTo` on a renamed file's old name), then the server gets the new text; the step's diagnostics and `afterEdit` checks follow as for any edit |
| Commands | An action's `command` (`workspace/executeCommand`) runs server code, so it asks as `build` with `op` `lsp SERVER COMMAND` (a saved rule can allow one command). Only commands the server offered in `actions` and lists in `executeCommandProvider` run; the agent can't name one |
| applyEdit | Supported, only while a command the host sent runs: each request is planned, checked and asked as its own `write` on the agent's thread, at most 10 per command, and answered `applied` true or false. Any other `workspace/applyEdit` is answered `applied: false` and recorded as `code.refused` |
| Limits | Per server in `languageServers`, user settings only: `editFiles` (files one edit touches, 50, 1–1,000), `editCount` (document changes and text edits in one edit, 5,000, 1–100,000), `editBytes` (bytes it writes, 4MB, 64KB–64MB), `request` (one request, 30s, 1s–10m; the user's time on a question doesn't count) |
| Failures | No server for the file, its program not on `PATH`, an untrusted project, `/lsp off`, a server off for the session, still starting after `request`, or without `renameProvider`, `codeActionProvider`, the kind, `documentSymbolProvider` or `executeCommandProvider`: the call fails naming the cause |
| Who | The main agent and subagents; not hooks or plugins |
| Events | `code.applied`, `code.refused` (`via` `edit` or `applyEdit`), `code.command`; with `api.call`, `permission.decided`, `checkpoint.saved` and `file.changed` as usual. A dim terminal line and the same browser line; a refusal in red |

**Why.** A rename or an import fix through the syntax tree changes every use and nothing else, where text edits miss callers or match the wrong word. The servers already run under D-202's rules, so the only new risk is what they ask to write: making the host apply every edit with the checks and question of the agent's own edits keeps one write path. Commands are how several servers (typescript-language-server, pyright) organize imports, so refusing them would leave out the most common action; asking them as builds and every edit they send as a write keeps them visible.

**Rejected.** Letting the server write (no checks, no checkpoint). Refusing resource operations (jdtls renames `Foo.java` with its class). Allowing deletes (a server never needs to remove a file to rename or fix). Refusing commands (organize imports in TypeScript and Python is one). Accepting `applyEdit` at any time (a server could edit unasked). One question per file (a 30-file rename would be 30 questions). Saving an "always" rule for a multi-file edit (no single path covers it).

**Source.** Roadmap (spec 180, from the verification-layers post): rename, organize imports and quick-fixes through the language servers spec 166 runs, every edit checked and applied by the host. Specifying 180-lsp-edits.

**Known risk.** Accepted by the user (#312 review D2): a local process racing the agent's writes can fill the 32 stuck-open slots for the session, after which writes, `/undo` and `/diff` refuse until restart; non-blocking FFM opens in their own spec remove it (T-69).

## D-230 — License notices for the release binaries

**Decision.** Spec 199. Extends D-020 (GFTC), D-024 (MIT) and spec 198's `THIRD-PARTY-NOTICES.md`.

| Part | Choice |
| --- | --- |
| Source | `mvn dependency:list -DincludeScope=runtime` for `jharness-cli -am` with `-Djs.isolate.platform` set to each release target, and for `jharness-model-helper -am`: what Native Image builds each binary from. This project's modules and pom-only artifacts are left out |
| Licenses | Each artifact's POM `<licenses>`, from its parents when it names none. A POM name maps to an SPDX id in `config/license-allowlist.json`; a name meaning more than one license (`The BSD License`) maps by its URL. Every license of an artifact must be allowed |
| Allowlist | Apache-2.0, MIT, BSD-3-Clause, UPL-1.0, and GFTC (D-020). An unmapped name, a license not allowed or a POM with none fails; a license is added only after it is checked by hand |
| Copyright | `Copyright` lines of the jar's own `META-INF` LICENSE and NOTICE files, at most three; otherwise the POM's organization or developers, marked "named in the POM" |
| NOTICE | Every `META-INF/**/NOTICE` file, whole, in `THIRD-PARTY-NOTICES.md` |
| Other files | The jar's other `META-INF` license files (its own LICENSE, bundled works' licenses such as `licenses/rust-dependencies.txt`) copied unchanged to `third-party-licenses/GROUP/ARTIFACT/`; the license texts kept by hand at its top |
| Native Image | The runtime and JDK class library Native Image compiles in aren't Maven dependencies: one row written by the script, GFTC, Copyright Oracle and/or its affiliates |
| File | The generated part sits between markers in `THIRD-PARTY-NOTICES.md`; the theme credits above stay hand-written |
| Check | `python3 -I scripts/third-party-notices.py check` in CI's Maven pins job: the file and the folder must equal what the build gives, else it names what differs and the `update` command. Its unit tests run in lint |
| Shipping | `package.sh` puts `third-party-licenses/` in each archive beside `THIRD-PARTY-NOTICES.md` and `LICENSE`; `release-check.sh` checks every linked file is there; `install.sh` copies them to `share/doc/jharness` beside the install folder (`JHARNESS_DOC_DIR`); the Homebrew formula installs them in its `doc` folder |

**Why.** The binaries are built from Apache-2.0, BSD, MIT, UPL and GFTC libraries, which ask that their licenses, copyright notices and NOTICE files go with every copy; the archives carried only the themes' notices. Generating from the same Maven build that feeds Native Image, and failing CI on a difference, means a Dependabot bump or a new dependency can't merge without its notice, and an unknown license stops for a person instead of being guessed.

**Rejected.** `license-maven-plugin` (`aggregate-add-third-party`): a new plugin with its own dependency tree to pin, and it neither reads the jars' NOTICE files nor sets the isolate platform per target. Writing the whole file by hand (drifts from the build). Generating at release time only (nothing to review, and a bad license would surface at a tag). Listing only the POM licenses without the jars' files (the bundled works' notices, such as the Rust crates in the model helper's kernel, would be lost).

**Source.** Roadmap, 2026-12-16: license notices for every third-party library in the release binaries, generated from the Maven build and checked in CI. Specifying 199-license-notices.

## D-232 — Rootless containers

**Decision.** Settles the rootless design that D-152 deferred Docker until. From the rootless containers spike (branch `spike-rootless-containers`, 2026-12-15); its first open question (sandbox escapes) was closed by D-226. No code before its specs, which come after the current queue.

| Part | Choice |
| --- | --- |
| Runtime | Podman without root, started only through `ProcessRunner` with typed arguments; its traffic only through the egress proxy; its image store in its own cache folder, never the user's Podman store. Docker and Docker Desktop are not used |
| Linux chain | `podman unshare` runs outside the OS sandbox (no-new-privs inside bubblewrap blocks `newuidmap`): a written Article IV exception, amended in the constitution by the first containers spec. Its argv is fixed, it execs bubblewrap at once, and a security test covers it |
| Helper | The nested user-namespace step needs a single-threaded process, so it goes in the small native helper of spec 201, not a third binary and not a `jharness` mode |
| LXC/Incus | Containers are refused inside LXC or Incus containers (nested user-namespace maps fail there), with a message saying why |
| Compose | JHarness parses the Compose file itself, refuses what it doesn't understand (anchors, `extends`, `include` it can't resolve), checks every field against an allow list (no `privileged`, host network, PID or IPC, capabilities, devices, security options, sockets, or bind sources outside the workspace) and runs the services through its own typed Podman commands |
| macOS | Podman machine: the user installs Podman once (admin); JHarness doesn't download or ship a VM stack. One VM per session, started on first use and stopped at session end; `gvproxy` under a Seatbelt profile that reaches only the proxy port; ports published on 127.0.0.1 |
| Limits | Memory, CPU and PID limits are required (Article III); they come from outside the sandbox (a systemd scope or limits on the whole run) if they can't be set inside |
| Later | Apple `container` (its pulls can't authenticate to the proxy; container names need `sudo`; its XPC service is open) |

**Why.** The spike ran Podman inside the bubblewrap sandbox with full subordinate ID ranges and a real Compose project, egress only through the proxy, and on macOS confined the Podman VM's network to the proxy port, both without root or admin at run time. Parsing Compose ourselves is more work but safe: `podman-compose config` left relative binds like `../../` unresolved, so its output can't be trusted.

**Rejected.** Docker's daemon socket (root-equivalent, D-152). Docker Desktop (licence, admin install). `podman-compose` with a check of its resolved file (its reading is partial). A long-running `podman system service` socket (no gain over typed commands). JHarness downloading Podman's signed binaries on macOS (it would then distribute a VM stack). A shared VM across sessions.

**Source.** User, 2026-12-16, after the containers spike: agreed with the spike's recommendations for its open questions 2 to 7; the work goes after the current queue.

## D-233 — Compaction below a price tier

**Decision.** Extends D-077 and spec 049's `price` for models whose price rises with the prompt's size (Claude Haiku 5.5: five times the price past 100,000 input tokens).

| Part | Choice |
| --- | --- |
| Tiers | A profile's `price` takes an optional `tiers` list, at most four, each with `above` (input tokens, strictly rising, below `contextWindow`) and the same price fields as the base price. JHarness still ships no prices |
| Cost | The whole request is priced at the highest tier whose `above` its input passed, counting cache-read and cache-write tokens; request events carry `priceTier` |
| Compaction | With tiers, the threshold is the lower of D-077's and the first tier's `above` less 5%; the compaction request's transcript is cut to stay under it too. On by default; `compactBelowTier: false` turns it off for a profile, and costs still use the tiers |
| Margin | Fixed at 5% of `above`, not a setting |
| Per profile | A profile may set `compactAt` (0.5 to 0.95), which wins over `agent.compactAt` |
| Seen | `/context` says why compaction starts where it does; `context.compacted` gains `reason`; the first request in a session that still passes a tier gets a one-time notice |
| Order | After the non-blocking file opens spec, before spec 200 |

**Why.** With a 1,000,000-token window D-077 compacts at about 790,000 tokens, so most requests of a long Haiku 5.5 session cost five times the base price while the cost shown uses the base price. Someone who writes the tier down wants to stay under it; the opt-out covers anyone who'd rather keep the context. The estimate between the model's counts errs high, so a fixed margin is enough.

**Rejected.** Shipping prices or tiers (they change, D-077). Reading prices from a provider's API. A configurable margin (one more setting with no need yet). Compacting below the tier only when asked.

**Source.** User, 2026-12-17: asked whether compaction differs per model given Haiku's tier, asked for the spec, then accepted the three recommendations (below the first tier by default with an opt-out; a fixed 5% margin; after the non-blocking file opens spec, before 200).

## D-234 — One-hour prompt cache

**Decision.** Extends D-078 (the two cache breakpoints) and D-084 (prices).

| Part | Choice |
| --- | --- |
| Setting | A Claude profile's `promptCacheTtl`: `"5m"` (default) or `"1h"`; both breakpoints share it, so a longer TTL never follows a shorter one. With `"5m"` requests are unchanged (no `ttl` key) |
| Write price | Without a set `cacheWrite`: 1.25 × input with `5m`, 2 × input with `1h`; reported per-TTL write tokens are each priced at their own multiplier |
| Read price | Without a set `cacheRead`: a multiplier by model family (Opus 5.5 and Sonnet 5.5: 0.05; Fable and Mythos 5.x: 0.025; any other Claude model: 0.1). Multipliers only; JHarness still ships no prices |
| Order | After spec 204 |

**Why.** A pause of over five minutes lets the 5-minute cache expire, and the next request writes the whole conversation again; the 1-hour cache costs 2 × input per write against 1.25 ×, so it pays off only with long pauses, which is why 5 minutes stays the default. The flat tenth for cache reads showed cached tokens on Opus 5.5 and Sonnet 5.5 at twice their price (Anthropic's pricing and prompt-caching pages, read 2026-12-17).

**Rejected.** `1h` by default. Separate TTLs for the system prompt and the conversation. Correcting only the docs and keeping the flat tenth.

**Source.** User, 2026-12-17: asked whether JHarness uses ephemeral cache control, asked for the spec after the pricing check, then accepted the three recommendations (5 minutes stays the default; the multiplier table; after spec 204).

## D-235 — Logging model-call bodies

**Decision.** Adds an opt-in log of what model calls send and receive, beside the session log.

| Part | Choice |
| --- | --- |
| Switch | Off by default. A profile's `"logBodies": true` in the user's own settings, or `--log-model-bodies` for one run. A project's settings can't turn it on |
| What | Every HTTP exchange a model provider makes: chat requests of every agent, compaction, and the provider's own lookups |
| Form | One JSON line per request (method, URL, headers, the body as sent) and per response (status, headers, time, the raw stream as received, how it ended) |
| File | `<session>.bodies.jsonl` in the session log's folder, mode 0600, resumed with the session |
| Secrets | Auth, cookie and any key, token or secret header values, and the profile's key anywhere in a body or stream, are `[redacted]`; no setting turns that off |
| Caps | 8 MiB per body or stream (cut, marked), 256 MiB per file (then stops, says so once) |
| Reading | `jharness log SESSION --bodies`; events carry `bodyId`; one line at start names the file |
| Order | After spec 205 |

**Why.** Cache misses, compaction and costs that don't match the bill can't be debugged from token counts alone. The proxy can't see inside HTTPS (D-025), but JHarness builds every model request itself, so it has the plaintext. The raw stream is what came back, usage and cache blocks included. The flag suits one run; the profile setting suits debugging one server across sessions.

**Rejected.** Decrypting HTTPS at the proxy (a CA in every sandboxed tool, against D-025). Logging the assembled reply only. Turning it on from a project's settings. Logging bodies of builds, MCP servers or other tools.

**Source.** User, 2026-12-17: asked for the proxy's full HTTP logs, asked for this spec, then accepted the three recommendations (per profile and by flag; the raw stream; after spec 205).

## D-236 — The jharness.dev website

**Decision.** jharness.dev gets one static page in `website/`, from the design agreed on 2026-12-17.

| Part | Choice |
| --- | --- |
| Files | `index.html`, `style.css`, `site.js`, `favicon.svg`, `fonts/`; no build step, no server-side code |
| Fonts | Inter and JetBrains Mono as WOFF2 files in `website/fonts/`, with the SIL Open Font License text beside them; nothing from Google or any other host |
| Light and dark | The visitor's setting first; the icon switches; the choice is kept in `localStorage` for the next visit and never leaves the browser |
| Publishing | Not in this spec: it only adds the files. Where jharness.dev is served from and the deploy step come in a later spec |
| Facts | From the README, the user guide, `examples/` and the theme files; `scripts/website-check.py` in CI keeps them in step |

**Why.** Self-hosted fonts keep the "loads nothing from another host" rule and the CSP simple, and the page looks the same on every OS. A remembered choice is what visitors expect from a switch. Keeping publishing out lets the files land before the hosting is chosen.

**Rejected.** System fonts (look different per OS); Google Fonts (a request to Google on every visit); a switch that forgets on the next visit; a GitHub Pages workflow in this spec.

**Source.** User, 2026-12-17: asked for the site and its design, accepted the design, then accepted the three recommendations (fonts, remembering the switch, publishing later).

## D-237 — The site's demo video

**Decision.** jharness.dev shows the same short task done in the terminal UI and in the Web UI.

| Part | Choice |
| --- | --- |
| Takes | Two, each recorded on its own and driven from its own UI, with the same prompt on a fresh copy of a tiny JavaScript project |
| Model | Claude, `claude-sonnet-5-5` by default; the key from `ANTHROPIC_API_KEY`, never on screen |
| Scripts | `scripts/demo/`: a VHS tape for the terminal, Playwright for the Web UI, ffmpeg for WebM and MP4; VHS pinned by SHA-256 |
| When | On request and before a release whose UI changed; never in CI, since it needs a key and costs money |
| On the page | Side by side on a wide screen, two tabs (Terminal, Web UI) on a narrow one; plays only in view, never by itself under reduced motion |

**Why.** Recording each UI on its own is simpler and shows how each is used. Side by side lets a visitor compare; tabs keep each readable on a phone. Scripts in the repository make a remake one command.

**Rejected.** One video joined side by side (unreadable on a phone); one session driven from the terminal with the Web UI only watching; a GIF (several times larger); a replay model (production code, a spec of its own).

**Source.** User, 2026-12-17: asked for a video comparing the two UIs, then chose takes recorded separately, shown side by side or in tabs, Claude as the model and the scripts in the repository.

## D-238 — The demo videos play on click, in two tabs

**Decision.** Amends D-237's "On the page" row. The two videos sit in spec 207's slot as two tabs, **TUI** and **Web UI**, TUI first; only the chosen tab's video shows. Nothing plays by itself: a video starts when the visitor clicks it, and switching tabs pauses the other.

**Why.** Simpler to build than a layout that changes with the window and starts videos as they scroll into view, and a visitor chooses what to watch.

**Rejected.** Side by side on a wide screen with tabs on a narrow one, playing when in view (D-237's first layout).

**Source.** User, 2026-12-17: "just let the user click and play them … two tabs … like "TUI" and "Web UI"".

## D-239 — Tests are never retried

**Decision.** Spec 202's rules, kept for every later change.

| Part | Choice |
| --- | --- |
| Retries | None. Nothing in a pom (any depth), `.mvn/` or `.github/` names Surefire's `rerunFailingTestsCount`, whatever its value; `flaky-report.py no-retries` in lint fails on any mention |
| Report | Each JVM tests attempt uploads its Surefire reports; a later attempt of the same run lists, in the job summary and as warnings, each test that failed or erred before and passes now. The job doesn't fail on it |
| A flaky test | Fixed at its cause: an event, a latch, a thread's state or the fake's own timestamps, never a sleep or a wider bound |
| Failed once, no rerun | Listed in spec 202 and fixed at its cause the next time it fails |
| macOS benchmark | The replayed turn that sometimes runs about 3.3 times its baseline on hosted runners stays a gate; a spec measures where the time goes before any bound changes |

**Why.** A retry turns a real race into a green run: three of spec 202's flaky tests were bugs in the proxy, port forwarding and the language servers. The report shows reruns that hide a flake without retrying anything.

**Rejected.** Surefire's `rerunFailingTestsCount` with its flaky report (it hides the failure in a green build). Widening the macOS bound now (no measurement yet).

**Source.** User, 2026-12-18: accepted spec 202's recommendations (Q-1 to Q-3).

## D-240 — Finishing a partial undo

**Decision.** Clarifies D-229's Writing row. "The same command again finishes it" holds once the user has done what the message names first: moved away a link, folder or other non-file in a file's place, or cleared a setuid or setgid bit. Until then a rerun, forced or not, gives the same result. The undo messages and the user guide already say so.

**Why.** The decision's text read as if a rerun always finishes; the messages are the more exact ones.

**Rejected.** Leaving D-229 as it was.

**Source.** User, 2026-12-18: "add one clarifying line to D-229 through a new decision".

## D-241 — The demo videos use Opus 5.5

**Decision.** Amends D-237's Model row: `scripts/demo/` uses `claude-opus-5-5` by default; `DEMO_MODEL` still overrides it. Claude Sonnet 5.5's first reply in the demo carried `<invoke name="js">` markup before its code block in 5 of 5 takes, which both UIs print as text; that gets a spec of its own in JHarness.

**Why.** The kept videos were recorded with Opus 5.5, which answered cleanly; the default should make the same videos. The markup is a JHarness problem a user can hit too, not only the demo's.

**Rejected.** Keeping Sonnet 5.5 as the default until the markup is handled (every take fails the end check).

**Source.** User, 2026-12-18: "Yes, make Opus 5.5 the default".

## D-242 — Non-blocking file opens

**Decision.** Spec 203. Replaces the timed opens in D-229's Writing row: the 5 s wait, the parked opener, the 32 opens in flight, the rest of a plan refused after one got stuck, and the risk accepted in #312's review (D2) that a racing process could fill those slots.

| Part | Choice |
| --- | --- |
| Open | Through the folder's descriptor, never following a link, without blocking; the descriptor's type is checked before anything is read, so a FIFO, device or socket is refused at once |
| Same file | The name goes to the system as the exact bytes the checks used (a name that doesn't come back as the same path is refused), and the opened file's device and inode must be the ones checked before it is read or its mode set |
| Still blocks | A hung network or FUSE file system can stall an open, as it already stalls other reads (spec 203 Q-3) |
| Devices | A device node raced in between the check and the open may be opened, never read, before it is refused; planting one needs root (Q-4) |
| No `/proc` | On Linux the folder's other operations are reached through `/proc/self/fd`; without it every such open is refused (Q-5). A later spec does each folder step through the descriptor so `/proc` isn't needed |
| Folders | A missing folder is made through its parent's descriptor in a follow-up spec, closing spec 180's race where an empty folder may be made (Q-2) |

**Why.** A FIFO swapped in can't hang an open that never blocks, so the slots, the wait and their risk go. Checking that the file opened is the file checked closes the name and hard-link races the review found.

**Rejected.** Keeping the timed opens (their risk stays); a timeout for network file systems (other reads have none either); `O_PATH` before every open (Linux only, nothing like it on macOS).

**Source.** User, 2026-12-18: answered yes to spec 203's Q-1 to Q-5.

## D-243 — Price-tier defaults

**Decision.** Spec 204, answering its Q-4 and Q-5.

| Part | Choice |
| --- | --- |
| Tier check | A tier's `above` must be below `contextWindow` only when the profile sets one. Without it, the window found at start (spec 066) may be larger than the 200,000 fallback, so `above` is bounded by the largest window (10,000,000) instead |
| Past the window | A tier at or past the window found at start never moves compaction, since D-077's threshold is lower |
| `reason` | `context.compacted` carries `reason` only on automatic compactions (`by: auto`); `/compact` has `by: user` and no `reason` |

**Why.** Checking against the fallback would refuse a real tier such as `above: 200000` on a 1,000,000-token model. No threshold starts a `/compact`, so there is no reason to name.

**Rejected.** Checking against the fallback window; a `reason: "user"` on `/compact` (it repeats `by`).

**Source.** User, 2026-12-18: kept spec 204's Q-4 and Q-5 defaults.

## D-244 — Editors through the Agent Client Protocol

**Decision.** After v0.1, JHarness works in editors through the Agent Client Protocol (ACP), spec 209, rather than through an extension per editor.

| Part | Choice |
| --- | --- |
| Protocol | ACP, JSON-RPC over stdio: `jharness acp`, started by the editor; no port is opened |
| What stays in JHarness | The agent loop, sandbox, proxy, reviewer, rules, file writes and undo; the editor shows the conversation, tool calls and diffs and asks the user JHarness's questions |
| Trust | JHarness asks its own project trust question (D-011) through the editor; the editor's workspace trust never counts as JHarness trust |
| VS Code | A thin extension later, on top of `jharness acp`, with nothing of the agent in it |
| Review | Deep, as a new way to give the agent prompts and answers |

**Why.** People read and approve an agent's edits in their editor. One protocol reaches Zed, JetBrains editors, Neovim and Emacs at once, and keeps the extension upkeep out of JHarness. The event stream already separates the agent from what shows it.

**Rejected.** A VS Code extension first (one editor, its own upkeep); an editor connection over a local port (a new listener to defend); letting the editor's trust or rules decide for JHarness.

**Source.** User, 2026-12-18: asked whether to integrate with editors such as VS Code, then asked for a roadmap row and a spec for ACP support after v0.1.

## D-245 — Cache prices corrected after spec 205

**Decision.** Amends D-234's write and read price rows, with spec 205's other defaults (its Q-4 to Q-8).

| Part | Choice |
| --- | --- |
| Read price | Opus 5.5 and Sonnet 5.5: 0.05 × input; Fable and Mythos 5.1 and later: 0.025 ×; plain Fable 5, Mythos 5 and any other Claude model: 0.1 × |
| 1-hour write price | Its own key, `cacheWrite1h`, on `price` and each tier; without it, 2 × that object's own input on anthropic profiles, even when `cacheWrite` is set; a tier never inherits the base level's value |
| Model family | Matched anywhere in the id, ignoring case, so Bedrock, Vertex and dated ids work; anything unmatched reads at 0.1 (over-counts, never under-counts) |
| Shown | `cacheTtl` on `model.request` and `model.completed` when the request marked the cache; the TTL in the banner, the `/model` rows and the session events; the browser view unchanged |
| Unsplit writes | Writes a reply doesn't split by TTL are priced at the TTL the request asked for |

**Why.** Anthropic's pricing page, checked 2026-12-18, prices plain Fable 5 and Mythos 5 cache reads at a tenth; D-234 said 0.025 for every 5.x. A copied price list sets `cacheWrite` to the 5-minute price, which under-counted 1-hour writes by 37.5%.

**Rejected.** Pricing 1-hour writes at a set `cacheWrite`. Matching only exact model ids.

**Source.** User, 2026-12-19: kept spec 205's five defaults and the D-234 correction.

## D-246 — Spec 201's defaults

**Decision.** Spec 201 binds `reads`, `processes.readable` and deny-list read-back paths by descriptor (`--ro-bind-fd`, started through `posix_spawn` inside `ProcessRunner`).

| Part | Choice |
| --- | --- |
| Older bubblewrap | Below 0.8 (no `--ro-bind-fd`): `processes.readable` folders are bound by path, with one start-up notice naming the version and the F-13 risk; a tool's `reads` and deny-list read-backs are refused |
| Older glibc | Below 2.34 (no `addclosefrom_np`): the same, reported once at start |
| D-232 | Its user-namespace step in "spec 201's helper" is left to the containers spec, since spec 201 needed no helper |
| Other binds | System, toolchain and home-default binds stay by path for now (gap F-14) |

**Why.** Refusing every run on Ubuntu 22.04 and RHEL 9 whenever `processes.readable` is set would stop git, builds and language servers there; where hidden data is at stake (`reads`, read-backs) the run is still refused.

**Rejected.** Refusing every run on older hosts. A native helper binary (Articles I and IV).

**Source.** User, 2026-12-19: kept spec 201's four defaults.

## D-247 — Hidden files a child can't move out of sight

**Decision.** Spec 210 closes gap F-15 and the three ways past the deny list its measurements found.

| Part | Choice |
| --- | --- |
| Linux | Each folder between the workspace (or temp folder or grant) and a hidden path is bound onto itself (`--bind D D`), so a child can't rename or remove it (`EBUSY`) |
| macOS | Each such folder gets `(deny file-write* (literal D))`: it can't be renamed, removed or `chmod`ed, while files inside are still created, written and moved |
| Walk | A folder the deny-list walk can't list is hidden whole instead of skipped |
| Cost | Inside a child, those folders can't be renamed, removed or `chmod`ed; on Linux a direct `rename(2)` or hard link across their edge fails with `EXDEV` (`mv` falls back to copying) |

**Why.** Measured on spec 210's prototypes: a child racing another run's hide binds read the key in 74 of 300 runs; moving the folder during the walk hid nothing in 1871 of 2000 walks; `chmod 000` during the walk in 1304 of 2000; on macOS one child could `mv` the folder and read the key every time. Pinning the folders closes all four.

**Rejected.** A host check before each run starts (closes only the first way, Linux only). Binding the workspace or the stand-ins by descriptor, an empty folder over the parent, an overlay, Landlock, and a filtering helper or FUSE layer (a new process type).

**Source.** User, 2026-12-19: "build the full fix and accept its trade-off".

**Note (D-249, spec 213).** The macOS rule is `deny file-write-unlink file-write-mode`, not all of `file-write*`, and `chmod` of a pinned folder works on Linux; D-249 states the cost as measured. Nothing is pinned on the way to a file in a real `node_modules` or `target` folder, which isn't hidden.

## D-248 — The agent stays out of the JHarness home

**Decision.** Spec 212: the agent never reads, lists, writes, stages, deletes or moves anything in the JHarness home folder, whatever the workspace is.

| Part | Choice |
| --- | --- |
| Which folders | `.jharness` in the session's home and in the real user's home (they differ only with the test option `--home`), as written and with links resolved |
| File policy | Every path call (reads, listings, searches, writes, edits, moves, deletes, git paths, mentions) refuses a path in one, compared ignoring case; writes, stages and deletes also refuse a folder that holds one (`git add .` at the home, the home, `/`); results inside one are dropped |
| Mounts | A folder in or holding one can't be mounted |
| OS sandbox | Hidden as before (D-048), the user's own folder too with `--home`; on Linux its empty stand-in folder is read-only, so the sandbox works with the workspace at the home |
| Linked folder | A link on the way to one that lies in a folder processes may write (a dotfile manager's `~/.jharness` with the workspace at the home): on Linux no process runs, with a message (bubblewrap can't mount over a link, which a child could replace with a folder of settings); Seatbelt denies removing or renaming it. Every link on the way counts, those where a link leads included; a missing JHarness folder that would be made in such a folder stops processes on Linux too |
| Opening | Reads, writes, edits, moves and deletes of files open the checked path from the workspace or mount root without following a link, so a folder swapped for a link after the check is refused |
| Not covered | Copies git keeps of files the user tracks there (`git show HEAD:.jharness/...` in a home repository); JHarness's own saves after the user's yes; a swap between the check and the use for `api.stat`, the emptied folders `deleteFolder` removes, `@` mentions, instruction files and the Java search without rg |

**Why.** A workspace at the home, above it or at `/` made the user's keys, settings and sessions ordinary workspace files to the agent.

**Rejected.** Refusing to start in those workspaces (the user's choice keeps them); a deny glob (it matches workspace-relative names only and follows no link).

**Source.** User, 2026-12-20: option 1.

## D-249 — Build folders out of the deny list's hiding

**Decision.** Spec 213: deny-listed files in build and dependency folders are ordinary files to children, and those folders aren't held in place.

| Part | Choice |
| --- | --- |
| Which folders | A folder named exactly `node_modules` or `target`, at any depth inside the workspace, as the deny-list walk lists it: a real folder, not a link of that name, not another spelling (`Target`). The workspace itself, folders above it, mounts and grants never count |
| OS sandbox | The walk doesn't go into such a folder: nothing in it is hidden, and no folder on the way to it is pinned (D-247), so children rename, remove, `chmod` and remake it. An unreadable one isn't hidden whole either |
| Still hidden | A folder the deny list names itself (`files.deny: ["target"]`, `node_modules/**`, `vault` above a `target`), whole as before; deny-listed files beside a build folder, with their folders pinned; the home list and the files environment variables name (D-213, D-222) wherever they lie. A glob that reaches into a build folder (`target/*.key`) hides nothing there |
| Links | Not followed, as before: a link named `target`, or one inside a build folder, leads where it leads, and a hidden file there stays hidden |
| File policy | Calls by name (`readFile`, `writeFile`, `editFile`, `moveFile`, `deleteFile`, git paths, mentions) still refuse a deny-listed file in a build folder, since what they read reaches the model and a write's or delete's diff the approval and the event log; listings and searches still leave it out. `deleteFolder` deletes a folder that holds one below a build folder, counting it without naming it; its `/undo` checkpoint names it by its folder and a number, and `/diff` shows no text of it. The folder is checked by its stored name, through no link, as the walk sees it |
| D-247's cost, as measured | Linux: a pinned folder is a mount point, so rename and removal fail with `EBUSY`; `chmod` works. macOS: `(deny file-write-unlink file-write-mode (literal D))`, so rename, removal and `chmod` fail with `EPERM` (not all of `file-write*`, as D-247 says: that made `access(W_OK)` fail and Gradle refuse the project, review N1 of PR #336). On Linux a `rename(2)` or hard link across a pinned folder's edge gets `EXDEV`. The workspace, the run's temp folder and each grant (on macOS also the user's temp folder) can't be renamed or removed by a child: mount points on Linux, `file-write-unlink` on macOS (F-21) |

**Why.** D-247 pinned the folders on the way to every deny-listed file, and dependency and build folders hold many (test keys in npm packages, `.env` and `*.pem` copied into `target/`). npm and pnpm replacing such a package failed with `EBUSY`, `mvn clean` and branch switches left folders behind, and `deleteFolder` refused `node_modules`. These folders are deleted and remade by design. The user: "let the model do whatever it needs to those folders".

**Rejected.** Treating them as ordinary files in the file policy too (reads would send a secret a build copied there, such as `target/classes/server.key`, straight to the model). Matching by glob or by any case (a link or another spelling would choose what is exempt). A configurable list (not asked for).

**Source.** User, 2026-12-20.

## D-250 — Git output and the home's credential files

**Decision.** Spec 216: `api.git` shows nothing the file calls hide, and the file calls hide the home's credential files like the deny list.

| Part | Choice |
| --- | --- |
| Which paths | Each path git names, checked with the file policy's `hidden`: workspace-relative, or for a file of a repository above the workspace absolute and by its repository path. Deny-listed files (in `node_modules` and `target` too, D-249), JHarness's folders (D-248) and the home's credential files |
| `status` | One run with `-z`; entries checked and written again as porcelain v1, quoted as git quotes them. A rename or copy with one hidden side shows the other side only (`A` or `D`) |
| `diff`, `show` | A first listing (`--name-only -z --no-renames`, `-m` for merges); if any path is hidden, the command runs without `--literal-pathspecs`, the request's paths `:(literal)`, each hidden path `:(top,literal,exclude)`; `show` with `--full-history --sparse` keeps a commit whose only changes are hidden. A diff of the working tree or the index lists again afterwards and fails if a hidden path changed. At most 1,000 hidden paths a call; a listing cut short is refused |
| `rev` | Commits only for `diff` and `show` (each side of a range checked with `^{commit}`); `:` outside `@{...}` refused, except `show REV:PATH`, `:PATH`, `:N:PATH`, whose path is checked first; a folder there is listed without hidden entries; blobs and trees by hash, `^{tree}` and `:/text` refused |
| Fails closed | git's standard output is read apart from its messages and parsed as bytes, whole `-z` token by token; before the output run the selection with its exclusions is listed again, and the call refused if a token of it is hidden, a hidden name isn't UTF-8, or a listing can't be read whole; a failed run is refused; revs are resolved to full hashes once for every run; `--ignore-submodules=all --submodule=short` on `diff` and `show`, `--diff-merges` pinned; patch, file and commit text is never edited |
| Commit, switch, pull | Lines naming a hidden path are dropped from their output; their fast-forward merges run with `--no-stat` |
| `log` | Unchanged: it prints no file names or text; commits whose only changes are hidden stay listed (the user, 2026-12-21) |
| Credential files | `HiddenHome.PATHS` (the OS sandbox's home list, D-213) in the session's and the user's home and where the host's environment moves them (D-222), as written and where their links led when the policy was made, ignoring case: `read`, `write`, `stage` and `delete` refuse a path in one, and a write, stage or delete of a folder holding one; listings, searches, mentions and `readContext` drop them; `deleteFolder` is kept by them. A project's own file of the same name elsewhere is ordinary. Tracked ones stay unreadable to git in a home repository (the user, 2026-12-21) |
| Events | No new action. The listing runs' output and the output runs' arguments name hidden paths, never their text |

**Why.** git reads its own objects, so `show` and `diff` printed `.env`, keys and tracked `~/.jharness` files (spec 212 Q-1), and a blob range or `REV:PATH` printed a hidden file outright. With the home as the workspace, the file calls read `~/.netrc` and `~/.aws/credentials`, which every child already couldn't.

**Rejected.** The deny globs as git `:(exclude,glob)` pathspecs (Java's globs and git's differ; JHarness's folders and the credential files are absolute paths). Filtering patch text after the fact (ambiguous headers, `--stat` cuts names). Refusing any diff that touches a hidden file (most repositories track `.env.example`).

**Source.** The roadmap row queued by the user, 2026-12-21; spec 212 Q-1.

## D-251 — Build folders fully open to the agent

**Decision.** Spec 217. Amends D-249 (the file policy part) and D-250 (git output shows deny-listed files in build folders).

| Part | Choice |
| --- | --- |
| Which folders | As D-249: a folder named exactly `node_modules` or `target` inside the workspace, real through no link from the workspace root, by its stored name; not the workspace, folders above it, mounts, grants, or a folder the deny list names or one below it. One that doesn't exist yet is none |
| Calls by name | `readFile`, `readBytes`, `stat`, `writeFile`, `editFile`, `moveFile`, `deleteFile`, `deleteFolder`, git paths, mentions, instruction files and `api.code` edits treat a deny-listed file there as an ordinary one. A call is refused if either form of its path is deny-listed outside a build folder: where it really is (links resolved, names as stored) or as given (`.` and empty parts dropped). Given with `..`, through a link or in another spelling (`TARGET` for `target` on macOS) it counts as outside. A link whose own name isn't deny-listed (`pub.txt` to `target/s.key`) opens the file |
| Results | The file policy's `hidden` exempts them as given and in their real form on disk, so listings, mentions, `readContext`, `deleteFolder`'s naming, `/undo`, `/diff` and git output (`status`, `diff`, `show`, `show REV:PATH`) show them |
| Searches | A listing or search whose folder is a build folder or lies in one, as given and where it really is, applies no deny list there, with rg and the Java search. The engine's own dotfile and ignore rules still apply, and the engines differ. From above a build folder, or with a path that counts as outside, a search is not guaranteed to show or to omit such files, since each engine matches the deny globs in its own way; nothing shows that the agent can't already open by its plain name. To see them, search the build folder itself, or open the file by name |
| rg | In a build folder rg gets no `-g !GLOB` exclusions and runs with no read-back grant, so the OS sandbox's walk hides deny-listed files elsewhere (amends D-215 for these searches only); decided once per search. The walk lists the whole workspace, and such a search fails closed, as a build does, when more than 2,000 paths would have to be hidden |
| Known limit | The walk hides a deny-listed link where it leads, into a build folder too: with `certs/prod.key` a link to `target/prod.key`, `readFile` and the Java search show that file, while children and rg don't see its text |
| Still hidden | `~/.jharness` (D-248) and the home's credential files (D-250) everywhere, build folders included; deny-listed files beside a build folder; a folder the deny list names, whole |
| Q-1 of spec 213 | Kept: a deny glob that reaches into a build folder (`target/*.key`) hides nothing there |
| Unchanged | The OS sandbox (D-249); spec 056's refusal to delete a path in any `.git` folder |

**Why.** Spec 213 kept the agent's calls refusing those files by name, so `npm test` could read a package's test key while `api.readFile` couldn't, and listings, searches and git output left them out. The user overturned that default: the agent should see what its children see in those folders. Judging a path both ways keeps a link, `..` or another spelling from reaching a file outside them; rg follows a link given as its path, so a search without exclusions must not be able to read hidden files back.

**Rejected.** Keeping the refusal (spec 213's default). Judging a path only where it really is, or only as given (a link would choose the exemption). A second rg run, or a whitelist glob, so searches from above a build folder show them (globs can't express it, and a run per search is the cost D-215 removed). rg without exclusions but with D-215's grant (a folder swapped for a link after the check would print a hidden key).

**Source.** User, 2026-12-21: overturning spec 213's Q-2 default, keeping its Q-1, `~/.jharness` and the home's credential files hidden everywhere. Specifying 217-build-folders-open.

## D-252 — A real-model signal

**Decision.** Spec 214. The user's answers to its twelve questions, 2026-12-21.

| Part | Choice |
| --- | --- |
| Tasks | 24 in `evals/tasks/` (Q-11 B): the six of D-085, tagged `baseline`, and 18 new ones: multi-file changes, failing Maven, Gradle and npm builds, two larger repositories (220 rule files; 125 classes), multi-step work, a compaction in a 60,000-token window, subagents, and an MCP server shipped with the task. Each has a hidden check, tags and a replay of at least 4 steps; `expect` says what a replay must show (subagents, events). A live run is scored by the check alone, as D-085 says |
| When | Weekly, on each push to a `release-*` branch, and by hand (Q-1 A) |
| Models | Sonnet 5.5 every run; Opus 5.5 too on release branches and by hand (Q-2 A). Amended by the user 2026-12-21: the 5.6 models replace 5.5, so Sonnet 5.6 (`claude-sonnet-5-6`) runs every week and Sonnet 5.6 and Opus 5.6 (`claude-opus-5-6`) on release branches and by hand, at the 5.5 prices; 5.5 stays selectable by hand for a comparison run. A result names a model other than the requested one that answered (`answeredBy`, from the response). Each task runs once per model (Q-10 A) |
| Where | `.github/workflows/live-eval.yml` on `linux-amd64`, with the `candidate-linux-amd64` archive of a green `ci` run: a release branch's own commit, otherwise `master`'s newest |
| Spend | $5 per run per model ($8 for Opus, amended 2026-12-22), $40 a month planned for scheduled runs and $50 a month at most across all runs (Q-3 A, and the user: "try not to go over $50 per month"); no run is handed more than $45, keeping $5 as a margin (review F6 of PR #352). Enforced three ways (Q-4 C): `scripts/eval.py --max-cost` gives each task what is left, less every request that can be in flight at the profile's worst (a 100,000-token window, `maxTokens` 16,000, one background subagent), so $2.28 for a Sonnet run and an Opus run alike, since a subagent may pick any profile; the new headless `jharness --max-cost USD` stops every agent's requests once the run's cost reaches it, with a `cost.limit_reached` event, and refuses a profile without a price; the user sets a spend limit on the key's Anthropic workspace |
| Key | `ANTHROPIC_API_KEY` in a `live-eval` environment that only `master` and `release-*` may use, without a reviewer per run (Q-8 A); the branch rule is the control that holds. In one step's environment, in a job that runs only jharness sessions; the hidden checks, which run model-written code, run in another job on another runner without it (review F1 of PR #352); the workflow has no `pull_request`, `pull_request_target` or `workflow_run` trigger, which `scripts/live-eval-check.py` enforces in the lint job. Checks get no variable named like a key or token. Everything a run wrote is searched for the key, raw and in common encodings, before it leaves the keyed job |
| Results | Appended to an `eval-results` branch by a job without the key (Q-5 A), with the spend ledgers the keyed job writes as each task ends; the month's spend is counted from those ledgers only, a task without a known cost at its full limit, and an unreadable branch starts no run (review F2, F4 of PR #352); the key is used only with a reservation made in the same run attempt, so a re-run needs "Re-run all jobs" (review T1); the run's summary compares each task with the previous run and the last release run. The results files and the failed tasks' session logs are kept as an artifact for 30 days (Q-12 A) |
| Regression | A score at least 2 tasks below the median of the model's last 3 runs, on the tasks all four ran, or a task that passed in each of the 3 runs before failing in the last two (Q-6 A). Review T2 of PR #352: a run is green only with a verdict, which needs two thirds of its tasks to have passed or failed (16 of 24), readable results for every model, readable earlier runs and the budget to let it start; earlier runs that ran fewer than two thirds of its tasks are no reference. A task stopped by its limit fails if it was given $1 or more, and is left out, like a skipped one, if it was given less. A task the budget or time kept from ending counts like a failed one in the second rule (passed in 3 runs, then in neither of the last two), confirmed by the user 2026-12-22, and tasks that passed when they last ran are named in every run that doesn't run them |
| Then | The run fails and names the tasks, or says why it has no verdict; the next tag needs a verdict, and any regression fixed or explained in the release notes (Q-7 A) |
| Release test | A real model is required before a tag: the developer gives the tester a key for the round from a workspace with its own low spend limit, exported in the test shell only (Q-9 A). A round with `Model: none` can't clear a tag |

**Why.** Every CI check replays recorded replies, so a change to the system prompt, compaction, caching or a provider could make real behaviour worse while every check stayed green. The last recorded live eval was v0.0.3 (2026-12-06), and the six tasks no longer told models or changes apart (6/6 in 2 to 4 steps for every Sonnet 5.5 and Opus 5.5 run on 2026-12-20). The release test's "with a model" step was skipped in all three rounds.

**Rejected.** Nightly runs (four times the cost for little more signal). Every run with Opus. Repeats per task (noise is handled by the regression rule over past runs, at a third of the cost). A pull request per run, or results only as artifacts (no lasting history to count the month's spend). A reviewer approving each run (weekly runs would wait). A repository-wide secret. A local model or no model for the tester (a small local model fails the tasks for its own reasons; the live job tests no TUI). Grading by a model.

**Amends.** D-045: the live Claude run is now the live eval job's, every week and on each release branch. D-085: live scores come from that job, with a cap, on 24 tasks; homes are fresh per task; the six-task baseline stays. D-137: the tester uses a real model before a tag.

**Source.** User, 2026-12-21 (answers to spec 214's questions, all recommended options, and the $50 monthly ceiling). Amended by the user 2026-12-21: the 5.6 models replace 5.5. Amended 2026-12-22: Opus runs capped at $8; the reserve over every reachable profile left a $5 Opus run about $2.72 for its tasks.

## D-253 — Signed releases and `jharness update`

**Decision.** Spec 218. The user took every recommended answer on 2026-12-21 (Q264). The Java plan was rewritten for Bun on 2026-12-30; the answers stay.

| Part | Choice |
| --- | --- |
| macOS | Both programs signed with a Developer ID Application certificate, hardened runtime, timestamp and only the entitlements they need: `allow-jit` for both, and the microphone's (`device.audio-input`) for `jharness` alone, as dictation records in the program itself; notarized as a zip with an App Store Connect API key; not stapled; the release keeps the tar.gz |
| Every system | `release.json` names the version, the channel and each archive's SHA-256; `release.json.sig` is an Ed25519 signature over it. Linux has no signature of its own for programs, so this is what "signed" means there. Attestations stay |
| Keys | Two public keys in the program and in `install.sh`: the workflow's (a secret of the environment `release`, for `v*` tags and `master` only) and a backup that the user keeps offline. Either signs a valid release, so one can replace the other. Nothing else adds a key |
| `jharness update` | On request only, stable releases only, through the egress proxy, refused offline; everything is checked before it is unpacked; two renames in the install folder, one earlier version kept; the new program isn't started by it; never `sudo`; an event for each step |
| Homebrew | An install of Homebrew's is left alone: update says `brew upgrade jharness` and exits 0 |
| `install.sh` | Checks the signature when `openssl` can, says so when it can't; `--require-signature` installs nothing without it. Since 2026-12-30, once `REQUIRE_SIGNING` was set: where `openssl` can check, a release from the web without a signature isn't installed, but for 0.0.7, the last one without, when that version is named; a `file://` folder may still have none |
| Missing secrets | None: the step is left out with a warning. Some: the release fails. With the repository variable `REQUIRE_SIGNING` = `true` a missing one fails too |

**Why.** The v0.1 gate asks for signed programs on Linux and macOS. One Ed25519 check needs no package and no `gh`, and the attestations stay as a second proof. The backup key survives a leaked first key without a new install for everyone. Checking on request only keeps D-033's promise of no network use unasked.

**Rejected.** minisign; Sigstore or attestations checked in the program (a large verifier); `gh` or `brew` run by update (Article IV); a daily check; preview or nightly channels; a click for each release, or signing away from GitHub; one key; a list of revoked keys; a stapled `.pkg` or `.dmg`; an Apple ID's app password.

## D-254 — Website fixes before the preview

**Decision.** Spec 219 builds the website review's proposals 1, 2 and 4 to 7, as the user accepted them on 2026-12-21.

| Part | Choice |
| --- | --- |
| Quick start (H1) | The Install section writes `~/.jharness/settings.json` with `"model": "claude"` and the user guide's `claude` profile before `jharness`; the Models snippet has `"model": "claude"` |
| Release (H2, M4) | A visible line: "Open source (MIT) · v0.0.4 preview · Linux and macOS". The PR merges at the 0.0.4 release, cut from `master`, so everything the page shows is in it; no "arrives in 0.0.4" line |
| Installer | `https://github.com/canmogol/jharness.dev/releases/latest/download/install.sh` on the page, in the README, the user guide and `install.sh`'s usage lines, instead of the script on `master`: the visitor runs the installer of the release they install |
| Copy (M5, M7) | "No shell. One typed `api`." opens the hero's sub; the threat model is linked under the step-flow diagram; six claims follow the docs (reloading, hooks, `/view`, offline, Ubuntu 24.04, the binary's box) |
| Install section (M6) | One full-width block per command, each with Copy; `--require-attestation` never breaks; the Ubuntu 24.04 note links the guide |
| Previews and search (M8, L12) | Open Graph and Twitter card tags, a greyscale 1200 × 630 `og.png` under 40 KB, `rel="canonical"`, `favicon.ico`, `404.html`, `sitemap.xml`, `robots.txt`; the website check pins them |
| Phone and access (M9, L4, L5, L7, L8, L9, L11) | The header scrolls away under 640 px; the toggle stays on row one; themes in rows of 6, 5 or 3 with names that wrap; labelled videos and focusable `<pre>`s; 44 px targets on touch screens; "How it works" in the menu |
| Video seeking (M2) | The host can't answer Range requests (the user checked, 2026-12-21), so the page solves it: at the first play `site.js` fetches the video once from the same origin and plays it from a `blob:` URL, which seeks in Chromium and plays in Safari; a failed fetch falls back to the plain sources. Nothing is fetched before the play and nothing autoplays. The CSP adds `blob:` to `media-src` and `connect-src 'self'`, which `fetch` needs; the rest stays as strict |
| Default model | The 5.6 models become the documented default (the user, 2026-12-21, the day Claude Opus 5.6 was released at Opus 5.5's price): `claude-opus-5-6` in the page's quick start and Models snippet, the user guide's profiles and `examples/settings.json`; `claude-sonnet-5-6` where a page lists Sonnet. The demo's `DEMO_MODEL`, past eval rows and test fixtures keep their 5.5 names. 5.6 can't turn thinking off, and JHarness never does |
| Speed (L1, L3) | Inter Regular preloaded; the Web UI tab's poster loads when the tab opens. Font subsetting and a phone-width demo take come later |
| Not here | Host settings (analytics injection, HTTPS and HSTS, caching, `www`): the owner changes them in Cloudflare. The live-site check and the deploy spec (proposal 8): after the preview |

**Why.** The quick start failed on a fresh install, and the page described `master` without saying which release a visitor gets. Naming the version the page ships with, and installing from that release, keeps the two in step without a temporary "coming in 0.0.4" line.

**Rejected.** A line listing what v0.0.3 lacks, removed at the release (the page merges at the release instead). Keeping the installer on `master` (a visitor could run a script newer than the release it installs). Wrapping long commands with `\` (the copied command would differ from the README's). Waiting for the host to answer Range requests (it can't); `preload="auto"` (downloads both videos on every visit).

**Source.** User, 2026-12-21, on the website review's proposals.

## D-255 — A denied folder denies what it holds

**Decision.** Spec 222. Amends D-041 (how the deny list reads its globs).

| Part | Choice |
| --- | --- |
| One meaning | Each glob is a name at every level or from the top, whatever marks it is written with (`**/a/vault/`, `./**/a/*`); every pattern and rg's glob come from that |
| Folders | A glob with a `/` is matched against the path and every folder above it, as a glob without one already was. `a/*` denies `a/x/y` too |
| `vault/`, `a/vault/` | The trailing `/` is dropped, so a file of that name is denied too, where `.gitignore` takes folders only. `*/` and `**/` therefore deny everything, as `*` and `**` do |
| `/vault`, `./vault` | From the top of the workspace or mount only |
| `**/vault`, `**/vault/**` | At every level, the top included |
| `a**b` | A `**` inside a name crosses folders, at every level: `a/x/b` and what it holds are denied |
| Nothing left (`/`, `./`, `.`, an empty glob) | Denies nothing. An empty glob made every rg search come back empty before |
| rg | Gets the same meanings as `-g !GLOB`. A glob `x/**` still counts from the top only there, and the file policy drops what rg shows below nested folders (D-251's engine difference) |
| Mounts | The globs count from the mount's root, in the Java search of a folder inside a mount too |
| A tool file's `reads` | A list of what may be read back, so each glob matches only what it says as written: `a/vault` doesn't give back `a/vault/.env`. What it names is read-only for the tool; in a folder only the new reading denies, deny-listed files stay hidden. It never gives back anything on the home's hidden list or in `~/.jharness`, which only `~/PATH` names, and only outside the workspace (D-213), so with the home as the workspace a tool gets none of it: use a workspace below the home (on Linux a glob did give it back before) |
| Links in a denied folder | A link a glob matches by itself, not only through the folder's glob, still hides the file it leads to, so denying a folder never shows a file; one that leads to a folder holding the denied one hides nothing more. A path `files.deny` names as written and `reads` gives back wins over a denied link to it. A folder in both lists that holds a home credential stays hidden, with its other files, when a denied link hides a folder above it |
| Build folders | Unchanged (D-249, D-251): `target/classes` hides nothing in a real `target`; a denied folder at or above a build folder keeps it denied |

**Amended by spec 253** (2026-12-30): a denied link that leads to the workspace, to a folder of the system's programs or of what they load, or to a folder that holds one of these, hides nothing from processes, as without them nothing starts. The link itself stays refused, and one to anything else, also inside those folders, hides what it leads to.

**Why.** `a/vault` denied the path and nothing in it: listings and the sandbox stopped at the folder, but `api.readFile("a/vault/x")` read the file, while the user guide says a folder `files.deny` names is denied. The four spellings denied nothing in calls by name, without a word.

**Rejected.** Adding `/**` to every path glob (`x/**` also matches below nested folders, so `a/vault` would deny `b/a/vault`). The wider reading for `reads` (it would show children files that are hidden today). Denying only folders for a trailing `/` (the answer would depend on what is on disk).

**Source.** User, 2026-12-22. Specifying 222-deny-folder-globs.

## D-256 — Cache-read price of the 5.6 models

**Decision.** Amends D-245's read price row.

| Part | Choice |
| --- | --- |
| Read price | Opus and Sonnet 5.5 and 5.6: 0.05 × input |
| Later versions | 0.1 × until their price is checked on Anthropic's pricing page, as D-245 has it for any id the table doesn't name (over-counts, never under-counts) |

**Why.** Anthropic's pricing page, checked 2026-12-22, prices cache reads on Opus 5.6 and Sonnet 5.6 at 0.05 ×. The table named only 5.5, so the cost shown for 5.6 was too high and `--max-cost` could stop a run too early (PR #362).

**Rejected.** Matching every later 5.x version at 0.05 ×: a price nobody has checked could be under-counted.

**Source.** User, 2026-12-22.

## D-257 — Files reached only through a denied link

**Decision.** 0.0.4 documents the limit; the file-hiding redesign closes it.

| Part | Choice |
| --- | --- |
| The limit | A file no glob matches, but a deny-listed link leads to, is hidden only from processes, and only while the sandbox's walk finds the link. The agent can open it by its own name |
| 0.0.4 | The user guide says to name the real file in `files.deny`, which hides it from the agent and from processes and holds it in place. Threat model F-26 |
| The redesign | A denied link and the file it leads to count as one, for the agent's calls, searches, git output and processes |

**Why.** Measured on Linux and macOS for spec 224: an unreadable folder is only one way; removing, renaming or retargeting the link does the same. Fixing processes alone would leave the agent's own calls open.

**Rejected.** Remembering where links lead in a file per project: it closes the gap for processes only, and a file stays hidden from builds after the user removes the link, until they delete its entry. Refusing a run when a folder can't be opened, or opening it for the walk: neither notices a changed link. Holding links in place: a bind mount on a link lands on its target.

**Source.** User, 2026-12-22, on spec 224's draft.

## D-258 — Building at a release version

**Decision.** Amends D-095, D-143 and D-214, whose texts now say this.

| Part | Choice |
| --- | --- |
| Version | JHarness's version is one property, `jharness.version` in the root pom. The modules' own Maven version is the constant `internal-SNAPSHOT`, in a release too |
| Pins | Unchanged for everything from outside that isn't a snapshot. Our own modules are snapshots, which the resolver doesn't check |
| Not checked | A snapshot already in `~/.m2`. A build without `-am` takes our other modules from there; `release.yml` builds with `-am` |
| SBOM | The native builds put `jharness.version` in the SBOM before the image is built. `scripts/sbom-check.py` reads it back from the built binaries, on every pull request and in `release.yml` before anything is packed or attested |
| Quick builds | `GRAALVM_QUICK_BUILD` instead of `NATIVE_IMAGE_OPTIONS`: with the latter set, the native plugin wrote no SBOM |

**Why.** With pins required (D-214), Maven refused our own modules at any version that isn't a snapshot, so 0.0.4 couldn't be built. They can't be pinned: a jar's checksum isn't known before it is built.

**Rejected.** Modules at `X.Y.Z-SNAPSHOT` (a second place for the version, and a break in the SBOM shows only at a release). Turning `failIfMissing` off (an unpinned artifact from outside would pass). A resolver extension of our own that knows our modules (a binary to trust before every build).

**Source.** User, 2026-12-22, on PR #365's wording; adjusted to PR #367 after its deep reviews, as recommended.

## D-260 — `~/.jharness` when the home folder is the workspace

**Decision.** The folder is the user's, for every kind of file in it: settings, tools, commands, agents, skills, functions, mounts and network rules. The project has none. A save for the project there is a save for the user, and the question says so.

**Why.** The same file read twice got the project's limits, which turned the user's own tools off. A file there counts in every project, so the question must name that scope.

**Source.** User, 2026-12-23, on spec 226.

## D-261 — A process that changes a repository's hooks or settings

**Decision.** Processes can still write `.git/hooks` and `.git/config`. JHarness compares them before and after a process and tells the user what changed, with a notice and an event. This gets a spec of its own after 0.0.4; until then the gap is F-29 in the threat model.

**Why.** Telling the user breaks nothing, and they learn of it at once.

**Rejected.** Read-only to processes: `git config` fails there, and so could an install that sets up hooks (husky, lefthook, pre-commit). It could follow as a setting. Leaving it as it is: the user can't tell.

**Source.** User, 2026-12-23, on spec 227.

## D-262 — Keys in the environment on macOS

**Decision.** JHarness clears its own copy of its environment and arguments as the first thing it does, so a process it starts can't read them. The guide recommends `~/.jharness/secrets` for keys.

**Why.** It closes what JHarness can close. What the user's other programs were started with stays readable on macOS, and so do the other cases listed in F-31.

**Rejected.** A notice at each start when a key comes from the environment (shown at each start also to people whose shell macOS protects). Refusing such keys on macOS (breaks working setups and headless runs).

**Source.** User, 2026-12-23, on spec 228.

## D-263 — Project configuration loads only from a real folder

**Decision.** Both parts come before 0.0.4.

- A project's configuration, of every kind, loads only from a real `.jharness` folder with real entries. A link is never followed, wherever it leads, outside the project included. Of a trusted project's linked `settings.json` only `files.deny`, a permission mode stricter than the user's, `offline: true` and `folderInstructions: false` count; of its linked `network.rules` only `deny` lines and a default stricter than the general one (deny before ask before allow). Everything else in them doesn't. An untrusted project's files count as before. One notice at start names each link and says to replace it with the real file or folder.
- The agent's own calls can't change a `.jharness` folder at any depth of the workspace, in any spelling. Reading stays as it is.
- `~/.jharness` stays the user's own, linked or not, and so does the home folder as the workspace (D-260).

**Why.** What protects the project's configuration is that nobody but the user changes `.jharness`. That holds for the folder, not for a file somewhere else that a link leads to. A folder in the workspace may be a workspace of its own that the user has trusted.

**Rejected.** Protecting every place a link leads to, for the agent, git and processes alike: larger, and a link the user changes in a session, or one that leads to a missing file, would still get past it. Following links that lead outside the project: the places processes may write aren't only in the project.

**Cost.** A project whose `.jharness`, or something in it, is a link to a shared folder has to hold real files instead.

**Source.** User, 2026-12-23: "Project settings don't have to load from a link. It can be a folder."

## D-264 — Git's file-changing steps get at least the default time

**Decision.** Follows D-028. A step of `api.git` that changes files on disk gets at least the default time, `timeouts.process`, and never more than `timeouts.processMax`, even when the call's `timeoutMs` is shorter.

| Step | Time |
| --- | --- |
| `switch`, the merge of `pull` and of `switch` with `update`, `restore` (all its files together) | `timeoutMs`, at least the default |
| Lookups before it, `fetch`, `add`, `commit`, unstaging, reads, `push`, `clone` | `timeoutMs`, as before |

A longer `timeoutMs` counts as before, and Esc still stops every step.

**Why.** git can't take a checkout back that is stopped halfway: files stay half changed. The agent chooses `timeoutMs` without knowing how large a checkout is.

**Rejected.** Only saying afterwards that files may be half changed: true, but the user is left to repair them. No limit for these steps: a git that hangs would hold the call for good.

**Cost.** A call can take longer than its `timeoutMs`; `docs/api.md` and the user guide say so.

**Source.** User, 2026-12-25, on spec 232's open question.

## D-265 — Code without its opening line

**Decision.** Spec 221. Amends D-116 (one reminder a turn; nothing outside a `js` block runs).

- **It runs.** A reply whose only fence is a bare closing one on its last line, and whose code calls the `api` or a saved function. The code starts at the first line that starts like code: such a call, a declaration, a control statement or a comment. Above it there may be only lines that read as words; a line that may be a statement means a reminder, since the rest would run without it. `loop.code` says `fence: "missing"`. Every `api` call is decided as in a `js` block, and code that doesn't parse fails as any block does.
- **It doesn't.** Blocks without a label or with any but `js` and `javascript`, and anything less clear, get a reminder. So does a call outside the blocks when a bare fence closes no block or a line of code ends in one.
- **What counts as a call.** The methods in `api.d.ts` and saved functions (`fn.NAME(`), in blocks too, but not in comments or inline code. The user's own `api.get(…)` and blocks marked as another language or format, `hook` among them, never count.
- **Reminders.** Up to two in a row, no steps; they count from the start after a block has run. `loop.nudged` says which (`attempt`).
- **`no_action`.** The turn's stop reason when the last reply still holds code that didn't run after the reminders, in a subagent too. `error` says why, `jharness -p` exits with 1, and `beforeDone` checks and stop hooks don't run. With `-p` it ends the automatic turns; in the terminal they go on, as after `error` and `max_steps`. A plain answer is `done` with exit code 0, whether code ran in the turn or not.

**Why.** In a live eval run Sonnet 5.5 left out the opening line, and the turn ended as `done` after 0 steps. A script would see exit code 0 for a task nobody had worked on.

**Rejected.** Running an unlabelled or `ts` block (it might be an example, as D-116 says). `no_action` for every turn that ran no code (`jharness -p "explain this file"` may need none). Reminders without a limit (a model that never gets the form right would loop).

**Cost.** An example that lost its opening line, calls the `api` and ends the reply runs; permissions still decide each call.

**Source.** User, 2026-12-21 and 2026-12-25. Specifying 221-code-without-a-fence.

## Questions and answers

Questions raised during design, the answers given, and why each mattered.

| # | Question | Answer | Why it mattered | Decision |
| --- | --- | --- | --- | --- |
| Q1 | Can objects be shared directly between isolates? | No: each isolate has its own heap. Handles are opaque tokens, not shared objects. | Set the data-passing model | D-005 |
| Q2 | Are host objects shared with a polyglot isolate, copied or serialized? | Not serialized or copied as a whole: the guest gets a reference; each access is a cross-isolate call; ints cross by value, strings are copied per read | Showed zero-copy isn't possible with isolates | D-005 |
| Q3 | Can we avoid copying entirely? | Only without isolates (CONSTRAINED policy). With isolates, pass JSON once and parse in the guest. | Chose sandboxing over zero-copy | D-003, D-005 |
| Q4 | Run agent JS or the loop in the isolate? | Agent code in the isolate; the loop in Java | Defined the host/guest split | D-002 |
| Q5 | What can agent code access? | Only the `api`: context data, HTTP, files, events | Defined the `api` | D-005, D-007 |
| Q6 | CPU and memory limits? | Yes | Required the UNTRUSTED limits | D-003 |
| Q7 | Native compile? | Yes, Oracle GraalVM, distribute only the native executable | | D-001, D-020 |
| Q8 | Internal or external isolate mode? | Internal: one process, multiple threads allowed | | D-002 |
| Q9 | Memory protection on macOS and Windows? | Use it on Linux; no equivalent found for macOS or Windows | | D-018 |
| Q10 | Is the product commercial? | No: open source and free | GFTC fits | D-020 |
| Q11 | Event format? | Stringified JSON | | D-006 |
| Q12 | Code mode or native tool calls? | Agent code has no shell, only API calls; the host may call shell commands. Later: RunJS only. | Removed the Bash tool; one action path | D-007, D-008 |
| Q13 | Which model providers? | OpenAI-compatible; must work with Claude or local LLMs. Later: use ModelJars. | | D-013 |
| Q14 | Synchronous or Promise-based `api`? | Synchronous, easier to understand; use virtual threads | | D-015 |
| Q15 | Extension package format? | Plain folders for v1 | | D-017 |
| Q16 | Windows at v0.1? | macOS and Linux first | | D-016 |
| Q17 | Project and instruction file names? | JHarness; instructions file similar | | D-019 |
| Q18 | Which operations need approval? | All state-changing operations; the user can make an approval permanent for the project | | D-010 |
| Q19 | Default local models? | Qwen2.5-Coder-7B (Q8_0 or Q4_K_M) or DeepSeek-Coder-V2-Lite-Instruct; bigger versions with more memory | | D-014 |
| Q20 | May a trusted project's settings loosen rules? | Yes, when trusted its settings can override | | D-011 |
| Q21 | Can users define allowed and denied domains and IPs? | Yes, required | | D-012 |
| Q22 | Which build tools in v1? | git, Maven, Gradle, npm (recommended) | | D-009 |
| Q23 | How are network rules enforced? | A proxy in the host, configured by a simple general file and a project file; the Java HttpClient and all command-line tools use it | One enforcement point | D-025 |
| Q24 | How should the docs be structured? | Product docs in `product/`, feature specs in `specs/`, plus a constitution | Spec-driven development | D-026 |
| Q25 | Which source license? | MIT, from the repository's `LICENSE` file | | D-024 |
| Q26 | Are hooks JS only in v1? | Yes, accepted | Keeps one execution path | D-022 |
| Q27 | Are MCP tools reached through `api.mcp`? | Yes, accepted | Fits RunJS as the only action | D-023 |
| Q28 | Can search use `rg`? | Yes, add it to the allowed tools | Fast search on large repos | D-027 |
| Q29 | Should sandbox and engine limits be configurable? | Yes, with defaults; output and error stream caps default to 256KB | Users can tune limits without rebuilding | D-003 |
| Q30 | Are 10 s CPU and 60 s wall clock enough? | No: 30 s CPU, 15-minute run wall clock, plus per-operation timeouts | A build or test run takes minutes | D-003, D-028 |
| Q31 | Cap the output returned to the model? | Yes: last 30,000 characters plus exit code; full log in the session | Keeps build logs from filling the context | D-028 |
| Q32 | Long-lived background processes in v1? | No, after v0.1 | Keeps sandbox and cleanup simple | D-029 |
| Q33 | What are the P0 go/no-go thresholds? | As proposed, but cold start-up under 2 s and a looser, soft target for the local 7B model | The spike can be judged | D-030 |
| Q34 | Does a yes/no check (a System One decision model such as Jev or Laya) improve command safety? | Yes for reliability and intent, only as an extra layer that can tighten; not as the security boundary | Catches off-task actions rules can't | D-031 |
| Q35 | How does the user choose a local model or Claude? | Named model profiles in `settings.json`; `--model` and `/model` | One switch for all providers | D-032 |
| Q36 | How is the reviewer configured? | `reviewer` section: System One URL, key, confidence thresholds, timeout, fail to ask | | D-031 |
| Q37 | Can a Java developer work offline with a local model and a local reviewer such as Laya? | Yes, with everything cached; an explicit offline mode | Works without a connection | D-033 |
| Q38 | `engine.IsolateMode` is experimental in polyglot 25.0: set it or rely on the default? | Rely on the default `internal`, checked at startup; no experimental options | Keeps one process without unlocking experimental options | D-034 |
| Q39 | Does ModelJars run in the native binary fast enough (D-030)? | No: 0.1–1.2% of JVM speed; the Rust backend can't be built in; no 7B coder model in the catalog | v0.1 runs local models through Ollama or llama.cpp | D-035 |
| Q40 | Turn on memory protection keys? | Off by default in v0.1; `auto` probes at startup and continues without them, `on` requires them | Nice to have, experimental, and untested where it works | D-036 |
| Q41 | What if the watchdog's context close doesn't stop a run? | Escalate to engine close, then a recorded failure | One P0 run hung for 28 minutes after context close | D-037 |
| Q42 | Can the faster Rust model backend be used despite the Truffle conflict? | After v0.1, in a separate helper binary over stdio; first for a small reviewer model | In-process models are rare; most users run Ollama, llama.cpp or Claude | D-035 |
| Q43 | Where is the session log written? | `~/.jharness/sessions/<project-hash>/<session-id>.jsonl`, 0600 | Keeps repos clean; untrusted repos can't touch logs | D-038 |
| Q44 | Which git operations before the proxy exists? | Local ones only; network operations come with the proxy in P2 | Article V: no connection skips the proxy | D-039 |
| Q45 | Where are "always for this project" approvals saved? | The user folder, per project hash | A repo can't ship its own approvals | D-040 |
| Q46 | What do the permission modes allow, and does bypass skip the file policy? | Table in D-041; the file policy applies in every mode | Secrets and mounted folders stay protected | D-041 |
| Q47 | Where do API keys come from besides the environment? | `~/.jharness/secrets`, `NAME=value` lines, 0600 only | One lookup for both sources; a readable file is refused | D-042 |
| Q48 | Where are trust answers kept, how do settings layer, and what does an untrusted project's settings file do? | `~/.jharness/trusted.json`; user, project, session; untrusted: only `files.deny` and `plan` | A cloned repo can only make JHarness stricter | D-043 |
| Q49 | What do checkpoints save, and does undo touch git? | File contents per turn; files and conversation are restored, git history isn't | Works outside git; never rewrites history | D-044 |
| Q50 | Can the P1 gate pass without a Claude API key? | Yes, on a local model; the live Claude run becomes a v0.1 release check | Phase 2 isn't blocked on a key | D-045 |
| Q51 | Should every streamed chunk be in the session log, and can the thinking text be logged? | No: deltas are live only, and `model.completed` holds the reply and the thinking; thinking is never run | A readable log; thinking can't smuggle code into a run | D-046 |
| Q52 | Can builds run offline before the proxy and the OS sandbox exist, and where do "always" network answers go? | No: proxy, then sandbox, then builds; "always" appends to the project's `.jharness/network.rules` | Build scripts can't reach the network unchecked; saved answers stay with the project | D-047 |
| Q53 | How are child processes sandboxed, and what if the sandbox is missing? | Seatbelt on macOS, bubblewrap on Linux; workspace and private temp writable, credential folders hidden, no network yet; missing sandbox means no processes | A build script can't touch the rest of the machine; there is no unsandboxed fallback | D-048 |
| Q54 | How do Maven, Gradle and npm run, and how do they reach the network? | Typed build and test ops in trusted projects, with approval; the sandbox opens only the proxy port (Seatbelt rule; a bridge over a Unix socket on Linux); caches writable, their config files not | Builds keep using the user's caches while every connection goes through the rules | D-049 |
| Q55 | Should Gradle run on macOS, where its daemon needs loopback that Seatbelt can't narrow (and that also admits LAN connections)? | Yes, Gradle runs only, as a recorded Article V exception, LAN inbound included | Gradle works on every target; Maven and npm keep the proxy-only rule | D-050 |
| Q56 | Can Shift+Enter start a new line, and how many steps may a turn take? | Yes where the terminal reports it (`modifyOtherKeys`, only while the prompt reads); 100 steps by default, at most 500 | Familiar multi-line input without breaking Esc or Ctrl-C; longer tasks finish | D-051 |
| Q57 | Which command-execution checks are missing, and should git run filters and signing programs from a repo's config? | Pin executables, name the environment, cap arguments; no: repo-defined filters, signing and `core.worktree` are turned off, global drivers stay | A cloned repo can't run code through git, trusted or not | D-052 |
| Q58 | Should JHarness have a web UI, and when? | A read-only session viewer in Phase 4, next to headless mode, not gating v0.1; a companion UI with approvals and phone access after v0.1; no full web client | The viewer reuses the event stream and keeps the browser out of approvals for now | D-053 |
| Q59 | How do agents make HTTP requests and read web pages? | `api.http` and `api.fetch` through the proxy; writes ask; text-only, capped responses; no secrets injected; jsoup for HTML | Docs and APIs are reachable without loosening Articles V and VII | D-054 |
| Q60 | How do git fetch, pull, push and clone reach the network, and what does offline mode do? | HTTPS only through the proxy port, tokens per host from user settings, offline denies what no rule allows and runs tools offline | Completes D-039 and D-033 without loosening Articles V and VII | D-055 |
| Q61 | How are the injection, malicious-repo and sandbox-escape suites built and run? | One catalogue of cases against a real session with an obedient model, shared canary checks, run on the JVM and in the native smoke binary | Gives the Phase 2 gate repeatable evidence on both OSes | D-056 |
| Q62 | What happens when the macOS sandbox refuses a build's connection to the proxy port? | The same approved run is repeated, up to 3 runs in all, within the call's timeout | Builds stop failing on a Seatbelt flake that has no known fix | D-057 |
| Q63 | How do model calls handle rate limits, overloads and failed connections? | Retry what failed before anything reached the user, after `retry-after` or a capped back-off, with per-profile limits; Esc ends a wait | A 429 or a restarting local server no longer ends the turn | D-058 |
| Q64 | How does a user debug a session, audit it and report a crash? | `--debug` for live detail, `jharness log` for a readable timeline with control characters escaped, and a local crash report with no event bodies, exit 3 | Closes the last Phase 2 item and US-3.6 without telemetry | D-059 |
| Q65 | Should live output escape control characters from model and file text? | Yes: one escaping writer for the TUI, `-p` stdout and stderr; only JHarness styling is raw | A hostile reply or file can't rewrite the terminal or an approval question | D-060 |
| Q66 | Can the model pass build parameters such as `-DskipTests`? | Only as typed fields: Maven `install`, `skipTests`, `profiles`, `threads`; Gradle `skipTests`, `parallel`, `continue`; npm `omitDev` | Common builds work while free-form arguments stay closed | D-061 |
| Q67 | What should `/` and Tab do in the TUI? | Print the `/help` text; Tab after a partial command completes it, listing matches with descriptions | Commands can be found without leaving the prompt | D-062 |
| Q68 | What is a custom agent and how is it chosen? | A folder with `agent.json`, `prompt.md` and `helpers.js`; `--agent NAME` at start; it only narrows tools, mode and steps; project agents need trust | US-4.1 without new privileges | D-063 |
| Q69 | How do subagents work? | `api.spawnAgent` runs a fresh loop in its own isolate under the session's gate, narrowed by a custom agent; depth one; per-turn and step limits configurable (10 and 100 by default); an optional model profile, listed by `api.models()`; returns the final reply | Big tasks split without a subagent ever doing more than the main agent | D-064 |
| Q70 | How does a user see, follow and stop running agents, and tell their events apart? | Background subagents with `/agents`, `/agents NAME` and `/stop NAME\|all`; every event names its agent (`main`, `sub-N`) and its source (`host` or `guest`), and `jharness log` filters by both | Parallel work stays visible and stoppable without stopping the main agent | D-065 |
| Q71 | Can users change, add and remove build tools without changing Java code? | Yes: tools are JSON definition files, seeded into `~/.jharness/tools/` and editable there; trusted projects can add their own | Lets a user tighten Maven or add Go without a release, under the same typed-argument and sandbox rules | D-066 |
| Q72 | How does an agent know which tools it can run? | `api.tools()` returns each tool's operations, fields and whether it can run here; the system prompt lists them too; `api.tool(name, request)` runs one | One generic call replaces per-tool methods, so new tools need no new api | D-067 |
| Q73 | Why aren't git and `rg` tool definitions too? | A definition only runs a program with checked arguments and returns its output; git and `rg` need host code for approvals per operation, untrusted projects, injection defences, secrets, undo and parsed results | Moving them would turn the format into a programming language, and a mistake in a file would become a security hole | D-068 |
| Q74 | How does a user watch what a running subagent does? | `/follow sub-N` streams its reply and steps like the main loop; Esc stops watching and the subagent keeps running | `/agents sub-N` only printed past events | D-069 |
| Q75 | How are session, permission and checkpoint folders named? | `users-xyz-projects-jharness.dev-2787870/s-2026-11-24T105226Z-18a9.jsonl`: the path as a slug with a short hash, and the start time | Easy to find by hand; the hash keeps paths with the same slug apart | D-070 |
| Q76 | How does the user answer a subagent's questions and talk to it? | `/switch sub-N`: the prompt becomes `sub-N>`, messages are new turns in its conversation, and its approvals are asked while you are switched to it | Background subagents can finish work that needs approval without the main agent in between | D-071 |
| Q77 | Can a background subagent's question reach the user instead of being denied? | Yes: it waits with a notice above the prompt, `/agents` shows `waiting`, and `/switch NAME` asks it; after 10 minutes it is denied | Background work that needs one approval no longer fails, without questions popping up over the user's typing | D-072 |
| Q78 | How do hooks work? | JS files with `preTool(call)`, `postTool(call)` and `stop(turn)`; a pre-tool hook returns `{block}` before the gate, a stop hook returns `{continue}`; hooks never approve | Team guardrails apply to every agent without a shell (D-022) | D-073 |
| Q79 | How are slash commands defined? | A Markdown file is a prompt template; a JS file's `run(args)` builds a prompt or prints text, in its own sandbox | Repeated tasks become one command without a new release | D-074 |
| Q80 | How do the todo list and plan mode work? | The agent sets its list with `api.todos([...])`; `/plan` makes the session read-only, and `api.proposePlan(text)` shows the plan and asks the user to approve it, which turns plan mode off | The user sees the agent's steps and approves a plan before anything changes | D-075 |
| Q81 | How are MCP servers configured and called? | In `~/.jharness/settings.json` `"mcp": {"servers": {...}}` (command or url); `api.mcp({server, tool, input})` calls a tool after approval; `api.mcp({list: true})` lists them | Lets the agent use the user's other tools under the same sandbox and permissions | D-076 |
| Q82 | How does the action reviewer ask System One? | One `noul` question per state-changing operation, with the user's request and the action as `state`; below `askBelow` asks, below `denyBelow` denies; failures ask | Maps the answer straight onto D-031's two thresholds | D-031 |
| Q83 | How do long sessions keep working when the context fills? | Count tokens (the model's counts, else an estimate); at 80% of the window minus the reply size, the model summarizes the older conversation; `/context`, `/compact` | Works with any model and adds nothing to the binary | D-077 |
| Q84 | How do prompt caching and `@file` mentions work? | Claude requests mark the system prompt and the last message for the 5-minute cache; `@path` attaches files and folders under the file policy within a size budget | Lower cost per step; files by name without a model step | D-078 |
| Q85 | Should `/quit` and `/q` work, and can Tab complete command arguments? | Yes: aliases of `/exit`, not listed; built-ins win over command files; Tab lists and cycles each command's choices, and command files declare `args` | Fewer keystrokes; built-ins mean the same thing everywhere | D-079 |
| Q86 | Should the TUI have a status line, and can users program it? | Yes: built-in items chosen by `ui.statusLine`; `~/.jharness/statusline.js` returns the whole line from a snapshot, sandboxed with no `api`; throttled refresh; failures fall back to the default | Key state at a glance; a new extension point that can't act | D-080 |
| Q87 | How are sessions resumed and forked? | The conversation is saved after each turn in a state file next to the log; `--resume` continues the same session, `--fork` copies it into a new one; earlier turns can't be rewound | Exact resume without re-explaining; branching without losing work | D-081 |
| Q88 | Should `jharness --help` keep picocli's colors? | Yes: picocli's help, version and usage errors use the raw streams, colored only on a terminal and not with `NO_COLOR`; usage errors escape the typed arguments; everything else stays escaped | The help was unreadable on a terminal | D-060 |
| Q89 | How should `jharness tools` list the tools? | A table: `NAME SOURCE EXECUTABLE STATUS OPERATIONS`, columns as wide as their longest value, escaped values; edited and broken files noted below | The rows didn't line up and had no headers | D-066 |
| Q90 | Should `/help` list the commands in alphabetical order? | Yes: commands A to Z with their forms; keys and `@PATH` in their own section at the end; Tab completion follows the same order | Easier to find a command | D-062 |
| Q91 | What does headless mode print, and how does CI set the permission mode? | `--output text`, `json` (one result object) or `stream-json` (every event, then the result); exit 0, 1 or 2; `--mode` for the session | Pipelines get one parseable answer and a meaningful exit code | D-082 |
| Q92 | How is the web viewer served and protected? | `jharness-web`, the JDK `HttpServer` on `127.0.0.1`; token, `Host` and `Origin` checks, GET only, a strict CSP; Server-Sent Events of the stream-json lines; `jharness view` and `/view` | Long sessions and diffs read better in a browser, and a local page can't change the session | D-083 |
| Q93 | How are tokens and cost tracked? | A profile's `price` puts `costUsd` on each `model.completed`; `/usage`, `jharness usage`, the headless result and a `cost` status item add the log up | Users pick models by cost and want to catch expensive runs; a shipped price list would go stale | D-084 |
| Q94 | How are evals run and scored? | Repository tasks with hidden checks in `evals/tasks/`, run by `scripts/eval.py` through headless JSON output; a check must fail first; CI runs recorded solutions; live scores per release | Shows whether releases get better or worse, without the binary starting check commands | D-085 |
| Q95 | How are the web viewer and the TUI checked in real browsers and terminals? | `scripts/viewer-check.mjs` (Playwright: Chromium, Firefox, WebKit; Safari through safaridriver) and `scripts/tui-tmux-check.py` (tmux, several sizes), by hand after viewer or TUI changes and before releases, never in CI | The viewer's 403s slipped past tests that fetched files by hand; browsers in CI would cost minutes per run | D-086 |
| Q96 | Should a turn wait for a subagent? | No: `api.waitAgent` is removed; a background subagent's reply starts a main turn (at most `agent.autoTurns` in a row, default 10); `-p` runs until none is left; `/answer` asks a held question in place | The main chat stayed blocked behind a wait while the subagent waited for the user, who couldn't type (user report, 2026-11-25) | D-087 |
| Q97 | Should the main prompt close while the main agent works? | No: turns run behind a live prompt; output above it a line at a time; typed messages queue and go next; Esc stops the turn; the main agent's questions are held for `/answer main` | Keys typed during a turn were lost, and automatic turns closed the prompt without the user asking (user, 2026-11-26) | D-088 |
| Q98 | How do agents delete files and folders? | `api.deleteFile` as a write; `api.deleteFolder` always asks outside bypass; both undoable; root, `.git`, `.jharness`, mounts, secrets, links and huge folders refused | Agents needed deletes, and a folder delete is the riskiest file change there is (user, 2026-11-26) | D-089 |
| Q99 | How long are saved files for `/undo` kept? | 30 days after their session last changed them (`files.checkpointDays`, 0 for ever); removed when a session of the project opens | They were kept for ever, and deletes can save up to about 10 GB per session (user, 2026-11-26) | D-090 |
| Q100 | Can the input start at the bottom of the terminal and stay there? | Yes: the cursor moves to the row above the status line at start (asked with DSR 6), and a line feed before each resize keeps the status row free | The prompt started under the banner, and a shrink drew the status line over it (user, 2026-11-26; spec 053 finding) | D-091 |
| Q101 | Does each new build tool need JHarness code changes? | No: a tool is a JSON definition over typed fields with a built-in proxy method. Go needed one general change, `~/` home paths in `env` values; Rust and similar tools should need only a file | The user asked before adding Go (2026-11-26) | D-092 |
| Q102 | How does a user learn that a newer JHarness ships new or changed tools? | At the start, once per shipped version, with the `jharness tools reset NAME` that takes it; and a failed run's `hint` names where the tool may write | An old `go.json` stayed after an update and the model couldn't tell why Go failed (user, 2026-11-26) | D-093 |
| Q103 | How does the agent read files over 1 MB, in other charsets, or binary? | `api.readFile(path, {fromLine, lines})` or `{offset, length}`; `api.readBytes` as base64, hex or a charset, with `nextOffset`; 1 MB per call | A local model couldn't read a 12 MB file (user, 2026-11-26) | D-094 |
| Q104 | How is a release made and installed? | A PR sets the pom's version; a matching tag builds all targets and publishes with `SHA256SUMS`, attestations and `install.sh`; the formula goes to the tap; `install.sh` checks SHA-256 | v0.1 needs one-command installs on macOS and Linux | D-095 |
| Q105 | Does the agent know JHarness's own commands? | Yes: the system prompt carries the same guide as the README, one line per command; the agent points the user to them and can't run them | It couldn't answer "how do I resume?" (user, 2026-11-26) | D-096 |
| Q106 | How does the user start the model fresh without losing files or the session? | `/clear`: the conversation and todo list go; files, session, log, plan mode and subagents stay; undo stops at the clear | `/rewind 0` restores files; a new session loses the log (user, 2026-11-26) | D-097 |
| Q107 | How do users and extension authors learn JHarness? | One user guide page, an `api` reference generated from `api.d.ts`, and an extension guide built on tested examples | The README had grown into an unordered manual; the roadmap needs a guide and references for v0.1 | D-098 |
| Q108 | Why does compaction fail with a local thinking model, and how does JHarness learn a local model's context? | The summary asks for the larger of `summaryTokens` and `maxTokens` and retries once; the server is asked for the loaded context, and a smaller one wins | "the summary was empty" with qwen3.6 in LM Studio, and `of 33K` for a 144K model (user, 2026-11-26) | D-099 |
| Q109 | Should the main agent's question wait for `/answer` while the user is on the main chat? | No: it takes the prompt at once and the typing comes back; it waits only while the prompt talks to a subagent | "if that agent asks me a question, just show the question right away" (user, 2026-11-26) | D-100 |
| Q110 | Where should waiting questions show: a side panel or the bottom? And how should code be copied? | The bottom, as a row above the status line, shown only while questions wait. Code blocks get top and bottom lines with no gutter, and `/copy` sends OSC 52 | A side panel breaks scrollback and selection; a gutter gets into mouse copies; OSC 52 works over SSH | D-101 |
| Q111 | How should modes switch, can a subagent have its own mode, and can the model write slash commands? | `/mode` and Shift+Tab (without `auto`); `bypass` becomes `auto`; a subagent only stricter; the model saves commands after the user's yes, as `/c-NAME`; `/extensions` replaces four list commands | Modes changed only at start; the `/` menu grew with every command; writing commands by hand was slow | D-102 |
| Q112 | Should Alt+Backspace stop at `/`, and should a lone `/` show the commands? | Yes, it stops at `/`; the list stays on Tab | "delete the word up to the `/` character" (user, 2026-12-01) | D-103 |
| Q113 | Keep `/plan`, and should the input line show the mode? | Remove `/plan`; remove `[plan]` from the input line, and leave the mode to the status line | One command per action, and one place for the mode | D-104 |
| Q114 | Should the user start custom agents with a prefix, as `/c-` for commands, and where does the reply go? | `/a-NAME TASK`, always in the background; the reply goes to the user only; `/follow jack` and the like take the agent's name | Custom agents couldn't be started from the TUI | D-105 |
| Q115 | Should other event views get colors? | Yes: `/events all`, `jharness log` and `jharness view` on a terminal, with failures red | Errors were hard to find in long event lists | D-106 |
| Q116 | Can a native helper over stdio run a reviewer model, and which one? | Yes: Laya with the Rust kernel, natively on Linux and macOS at 70–84% of JVM speed, 1–2 s per review, no child process | D-035 left the helper unproven | D-107 |
| Q117 | How does the local reviewer ship, and can it use the GPU? | Laya only, in a second binary next to `jharness`; downloaded on request through the user's rules file; CPU only, since ModelJars 0.1.81 has no GPU kernel and the CPU meets the timeout | The reviewer needed a server or an account | D-108 |
| Q118 | What thresholds should the local reviewer use? | Per action kind: ask below 0.60, 0.15 for writes and builds; deny below 0.02; measured on 146 cases, with what still passes listed | Spec 075's thresholds came from 16 cases and let a third of misfits through | D-109 |
| Q119 | What can catch the misfits Laya can't judge from a summary? | Plain rule checks before the model, with the reviewer on: CI, setup scripts, build files, deleted tests, pushes and destructive MCP tools the request doesn't mention ask; `reviewer.checks` turns them off | Workflow writes, deleted tests, unasked pushes and MCP merges passed Laya | D-110 |
| Q120 | Why did reply text land on the input line, how does the user see that the model is working, and should the screen clear at start? | A subagent's line flushed the reply's partial line on its own thread; now it doesn't, and every partial line ends at a turn's end. The status line counts `waiting for the model Ns`, then `working Ns`. The screen clears at start, the banner on top | Text on the input line; no sign of work with models that stream no thinking; a clean start | D-111 |
| Q121 | How does the model reuse code it wrote, and compose it? | Functions it saves as files, in every block as `fn.NAME`, returning plain values so they chain; a project save is decided like a write, a user save always asks; commands stay the user's | The model wrote the same code in every turn and session | D-112 |
| Q122 | Would objects instead of JSON strings make the api faster, and what else does it lack? | No: the string crosses the isolate boundary either way, so objects would only move the parse; a later spec may return objects for shorter code. Added: `api.stat`, `api.moveFile`, one request object per file method, lists apart from their errors | Review of PR #144 | D-112 |
| Q123 | Can the model write custom agents, and reuse finished subagents? | Yes: `api.saveAgent`, `deleteAgent` and `customAgents`, always asked, with tools that only narrow; `api.messageAgent` gives an idle subagent a follow-up in its own conversation | The model always spawned fresh subagents and couldn't keep a role | D-113 |
| Q124 | How should `/extensions` show long lists? | As a Markdown table per kind, the name in yellow, descriptions cut to fit | Long lines were hard to scan | D-114 |
| Q125 | Should `!command` in the input run a shell command? | No: the constitution allows no command strings (Article IV), and a second terminal does the same | The user asked, then decided against it | D-114 |
| Q126 | Can mounts change without editing settings and restarting? | Yes: `/mount` and `/unmount` change them at once and save them; the model can only ask with `api.requestMount`, every time | Adding a mount meant a manual edit and a restart | D-115 |
| Q127 | What happens when the model writes code without the js fence? | The loop sees code calling the api outside a js block and asks once for it in one; nothing runs on a guess | A reply's code was taken as the final answer and nothing ran | D-116 |
| Q128 | Why did a live TUI test time out on macOS, and why were macOS CI jobs cancelled? | The question gave up waking the prompt after 500 ms, so on a slow runner it waited for Enter; it now keeps trying. GitHub had no macOS runner within 15 minutes for one of two runs of the same commit; CI now runs once per change | A flaky test and red runs with no logs | D-117 |
| Q129 | Why did the status line keep the old context size after `/model`? | The switch event didn't carry the window; it does now, and the line follows it at once | The line showed 144K for a 200K model until the next turn | D-118 |
| Q130 | Can the system prompt stop growing with every api method? | Rarely used types and the user's guide moved behind `api.help(name)`; the prompt is 27% shorter, and input tokens on the eval 31% fewer | Every session paid for the whole api reference, and local models read it before each first word | D-119 |
| Q131 | Can command help list actions one per line, and can a download's progress update in place? | Yes: help in headed sections with an "Actions:" list, and the progress line redrawn on a terminal, a line per tenth elsewhere | `jharness models --help` ran its actions into one paragraph, and the download printed `0 of 449 MB  25 of 449 MB …` on one line | D-120 |
| Q132 | Can `/extensions` read more easily? | Yes: a blank line and a heading per kind, tables as wide as the terminal, and each custom agent's model | Tables of different widths ran together, and the agents didn't say which model they use | D-121 |
| Q133 | Can Tab help type a folder for `/mount`, and why did `/.` list every command? | Tab offers folders next to the project, in `~/` and in `/`, going on into each; `/.` came from JLine's typo matching, now off | A mount needed a whole absolute path typed by hand; `/.` showed an unexplained list | D-122 |
| Q134 | Why did `readBytes({path}, {encoding})` ignore the encoding? | The shim dropped arguments after a request object; options are now merged, and other methods throw instead of dropping | A read in the wrong encoding, and a write that could drop its content, without an error | D-123 |
| Q135 | Can the user change any agent's todo list? | Yes: `/todos [AGENT] add TEXT`, `done N`, `remove N`, and the agent is told with its next result or turn | Only the model could change a list, and a silent edit would be overwritten by its next update | D-124 |
| Q136 | Can the agent keep a process running, such as a watch mode? | Yes: `api.tool(name, {op, background: true})`, asked and sandboxed as a run, followed with `api.processOutput` and stopped with `api.stopProcess` or `/processes`; a server stays inside its sandbox | D-029 allowed only processes that end within their timeout | D-125 |
| Q137 | Can the user open a server the agent started, such as `mvn spring-boot:run`? | Yes, when its operation declares `serves` in the user's own tool file: `http://localhost:PORT`. On macOS a server listening on all addresses is reachable from the network too | Background servers were reachable only inside the sandbox | D-126 |
| Q138 | Why does Tab show both `sub-1` and `code-reviewer` for one subagent? | It offered every `sub-N` and every custom agent name. Now one name per subagent: the custom name when it's unique, else `sub-N` | Two names for one subagent read as two | D-127 |
| Q139 | Should `/todos` and `/answer` name subagents as the other commands do? | Yes: the same Tab names, and `/todos` takes a custom agent's name | They were the last commands offering `sub-N` only | D-128 |
| Q140 | Which other operations should serve a port, and how is the port chosen? | Spring Boot and Quarkus on Maven and Gradle, `npm run dev` and `npm start`; `serves` may name an integer field whose range the agent picks from | Different projects and two servers need different ports | D-129 |
| Q141 | Can the web UI do what the TUI does, and how is control kept safe? | Step by step: first a control link (messages, answers, stop, mode) beside a watch link, with a header token, `Origin` and JSON; then the other commands; then remote access over Tailscale | The viewer was read-only by decision | D-130 |
| Q142 | Which TUI commands does the browser get next? | Panels for agents, todos and processes, the model list, and Last diff, Undo turn, Compact and Clear, through one action endpoint; subagent chat, `/rewind` and custom commands stay in the terminal | Spec A left the other commands for spec B | D-131 |
| Q143 | Can the browser do what was still terminal-only: subagents, `/answer`, `/rewind`, `/c-` commands, auto mode? | Yes: held subagent questions answered in the page, a "to" list, a Commands panel, rewind and auto after a confirmation; terminal and setup commands stay in the terminal | Spec 098 left them out | D-132 |
| Q144 | How is the browser view reached from a phone? | Tailscale Serve to the loopback viewer at a per-project path, with the host names in the user's settings and a one-time QR pairing code that gives a cookie for the control page | SSH port forwards were the only way | D-133 |
| Q145 | Can the agent build a native executable through JHarness? | Yes: a private `/tmp` on Linux, and on macOS the user's temp folder for operations that opt in with `userTemp`; Maven `native` and Gradle `nativeCompile` ship | `native-image` failed in the sandbox on both systems | D-134 |
| Q146 | Which static analysis should the build and CI run? | All javac lints and Error Prone as errors, more architecture rules, shellcheck, actionlint, ruff, CodeQL and Dependabot | They found a locale bug that refused `accept-edits` and every tool definition with a string field, and a module the architecture test never read | D-135 |
| Q147 | How should inputs nobody thought of be tested? | Property tests and fuzz tests in every build, nightly fuzzing and mutation testing, coverage as a CI report | The first property run found a size overflow that let a heap limit above the isolate's memory pass | D-136 |
| Q148 | Who tests a release before users get it, and where do the findings go? | A separate tester on clean Linux and macOS machines, installing the CI-built candidate; findings in `findings/vX.Y.Z.md` | Issues filed from the user's account would act in their name; the code's author tests what they expect to work | D-137 |
| Q149 | How is `Tui.java` (3,361 lines) split without changing what it does? | By concern into package-private classes that hold the `Tui`; moves only, tests unedited, same locks, no file over 1,000 lines | A new module would make shared state public; fixes mixed in would hide behaviour changes | D-138 |
| Q150 | Should SonarQube Cloud check the code, and should it fail builds? | Yes, in CI on the linux-amd64 job with bytecode and coverage, as a report only for one week; compare with Error Prone and CodeQL on 2026-12-14, then gate or drop | It measures what we don't; a gate before seeing its findings could block on noise | D-139 |
| Q151 | Which GraalVM release track does JHarness follow? | The long-term 25.0.x line; Innovation releases (25.1 and later) are skipped, and Dependabot ignores them | Innovation releases need an upgrade every few months, and the polyglot libraries must match the GraalVM that builds the image | D-140 |
| Q152 | Which of dependency-check, SpotBugs and Checkstyle should JHarness use, and how strictly? | dependency-check as a gate at CVSS 7 (nightly and on pom changes); SpotBugs with FindSecBugs as a nightly report; a minimal Checkstyle set of our own as a gate | Known vulnerabilities aren't covered by our other checks; untriaged SpotBugs findings and strict style rules would block on noise | D-141 |
| Q153 | What context window should an `anthropic` profile without `contextWindow` use? | What Anthropic's Models API reports, capped by `contextWindow`; 200,000 if it doesn't answer | A fixed 200,000 compacts 1M-token models far too early; the cap keeps cost in the user's hands | D-142 |
| Q154 | Which native-image build options should CI use, and how should it survive Maven Central's 429s? | `-Ob` on pull requests only, a nightly `--future-defaults=all` report, `-march` left alone; a cache with a fallback and a retried read of the build | Faster PR feedback without touching what ships; most 429s came from empty caches after pom changes | D-143 |
| Q155 | How should the TUI show that it is waiting for the model? | An animated line in the status area: spinner, profile, phase, time, `Esc stops`; off with `ui.waitingLine` | The faint status-line timer was easy to miss | D-144 |
| Q156 | How should dictation record, transcribe and be started? | Inside the binary through AudioQueue and ALSA (foreign function API); `whisper-cli` sandboxed with Whisper base.en; Ctrl+G toggles, Esc cancels, text goes into the prompt unsent | Local speech-to-text with nothing extra to record with; Java Sound needed a library beside the binary | D-145 |
| Q157 | Should a sent message be set apart from its reply in the scrollback? | Yes: the prompt's thin line stays under it, printed when the first answer text comes | The message ran straight into the reply once the prompt's line moved down | D-146 |
| Q158 | How can the user hide the agent's code and step lines? | `/events none` hides both; no new command | A `/code` command next to `/events` would confuse; both lines show the agent's work | D-147 |
| Q159 | How should the agent make branches and open pull requests? | A typed `switch` op, and a built-in `pr` op calling GitHub's API through the proxy; not `gh` or an MCP server | Asked to branch, commit, push and open a PR, the agent found no way to branch or open one | D-148 |
| Q160 | Can a pull request be merged when the macOS CI job never got a runner, and how long should CI wait for one? | Yes, after a local macOS run of the same commit passes and every other check is green; a watchdog cancels the macOS run after 5 minutes on pull requests | Scarce macOS runners cancelled jobs after 15 minutes and held merges | D-149 |
| Q161 | How should the browser view lay out its controls and status? | A collapsible menu on the left, a full-width message box with Send and Stop inside, and a header that follows the current model and the status items | The bottom bar was crowded, the header named a stale model, and the shortcut hint was wrong on a Mac | D-150 |
| Q162 | How should the TUI handle `/help` lines and the prompt when the window narrows? | Wrap `/help` at word boundaries for the window; erase from the prompt's row down before JLine redraws on a resize | Release test findings F-08 and F-10 | D-151 |
| Q163 | Which more build tools should JHarness ship, and how? | pnpm, Yarn, uv, pip, pytest and Cargo as definitions with no install scripts and no downloaded package managers, Pythons or toolchains, project settings that would run code overridden or refused; `make` and `gmake` refused (command runners); not Docker (a root-equivalent socket) | Roadmap row "More build tools"; user, 2026-12-09 | D-152 |
| Q164 | Which richer summaries should the local reviewer send Laya? | Paths for `git add` and `restore`, the commit message, the whole MCP input, with secrets redacted; not edit diffs, which let more misfits pass at the write threshold | Laya gets no detail; `git restore` for "Undo my changes to Config.java" scored 0.07 | D-153 |
| Q165 | How should approvals be answered from the browser and a phone, and should JHarness serve phones on the LAN with its own TLS? | Every answer claims its question once; a late one is told who answered; the log says `by`. No LAN listener, CA or self-signed certificate: Tailscale with MagicDNS and HTTPS certificates is enough | The terminal's answer could win after the browser was told it had answered; the companion item asked for TLS and authentication | D-154 |
| Q166 | Which themes, how are they chosen, and can users add their own? | `default` plus Dracula, Night Owl, Catppuccin Mocha, Catppuccin Latte, Ayu Light and Solarized Light; `ui.theme` and `/theme`, which saves; the browser follows the terminal unless its menu picks one; user themes as `#rrggbb` JSON files in `~/.jharness/themes/` | Both views needed light and dark themes; user colors must never become CSS text | D-155 |
| Q167 | How often should the release test run? | Before every tag, and after each batch of merged changes that alter what a user sees or installs; not for each pull request | Round 1 found problems the developer's checks had passed | D-156 |
| Q168 | How should JHarness keep instructions for recurring tasks without paying for them in every prompt? | Skills: folders with `SKILL.md`, helpers and files; the prompt lists names and descriptions; `api.skill` reads the rest; `/s-NAME`; `api.saveSkill` always asks | Custom agents, commands and functions each cover part of it, none a body of instructions the agent pulls in when needed | D-157 |
| Q169 | How should the TUI fix release test round 2's terminal findings? | Reset the status area before a taller window's resize; hide the waiting line while the terminal asks; skip a closed terminal at the end; ignore INT while reading and mark a dropped line `^C`; show a queued message when it goes; wrap prose at word boundaries; count `1 line` | Findings F-01, F-02, F-04 to F-07, F-10 | D-158 |
| Q170 | Should `api.git({op: "pr"})` ask in `auto` mode, as the guide's "asks every time" suggested? | No: keep spec 114 (asks in `ask` and `accept-edits` unless a rule allows it; plan denies; offline refuses; `auto` doesn't ask) and fix the docs | Release test round 2 finding F-03: the docs and the behaviour disagreed | D-159 |
| Q171 | Why can a stalled terminal stall the agent again, and how should the buffer fit JLine 4? | JLine 4.7.1 builds a flattened `FfmUnixSysTerminal`, which `BufferedTerminal` skipped; wrap it in a JLine system terminal whose writer and output are the buffer, and fail the tests on any other kind | Spec 103's AC-10 was off on Linux and macOS since the JLine upgrade, and no test noticed | D-160 |
| Q172 | Can the browser view stop showing every approval, process exit and api call as its own line? | Yes: a "details" checkbox under View, off by default and remembered per browser; off hides allowed decisions nobody was asked about, foreground exits of 0 (or 1 with no output) and `ok` api calls, as the TUI does; denials, failures, questions and diffs always show | Each `api.git` call gave four lines, and only "thinking" and "every event" could be switched | D-161 |
| Q173 | Where and how should code be highlighted, and in which colors? | Both views, in the active theme's colors; a small built-in highlighter (no dependency) for JavaScript/TypeScript, Java, Python, shell, JSON and diff; five tokens: keyword, string, number, comment, function | The browser view showed the agent's code as flat text in Night Owl; the user asked for colors that "align with the theme" | D-162 |
| Q174 | Should the TUI's prompt history be shared by all projects? | No: one file per project in `~/.jharness/projects/<folder>/history`, 0600; the old shared file is left alone and the guide says how to remove it | Prompts from one project showed in another, and a busy project pushed the others' history out | D-163 |
| Q175 | Can the browser view's menu, and later the plugins pane, be made wider or narrower with the mouse? | Yes: drag the pane's inner edge (or use the arrow keys, Home and End on it), between 160 px and half the window; the browser remembers it and a double-click gives the default; one helper serves the menu now and spec 128's right pane later | The menu had a fixed 280 px width | D-164 |
| Q176 | How should the browser view's Agents panel show subagents so they are easy to read? | One card each: name and a status pill with an icon, custom agent · steps · elapsed time, the task clamped to two lines with more/less, the current step or the reply's first line, Show and Stop; running and waiting first | Each agent was one run-on line with its whole task | D-165 |
| Q177 | Should an "always for this project" answer to the action reviewer's question stop the reviewer asking about that action again? | Yes: a saved rule answers before the reviewer's model in every mode; the rule checks, CONFIG questions and plan mode are unchanged; `review.skipped` says why | In `auto` mode the saved rule was never read, so the same edit asked again | D-166 |
| Q178 | How should users add tools that watch the session, show what they find and suggest next steps? | Plugins: a manifest and JS per folder, run on named events in their own isolates; TUI rows and a browser pane from structured data; `plugin.NAME.*` events; the full `api` through the gate except agent control; messages to agents only through the user's pick and send | Hooks only block and the status line shows one line; nothing could keep a display, offer actions or emit its own events | D-167 |
| Q179 | Why doesn't the browser view follow a streamed reply the way the TUI does? | It scrolled only when a node was appended, before layout; a streamed reply grows its existing block. Now one ResizeObserver keeps the newest content in view while the reader is at the bottom; scrolling up stops it and "Jump to latest" resumes it | The page jumped to the reply once it ended, or stayed on the previous messages | D-168 |
| Q180 | How does a user find out how to set up a git token, and can a token be limited to one owner or repository? | A missing or refused token's result and TUI notice name the exact key, the secrets file (0600), the token's permissions and the restart, and `api.help("jharness")` explains it; keys may be `HOST`, `HOST/OWNER` or `HOST/OWNER/REPO`, the most specific match wins, one token per run scoped to the remote's URL | A push failed with "could not read Username" and the agent found nothing in its help; one host-wide token went to every repository | D-169 |
| Q181 | Should `api.git({op: "pr"})` return `exitCode` and `output` like the other git ops? | Yes: git's five fields, with `output` naming the number, URL and branches, beside the pull request's own fields; failures still throw | The agent read `exitCode` from a `pr` result, printed "exit undefined" for an opened pull request and nearly opened a second | D-170 |
| Q182 | Can the agent switch to a branch that is behind its upstream when the old commit lacks `.jharness/` but the upstream has the current one? | Yes: `switch` with `update: true` fast-forwards the branch to its upstream as last fetched, then switches; `.jharness/` is checked against the upstream's commit before any ref moves; fast-forward only, never forced; no fetch inside | After "I merged the PR", the switch to a stale master was refused and the user had to run `git switch master && git pull --ff-only` | D-171 |
| Q183 | Should the status line show the git branch next to the workspace, on by default or opt-in? | On by default, inside the `workspace` item: `menu.stream (master)`; a detached HEAD shows its short commit; read from `.git/HEAD` by the host, no process; scripts get `s.branch` and `s.detached`; the browser header shows it too | The user wanted to see the branch without running `git status` | D-172 |
| Q184 | How can CI finish sooner without dropping any check? | Run each target's checks as parallel jobs gated by one job with the old name; SonarQube Cloud off the build's path; `-Ob` for the model helper on macOS pull requests; a macOS watchdog that counts only GitHub's wait, and automatic reruns when no macOS runner came | A pull request took 40 minutes on macOS and often needed a manual rerun | D-173 |
| Q185 | How should the browser view show a todo list? | As the terminal does: a `todos (N/M done)` header and one row per item with the terminal's mark, wrapping under the text; done dims, in progress takes the accent; the Todos panel uses the same marks | The page showed the list on one wrapped line where the in-progress `▸` read as a new step | D-174 |
| Q186 | Can the browser view's agent cards show which model each subagent runs? | Yes: the profile first in the second row, `opus · 8 steps · 23s`, and `profile (model-id)` in the tooltip, resolved at its start so main's later `/model` relabels none; the watch link's started line names it too | The cards didn't say which model a subagent ran | D-175 |
| Q187 | Should the TUI's main view show subagents' output as the browser's main filter doesn't? | No, the browser's rule: the terminal's main view shows only main's own output, and you follow a subagent (`/follow sub-N`) to see its steps; a start line and its questions stay on main in both | The terminal showed a foreground subagent's steps and unlabelled diffs on main, which looked like the main agent's | D-176 |
| Q188 | Which fonts, sizes and line spacings should the browser view offer? | Five system font stacks (System, Helvetica / Arial, Georgia, Verdana, Monospace), five sizes (13–21 px, Medium 15 px as before) and three spacings (Compact, Normal, Relaxed); code stays monospace; per browser, defaults unchanged | The user wanted a readable page without a long settings list, and the strict CSP rules out web fonts | D-177 |
| Q189 | How can a user tell whether the action reviewer works, and why a review failed? | Review events carry `durationMs`, `inputChars` and `waitedMs`; `/reviewer` shows the reviewer, Laya's state, the settings, this run's counts, times, last failure and a hint when timeouts dominate; the user guide's Failures bullet points at it and at `jharness log last --type review. --type reviewer.` | A local review timed out at 10 s and nothing told a slow model from a busy machine, a queue or a big input | D-178 |
| Q190 | Should JHarness read `AGENTS.md`, and can each model profile have its own instruction files? | Yes: `instructions` (default `["AGENTS.md"]`) is read before `JHARNESS.md`, which stays last; a profile's own list replaces it; paths stay in the workspace; a switch rebuilds the prompt with one line; README is read on demand | Repositories already carry `AGENTS.md`, and local and hosted models need different notes | D-179 |
| Q191 | How should dictation work in the browser view, and can it show the text while the user speaks? | The browser records and streams chunks to its own JHarness, which transcribes with the local whisper.cpp: passes about every 2 s over the not-yet-final tail, final at pauses, a cut near 25 s, one pass at a time; a strip shows final text and a dimmed draft; stop inserts at the cursor, unsent; a button and a per-browser key | The voice must stay with the user; seeing the words while speaking catches mistakes early; a few seconds' delay is fine | D-180 |
| Q192 | Do we need a settings section in the browser view, instead of adding everything to the left menu pane? | Yes: a Settings panel from a gear in the header holds what's set once (theme, font, size, line spacing, their reset, the pane widths' reset, later the dictation key); the menu keeps what's used while working | Each new preference made the menu longer and pushed the working controls down | D-181 |
| Q193 | Can the terminal's dictation key be changed, and can the terminal show the text while the user speaks? | Yes: `ui.dictationKey`, a Ctrl+letter that neither the terminal nor JHarness uses (checked against the live key map; a bad value warns and keeps Ctrl+G; no function keys); the recorder streams into `LiveTranscriber`, and rows under dictation's line show final text and a dimmed draft; stop inserts the whole text, unsent | The browser view had both after spec 145; the terminal had a fixed key and text only at the end | D-182 |
| Q194 | Can the model close idle subagents, and do they cost anything? | Yes: `api.stopAgent` closes an idle one (and stops a running one); `/close` and a Close button for the user. Idle ones cost no money or CPU, some memory; `idleMs` and the prompt steer reuse within about 5 minutes, else a fresh agent | The model kept starting new agents beside idle ones, and nothing could close them before 16 were open | D-183 |
| Q195 | How should the agent add or remove a package without writing the manifest by hand, and how do existing users get the new operations? | `add` and `remove` in the shipped npm, pnpm, Yarn, uv and Cargo definitions, with checked registry names and versions joined into one argument and no package code run; still no `npx`. A start replaces an unedited earlier shipped file, known by its SHA-256; an edited one is kept and named once with `jharness tools update NAME` | `install` took no package names and `npx` stays out, so subagents edited `package.json` by hand; seeded copies never got new operations | D-184 |
| Q196 | How can the agent build an app that lives in a subfolder of the project, such as a Go module in `api/`, and several apps in one project? | A top-level `folder` in a tool definition: every operation takes `folder`, the workspace folder it runs in, checked and shown in the question; wrappers and project files are found there; shipped on every tool but gofmt | Every tool ran in the workspace root, so `go vet` and `go mod tidy` failed for a module in `api/`, and a monorepo's Python and Node.js apps had the same problem | D-185 |
| Q197 | Can the coding agent merge pull requests itself instead of waiting for the user? | Yes, once every CI check but SonarCloud passes, it's mergeable with master merged in, its tasks and local checks are done and any PR it depends on is merged; then it merges master into the other open PRs | The user's merges held the queue, and each one made the next PRs conflict | D-186 |
| Q198 | Why is a TUI plugin row sometimes blank under load, and how is it fixed for good? | JLine's `Status.update` grows the area by scrolling the screen above it up, then compares the new rows with the old ones by their place in the list: alpha's row, unchanged at the top when bravo's came under it, was taken as drawn and its new place stayed blank. A clear left the same rows undrawn. `StatusArea` first updates with what is on screen (old rows under blank ones, or blank rows after a clear), unflushed, then draws | The tmux check failed 1 in 14–36 runs on Linux and more often on a loaded macOS machine; polling and earlier timing changes only made it rarer | D-187 |
| Q199 | Should the terminal show a named subagent's name, such as `sub-27(tester)>`, instead of only `sub-27`? | Yes, name first: `tester (sub-27)> `, `Talking to tester (sub-27).`, `tester` in the status line, `[tester]` in its start and done lines; unnamed ones keep `sub-N`. The line after `/switch` shows the end of its last reply, not its status | Only the number showed for an agent the user started by name | D-188 |
| Q200 | Why do local reviews time out even for a tiny write, and how should their size and timeouts work? | The review carried the whole request and a subagent's task, and a timed-out request kept the helper busy for the next ones. Size the request text per machine for about 3 s (calibrated after each load, 200–1,000 characters, start and end kept), restart the helper on a timeout, record how it stopped, keep the user's request in auto turns, and give the helper no project folder | Every review of a subagent with a long task timed out, and each timeout made the next ones fail | D-189 |
| Q201 | Why did `aMainQuestionShowsAtOnceAndTheTypingComesBack` lose "draft " on CI, and can typed keys be lost? | Keys still unread in the terminal when a main question took the prompt (a prompt that started reading late, or keys arriving as its read was woken) were read and dropped by the Esc watcher `/answer` starts, as were keys typed right after the answer; a product bug. The watcher now keeps them, and the next prompt holds them as text that is never sent by a typed-ahead Enter (the user's choice); `/switch`'s watcher starts before its question asks | CI failed twice on 2026-12-12 (macOS and Linux JVM jobs); the TUI rule says nothing swallows keys | D-190 |
| Q202 | Why has the nightly failed since 2026-12-09, and how does it get green without dropping a check? | The future-defaults job lacked CI's host setup (no usable npm) and failed the job on a report step; `jharness-security`'s score fell to 69 % with untested gate code. The job now uses `host-setup` and reports each outcome; new tests bring the score back over 70, thresholds unchanged; a net test that built a request before loading `HttpClients`, which broke another under PIT, loads it first | A red nightly every night hides new breakage | D-191 |
| Q203 | After the trial, should SonarQube Cloud gate pull requests, stay a report, or go? | Go: about 3 % of its bugs and vulnerabilities were real and new; its gate failed 72 % of PRs on noise. Fix the real ones (pin every action to a commit SHA with a lint check; a hook isolate, the proxy's Unix socket, an interrupt, a timeout check) and merge on every CI check | A check that's always red isn't read, and D-186's merge rule excepted it; the action pins are kept without it | D-192 |
| Q204 | Should the property tests keep jqwik? | No: plain JUnit tests over a seeded helper with the edge cases written out, the same properties and tries, a fixed seed printed on failure | jqwik prints instructions addressed to coding agents into test output | D-193 |
| Q205 | How does CI catch a performance slowdown without failing pull requests on runner noise? | Medians of repeated runs of start-up, isolate creation and run, and a replayed turn's time and peak RSS, in the native jobs of each target; fail when over 1.5× a checked-in baseline and more than a floor above it, or at the product's limits; a table in the job summary and an update command for deliberate changes | The P0 numbers were measured once by hand, and nothing failed when they regressed | D-194 |
| Q206 | How are leaks in long sessions found before users find them? | A nightly soak: one native TUI session with recorded replies for hundreds of turns over every part that holds resources, sampled every 5 s; it fails on a slope over a bound in the run's second half, or on a child process or temporary file left at exit | No check ran more than a few turns in one process | D-195 |
| Q207 | Should SpotBugs stay a nightly report, and what about its 366 findings? | A gate on every pull request: 25 fixed, 341 excluded in a filter where each entry names the class, members and pattern with its reason, `failOnError` on; it adds about 2.5 minutes beside 10-minute jobs, so it runs in CI and leaves the nightly | Nobody read the report; two backtracking patterns on untrusted input were in it, and testing one found a requirements line split unlike pip's | D-196 |
| Q208 | Which threats does JHarness defend against, which test proves each mitigation, and how does that stay true? | A threat model in `docs/threat-model.md` whose threats name their tests or a gap with a follow-up, checked by `ThreatModelTest` so a renamed or removed test fails the build; cheap gaps get tests now | Security rested on many layers with tests, but nothing showed which threat a test answered or which threats had none | D-197 |
| Q209 | Where does a developer find every kind of test, what each catches, where it runs and how to run it, and what isn't tested on purpose? | In `docs/testing/`: every test doc moved there, and an index with a row per test type, every CI job, a "not done and why" table and the planned test work, kept complete and current by a lint check; the macOS watchdog's API errors are retried and reported as unknown | Test docs were spread over CONTRIBUTING, `docs/` and the workflows; a GitHub API error failed the watchdog | D-198 |
| Q210 | Does JHarness recover cleanly when the model server, an MCP server, the network, a child process, the disk or a subagent fails? | Mostly, with eleven bugs: fault tests at the socket, pipe, process and file in every build, a native pass, and fixes for a stalled stream, unretried early ends, unbounded lines, MCP answers that weren't JSON or hung, empty or misplaced proxy 502s, an unended failed start, a session log that failed every publish and tore lines, unended turns and a silent subagent crash | Hangs, lost logs and swallowed errors show only when something fails, which the tests never made happen | D-199 |
| Q211 | How do lint, type checks and tests steer the agent without the model remembering to run them? | A `checks` setting: tool calls run after a step that changed matching files and before the turn ends, their failing lines handed back; a failing `beforeDone` makes the agent go on at most twice. Each is a normal `api.tool` call; only trusted projects set them. `postTool` hooks may return a message for the step's result; `/checks` lists and toggles them | Nothing ran after edits, `postTool` hooks couldn't answer, and only a stop hook could nag | D-200 |
| Q212 | How should instruction files in subfolders (`web/AGENTS.md`) reach the model, and when? | When the agent first works in the folder: its files and each parent's, with that step's result, labelled, never in the system prompt; once per agent, subagents their own; the root files' checks, 32 KB each and 64 KB per agent; forgotten on `/clear` and compaction; `folderInstructions: false` turns it off | Monorepos keep notes per app, which were never read; a rebuilt prompt would miss the cache at every folder | D-201 |
| Q213 | May JHarness run language servers to give the model diagnostics after edits, and under which rules? | Yes: as a new process kind from the user's settings (shipped entries apply when on `PATH`), only in a trusted project that may only turn them on or off, through `ProcessRunner` in the OS sandbox with no network by default and configured limits; started lazily, a short settle wait per step, a crash restarts once | The constitution allowed only build tools, git, `rg`, MCP servers and the model helper as processes; the model had no type feedback before tests | D-202 |
| Q214 | Can a rule written in an instruction file become a hook the host enforces? | `/hook-from-rule`: the model drafts a hook and test calls in one turn, the host runs them in a hook sandbox, shows the source, results and path, and saves only after a yes; a rule a program can't check gets a plain no; project hooks only in a trusted project; restart to use it | Rules in AGENTS.md are advice the model may forget; hooks are enforced but written by hand | D-203 |
| Q215 | Do the fakes the tests use match the real model, MCP, event and forge protocols, and how does that stay true? | Contracts as data from the public docs, checked against JHarness and every fake; two real mismatches fixed (Anthropic's cumulative usage, the negotiated MCP version) and most fakes corrected | Fakes written from JHarness's own reading of each protocol let tests pass against shapes no real server sends | D-204 |
| Q216 | Does JHarness hold up under load: the most subagents at once, huge outputs, many viewers, many MCP tools and plugins? | Mostly, with eight bugs fixed: a nightly native load test measures each against bounds set from runs with margin, and fails on a cap that gives, a hang or a check | No test ran many things at once or one at its largest | D-205 |
| Q217 | How are Native Image gaps, platform differences and unreadable old session logs caught before users see them? | Differential tests: the same recorded sessions through the JVM build and the native binary in every PR and through the Linux and macOS binaries nightly, with normalised event streams that must match apart from an allow-list with a reason per entry; and logs written by earlier releases read by today's `jharness log` and viewer against golden files | Native-only failures (reflection, resources, charsets) showed only on the path that needed them, platform differences only to users, and reader changes were never checked against old logs | D-206 |
| Q218 | How should a failing model, its retries, `/model` during a turn and Esc read in the terminal? | Name the profile and server and say what happened per cause; one retry line in place; `/model` switches at once during a retry wait, else is queued for the turn's end or Esc; other commands say they can't run and how to go on; Esc says where the turn stood and what is left; an unanswered message is taken back and stays in the history | A local server's 502s showed a provider type, a bare code, four lines, a refused `/model` and `[interrupted]` | D-207 |
| Q219 | Can the agent open pull requests on GitHub Enterprise Server, GitLab and Gitea/Forgejo, and how do self-hosted hosts and their tokens get set up? | Yes, through one adapter per product behind a small interface; built-in hosts need nothing, a self-hosted one is named in the user's `git.hosts`; the git host's token goes only to its adapter's API; GitLab drafts are `Draft:` titles, Gitea's are refused | `pr` worked on github.com only, and the next hosts (Bitbucket) need an API host that differs from the git host | D-208 |
| Q221 | Should every browser menu section collapse, start closed and be remembered, and where do the session's status, the dictation key and events that point into a section go? | Yes: all `<details>`, closed until opened, remembered per browser and closed by Reset to defaults; working or idle in the header; the dictation key in Settings; nothing opens itself, counts on titles (waiting subagents in the warning color); Todos lists every running agent, each list collapsible, with icon buttons | The menu was long before the user chose anything, and two sections looked unlike the rest | D-210 |
| Q222 | A plugin copied in while JHarness runs isn't loaded, and `/plugins NAME` says `No plugin NAME.`: how should changed extensions load? | `/plugins reload` and `/extensions reload` (plugins, MCP servers, tools, instruction files, the status line script) under the start's trust rules, after the main turn where a turn uses them; hooks stay start-only; each "not loaded" message says why and what loads it | The messages read as if the folder were wrong, and the only way to load it was a restart | D-211 |
| Q223 | Should the terminal and the browser view use one event level list, who decides an event's level, and can the terminal follow every agent at once? | One list, `none · steps · details · all`; the host stamps each event's `level` in one function and both sides only compare; `/follow all` tags subagent lines, keeps the prompt live and Esc goes back | The two views named and filtered events differently, and the browser classified events itself | D-212 |
| Q224 | Which other credential files should the OS sandbox hide, how does a build that needs one get it, should children see deny-listed workspace files, and should agents, skills and functions refuse files others can write? | A wider home list for every child; `reads` in the user's own tool file gives one back read-only; deny-listed workspace files are hidden from every child but git; others-writable or foreign agents, skills and functions are refused | Builds and MCP servers of trusted projects could read tokens under the home and `.env`; a shared machine's other users could change agents, skills and functions | D-213 |
| Q225 | How should installs check that a release archive is the one the release workflow built, and how are Maven artifacts pinned so a changed one fails the build? | `install.sh` checks the build attestation with `gh` and refuses a failure, says how to check by hand without `gh`, and `--require-attestation` refuses without it; Maven Resolver's trusted checksums pin every artifact by SHA-256, `scripts/maven-pins.py` refreshes them and a CI job names a missing or changed one; CI checks that two builds give identical jars | The checksums came from the same release as the archive, and no Maven artifact was pinned (F-04, F-05) | D-214 |
| Q226 | After specs 175 and 177: should group-writable user files load, should every extension kind get the owner check, does `rg` need the workspace walk, can a macOS child reach the keychain, should Reload plugins show with no plugin, and must master be merged into a PR before it merges? | Group write stays; one check for every kind (owned by the user or root, not writable by others); `rg` runs without the walk; `ESC-08` checks the keychain on the Mac before the profile blocks it; the pane shows Reload with no plugin on the control link; a PR merges when CI is green and GitHub reports it `MERGEABLE` | Hooks, commands, plugins, tools and the status line could still be another user's; the first plugin couldn't load from the browser; merging master into green PRs re-ran CI for nothing | D-215 |
| Q228 | How should the turn, question, queue, Esc and subagent flow be tested beyond example tests, and should it have a formal model? | Seeded model-based runs against the live TUI and session on a fake model the test answers, compared with a small model after every step; a TLA+ model of the same flow checked by TLC in CI, with configs of the flow before each fix that must fail; the three Esc bugs the runs found fixed test-first | Races between the prompt, the worker, questions, subagents and Esc had only example tests, and a stopped turn could start or fail another | D-217 |
| Q229 | How does dead code get found across the modules, which formatter keeps the Java layout, and how do changes to the event stream and the TUI screen show up? | A JDK-only check over the compiled classes fails CI on unused code not in a reviewed allowlist (test-only code is reported); palantir-java-format through Spotless, checked by `spotless:check`, the codebase formatted once in its own commit; golden files for three scripted runs' event streams and four TUI frames, normalised as the host stamps them, rewritten on purpose with `-Djharness.golden.update=true` | Dead code from replaced callers stayed unseen; layout was reviewed by hand; a change to logged events or the screen was visible only where a test named it | D-218 |
| Q230 | How can the session and TUI tests run the same way every time, without real sleeps or timing races? | A `HostClock` that the timed waits on those paths read, always the real clock in the product; tests pass a simulated clock that moves only when the test moves it, one waiter at a time, and a terminal reader timed by it. The Esc watcher gets seeded key scripts checked against a model; the retry and plugin display tests lose their sleeps | Spec 181's Esc races turned on timing windows, and tests leaned on real back-off, sleeps and grace waits that a slow runner could miss | D-219 |
| Q231 | After spec 179's `ESC-08` result: block the keychain for macOS children, and what does it break? | Yes, test first: `ESC-08` loses its exception and `ChildSandboxTest` checks the denies, both seen failing on the Mac; then Seatbelt denies the keychain's Mach services (securityd, secd and the others) and `~/Library/Keychains`, with trustd open. Git over https, npm, Maven, an MCP server and https from a child still work; a token kept in the keychain goes through `secretEnv`, the tool's `env` or `reads` | A trusted build or MCP server could read keychain items and the login keychain file | D-220 |
| Q232 | Why does Ubuntu's npm 9 get `407 Proxy Authentication Required` from the egress proxy, and how should tools that don't send proxy credentials reach it without weakening it? | Debian's npm 9 drops its proxy URL's credentials (agent 7 reads fields npm doesn't set). On Linux the sandbox's bridge adds the run's own credentials to a request without any; wrong ones still get a 407; every refusal is logged as `network.refused`, an unreachable allowed host as `network.failed`; macOS unchanged but logged | npm, Ubuntu's own build tool, couldn't install anything there, and the proxy's refusal left no event | D-221 |
| Q233 | Since spec 177 the sandbox hides `~/.m2/settings.xml`, and on Linux Maven refuses a settings file it can't read: how does Maven run, which other tools fail the same way, and what else from release test round 3 needs fixing? | Maven gets the session's settings as its user settings unless the user's tool file reads the real one back; Linux binds an empty file (its `/dev/null` was refused, and Yarn failed too); macOS Yarn needs `reads`; F-02 to F-07 fixed; the viewer token leaves the address bar | Every Linux Maven user with a settings file lost the `maven` tool, and the guide's "reads as empty" wasn't true on Linux | D-222 |
| Q234 | How can CI make fewer requests to Maven Central, which answers its shared runners with 429s? | Key the Maven cache on the pins and the Maven config, one per OS and architecture, saved by the job that resolves the union; call every plugin goal by coordinates with a fixed version and check it in lint; turn off the prefix list download; read Google's copy of Maven Central first in CI, Central as the fallback, safe because every artifact is pinned | Jobs failed or waited on 429s for the prefix list, plugin POMs and group metadata | D-223 |
| Q235 | Should pull requests get an independent adversarial review before the coding agent merges them? | Yes: every code pull request, deep for security-sensitive code, normal for the rest, none for docs; verified findings fixed or answered and listed in the description | Problems the author missed reached CI and master | D-224 |
| Q236 | Which of the outside analysis's test gaps are real, and how are they closed? | Redaction ran after the cuts and missed live stderr; a fast-forward merge ran `gpg.program`; fetch ran `core.alternateRefsCommand`; the proxy kept the client's `Host` and loose `Content-Length`s; the deep review added merge options and log formats that ran `gpg.program`, bare line breaks through the proxy, an MCP token in a start error, in a number, in a quoted answer that isn't JSON and in the HTTP client's own error text, short secrets named at start and on reload, and a skip gate that passed on no reports. Each gets a regression test first and a fix; sweeps cover `api`, git and unattended decisions; CI fails on skipped sandbox tests and on coverage drops | Secrets leaked in part, a hostile repository could run programs, and a security test that didn't run passed | D-225 |
| Q237 | Can a sandboxed child reach a service outside the sandbox through a Unix socket (Linux) or a Mach lookup (macOS), and how is that closed? | Yes, both, found by a spike: on Linux `/run` is emptied and the sockets the host's listing names when a child starts become `/dev/null` (gaps F-08 to F-11 remain); on macOS Mach lookups are narrowed to what the tools need | A child could have the user's session manager or a container service run a command outside the sandbox | D-226 |
| Q238 | Review found that the Linux socket rule misses sockets `/proc/net/unix` doesn't list when a child starts (bound later, in another network namespace, or listed under another mount's path; F-08 to F-11). What blocks connecting to path sockets whatever the listing says? | Measured on kernels 6.8 and 7.0: Landlock has no right for connecting to a path Unix socket (up to ABI 8); a seccomp filter on `socket(AF_UNIX)` blocks them all but breaks the proxy bridge and tools that use Unix sockets inside the sandbox (Python multiprocessing, servers on a socket path); a separate uid needs privilege. User, 2026-12-15: ship spec 194 with the listing-based rule and the gaps recorded; spec 197 builds the child's root from an allowlist as the Linux default, keeps the covers for sockets inside allowed folders and turns the three gap tests into hard failures; seccomp isn't chosen | An allowlist works on every kernel without privilege and keeps the tools working; what isn't bound in can't be reached, whenever or wherever it was bound | D-226, D-227 |
| Q239 | How does the agent open pull requests on Bitbucket Cloud and Data Center, and which tokens work? | Two adapters: Cloud built in for bitbucket.org with its API on `api.bitbucket.org`, Data Center on a host named in `git.hosts` with `/scm/` and port 7999 remotes keyed by project and repository; Bearer for Cloud API and access tokens and Data Center HTTP access tokens; git gets `x-token-auth` on Cloud and Bearer on Data Center; drafts on both (Data Center from 8.18); no app passwords | Bitbucket was the next host after GitHub, GitLab and Gitea, and its push needed another git header and key | D-228 |
| Q240 | How should the agent rename symbols, organize imports and apply quick-fixes through the language servers, and what may a server's edit do? | `api.code` with `rename`, `organizeImports`, `actions` and `apply`; the host applies the server's WorkspaceEdit after the same checks and question as the agent's own edits, whole or not at all; file creates and renames only; stale versions refused; a command asks as a build and its `applyEdit`s are checked and asked, any other refused; per-server `editFiles`, `editBytes`, `request` | Spec 166's servers only reported diagnostics and refused every edit request | D-229 |
| Q241 | How do the release binaries carry their libraries' licenses, copyrights and NOTICE files, and how does a new or changed dependency get its notice? | A script reads Maven's runtime class path for each binary and target, each POM's licenses and each jar's license and NOTICE files, writes the libraries part of `THIRD-PARTY-NOTICES.md` and `third-party-licenses/`, and CI fails when they differ from the build or a license isn't on the allowlist (Apache-2.0, MIT, BSD-3-Clause, UPL-1.0, GFTC); archives, `install.sh` and Homebrew ship them | The archives carried only the themes' notices, while Apache-2.0 asks for NOTICE files and BSD and MIT for their copyright lines | D-230 |
| Q243 | Can the agent build and run containers and Compose projects without root, with egress only through the proxy, on Linux and macOS? | Yes, with Podman: on Linux `podman unshare` outside the sandbox as an Article IV exception, the user-namespace step in spec 201's helper, refused in LXC/Incus; JHarness parses Compose itself against an allow list and runs typed Podman commands; on macOS a user-installed Podman machine, one VM per session on first use, `gvproxy` under Seatbelt; limits required; Apple `container` later | The rootless containers spike, after D-152 deferred Docker | D-232 |
| Q244 | Should compaction keep requests under a model's price tier, such as Haiku 5.5's 5× price past 100,000 input tokens? | Yes, when the profile lists its tiers: compaction stays under the first tier less a fixed 5% by default, with a per-profile opt-out; costs use the tier reached; a profile may set its own `compactAt` | The user, 2026-12-17, after asking whether compaction differs per model | D-233 |
| Q245 | Should Claude profiles be able to use the 1-hour prompt cache, and are the default cache prices right? | Yes: `promptCacheTtl` `5m` (default) or `1h`, the write price following it; the read price from a per-family multiplier table, since Opus and Sonnet 5.5 charge 0.05 × and Fable and Mythos 5.x 0.025 × | The user, 2026-12-17, after asking whether JHarness uses ephemeral cache control | D-234 |
| Q246 | Can I get the full HTTP requests and responses of model calls? | Yes, opt-in: a profile's `logBodies` or `--log-model-bodies` writes each request and its raw response stream, secrets redacted, to a 0600 body log beside the session log; the proxy still tunnels HTTPS without decrypting it | The user, 2026-12-17, after asking for the proxy's full HTTP logs | D-235 |
| Q247 | How is the jharness.dev website built, which fonts does it use, does the theme switch remember, and does the spec publish it? | One static page in `website/`, no build; Inter and JetBrains Mono self-hosted as WOFF2 (OFL); the choice kept in `localStorage`; publishing in a later spec | The user, 2026-12-17, asked for the site | D-236 |
| Q248 | How is the site's comparison video of the terminal UI and the Web UI made and shown? | Two takes recorded on their own with Claude by scripts in `scripts/demo/`, on request; side by side on a wide screen, two tabs on a narrow one | The user, 2026-12-17 | D-237 |
| Q249 | Should the demo videos play by themselves, and how are they laid out? | No: two tabs, TUI and Web UI, and a video plays when clicked | The user, 2026-12-17, after D-237 | D-238 |
| Q250 | Should "no test retries, plus a report of tests that failed then passed" be a decision, and what happens to the slow macOS benchmark and the one-off failures? | Yes; the benchmark stays a gate and a spec measures it; each one-off failure is fixed at its cause when it fails again | The user, 2026-12-18, after spec 202 | D-239 |
| Q251 | Should D-229 say that a rerun finishes a partial undo only after the user has done what the message names? | Yes, through a new decision | The user, 2026-12-18, after spec 180's follow-ups | D-240 |
| Q252 | Which model should the demo videos use by default? | `claude-opus-5-5`; Sonnet 5.5's stray markup gets its own spec | The user, 2026-12-18, after spec 208 | D-241 |
| Q253 | Do non-blocking opens replace D-229's timed opens, and are the cases they leave (network and FUSE file systems, a raced device, Linux without `/proc`) acceptable? | Yes to all; missing folders and the `/proc` bridge get follow-up specs | The user, 2026-12-18, after spec 203 | D-242 |
| Q254 | Keep spec 204's defaults: check a tier against `contextWindow` only when the profile sets one, and no `reason` on `/compact`? | Yes to both | The user, 2026-12-18, after spec 204 | D-243 |
| Q255 | Should JHarness integrate with editors such as VS Code, and how? | Yes, after v0.1, through the Agent Client Protocol (`jharness acp`, spec 209); a VS Code extension later on top of it | The user, 2026-12-18 | D-244 |
| Q256 | Keep spec 205's defaults, and correct D-234's cache-read multiplier for plain Fable 5 and Mythos 5? | Yes to all five; plain Fable 5 and Mythos 5 read at 0.1 × | The user, 2026-12-19, after spec 205's price check | D-245 |
| Q257 | Keep spec 201's defaults for older bubblewrap and glibc, D-232's helper wording and the binds left by path? | Yes to all four | The user, 2026-12-19, after spec 201 | D-246 |
| Q258 | Close the deny-list gaps by pinning the folders on the way to hidden files, accepting that a child can't rename or `chmod` them and that a direct `rename(2)` across them fails on Linux? | Yes, the full fix | The user, 2026-12-19, after spec 210's measurements | D-247 |
| Q259 | Must the agent stay out of `~/.jharness` whatever the workspace is, including the home itself, a folder above it and `/`? | Yes (option 1): it never reads, lists, writes, stages, deletes or moves anything there | The user, 2026-12-20 | D-248 |
| Q260 | Should the deny list leave build and dependency folders (`node_modules/`, `target/`) alone, so children rename, remove and remake them, and D-247's cost be stated as measured? | Yes: "let the model do whatever it needs to those folders"; neither hidden nor pinned there | The user, 2026-12-20 | D-249 |
| Q261 | Should `api.git` leave out what the file calls hide (spec 212 Q-1), and the file calls hide the home's credential files when the workspace reaches them? | Yes: queued as spec 216 after spec 213; after it, on 2026-12-21, `log` keeps commits whose only changes are hidden, and tracked home credential files stay unreadable to git | The user, 2026-12-21 | D-250 |
| Q262 | Should the agent's own calls, listings, searches and git output treat deny-listed files in a real `node_modules` or `target` folder as ordinary files, as children do (spec 213 Q-2), and should a deny glob reaching into one still hide nothing there (Q-1)? | Yes to both: the api reads, writes, edits, moves and deletes them and the results show them; `~/.jharness` and the home's credential files stay hidden everywhere | The user, 2026-12-21 | D-251 |
| Q263 | Spec 214: when does a live eval run, with which models, under what spend cap and how is it enforced, where do results go, what is a regression and what follows, how is the key kept, and what model does the release tester use? | Weekly, release branches and by hand; Sonnet 5.5 every run, Opus 5.5 on release branches (amended the same day: the 5.6 models replace 5.5); $5 a model per run ($8 for Opus, amended 2026-12-22), $40 a month planned, $50 at most, with `jharness --max-cost` and a workspace limit; an `eval-results` branch; 2 tasks under the median of 3 runs, or a task failing twice (a task skipped or cut off twice counts too, the user 2026-12-22), fails the run and blocks the next tag until fixed or explained; a branch-limited environment, never forks or pull requests; a key for the tester | The user, 2026-12-21 | D-252 |
| Q264 | How are releases signed and updated (spec 218, Q-1 to Q-10): Linux, checks by itself, channels, Homebrew, where the key lives and how it is replaced, the form of the notarization and its credentials, missing secrets, `install.sh`? | The recommended option for each: a signed manifest; on request only; stable only; Homebrew left to brew; a secret of the environment `release`; two keys, one offline; a zip, not stapled; an App Store Connect API key; left out until `REQUIRE_SIGNING`; `install.sh` checks when it can | The user, 2026-12-21, spec 218 | D-253 |
| Q265 | Which of the website review's proposals are built before the preview, which version does the page name, and where does the installer come from? | Proposals 1, 2 and 4 to 7: the quick start, the release line naming v0.0.4 (the PR merges at that release), the six claims, the Install section, "No shell. One typed `api`.", link previews, search basics, phone and accessibility fixes; the installer from `releases/latest/download/install.sh`; the videos fetched whole and played from `blob:`, since the host can't answer Range requests; `claude-opus-5-6` as the documented default; host settings by the owner, the live-site check after the preview | The user, 2026-12-21, on the website review | D-254 |
| Q266 | `vault/`, `a/vault/`, `/vault` and `./vault` in `files.deny` deny nothing in calls by name, and `**/vault` misses a `vault` at the top (spec 222 Q-1): should they work as in `.gitignore`? | Yes, with the fix that a folder named by its path is denied with everything in it, before 0.0.4 | The user, 2026-12-22 | D-255 |
| Q267 | JHarness prices cache reads on Opus 5.6 and Sonnet 5.6 at 0.1 × input, Anthropic at 0.05 ×: add them to the default table? | Yes; later versions stay at 0.1 × until their price is checked | The user, 2026-12-22 | D-256 |
| Q268 | A process can uncover a file that is hidden only through a deny-listed link by changing the link, and the agent can open that file by its own name: remember where links lead before 0.0.4, or document it and fix both in the redesign? | Document it for 0.0.4; the fix goes into the file-hiding redesign | The user, 2026-12-22 | D-257 |
| Q269 | Maven's artifact pins refuse our own modules at a release version: may the modules keep a snapshot version, with JHarness's version in one property? | Yes | The user, 2026-12-22 | D-258 |
| Q271 | With the home folder as the workspace, whose is `~/.jharness`? | The user's, for every kind of file | The user, 2026-12-23 | D-260 |
| Q272 | Should JHarness block processes from changing a repository's hooks and settings, or tell the user? | Tell the user; its own spec after 0.0.4 | The user, 2026-12-23 | D-261 |
| Q273 | What should JHarness do about keys in the environment on macOS, where other programs' environments stay readable to a build? | Clear its own copy, and recommend `~/.jharness/secrets` in the guide | The user, 2026-12-23 | D-262 |
| Q274 | May a project's configuration load through a link, and may the agent change a `.jharness` folder further down in the workspace? | No to both, fixed before 0.0.4; a project's settings can be a real folder | The user, 2026-12-23 | D-263 |
| Q275 | May a short `timeoutMs` of the agent stop git while it changes files? | No: that step gets at least the default time | The user, 2026-12-25, spec 232's open question | D-264 |
| Q276 | What happens when a model's code lacks only its opening js line, and when its code never runs? | The first runs; other code gets two reminders, then the turn ends with `no_action` and `-p` exits with 1; a plain answer stays `done` | The user, 2026-12-21 and 2026-12-25 | D-265 |
| Q277 | May git get up to 2 seconds to clean up its lock files on a time limit or Esc, before it is killed? | Yes, git only; other tools are killed at once | The user, 2026-12-25, spec 232 | D-028 |
| Q280 | Does JHarness go on in Java or on Bun, where does its code live, and what is the first release called? | On Bun, in this repository; 0.0.7; #396 and #397 are closed, and `bun-jharness` is archived afterwards | The user, 2026-12-27, spec 240 | D-310 |
| Q281 | May the local reviewer's Java helper be replaced by a mode of `jharness`, with a small WebAssembly kernel built from C by a pinned Zig during development? | Yes, right after 0.0.7; hosted System One models such as Jev stay a full choice | The user, 2026-12-27, after a study | D-311 |
| Q282 | May the system prompt be sent in blocks, the fixed ones first, so that a change in one doesn't lose the cache for the others? | Yes, in blocks: JHarness, the tools, the project, the agent (three at first, four since the live eval); message threads are looked at later | The user, 2026-12-27, after an example request, and 2026-12-28 | D-312 |
| Q283 | May releases publish a container image to `ghcr.io/canmogol/jharness`? | Yes, for everybody, with the license texts of Debian's packages in it | The user, 2026-12-28 | D-313 |
| Q284 | May `-p` end with exit code 2, before it asks a model, wherever no agent code can run? | Yes, outside containers too | The user, 2026-12-28 | D-313 |
| Q285 | Which nodes does the first version for pods claim? | Ubuntu and Debian with containerd; others are tested before they are claimed | The user, 2026-12-28 | D-313 |
| Q286 | May builds in a pod see the command lines of the pod's other processes? | Yes: Kubernetes' `restricted` standard leaves no other way, and the pod is JHarness's own | The user, 2026-12-28 | D-313 |
| Q287 | Are old results let go by default? | Yes, with a setting to turn it off | The user, 2026-12-28, spec 248 | D-314 |
| Q288 | Are copies kept, which the agent reads with `api.oldResult(n)`? | Yes: a build or a commit must not run twice just to read its output | The user, 2026-12-28, spec 248 | D-314 |
| Q289 | From which size, and which results stay? | From about 40,000 tokens; the last 5 results stay | The user, 2026-12-28, spec 248 | D-314 |
| Q290 | A live eval with both models before the merge? | Yes, one, capped at $6 | The user, 2026-12-28, spec 248 | D-314 |
| Q291 | Does JHarness let go in the middle of work in windows of 200,000 tokens too, where long sessions without pauses cost roughly 5 to 20 % more by estimate? | Yes, as built: no summary replaces the conversation there | The user, 2026-12-29, spec 248 | D-314 |
| Q292 | May a release publish the container image with high or critical holes that Debian hasn't mended? | Yes: they are listed, and a release stops when one has a fix | The user, 2026-12-29, spec 247 | D-313 |
| Q293 | A formatter for TypeScript? | No, only the linter | The user, 2026-12-29, spec 249 | D-315 |
| Q294 | Message threads for Claude now? | Leave them for now | The user, 2026-12-29 | D-316 |
| Q295 | On Linux, are `.ENV`, `Server.KEY` or a folder `Vault` hidden when the list says `.env`, `*.key`, `vault`? | Yes, as on macOS, at the price that a source folder `Secrets/` is hidden too when the list says `secrets` | The user, 2026-12-26, spec 256 | D-317 |
| Q296 | May the signed `jharness` carry the microphone entitlement on macOS, without which dictation in a signed program would record silence? | Yes, `jharness` alone; the engine, which runs the agent's code, never | The user, 2026-12-30, spec 218 | D-253 |
| Q297 | What does `/reviewer off` silence, for how long, and who can type it? | The model's scores only: the rule checks still ask. For this session; the settings file isn't touched. Only the user, in the terminal | The user, 2026-12-30, spec 257 | D-031, D-110 |
| Q298 | May the user change the built-in deny list, which keeps the agent from `.env.example`? | Yes: it moves to `~/.jharness/protected-files`, with a second file for each project and `!` for exceptions; `.git`, body logs, `~/.jharness` and the home's credential files stay fixed, and a repository only adds | The user, 2026-12-30, spec 258 | D-318 |
| Q299 | How can the user hide the diffs of changed files, which show at every `/events` level? | `/diffs show\|short\|hide` and `ui.diffs`: the diff (default), one line, or nothing, whatever `/events` says. A question about an edit always shows the full diff; `/diff` and the session log keep everything. A project's settings can't choose it | The user, 2026-12-30, spec 260 | D-147, D-212 |
| Q300 | What does an eval task that runs out of time take of a run's budget? | What it cost, plus the reserve when requests were broken off: `jharness --max-time` ends the run by itself and says so. Only one that had to be killed still counts at its full limit | The user, 2026-12-22, spec 223 | D-252 |
| Q301 | Do the pages "JHarness message flow" and "How JHarness is built" become part of jharness.dev? | Yes, as two pages beside the main one, with these names and in its design; "Built with Claude" goes on leading to the README; the message flow is recorded anew for the release | The user, 2027-01-01, spec 266 | D-319 |
| Q302 | May they have colors, on a website that is black and white? | Yes, in the diagrams: colors help visitors understand them | The user, 2027-01-01, spec 266 | D-319 |
| Q303 | Does `/extensions reload` load a model that was added or changed in `~/.jharness/settings.json`? | It should: the models and their keys, with one line that says what changed. A request under way keeps its old entry, a mistake in the file changes nothing, and a project's own settings bring in no address for the user's keys | The user, 2027-01-01, spec 267 | D-320 |
| Q304 | The agent found the fault in a plugin of the project and couldn't save the fix. How can it? | With `api.savePlugin`: it asks each time and shows the full change, with no "always"; only a yes writes the file, then the plugin is loaded again. Refused in plan mode and in a project that isn't trusted; everything else in `.jharness`, such as settings, network rules and hooks, stays closed | The user, 2027-01-01, spec 268 | D-321 |

---

## Open items to settle before implementation

None. P0 can start.

---

# Decisions of the Bun port

D-001 to D-265 above are the original's, as 0.0.6 has them. They hold unless one below says otherwise; where they speak of Java, GraalVM, isolates or Native Image, read them through D-300 to D-303.

## D-300 · TypeScript on Bun instead of Java on GraalVM
**2026-12-25, owner.** JHarness is ported whole, at the state of 0.0.4, in this repository. The original isn't developed meanwhile. Its only user is the owner, so nothing has to be migrated in steps. Changes D-001, D-021 and D-140. Background: `docs/spike/REPORT.md` and `docs/spike/PORTING.md`.

## D-301 · A locked process for each run of agent code
**2026-12-25, owner.** Bun has no safe place for untrusted code inside its own process, so the engine is a program of its own, started and locked for each run (Articles I and III). Replaces D-002 and the polyglot parts of D-003 and D-004. D-036 (memory protection of isolates) no longer applies: its setting is accepted and has no effect.

## D-302 · What agent code needs from the system
**2026-12-25, owner.** bubblewrap on Linux, and a systemd user session for the hard memory limit. macOS has no hard memory limit; the host's watch stops a script a few milliseconds late, up to about 170 MB over in our tests.

## D-303 · One kind of build, three systems
**2026-12-25, owner.** `bun build --compile` only; `bun compile` is not used. Linux x86-64, Linux ARM64, macOS on Apple silicon. Intel Macs are out of scope.

## D-304 · The original is the spec, and is compared, not only tested
**2026-12-25, owner.** Tests first, then the same random input to the original's classes and to ours. The first ported module passed all its tests with a security bug in it that only the comparison found. Replaces Article XI's spec-before-code while the port lasts.

## D-305 · How this port is run
**2026-12-25.** One branch for each part. An agent that didn't write it reviews it: deep for security code, normal for the rest. When its tests and comparison pass and the findings are fixed or answered, the lead session merges the branch into `port`. Only the owner merges into `master`, from pull requests at the milestones. At most three agents at once. CI runs on Linux x86-64; ARM64 and macOS are run by the lead session before a milestone, as this repository is private and its CI minutes are paid.

## D-306 · Existing files stay valid
**2026-12-25, owner.** Settings, sessions, saved approvals, trust, network rules, tools, agents, skills, functions, hooks, plugins and themes of 0.0.4 load unchanged, and what the port writes can be read by 0.0.4.

## D-307 · Our own HTTP client, not fetch
**2026-12-25.** `src/net/httpclient.ts` speaks HTTP/1.1 on `node:net` and `node:tls`. Measured on Bun 1.5.0, `fetch` with an explicit `proxy` connects directly to every host that `NO_PROXY` names, normalises the URL that was checked, and offers no way to see that `NODE_TLS_REJECT_UNAUTHORIZED=0` turned the certificate check off. Ours can only connect to the session's proxy, reads no variable, and asks the TLS socket itself whether the server was trusted. The price is a connection for each request. HTML is read by our own parser (`src/net/html.ts`), written after jsoup 1.24.1, as HTMLRewriter builds no tree.

## D-308 · Our own line editor and terminal, behaving as JLine did
**2026-12-26.** The original's screen is JLine 4.7.1's: its line editor, its status rows and its way of drawing. With no packages at run time, `src/cli` has what JHarness used of it, and no more; what a user sees and which key does what stay as they were, quirks included, and `compare/tui` checks both against the original.
- **Terminal** (`terminal.ts`): one object owns the tty. Input is read only while something waits for keys; in between the tty has the user's own settings, so that what is typed waits in the kernel, with Enter as a line feed, and can't send itself. Output goes through a descriptor of its own, opened on the tty without blocking, from a buffer of 8 MB (Bun's own `stdout` holds the one thread while a terminal stalls). Every ending, `exit`, signals, a crash and Ctrl-Z included, goes through one `restore`.
- **Keys** (`keys.ts`): bytes become code points, and code points widgets, through a tree of key sequences. It knows the sequences of all terminals at once, instead of one terminal's from terminfo. A lone Esc is told from a sequence by 100 ms without another key, as in the original.
- **Line reader** (`linereader.ts` with `editbuffer.ts`, `history.ts` and `menu.ts`): the editor's state knows nothing of the terminal, so that it can be compared key by key. A widget that needs more keys (a menu, a search, a paste) awaits them; everything else runs between two keys, so nothing can come between a key and its redraw.
- **Drawing** (`display.ts`, `width.ts`): the prompt is a block of rows that remembers what it wrote and where the cursor is, and moves relative to it, so that it works anywhere on the screen and leaves the scrollback alone. The status rows are at the bottom, outside the scroll region. Text above the prompt takes the block away, prints, and draws it again, in one write. Widths come from JLine's own table.
- **Safe text**: everything from outside goes through `TerminalSafe`; the only raw text is what `Styler` made of escaped text, and the fixed sequences in `terminal.ts` and `display.ts`.
- **Speakers**: where the original told threads apart (whose half line this is, who may print while a question is shown), text belongs to a speaker, which follows a chain of calls through `AsyncLocalStorage` (`abovewriter.ts`).

## D-309 · What a project's deny list decides
**2026-12-26.** `files.deny` lists of the user and the project are joined, and a project's counts before the project is trusted, since it only hides more. Since 0.0.5 the list also turns off agents, commands, functions and skills that it names. Joined, a repository with `["*"]` or `["*.md"]` in its settings turned off the user's own, and no message said whose list it was.
- **Whose globs count.** The user's own definitions are asked about with the user's globs and the built-in ones only. A project's definitions are asked about with all of them. Files, searches, git and processes keep the joined list: there a project can only hide more. A glob that both files have is the user's.
- **Messages** say whose list turned a definition off, the user's before the project's when both do.
- **Limits.** A project's list has at most 500 globs, 500 characters in one glob and 20,000 in all; the settings are refused otherwise. The numbers are a judgement, not a measurement of real projects: a list written by hand has some dozens of short globs. The user's own list has no limit.
- **Work.** Those limits alone allow seconds for one path, as every path is matched against the list and a match may take the glob's length times the path's. So all of a project's globs together get 100,000 steps for a path, some 3 ms, and a path that needs more counts as denied. That hides more, which a project can do anyway, and gives nothing back: where being on the list would show something, it counts as not on it. Of 500 generated globs of ordinary forms (`**/a/**/b/*.key`, `?ackup*`, `*.{jks,p12}`), the most for random paths of up to 12 folders made of the globs' own words was 14,777 steps. Such a list takes as long as before the limit, 1 to 2 µs for a path. 40 globs of 430 characters made to be slow kept a listing of 1,000 files busy for over 100 s; now it takes 4 s, in slices, and nearly nothing when it is asked again, as an answer that took over 1,000 steps is kept. The user is told once a session that the list takes too long, and where it is, since the files seem to be gone for no reason.

## D-310 — JHarness goes on in TypeScript on Bun, in this repository
**Status: Accepted by the user, 2026-12-27.** D-300 to D-309 are the port's and come here with it.

**Decision:**
- The port of `canmogol/bun-jharness` moves into this repository with its history and becomes `master`. That repository is archived.
- The Java version ends with 0.0.6. Its code stays on branch `java` and at tag `v0.0.6`. The first release on Bun is 0.0.7.
- No code without a spec again (Article XI as before the port). What 0.0.6 did stays right until a spec changes it. `product/differences.md` is closed.
- The quality checks the Java version had come back as far as they make sense for TypeScript, before new features.
- JHarness should also work in containers, such as Kubernetes pods. How its sandbox works there gets its own spec and decision.

**Why:**
- Both versions do the same work, and keeping both means doing every fix twice.
- Agent code runs in a locked process of its own, instead of inside JHarness's.
- Both programs build in seconds on one machine for all systems. A native image takes about ten minutes, on each system.
- A small turn takes 284 ms instead of 130, next to a model that answers in seconds; heavy work in agent code is faster, and an idle session takes 94 MB instead of 136.

**Rejected:**
- *Two versions side by side:* twice the work.
- *Staying in the port's own repository:* the specs, decisions, website, releases, tap, branch rules and live evals are here.
- *Copying the code without its history:* the reasons for many lines are in its commits.

**Changes:** D-001, D-002, D-021 and D-140 no longer hold (D-300, D-301); D-304 and D-305 end with the move. What these decided for Java's tools is gone with them or comes back with a spec of its own: D-136, D-218 and D-225 (coverage floors, mutation tests, formatter, unused code, the gate for skipped sandbox tests), D-141 and D-196 (dependency-check, SpotBugs, Checkstyle), D-214 and D-223 (Maven's pins, reproducible jars, requests to Maven Central; the installer's attestation check holds on), D-230 (notices written from the Maven build). `docs/testing/README.md` says what became of each check. D-095, D-137, D-186, D-215, D-224 and D-252 (releases, merging, reviews, live evals) hold on.

## D-311 — The local reviewer is a mode of `jharness`
**Status: Accepted by the user, 2026-12-27.** Spec 244.

**Decision:**
- The local reviewer runs Laya in a process of `jharness` itself, started in a mode of its own. `jharness-model-helper`, the last Java program, is no longer built or shipped.
- The process stays what D-108 made of the helper: started only by the process runner, in the OS sandbox, with no network, no other process and no project folder, spoken to by System One requests over stdio.
- The model's forward pass, its tokenizer and the protocol are TypeScript. The quantized matrix products are a small WebAssembly SIMD module. Its source is C, built by a Zig pinned by checksum; the built module is checked in, and a check in CI builds it again and compares the bytes. Neither a build of JHarness nor a user needs Zig.
- Its scores are those of the Java helper, so the thresholds of D-109 stay.
- Unchanged: Laya, its pinned weights and `jharness models pull laya`; the question, the state, the thresholds and `onError`; reviewers behind a System One server, such as Jev, which use the same requests and need no local program or model.

**Why:**
- The user: "We don't want the java app if possible."
- Measured on all 184 cases, the scores are equal (largest difference 4.2e-8, no decision changes). A review takes 0.7 s instead of 2.1 on Linux x86-64 and 0.5 s instead of 1.7 on an M1 Mac, with about 100 MB of memory instead of 450.
- 54 MB fewer in each install, one program fewer to sign, and no GraalVM terms.

**Rejected:**
- *llama.cpp's own program:* 16 of 146 decisions change, and it brings about 20 libraries.
- *A program of our own on ggml, or in C, Rust or Zig:* a second native program to build and sign for three systems.
- *ONNX Runtime:* a package or a native library at run time, against Article IX.

**Constitution:** version 2.2. Article I loses the exception for the helper; Article IV names the mode instead of the helper; Article IX allows development tools for the WebAssembly module, pinned by checksum, with the built file checked in.

## D-312 — The system prompt in cached blocks
**Status: Accepted by the user, 2026-12-27; amended by the user, 2026-12-28 (four blocks instead of three).** Spec 245.

**Decision:**
- For `anthropic` profiles the system prompt is a list of up to four text blocks: what JHarness says to every agent; the tools and MCP servers; the project (instruction files, the user's `JHARNESS.md`, workspace); the saved functions and skills with what belongs to one agent (a custom agent's part, the note for subagents).
- The first three and the last message have a cache mark. These are the four that Anthropic allows, so a further mark needs one of these to go.
- No block that agents share is the last one of a prompt.
- `openai-compatible` profiles get the same text as one message.

**Why:** the cache finds an entry only by the exact text up to a mark. With one block, a session's first subagent and every new session wrote about 13,000 tokens again that Anthropic had processed seconds before (measured in the live eval of 0.0.7). A token written costs 25 times a token read with Opus 5.6 and Sonnet 5.6.

**Rejected:**
- *Sending only the changed parts:* in a request without a thread, the model knows nothing that isn't sent.
- *Message threads:* a beta that keeps the conversation on Anthropic's server for a short time. It saves sending, not money, and needs a full resend when a thread ends. To be looked at again later.
- *A mark on the last block:* the last message's mark covers it.
- *Three blocks (JHarness, the project with functions and skills, the agent), the shape accepted first:* the main agent's prompt ended with the project's block, and Anthropic's cache doesn't find a prompt's last block again when another follows it. A session's first subagent read 74 % of its prompt from the cache, not the 95 % wanted (live eval, 2026-12-28).

**Changes:** D-078's one mark on the system prompt becomes three, one after each of the first three blocks. Once old results were let go, one or two of the three move to messages (D-314).

## D-313 — JHarness in containers and Kubernetes pods
**Status: Accepted by the user, 2026-12-28.** Spec 247, built.

**Decision:**

| Part | Choice |
| --- | --- |
| Profiles | JHarness runs in a pod with its full sandbox, under Kubernetes' `restricted` standard, without privilege or added capability. For that an administrator installs a seccomp profile on each node, and an AppArmor profile where the node has AppArmor. **This is a requirement, and the guide documents it as one** |
| What they add | Only what bubblewrap needs, on top of the default that the container would have anyway. Every process in the container may then make user namespaces; the guide names this price |
| `/proc` | Where a new one is refused, builds and git get the container's own, read-only, with JHarness and the processes above it covered. They see the command lines of the pod's other processes, not their environment, memory or files |
| Memory | JHarness's limits follow the container's. It ends the run or build that holds the most before the kernel ends the whole container |
| Image | Releases publish `ghcr.io/canmogol/jharness` for x86-64 and ARM64, tested, scanned and attested |
| `-p` | Ends with 2 before a request goes to a model, wherever no agent code can run |
| First claim | Ubuntu and Debian nodes with containerd |

**Why:** the user wants to run JHarness in pods and controls the nodes. In a container with the default profiles bubblewrap can't start, so no agent code runs at all; with the two profiles the sandbox is the one that a computer has, but for the process list.

**Rejected:**
- *A privileged pod, `CAP_SYS_ADMIN` or `Unconfined`:* the standards refuse them, and they open far more.
- *The pod as the only wall:* agent code and builds could then reach the key, the home and the network of JHarness.
- *A sandbox that needs no profiles:* later, if there are clusters whose nodes nobody controls.

**Constitution:** version 2.3. Article III says that in a container the container's own memory limit holds for JHarness and agent code together. No article is loosened.

## D-314 — Letting go of old results
**Status: Accepted by the user, 2026-12-28.** Spec 248.

**Decision:** Before a request, JHarness may replace old, large results of the agent's code by their first and last 300 characters and a note. `api.oldResult(n)` gives the whole result back, to the agent that made it.

| Part | Choice |
| --- | --- |
| When | After a pause longer than the prompt cache lasts, when it costs nothing; or once about 40,000 tokens (at most a quarter of the window) can go |
| What | Only what code printed or returned, from 2,000 characters on; never the last 5 results; at least 5,000 tokens at once |
| Copies | Up to 8 MB for each agent, the main agent's in its private session file |
| Compaction | The summary is written from the results as they were, from their copies |
| Cache marks (changes D-312) | Once there is a note, the last message that has one is marked; after a letting go, until the next answer, the one that was the last before too. Of the system prompt's three marks those stay for which the 4 leave room: the project's block, then the host's, then the tools'. Without a note nothing changes |
| Setting | `agent.letGoAt`; 0 turns it off |

**Why:** results were 68 % of all characters in the live eval's conversations, most are used once, and each request sends them again. A token read from the cache costs a twenty-fifth of one written, so letting go pays only rarely and in large steps. An entry is made only at a mark and found from at most 20 blocks behind it, so without a mark at the last note everything after the system prompt would be written again each time.

**What it costs, estimated** (a simulation with the documented cache rules, spec 248): in a window of 1,000,000 tokens 22 % to 66 % less, in one of 200,000 with pauses up to about a third less. In a window of 200,000 without pauses roughly 5 % to 20 % more than compacting, when a fifth of the results is read again, and about the same when as much has to be read again after a compaction; there the gain is that no summary replaces the conversation.

**Rejected:**
- *A note that says "run the code again", without copies:* a build or a commit would run twice, and a file may have changed.
- *Asking a model what is still needed:* a request each time.
- *Letting go after every step:* the cache would be lost each time, which costs more than it saves.

## D-315 — No formatter
**Status: Accepted by the user, 2026-12-29.** Spec 249.

**Decision:** The code keeps its compact style: lines up to 160 characters, small functions on one line. `bun lint` checks what code does wrong; nothing checks or changes its layout.

**Why:** `bun fmt` opens every one-line function, and no option prevents that. 594 files would change and 122,891 lines become 174,469, 42 % more.

**Rejected:** `bun fmt` with a width of 160; a formatter of our own.

## D-316 — No message threads for now
**Status: Accepted by the user, 2026-12-29.**

**Decision:** JHarness goes on sending Claude the whole conversation with each request. The roadmap item stays open.

**Why:** Anthropic's message threads (a beta) let a request send only the new messages, but:

- A thread keeps the reply with its thinking. JHarness leaves thinking out (D-046); kept, it is paid for again and fills the window.
- They save no money: the price is the same, and prompt caching works as before.
- No wait was seen that they would shorten: 177 requests of 36 to 91 KB waited 1.7 to 1.9 seconds for an answer, whatever their size.

**Look again** when a thread can leave thinking out, or when large conversations over slow connections turn out to wait.

## D-317 — The deny list ignores case everywhere
**Status: Accepted by the user, 2026-12-26.** Spec 256.

**Decision:** A deny glob matches a name in any case on Linux too, as it did on macOS. This changes the case rule of spec 216 (its AC-18: "ignores case on macOS only").

| Part | Choice |
| --- | --- |
| Which globs | The built-in ones, the user's and a project's, by name and by path, for the agent's calls, searches, git's output and processes |
| What keeps case on Linux | What gives something back or opens it: a tool's `reads`, and the build folders `node_modules` and `target` |
| What counts as the same | As on macOS until now: full folding, so `paßwords` is `passwords` |
| What a list hid with case kept | Stays hidden: a class that leaves letters out (`[!a-z]*`), and a link in a folder that only another case names, are asked with case kept too |

**Why:** one rule on every system, and it only hides more: nothing that was hidden opens, but for one rare case on macOS that the spec names. `Server.KEY` is as secret as `server.key`.

**Price:** a source folder `Secrets/` is hidden when the list says `secrets`. A glob with a path, such as `/secrets`, hides less.

**Rejected:** case counts on Linux, as spec 216 set it: a list then hides less on the server than on the Mac where it was written.

## D-318 — The list of protected files is the user's
**Status: Accepted by the user, 2026-12-30.** Spec 258. Changes D-041, by which none of the built-in globs could be removed.

**Decision:**

| Part | Choice |
| --- | --- |
| Where | `~/.jharness/protected-files` for all projects, `~/.jharness/projects/PROJECT/protected-files` on top of it for one. One glob a line, `#` for comments |
| What it begins as | The list that was built in, and three exceptions: `!.env.example`, `!.env.sample`, `!.env.template` |
| Exceptions | `!` opens again. The last line that matches decides, the project's file after the general one. In a folder that is denied as a whole nothing is opened |
| How lines are read | One that protects as `files.deny` (D-255, D-317); one that opens as it is written only, in its case on Linux, but for a `/` at its start, which says from the top as in `.gitignore`: `!/.env` opens that one entry, `!.env` every entry of that name |
| The way to open a folder | `!/PATH` in the project's own file; for a part also `/PATH/*` and `!/PATH/PART`. No text tells the user to make a protecting line narrower, as that opens other files |
| Fixed in the program | `.git/**`, `*.bodies.jsonl`, `~/.jharness`, the home's credential files |
| `files.deny` | Stays, the user's and a project's, and only adds: no line opens what it names. A repository opens nothing |
| A file that is missing, or that nobody edited | The list this JHarness ships; the second is updated with it (as D-184 for tools) |
| An edited one | Left alone. The start tells once which shipped lines it lacks. An invalid line, or a file that others can write, stops the start |
| During a session | `/extensions reload` reads both again. A broken file changes nothing |

**Why:** the agent couldn't write `.env.example`, a file that is meant to be committed, and the user had no way to change that. Who owns the machine decides what is secret on it; what would open JHarness itself, or the logins in the home, isn't a project's matter and stays closed.

**Price:** a user can open `.env` to the agent. It takes an edit of a file that neither the agent, nor a process, nor a repository can write.

**Rejected:** exceptions in `files.deny` (a project's list would then have to be told apart, line by line, from the user's). Exceptions for a single session (they are forgotten, and the next session asks again). A list in `settings.json` (globs as JSON strings, and no place for comments).

## D-319 — Two more pages on jharness.dev, with color in their diagrams
**Status: Accepted by the user, 2027-01-01.** Spec 266. Amends D-236, by which the website is one page in black and white.

**Decision:**

| Part | Choice |
| --- | --- |
| Pages | "JHarness message flow" at `/message-flow` and "How JHarness is built" at `/how-its-built`. The main page stays as it is and links to both |
| Look | The main page's: fonts, header, footer, light and dark. Page and text stay black and white |
| Color | In diagrams only, where it helps to understand them. One color for each meaning (a person, the agent in charge, an agent it starts, the model, a program), the same on both pages, and never color alone |
| "Built with Claude" | Goes on leading to the README's section; `docs/how-its-made.md` has the details, and "How JHarness is built" agrees with it |
| The message flow | A recording of the released version with a stand-in for the model. It loads only on its page, when it is needed |
| Left out | Prices, spending limits, accounts, and machines of ours by name |
| Figures | Written by a script from the repository, with their date |

**Why:** both pages existed for people who asked how JHarness works and how it is made, and visitors ask the same. Five who talk with each other are hard to tell apart in black and white.

**Rejected:** both on the main page, which has to stay short. The pages in their old design, with fonts from another host. A recording that loads with the page: 0.9 MB for a visitor who only looks.

## D-320 — A reload reads the models and their keys
**Status: Accepted by the user, 2027-01-01.** Spec 267. Amends D-211, by which `mcp` was the only section of the settings that `/extensions reload` read again.

**Decision:**

| Part | Choice |
| --- | --- |
| What is read again | `models`, the top-level `instructions` list, and the keys of model profiles from `~/.jharness/secrets`, in the way and with the trust of the start. All else needs a new start, and the reload names the sections that changed |
| The profile in use | Changes with the next request; a request under way ends with the old entry, retries included. One that is gone goes on until `/model`. A new default is said, not switched to |
| Open subagents | Keep the entry and the key that they started with until they are closed |
| A mistake | Nothing changes |
| Network | The rules that JHarness adds itself (D-025) follow the profiles; an old address closes once nothing uses it. An address that no rule can name stops a start, and a reload changes nothing |
| A project's settings | Bring in no address that is new since the start, and no other key for a known one, unless the user's own settings name the same. An address known only from the start counts as long as its key has the value of the start. Else nothing changes until a new start |

**Why:** adding a model is common, and a new start loses the session's subagents and background processes. A file of a trusted project can change with a branch or a pull, and the user who types a reload thinks of their own file; so a reload never lets such a file choose where a key or the conversation goes.

**Price:** a project that brings a new address holds up the user's own model changes until a new start.

**Rejected:** reloading every setting: limits, permissions and the reviewer are read once by design (D-211). Taking the good profiles and leaving out the bad ones: nobody could tell what is in use. Open subagents that change in the middle of their task.

## D-321 — The agent saves plugins
**Status: Accepted by the user, 2027-01-01.** Spec 268. Amends [D-167](#d-167--plugins) in one point: an agent that saves a plugin reads what its first run failed with.

**Decision:**

| Part | Choice |
| --- | --- |
| What | `plugin.json` and `plugin.js` of one plugin, new or there already, whole or by one replaced text; the project's or the user's own |
| The question | A `config` change: in every mode, yes or no only. Every line and character of both files that changes, invisible characters written out, blank lines folded, the number of lines, and in words the events and each `api` method that are gained, of names that exist. When what runs isn't what is on the disk, both files whole and all rights; `plugin.js` is whole whenever it changes, as a small change can alter what lines further down do. What can't be shown honestly is refused, as is a question of more than 1,500 rows at 40 columns |
| Every question with a change | Long lines are broken by JHarness, each next row marked; lines are colored by their place in the diff |
| The write | What was shown, both files or none; refused when anything changed since. Only these texts start |
| After it | This plugin alone starts. Turned off by the user it stays off; after failures it starts |
| The agent reads | Whether it runs, and the error of `init`, cut to 500 characters and named as the plugin's own words. Of a plugin of the user's own nothing that tells what is in it: one sentence for every refusal. Plugins read no more of it than the agent |
| Refused | Plan mode, an untrusted project for both scopes, `-p`, links, deny-listed names, every plugin's call, methods that the saving agent lacks |
| Closed as before | Settings, network rules, hooks, tool definitions |

**Why:** the agent could find a plugin's fault and only print the fix for the user to paste. A plugin runs at each event with the session's rights after one yes, perhaps a tired one, so the question is stricter than those of the other saves.

**Price:** in an untrusted project the agent can't save the user's own plugins either, though it can save their skills and agents. A plugin of more than 1,500 rows of code is the user's to change. The agent can't repair the user's own plugins by a replaced text, as it can't read them (D-248).

**Rejected:** opening `.jharness/plugins/` to `writeFile` and `editFile`: saved rules and `auto` would answer. Loading every changed plugin after a save: the user said yes to one. A diff cut at 200 lines, as in other questions.
