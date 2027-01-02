JHarness is a terminal coding agent: `jharness`, and beside it `jharness-engine`, which runs the agent's code. The model acts only by writing JavaScript that runs in a sandbox and reaches the project through the `api`.

- **Safe changes.** Edits, deletes, commits, builds and network writes ask first: `ask`, `accept-edits`, `plan` or `auto` mode, with saved "always" rules. A deny list keeps secrets out, and `/undo` and `/rewind` restore files.
- **Build tools.** Maven, Gradle, npm, pnpm, Yarn, Go, gofmt, uv, pip, pytest and Cargo run in an OS sandbox from JSON definitions in `~/.jharness/tools/`, each in the project folder it's given, online only through JHarness's egress proxy and its rules: `~/.jharness/network.rules` and the project's `.jharness/network.rules` (only its `deny` lines while the project is untrusted).
- **Language servers.** In a trusted project, after a step that edits files a language server checks (jdtls, typescript-language-server, gopls, pyright or one in `languageServers`), its errors and warnings for them follow the step's result; it starts on the first such edit and runs in the OS sandbox without network. Through `api.code` the agent also renames symbols across files, organizes imports and applies the server's fixes; JHarness checks and asks for every edit as for the agent's own. A rename that may have missed files says which.
- **Subagents.** The agent can start helpers, in the foreground or in the background; the user follows, talks to and answers them.
- **Extensions.** Custom agents (`.jharness/agents/`), JS hooks (`.jharness/hooks/`), slash commands (`.jharness/commands/`), plugins that show rows under the input (`.jharness/plugins/`; you write and repair them with `api.savePlugin`, after the user's yes), MCP servers and an optional action reviewer, on your machine (Laya) or hosted (Jev).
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
| `/diffs [show\|short\|hide]` | When a file changes, show its diff, one line or nothing, for this session (`ui.diffs` for the start); questions and `/diff` always show diffs |
| `/events [LEVEL]` | Show or set the event level (none: replies and questions; steps; details: also api calls, permissions, processes; all) and the session log file |
| `/extensions [KIND]` | List custom agents, slash commands, skills, hooks, plugins, MCP servers and git tokens (keys only), or one kind; `/extensions reload` picks up extensions, model profiles and their keys changed since start |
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
| `/reviewer [on\|off]` | Show the action reviewer, its state and this session's reviews: counts, times, the last failure; or turn its scores off or on for the session (its rule checks stay on) |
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
| `--max-time TIME` | With `-p`, end the run within this time (`90`, `90s`, `10m`, `1.5h`); it stops up to 3 seconds before, and its result says what it did and cost |
| `jharness log` | List this folder's sessions, or show one's events (`--bodies` with the logged model bodies) |
| `jharness models` | List, download or remove the local reviewer's model (`jharness models pull laya`) |
| `jharness tools` | List, show, check, reset or update the tool definitions |
| `jharness update` | Install the newest release, or go back one version (`--check`, `--version X.Y.Z`, `--rollback`); only the user runs it |
| `jharness usage` | Show tokens and cost of recent sessions |
| `jharness view` | Show a session in the browser, read-only |
| `--help`, `--version` | Help and version |

Settings live in `~/.jharness/settings.json`, and a trusted project can add `.jharness/settings.json`. They are read at the start. After a change of `models`, `instructions` or `mcp`, or of a model's key in `~/.jharness/secrets`, the user can type `/extensions reload` instead of restarting; other settings need a restart.

Git tokens (credentials for push, private repositories and pull requests). Only the user sets them up; the agent can't, and a project's settings can't:

1. Map a key to a secret name in `~/.jharness/settings.json`: `"git": {"credentials": {"github.com": "GITHUB_TOKEN"}}`. A key is `HOST` (every repository there), `HOST/OWNER` (`github.com/acme`) or `HOST/OWNER/REPO` (`github.com/acme/menu.stream`); the most specific key that matches the remote wins.
2. Put the token in `~/.jharness/secrets` as `GITHUB_TOKEN=...` (mode 0600, `chmod 600 ~/.jharness/secrets`) or in the environment.
3. Restart JHarness: git's settings and tokens are read only at start. `/extensions git` lists the keys.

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
