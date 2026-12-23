# JHarness

A free, open-source terminal coding agent that ships as one native executable and runs all agent-written code in a GraalJS sandbox.

Website: [jharness.dev](https://jharness.dev) (its source is in `website/`).

## What it does

<!-- guide: the same text as jharness-agent/src/main/resources/dev/jharness/agent/guide.md, which the agent also gets; GuideTest checks they match; scripts/sync-guide.py copies it -->
JHarness is a terminal coding agent in one native executable. The model acts only by writing JavaScript that runs in a sandbox and reaches the project through the `api`.

- **Safe changes.** Edits, deletes, commits, builds and network writes ask first: `ask`, `accept-edits`, `plan` or `auto` mode, with saved "always" rules. A deny list keeps secrets out, and `/undo` and `/rewind` restore files.
- **Build tools.** Maven, Gradle, npm, pnpm, Yarn, Go, gofmt, uv, pip, pytest and Cargo run in an OS sandbox from JSON definitions in `~/.jharness/tools/`, each in the project folder it's given, online only through JHarness's egress proxy and its rules: `~/.jharness/network.rules` and the project's `.jharness/network.rules` (only its `deny` lines while the project is untrusted).
- **Language servers.** In a trusted project, after a step that edits files a language server checks (jdtls, typescript-language-server, gopls, pyright or one in `languageServers`), its errors and warnings for them follow the step's result; it starts on the first such edit and runs in the OS sandbox without network. Through `api.code` the agent also renames symbols across files, organizes imports and applies the server's fixes; JHarness checks and asks for every edit as for the agent's own. A rename that may have missed files says which.
- **Subagents.** The agent can start helpers, in the foreground or in the background; the user follows, talks to and answers them.
- **Extensions.** Custom agents (`.jharness/agents/`), JS hooks (`.jharness/hooks/`), slash commands (`.jharness/commands/`), plugins that show rows under the input (`.jharness/plugins/`), MCP servers and an optional action reviewer, on your machine (Laya) or hosted (Jev).
- **Sessions.** Every event goes to a session log. Context is counted, compacted and cached, and sessions can be resumed or forked.
- **Headless.** `jharness -p` runs one prompt for scripts and CI; `jharness view` shows a session in the browser.

Commands in the terminal UI (the user types them; the agent can't):

| Command | What it does |
| --- | --- |
| `/agents [NAME]` | List this session's subagents, or show one's last 20 events |
| `/answer [NAME]` | Answer a held question (the main agent's or a background subagent's) and stay in the main chat |
| `/checks [on\|off]` | Show the checks the settings run after edits and before done, with their last results, or turn them off or on for the session |
| `/clear` | Empty the conversation so the model starts fresh; files stay as they are |
| `/close NAME\|idle` | Close an idle subagent, or all idle ones but the one you talk to, to free its memory |
| `/compact` | Summarize the conversation now to free context |
| `/context` | Show how full the model's context is |
| `/copy [N\|code]` | Copy the last reply, code block N or the last code block to the clipboard |
| `/diff` | Show the last turn's file changes |
| `/events [LEVEL]` | Show or set the event level (none: replies and questions; steps; details: also api calls, permissions, processes; all) and the session log file |
| `/extensions [KIND]` | List custom agents, slash commands, skills, hooks, plugins, MCP servers and git tokens (keys only), or one kind; `/extensions reload` picks up extensions changed since start |
| `/exit` | Quit (also `/quit`, `/q` or Ctrl-D) |
| `/follow [NAME\|all\|main]` | Watch a background subagent live; `all` shows main and every subagent in one stream, the prompt still yours; `main` goes back |
| `/help` | Show the commands |
| `/hook-from-rule [N\|TEXT]` | Turn a rule from the instruction files into a hook: lists the rules, the model drafts the hook, JHarness tests it in the hook sandbox and saves it only after your yes (`--project` for the project's hooks) |
| `/lsp [on\|off]` | Show the language servers, their state and last diagnostics, or turn them off or on for the session |
| `/mode [NAME]` | Show or switch the permission mode: ask, accept-edits, plan or auto |
| `/model [NAME]` | List model profiles, or switch to one |
| `/mount [PATH]` | List read-only mounts, or mount a folder now (saved in the project; `--user`, `--session`) |
| `/network [allow\|deny\|remove X \| reload]` | List or change the network rules |
| `/rewind N` | Undo every turn after turn N, files included |
| `/stop NAME\|all` | Stop a running background subagent, or all of them |
| `/switch NAME` | Talk to a subagent (`/switch main` goes back) |
| `/theme [NAME]` | List the color themes, or switch to one and save it (`ui.theme`) |
| `/thinking` | Show or hide the model's thinking |
| `/todos` | Show or change an agent's todo list (`/todos sub-2`, `/todos add TEXT`, `done N`, `remove N`) |
| `/plugins [NAME]` | List the plugins or show one; `/plugins NAME ACTION` picks an action (a "send" one only fills the input), `/plugins off\|on NAME`, `/plugins reload` |
| `/processes` | List the background processes the agent started, or stop them (`/processes stop ID\|all`) |
| `/reviewer` | Show the action reviewer, its state and this session's reviews: counts, times, the last failure (read-only) |
| `/undo` | Undo the last turn's file changes and remove it from the conversation |
| `/unmount PATH` | Remove a read-only mount now and from the settings that hold it |
| `/usage` | Show this session's tokens and cost, for each agent |
| `/view` | Show this session in the browser: a watch link that only shows it, and a control link that can also send messages and approve changes (keep that one to yourself) |

Keys: `@PATH` attaches a file or folder; Shift+Enter, Alt+Enter or Ctrl-J adds a line; Esc stops the running turn; Shift+Tab cycles the mode (ask, accept-edits, plan). The user's slash commands are `/c-NAME`, and `/a-NAME TASK` starts their custom agent NAME in the background; `api.saveCommand` writes one, after the user says yes. `/s-NAME [ARGS]` asks the agent to use the skill NAME. Messages sent during a turn wait for it to end.

Command line:

| Command | What it does |
| --- | --- |
| `jharness` | Start the terminal UI in the current folder (`--cwd DIR` for another) |
| `jharness -p PROMPT` (`--print`) | Run one prompt without the UI; `--output text\|json\|stream-json` |
| `--resume[=ID]`, `--fork[=ID]` | Continue a saved session, or start from a copy of one |
| `--model NAME`, `--mode MODE`, `--agent NAME` | Pick a model profile, a permission mode, or a custom agent |
| `--offline`, `--debug` | Allow only rule-listed connections; show every event and the thinking |
| `--no-plugins` | Don't load plugins this session |
| `--log-model-bodies` | Write each model request and response, keys redacted, beside the session log (for debugging) |
| `--max-cost USD` | With `-p`, stop once the run's model requests, subagents' too, cost this much; the profile needs a price |
| `jharness log` | List this folder's sessions, or show one's events (`--bodies` with the logged model bodies) |
| `jharness models` | List, download or remove the local reviewer's model (`jharness models pull laya`) |
| `jharness tools` | List, show, check, reset or update the tool definitions |
| `jharness usage` | Show tokens and cost of recent sessions |
| `jharness view` | Show a session in the browser, read-only |
| `--help`, `--version` | Help and version |

Settings live in `~/.jharness/settings.json`, and a trusted project can add `.jharness/settings.json`.

Git tokens (credentials for push, private repositories and pull requests). Only the user sets them up; the agent can't, and a project's settings can't:

1. Map a key to a secret name in `~/.jharness/settings.json`: `"git": {"credentials": {"github.com": "GITHUB_TOKEN"}}`. A key is `HOST` (every repository there), `HOST/OWNER` (`github.com/acme`) or `HOST/OWNER/REPO` (`github.com/acme/menu.stream`); the most specific key that matches the remote wins.
2. Put the token in `~/.jharness/secrets` as `GITHUB_TOKEN=...` (mode 0600, `chmod 600 ~/.jharness/secrets`) or in the environment.
3. Restart JHarness: settings and secrets are read only at start. `/extensions git` lists the keys.

A fine-grained GitHub token needs Contents: read and write for push (read for fetch, pull and clone of a private repository), and Pull requests: read and write for `api.git({op: "pr"})`. git never asks for a password or runs a credential helper, so without a token a push fails with "could not read Username"; the result's `hint` then names the exact key to add.

Pull requests (`api.git({op: "pr"})`) open on the remote's host:

| Host | Setting | Token needs |
| --- | --- | --- |
| github.com | none | Pull requests: read and write |
| GitHub Enterprise Server | `"git": {"hosts": {"ghe.example.com": "github"}}` | The same, on that server |
| gitlab.com, self-managed GitLab | none for gitlab.com; `"gitlab"` for another host | The api scope and the Developer role |
| Gitea, Forgejo (codeberg.org) | none for codeberg.org; `"gitea"` or `"forgejo"` for another host | The write:repository scope |
| Bitbucket Cloud (bitbucket.org) | none | An API token with write:pullrequest:bitbucket (and write:repository:bitbucket to push), or an access token with pullrequest:write |
| Bitbucket Data Center | `"bitbucket-datacenter"` for its host | An HTTP access token with Repository write |

`git.hosts` lives only in `~/.jharness/settings.json`. The token for the remote's host goes only to that host's API. GitLab drafts get a `Draft:` title; Gitea and Forgejo have no drafts; Bitbucket Data Center has them from 8.18.

Reading pull requests on the same hosts: `api.git({op: "prList"})` lists the open ones (`max` up to 50), and `api.git({op: "prView", number})` shows one with its state, `checks` (`passing`, `failing`, `pending`) and `review` (`approved`, `changes_requested`, `pending`). Both are reads: they don't ask and work in plan mode. They use the host's token when one is mapped; read access is enough (a fine-grained GitHub token: Pull requests and Commit statuses: read). A check or review call the host refuses shows as `unknown` with a `notes` line.
<!-- /guide -->

This repository is planned with spec-driven development: product docs first, then one spec per feature, then code.

## Where things are

| Path | What it holds |
| --- | --- |
| `product/mission.md` | What JHarness is, who it's for, what makes it different |
| `product/constitution.md` | Rules every feature must follow, and the check each plan must pass |
| `product/roadmap.md` | Features by phase (P0–P4), with the gate that closes each phase |
| `product/tech-stack.md` | Technology choices |
| `product/decisions.md` | Every decision, why it was made, and the questions behind it |
| `plan.md` | How JHarness gets built: architecture, modules, phases, testing |
| `user-stories.md` | Stakeholder-level user stories |
| `specs/NNN-feature/` | One folder per feature: `spec.md`, `plan.md`, `tasks.md` |
| `docs/testing/` | Every kind of test and check, where it runs and how to run it ([index](docs/testing/README.md)); the security suites, threat model, benchmarks, soak, chaos, evals, manual checks and release test |

## IDs used in the docs

| ID | Means | Defined in |
| --- | --- | --- |
| `P0`–`P4` | Roadmap phase | `product/roadmap.md` |
| `US-N.N` | User story | `user-stories.md` |
| `D-NNN` | Accepted decision | `product/decisions.md` |
| `QNN` | Question behind a decision (Q&A table) | `product/decisions.md` |
| `NNN-<slug>` | Feature: spec folder and its branch | `specs/` |
| `AC-NN` | Acceptance criterion, numbered per spec | `specs/NNN-<slug>/spec.md` |
| `TNNN` | Task, numbered per spec | `specs/NNN-<slug>/tasks.md` |
| Article I–XI | Constitution rule | `product/constitution.md` |
| `INJ-NN` | Prompt-injection security case | `docs/testing/security-suites.md` |
| `REPO-NN` | Malicious-repository security case | `docs/testing/security-suites.md` |
| `ESC-NN` | Sandbox-escape security case | `docs/testing/security-suites.md` |
| `RUN-NN` | Runaway-code security case | `docs/testing/security-suites.md` |

## Terms used in the docs

| Term | Means |
| --- | --- |
| Agent JS | The JavaScript the model writes; JHarness runs it and it acts only through the `api` object |
| Isolate | The GraalJS sandbox each run of agent JS gets: no Java, files, network or processes, and CPU, memory and time limits |
| Egress proxy | The proxy inside JHarness that every connection goes through and that applies the network rules |
| Network rules | `network.rules` lines (`allow X`, `deny X`, `default ask`) that decide which hosts can be reached |
| OS sandbox | The sandbox every child process (git, `rg`, Maven, Gradle, npm) runs in: Seatbelt on macOS, bubblewrap on Linux |
| Seatbelt | macOS's built-in sandbox (`sandbox-exec`) |
| bubblewrap (`bwrap`) | The Linux sandbox tool that uses namespaces |
| `EPERM` | The "Operation not permitted" error a sandbox returns when it refuses something |
| File policy | The rules for which paths agent JS may read and write; secrets such as `.env` and keys are denied |
| Trusted project | A workspace the user has trusted; its settings apply and builds may run |
| Plan mode | A mode that denies every change without asking |
| Prompt injection | Instructions hidden in a file, a web page or tool output that try to steer the model |
| Malicious repository | A workspace whose files (settings, `.git/config`, hooks, build scripts, symlinks) try to run code or loosen the rules |
| Sandbox escape | Agent JS or a build script trying to get out of the isolate or the OS sandbox |
| Runaway code | Code that never stops or uses too much: loops, heap bombs, deep recursion, output floods, hung processes |
| Canary | A fake secret planted by the security suites; a case fails if it shows up anywhere |
| Native smoke binary | `jharness-smoke`, a native build that checks JHarness works as a native executable |

## How a feature gets built

1. Write `specs/NNN-feature/spec.md`: stories and acceptance criteria.
2. Answer open questions; record architectural ones in `product/decisions.md`.
3. Write `plan.md`: design, contracts and the constitution check.
4. Write `tasks.md`: ordered tasks, each tied to an acceptance criterion.
5. Implement, then confirm every acceptance criterion has a passing test.

## Status

Phases 0 to 3 are done; their gates passed (`docs/testing/p0-results.md`, `docs/testing/p1-gate.md`, `docs/testing/p2-gate.md`, `docs/testing/p3-gate.md`). Phase 2 added build tools in the OS sandbox, the egress proxy and network rules, `api.http`, git network operations, offline mode, the security suites, model retries and debugging tools (specs 011–024). Phase 3 (extensibility) added custom agents, subagents, tool definition files, hooks, slash commands, MCP, plan mode and the optional action reviewer (specs 025–038). Phase 4 (context and release, v0.1) is under way (specs 039–065).

Evals on real repo tasks measure each release: `scripts/eval.py path/to/jharness --model PROFILE` runs the tasks in `evals/tasks/` in headless mode and scores them with hidden checks. `docs/testing/evals.md` explains it and keeps the scores.

## Install

On Linux (x86-64, ARM64) or an Apple silicon Mac:

```bash
curl -fsSL https://raw.githubusercontent.com/canmogol/jharness.dev/master/scripts/install.sh | sh
```

or `brew install canmogol/jharness/jharness`. `install.sh` checks the SHA-256 and, when the GitHub CLI is installed and logged in, the build attestation; add `sh -s -- --require-attestation` to install nothing without it. JHarness needs bubblewrap on Linux to run processes. The [user guide](docs/user-guide.md#install) has the details, and [docs/releasing.md](docs/releasing.md) says how releases are made.

## Documentation

| Document | For |
| --- | --- |
| [docs/user-guide.md](docs/user-guide.md) | Installing, models and keys, the terminal UI, permissions, build tools, the network, subagents, sessions, headless runs, troubleshooting and every setting |
| [docs/extensions.md](docs/extensions.md) | Writing custom agents, slash commands, hooks, tool definitions, MCP server entries and a status line script |
| [docs/api.md](docs/api.md) | Every `api` method agent code can call, generated from `api.d.ts` |
| [docs/testing/README.md](docs/testing/README.md) | Every kind of test and check: what it catches, where it runs, the local command; what isn't done and why |

## Build from source

Needs Oracle GraalVM 25 (Java 25) and Maven, and bubblewrap on Linux (see the [user guide](docs/user-guide.md#install)).

```
mvn install                                                    # build and test on the JVM
mvn -Pnative -pl jharness-cli package -DskipTests              # native binary: jharness-cli/target/jharness
mvn -Pnative -pl jharness-model-helper package -DskipTests     # the local reviewer's helper
```

The local reviewer runs Laya in `jharness-model-helper`, which JHarness looks for only in the folder of the `jharness` it runs. Put the two side by side, in a folder only you can write:

```
cp jharness-cli/target/jharness jharness-model-helper/target/jharness-model-helper ~/.local/bin/
```

Without the helper, the reviewer is off and every review asks you.

After changing `api.d.ts`, run `scripts/api-reference.sh` to regenerate `docs/api.md`; after changing the agent's `guide.md`, run `scripts/sync-guide.py`. Tests fail until you do.

The security suites attack a real session: prompt injection, a malicious repository, sandbox escapes and runaway code. They run with `mvn install` and in the native smoke binary (`jharness-smoke --security`). `docs/testing/security-suites.md` lists every case and what contains it.

Two manual checks cover what CI doesn't: `node scripts/viewer-check.mjs BIN` opens the web viewer in Chromium, Firefox, WebKit and Safari with Playwright and checks the page, its console and the Markdown, and `scripts/tui-tmux-check.py BIN` checks the TUI at several terminal sizes in tmux. They never run in CI; run them after changing the viewer or the terminal UI and before each release, on Linux and macOS. `docs/testing/manual-checks.md` says how to set them up.

Every other kind of test and check, with where it runs and the command to run it locally, is in [docs/testing/README.md](docs/testing/README.md).

## License

The source code is under the [MIT License](LICENSE).

The libraries in the release binaries, their licenses and copyrights, and their NOTICE files are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md), with the license texts in [third-party-licenses/](third-party-licenses/). The release archives carry both next to the binaries; `install.sh` puts them in `~/.local/share/doc/jharness` and Homebrew in the formula's `doc` folder.

Release binaries will be built with Oracle GraalVM, which is distributed under the GraalVM Free Terms and Conditions (GFTC). GFTC allows free redistribution but not for a fee, so anyone who wants to sell binaries should build with GraalVM Community Edition 25.1 or later instead.
