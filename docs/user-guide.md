# JHarness user guide

JHarness is a terminal coding agent: two programs, `jharness` and the engine beside it that runs the agent's code, with nothing else to install but what is named below. The model never runs commands itself: it writes JavaScript that runs in a sandbox and reaches your project only through the `api` ([docs/api.md](api.md)). Every change asks you first unless you say otherwise. To add your own agents, commands, hooks, tools or MCP servers, see [docs/extensions.md](extensions.md).

## Contents

1. [Install](#install)
2. [Models and keys](#models-and-keys) and [instruction files](#instruction-files)
3. [The terminal UI](#the-terminal-ui) and [themes](#themes)
4. [Permissions and trust](#permissions-and-trust)
5. [Files, undo and clear](#files-undo-and-clear)
6. [Build tools](#build-tools) and [checks](#checks)
7. [Language servers](#language-servers)
8. [The network](#the-network)
9. [git](#git)
10. [The web](#the-web)
11. [MCP servers and the reviewer](#mcp-servers-and-the-reviewer)
12. [Subagents](#subagents)
13. [Sessions, logs and usage](#sessions-logs-and-usage)
14. [Headless runs](#headless-runs)
15. [Troubleshooting](#troubleshooting)
16. [Remote access through Tailscale](#remote-access-through-tailscale)
17. [Settings reference](#settings-reference)

## Install

On Linux (x86-64, ARM64) or an Apple silicon Mac:

```bash
curl -fsSL https://github.com/canmogol/jharness.dev/releases/latest/download/install.sh | sh
```

It downloads the newest release for your system, checks it, and puts `jharness` and `jharness-engine` in `~/.local/bin`, with no sudo; keep them together: `jharness` alone can't run the agent's code, and says so at the start. `JHARNESS_VERSION=0.0.7` picks a version, and `JHARNESS_INSTALL_DIR` another folder. The license, the third-party notices and their license texts go to `~/.local/share/doc/jharness` (`share/doc/jharness` beside the install folder, or `JHARNESS_DOC_DIR`). If that folder can't be written, the install still finishes and warns; the files are in the release archive too, with a bill of materials, `sbom.cdx.json`.

**This guide describes 0.0.10 and later.** Earlier guides are at their tags: [0.0.9](https://github.com/canmogol/jharness.dev/blob/v0.0.9/docs/user-guide.md), [0.0.7](https://github.com/canmogol/jharness.dev/blob/v0.0.7/docs/user-guide.md). 0.0.7 and earlier have a third program, `jharness-model-helper`, for the local reviewer. An update removes it when its checksum is that of one we released, and says so; any other file of that name stays, and nothing uses it.

**From 0.0.6 or earlier,** which were Java programs, the same command updates in place. Your settings, tools and sessions in `~/.jharness` stay as they are; [what differs](../product/differences.md) is listed.

`install.sh` checks three things before it installs, and installs nothing when one of them is wrong:

| What | What it shows | When |
| --- | --- | --- |
| The SHA-256 in the release's `SHA256SUMS` | That the download is whole: both come from the same release | Always |
| The signature over `release.json`, which names each archive's SHA-256 (releases after 0.0.7) | That the holder of JHarness's [release key](releasing.md#the-release-keys) made this release | With OpenSSL 3.0 or later. macOS's own `openssl` can't; one from Homebrew can, when it comes first on your `PATH` |
| The build attestation | That this repository's release workflow built the archive | With `gh`, see below |

What it can't check, for want of OpenSSL 3 or `gh`, it says, and goes on. A signature that is missing is no such case: every release after 0.0.7 has one, so with OpenSSL 3 one without it isn't installed. 0.0.7 is the last release without one; it installs when you name it, `JHARNESS_VERSION=0.0.7`. Those before it have an installer of their own: `curl -fsSL https://github.com/canmogol/jharness.dev/releases/download/v0.0.6/install.sh | JHARNESS_VERSION=0.0.6 sh`. `--require-signature` (or `JHARNESS_SIGNATURE=require`) installs nothing without the signature, `--require-attestation` nothing without the attestation, and both can be given. The installer of 0.0.7 and earlier doesn't know `--require-signature`.

The build attestation shows that this repository's release workflow built the archive, from the tag of the version it holds. `install.sh` checks it with the [GitHub CLI](https://cli.github.com) (`gh` 2.49 or later):

| `gh` | What `install.sh` does |
| --- | --- |
| Installed and logged in | Checks the attestation; installs nothing if it fails, or if `gh` can't start its verifier or get its trust data (a network that blocks `tuf-repo-cdn.sigstore.dev`, say), which the message tells apart |
| Missing, logged out or too old | Installs after the checksum and prints how to check the attestation by hand |
| Any, with `--require-attestation` or `JHARNESS_ATTESTATION=require` | Installs nothing unless the attestation passes |

```bash
curl -fsSL https://github.com/canmogol/jharness.dev/releases/latest/download/install.sh | sh -s -- --require-attestation
```

With Homebrew:

```bash
brew install canmogol/jharness/jharness
```

Homebrew checks the archive against the SHA-256 in the formula, but a changed tap would change both. To check the attestation of what Homebrew downloaded: `gh attestation verify "$(brew --cache jharness)" --repo canmogol/jharness.dev --signer-workflow canmogol/jharness.dev/.github/workflows/release.yml`. Any release file can be checked the same way; [releasing.md](releasing.md#checking-a-download) says how to check the signature by hand.

**An archive from a browser, on a Mac.** After 0.0.7 the programs are signed with a Developer ID and notarized by Apple, so they start without a warning; the first start needs the network, as macOS asks Apple about them. When Apple doesn't answer within seconds, macOS shows a dialog instead of starting `jharness`, and goes on doing so for that copy: click **Done**, delete the unpacked folder and unpack the archive once more. An archive of 0.0.7 or earlier needs `xattr -d com.apple.quarantine jharness jharness-engine` in its unpacked folder. Installs with `install.sh`, `jharness update` or Homebrew don't need that.

### Updating

```bash
jharness update
```

It looks for the newest release and installs it where this `jharness` lies, only when you run it. 0.0.7 and earlier don't have the command: run the installer once more there.

| Command | What it does |
| --- | --- |
| `jharness update` | Installs the newest release, if it is newer than yours |
| `jharness update --check` | Only says whether there is a newer one |
| `jharness update --version 0.0.9` | Installs that release, an older one too |
| `jharness update --rollback` | Puts back what the last update replaced; once more goes forth again. Needs no network |
| `jharness update --keys` | Prints the IDs of the keys that releases are checked with |

- **What is checked.** Each release has a file, `release.json`, with its version and the SHA-256 and size of its archives, and a signature over that file. `jharness` has the two public [release keys](releasing.md#the-release-keys) built in, and nothing else counts: no setting, option or variable adds one. It needs neither OpenSSL nor `gh` for that, so it checks on every Mac too. The archive is downloaded only when the signature is right, and unpacked only when its size and checksum are. A release without a signature isn't installed.
- **The network.** It asks `github.com` and `release-assets.githubusercontent.com` through JHarness's own proxy, and no other server, whatever your `network.rules` allow; a `deny` line there holds. It adds no rule. With `--offline` or `"offline": true` it asks nothing; `--rollback` still works.
- **One step.** Both programs are replaced or none, also when the disk is full. Ctrl-C during the download changes nothing. When it is killed at the very end, the next `jharness update` or `jharness update --rollback` puts the version before in order first; there is no earlier one to go back to then.
- **One version back.** The programs that an update replaced stay beside the new ones as `.jharness.previous` and `.jharness-engine.previous` (about 330 MB); delete both if you don't want them. `--rollback` changes the programs only: the license files in `share/doc/jharness` stay those of the newer version.
- **Open sessions** should be started again: `jharness --resume` goes on with one. Until then they use the new engine from one of their next runs on, and say once that the two may not fit each other.
- **Where it can't.** With Homebrew it says `brew upgrade jharness` and changes nothing. In a folder that you can't write in it says how to install one of your own; it never uses `sudo`. An update never starts the new program.
- **Its log.** `jharness log last --cwd ~/.local/bin` shows the last update of the `jharness` there: what was checked, downloaded, installed or refused, and why.

Every process JHarness starts (git, `rg`, Maven, Gradle, npm, Go, MCP servers) runs in an OS sandbox: Seatbelt on macOS (built in), bubblewrap 0.5 or later on Linux (`sudo apt install bubblewrap`). Without bubblewrap on Linux neither the agent's code nor any process runs. The hard limit on the agent code's memory needs Linux with a systemd user session. Without it JHarness watches the memory itself; on Linux it says so, and on macOS there is never a hard limit. `rg` (ripgrep) is used when installed; without it JHarness searches by itself. What the sandbox hides is under [Build tools](#build-tools).

Ubuntu 24.04 blocks the user namespaces bubblewrap needs. Allow them for bwrap only:

```
sudo tee /etc/apparmor.d/bwrap <<'EOF'
abi <abi/4.0>,
include <tunables/global>
profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
EOF
sudo apparmor_parser -r /etc/apparmor.d/bwrap
```

**In a container or a Kubernetes pod** bubblewrap needs two profiles on the machine or node instead. [JHarness in containers](containers.md) has the script that installs them, the image `ghcr.io/canmogol/jharness`, examples of a Job and a pod to work in, and what differs there.

To build from source instead, see the README.

## Models and keys

Set up a model before the first run: without one, `jharness` answers the trust question and then stops with `no model selected`.

Model profiles go in `~/.jharness/settings.json`. `model` names the default; `--model NAME` or `/model NAME` picks another.

```json
{
  "model": "claude",
  "models": {
    "claude": { "provider": "anthropic", "model": "claude-opus-5-6", "apiKeyEnv": "ANTHROPIC_API_KEY" },
    "local": { "provider": "openai-compatible", "baseUrl": "http://localhost:11434/v1", "model": "qwen2.5-coder:7b" }
  }
}
```

[examples/settings.json](../examples/settings.json) is a fuller example.

- **Providers.** `anthropic` (base URL `https://api.anthropic.com`, key in `ANTHROPIC_API_KEY` unless `apiKeyEnv` says otherwise) and `openai-compatible` (Ollama, llama.cpp, vLLM, LM Studio and hosted servers; `baseUrl` is required).
- **Keys.** A key never goes in a settings file; JHarness refuses one that looks like a key. `apiKeyEnv` names a variable, read from the environment or from `~/.jharness/secrets`, which has `NAME=value` lines and must be yours with mode 0600.
  - **On macOS prefer the file.** No process JHarness starts can read it. macOS lets a build see the environment other programs were started with. JHarness clears its own as it starts (so `ps` shows only its name); until then, for some hundredths of a second and longer the first time a new version runs, a build of another session could read it. A key exported in your shell is also in each program started from it, such as tmux or an editor. What JHarness gives a process it starts can be read while that one runs: an MCP server's secrets, and your git token during a `clone`, `fetch`, `pull` or `push`.
- **Adding or changing a model while JHarness runs.** Edit `models` in `~/.jharness/settings.json`, the key in `~/.jharness/secrets`, then type `/extensions reload`. One line says what changed: `▸ models: mistral-large is new, mistral has another price`. `/model mistral-large` switches to it.
  - **When.** Once the main agent's turn and the steps that other agents run have ended. The profile in use changes with the next request; a request under way ends as it began, with its retries.
  - **A profile that is gone** while you use it: the session goes on with it until `/model NAME`, and the line says so. A new default `model` is said, not switched to.
  - **Subagents** that are open keep the model and the key that they started with until they are closed. New ones get the new ones.
  - **A mistake** in a settings file or in `secrets` changes nothing, and the line says what is wrong.
  - **What is read.** `models`, the top-level `instructions` list and the keys of model profiles. Keys in the environment stay as they were when JHarness started, and win over the file: then an edit of `secrets` alone changes nothing, and a line says so. All other settings, and the secrets of git, MCP servers and the reviewer, need a new start; a second line names the sections that changed: `▸ other settings changed since the start (timeouts); they count once you start jharness again`.
  - **A project's settings** can't bring in a new address this way, or send another key, or a key's new value, to a known one: that takes a new start. Until then nothing of the models changes, your own edits included.
- **Retries.** A failed request is sent again when nothing from it has reached you yet: rate limits (429), overloads (529 and other 5xx), and a server that can't be reached, drops the connection or ends its stream before any text. JHarness waits as long as the server's `retry-after` asks, or 1 s, 2 s, 4 s and so on. The waiting line shows one line for the retries, updated in place: `⠹ qwen3.5-9b-mlx at localhost:1234 isn't answering properly (HTTP 502) · retry 3 of 5 in 2s · Esc stops · /model switches` (the profile, the server, what happened, the status for experts); in a narrower window what happened goes first, then the hint: `⠹ local at 127.0.0.1:9 (connection refused) · retry 4 of 5 in 1s · Esc stops`; at about 50 columns only the profile and the status stay, `⠹ flaky (HTTP 502) · retry 2/5 in 3s · Esc stops`, then the status, then only the count. Without the waiting line, and with `-p` on stderr, each retry is a line: `▸ … isn't answering properly (HTTP 502); trying again in 2 s (attempt 3 of 5)`. The session log keeps every `model.retry`. Esc stops the wait; `/model NAME` during the wait sends the next attempt to that profile at once (`Switched to opus; trying again with it.`). When the retries run out: `✗ qwen3.5-9b-mlx at localhost:1234 isn't answering properly (HTTP 502), after 5 attempts. Check the server, or switch with /model NAME.` and `Your message is kept: ↑ brings it back, Enter sends it again.` (`-p` says `Check the server, or run again with --model NAME.` on stderr); a message the model never answered leaves the conversation, so sending it again doesn't send it twice. The causes: 5xx "isn't answering properly" (500 "had an internal error", 529 "is overloaded"), 429 "is rate limiting requests", 401 and 403 "refused the API key", 404 "doesn't know this model or address", a refused connection "can't be reached; is the server running?", a timeout "didn't answer within responseTimeout", and a broken stream "cut the reply off". `retries` (0 to 10, default 4), `retryMaxWait` (default `60s`; a server asking for longer fails at once) and `responseTimeout` (default `120s`) change it. `responseTimeout` is both the wait for the response to start and the longest a streaming reply may send nothing (spec 163): a stalled stream ends with `… stopped sending for longer than responseTimeout (stream stalled)`. Raise it for a slow local model, since a timed-out request isn't retried. A reply line over 4 MiB ends the request too.
- **When the network fails.** Model, MCP and web requests go through the egress proxy. When it can't reach the server, its 502 says why, and JHarness reads it as the server being unreachable, not as the server's answer: `✗ qwen at localhost:8080 can't be reached; is the server running? (connection refused)`. The session log's `model.error` keeps the proxy's words: `HTTP 502: jharness egress proxy: cannot reach localhost:8080: Connection refused`.
- **Context.** `contextWindow` is the model's window in tokens. Without it, an `openai-compatible` profile asks the server when the session first uses it: vLLM, llama.cpp, LM Studio and Ollama report the context they loaded the model with. A line says what was found; if nothing answers, JHarness assumes 32,768 and says so. When the server loaded less than `contextWindow`, the server's number wins. `anthropic` profiles ask Anthropic's model list (`max_input_tokens`, 1,000,000 for Claude Opus 5.5 and Sonnet 5.5) and use 200,000 if it doesn't answer. A larger window means fewer compactions but longer, costlier requests late in a session; `"contextWindow": 300000` caps it. When the conversation reaches 80% of the window minus `maxTokens`, the model first summarizes the older messages, which then replace them: `▸ context compacted: about 27,000 → 3,100 tokens`. `/context` shows how full it is and `/compact` compacts now. `"agent": {"compactAt": 0.7}` compacts earlier, a profile's own `"compactAt"` (0.5 to 0.95) wins over it for that profile and its subagents, and `"autoCompact": false` turns it off. When the profile's `price` has tiers (see Cost), compaction also keeps requests under the first tier, less 5%: with Claude Haiku 5.5's tier at 100,000 input tokens it compacts at about 95,000 rather than 790,000, and so does the request that writes the summary. `/context` says why: `compacts at about 95,000 (below the 100,000-token price tier)` or `compacts at about 790,000 (80% of the window)`. `"compactBelowTier": false` in the profile keeps the whole window and pays the tier's price. Turns inside a summary can't be rewound. The summary is about `summaryTokens` long (default 4,096); the request asks for the larger of that and `maxTokens`, so a thinking model has room to reason first, and once more with twice the room if it runs out before writing.
- **Old results.** Most of a long conversation is what the agent's code printed: files, build output, search results. JHarness replaces old, large results by their first and last 300 characters and a note, many at once: `▸ let go of 14 old results: about 82,000 → 31,000 tokens`. The agent can read each one again as it was with `api.oldResult(12)`; the note gives the number.
  - **When.** Before a request that comes after a pause longer than the prompt cache lasts (5 minutes, or an hour with `"promptCacheTtl": "1h"`), as everything is sent anew then anyway; or in the middle of work, when what can go reaches 40,000 tokens or a quarter of the context window. In a window of 200,000 tokens and without pauses this may cost a little more than compacting; it keeps the conversation instead of a summary. For an `openai-compatible` server only the second holds, as JHarness doesn't know how long its cache lasts.
  - **What.** Only results from 2,000 characters on, never the agent's last 5, and at least 5,000 tokens at once. Your messages with their files, the agent's replies, instruction files, checks and notes stay. Short sessions don't change. When a conversation is compacted, the summary is written from the whole results.
  - **Copies.** Each agent has its own, up to 8 MB; past that the oldest go, and the agent is told to run the code again. The main agent's are in the session's private file, so they are there after `--resume` and in a `--fork`. `/clear`, a compaction, `/undo` and `/rewind` drop those of the messages they remove.
  - **Setting.** `"agent": {"letGoAt": 20000}` lets go earlier (1,000 to 1,000,000 tokens); `0` turns all of it off. `/context` says what went last.
- **Where a reply ends.** Only the first `js` block of a reply runs. Some models write more: further blocks, empty ones by the hundred, or a result that they make up. JHarness ends the reply there, so that this costs little and never gets into the conversation, and the agent reads why with the result. A dim line tells you: `▸ the reply was ended at its second code block`. An answer that shows you two `js` samples is cut there too; the agent is told to write it again with another label. Text and other blocks, such as a `json` example, stay.
  - **What it costs.** With Claude the model mostly stops by itself, and the numbers are the provider's own. Otherwise JHarness closes the connection before the provider says what the reply took, and counts an estimate. With Claude the prompt is known and only the output is estimated, from the text: the cost shows with a `+`, as **at least** that much. For a model whose thinking isn't shown it can be far more. A server that doesn't say what the prompt took either gets an estimate of that too: the cost shows with a `~`, as **about** that much, which can be too high or too low. Some servers and gateways go on writing, and billing, after the connection was closed.
  - **A reply that is all thinking.** Thinking counts towards `maxTokens` (8,192 unless the profile says otherwise). When a reply reaches it without a word of text, the turn ends with `the reply reached maxTokens (8192) without text`. Set a higher `maxTokens` in that profile. `jharness log` shows how many tokens were thinking (`thinkingTokens`), where the provider says so.
  - **An answer that is cut off.** One that reaches `maxTokens` in the middle of its text is kept and the turn is `done`, with a dim line: `▸ the reply was cut off at maxTokens (8192)`. A subagent's report says it to the agent that waits for it.
- **Prompt cache.** Claude profiles mark the system prompt and the conversation so the next request reads them from Anthropic's cache, which is faster and costs less. `"promptCache": false` turns it off. Local servers cache on their own. Agents and sessions share what is the same for them, as long as they use the same model (see the table below). The cache lasts 5 minutes from its last use; after a longer pause the next request writes the whole conversation again. `"promptCacheTtl": "1h"` keeps it for an hour instead. A 1-hour write costs 2 times the input price against 1.25 times, so it pays off only when you often pause longer than five minutes between prompts; the default stays `"5m"`. The banner and `/model` show it (`prompt cache 1h`).

  | Part of the system prompt, in this order | Shared by |
  | --- | --- |
  | JHarness's own rules, the `api` and the examples: the largest part | Every agent, project and session of the same JHarness version |
  | Tools and MCP servers | The main agent, its subagents and other sessions with the same tools |
  | Instruction files, your `JHARNESS.md`, the workspace | The main agent and its subagents, until one of these changes |
  | Saved functions, skills, a custom agent's part and the note for subagents | Not marked by itself; each agent's later requests read it with the conversation |

- **Request and response bodies.** For debugging a cache miss, compaction, a server's odd reply or a cost that doesn't match the bill, `"logBodies": true` in a profile, or `jharness --log-model-bodies` for one run (every profile, and the System One reviewer), writes each model request and its raw response to `<session>.bodies.jsonl` beside the session log. It is off by default, and only your own `~/.jharness/settings.json` or the flag turns it on: a project's `logBodies` is ignored.
  - Each request is a line with its URL, headers and body as sent, written before it goes; its response is a line with the status, headers, time, the stream as received (SSE lines and all) and how it ended (`complete`, `closed` when JHarness ended the reply itself, `error` with the reason, `cancelled`). The provider's own lookups (Anthropic's model list, a local server's context) are there too.
  - `x-api-key`, `authorization`, cookies and any header whose name holds `key`, `token` or `secret` show `[redacted]`, and so do the profile's key, the reviewer's key and your git tokens wherever they appear, in a URL, a body or a stream, as written or JSON- or URL-escaped. A key the model repeats usually comes split across stream events: a key the stream carries whole within one content block, choice or tool call is cut from every event it spans, and a stream that ends in the first 4 or more characters of a key loses them. A partial key (the model shortens it), or one split across blocks, can remain. Keys shorter than 4 characters are only redacted in headers.
  - The file is yours alone (mode 0600). A body or stream over 8 MiB is cut (`truncated`, with its full size); the file stops at 256 MiB with one line saying so. The agent can't read it, and no process it starts can.
  - It holds your prompts, the files the agent read and the model's replies. Delete it once you are done debugging.
  - The start-up line `▸ model request and response bodies are logged to …` names it, `/model` marks the profile `bodies logged`, and `jharness log SESSION --bodies` shows each body under its event.
- **Cost.** Give a profile a `price` in US dollars per million tokens, from your provider's price list: `"price": {"input": 3, "output": 15}`, with `cacheRead` and `cacheWrite` if they differ. For Claude, the defaults are Anthropic's multiples of the input price: reads at 0.05 times on Opus and Sonnet 5.5 and 5.6, 0.025 times on Fable and Mythos 5.1 and later, and a tenth on other models; writes at 1.25 times for the 5-minute cache (`cacheWrite`, the price list's "5m cache writes") and 2 times for the 1-hour one (`cacheWrite1h`, its "1h cache writes"). Set each one you copy from the list; a set `cacheWrite` doesn't change the 1-hour default. JHarness ships no prices, since they change. Some models cost more once a request's prompt passes a size; list those prices in `tiers`, up to four, each with `above` (input tokens, rising, below `contextWindow`) and its own `input`, `output`, `cacheRead`, `cacheWrite` and `cacheWrite1h`. Claude Haiku 5.5 costs five times as much past 100,000 input tokens: `"price": {"input": 0.1, "output": 0.5, "tiers": [{"above": 100000, "input": 0.5, "output": 2.5}]}` (copy the numbers from the provider's price list; these are only the shape). The prompt's size counts cache reads and writes, and a request past `above` is priced at the tier as a whole, cached tokens included; its event says which with `priceTier`. The first request in a session that still passes a tier (its turn alone is larger, compaction failed, or the profile set `compactBelowTier: false`) prints `▸ this request passed the 100,000-token price tier; it costs the tier's price` once.

  | Key | Price list line | Default on Claude profiles |
  | --- | --- | --- |
  | `input` | Base input tokens | Required |
  | `output` | Output tokens | Required |
  | `cacheRead` | Cache hits and refreshes | 0.05, 0.025 or 0.1 × `input`, by model |
  | `cacheWrite` | 5m cache writes | 1.25 × `input` |
  | `cacheWrite1h` | 1h cache writes | 2 × `input` |

  On `openai-compatible` profiles each cache price defaults to `input`.

### Instruction files

The model reads your project's instruction files at the start of the session, in this order:

1. The files in `instructions`, by default `["AGENTS.md"]`.
2. The workspace's `JHARNESS.md`, always, last, so JHarness-specific notes win.
3. Your own `~/.jharness/JHARNESS.md`.

Each file is optional and goes in under a heading that names it, cut at 32 KB; the listed files take at most 64 KB together. `CLAUDE.md` and `README.md` aren't loaded unless you list them: the model reads the README when it needs to know what the project is, and follows links in the instruction files when they matter for the task. The project's files come from the repository, so the model is told they don't outrank you: your own file and your messages do. `.jharness/settings.json` is never shown to the model.

Give a profile its own list; it replaces the top-level list for that profile, and profiles without one use the top-level list:

```json
{
  "instructions": ["AGENTS.md"],
  "models": {
    "opus": { "provider": "anthropic", "model": "claude-opus-5-6", "instructions": ["CLAUDE.md"] },
    "local": { "provider": "openai-compatible", "baseUrl": "http://localhost:11434/v1", "model": "qwen2.5-coder:7b", "instructions": ["docs/LOCAL-MODEL.md"] }
  }
}
```

- **Paths.** Relative to the workspace and inside it, symlinks included; no `..`, no absolute paths, nothing under `.jharness/` or on the deny list; regular files up to 1 MiB. A refused entry is a warning at start (`instruction file ../x.md isn't read: …`), never a stop; a missing file is skipped. `/context` lists the files read, the missing and the refused.
- **Trust.** Your settings always set the lists; a project's `.jharness/settings.json` only when the project is trusted, also just a profile's list: `"models": {"opus": {"instructions": ["docs/OPUS.md"]}}`. The files themselves are read in untrusted projects too, as `JHARNESS.md` always was.
- **Switching.** `/model NAME` or the browser's model select to a profile with another list builds the system prompt again with its files and prints `instructions: AGENTS.md → CLAUDE.md`. The conversation is kept, but the next request reads only JHarness's own part and the tools from the prompt cache, once (nothing when the model changes too). A subagent on another profile (a custom agent's `model`, or `spawnAgent({model})`) gets that profile's files.
- **Rules as hooks.** A rule in these files is advice the model may forget. `/hook-from-rule` lists the files' rules, numbered; `/hook-from-rule N` (or `/hook-from-rule TEXT`) asks the model to write a hook for one, JHarness tests it, and you say whether to save it ([Hooks from rules](extensions.md#hooks-from-rules)).

#### Files in subfolders

In a monorepo, `web/AGENTS.md` and `api/AGENTS.md` load when the agent first works there (spec 165):

1. A call that reads, writes, stats, moves, deletes, lists or greps a path in a subfolder, or runs a tool with `folder`, marks that folder.
2. After that step, the agent gets the folder's files, and those of each folder between it and the root not yet looked at, root-most first: the names in `instructions` that have no `/` (so `AGENTS.md`, not `docs/LOCAL-MODEL.md`), then `JHARNESS.md`.
3. They come with the step's result under `# Instructions for web/ (web/AGENTS.md)`, with a note that they apply to that folder and don't outrank you. The system prompt isn't rebuilt, so the prompt cache is kept.
4. A dim line says so: `▸ instructions for web/: web/AGENTS.md (1,204 chars)`, and `instructions.loaded` records the folder, paths and sizes.

| Rule | What |
| --- | --- |
| Once | Each folder once per agent; a subagent has its own record and gets the files of the folders it touches, even ones main has |
| Already in the prompt | A file listed in `instructions` (`web/AGENTS.md`) or reached twice through a link isn't loaded again |
| Limits | The root files' path rules (inside the workspace after symlinks, no `.jharness/` or `.git/`, not on the deny list, regular files up to 1 MiB); 32 KB each; one agent's folder files take 64 KB together. A refused file is a warning line |
| `/clear` and compaction | The agent forgets them, so they load again on the next touch |
| `--resume`, `--fork` | Files already in the saved conversation aren't loaded again |
| Trust | Read in untrusted projects too, as the root files are |
| Off | `"folderInstructions": false`; an untrusted project may set only `false` |

`/context` lists the folder files main has (and those of the subagent you talk to), with the characters they take.

## The terminal UI

Run `jharness` in a project folder (or `--cwd DIR`). [What JHarness can do](../assets/guide.md) lists every command and option; `jharness --help` and `jharness COMMAND --help` show them with their actions, and `/help` lists the commands in the terminal UI.

- **Typing.** Enter sends; Shift+Enter, Alt+Enter or Ctrl-J starts a new line. `/` and Tab list the commands; after a command and a space, Tab lists its choices: event levels, profiles, subagent names, turns, `/network` subcommands and hosts. Tab offers only what starts with the text typed. `/quit`, `/q` and Ctrl-D leave. Ctrl-C clears the line, as in a shell: the dropped line stays above the prompt, ending in `^C`. At an empty prompt Ctrl-C says how to quit. Alt+Backspace (Option+Backspace on a Mac with Option as Meta) deletes a word and stops at `/`: on `/mode ask` it takes `ask`, then `mode`, then `/`, and a path goes one folder at a time. Ctrl-W does the same.
- **History.** Up, Down and Ctrl-R go through the messages you sent in this project. Each project keeps its own history in `~/.jharness/projects/<folder>/history` (mode 0600), the same folder name as its sessions, so a prompt from one project never shows in another.
- **Attaching files.** `@` and a path attaches a file or folder: `Why does @src/main/java/App.java fail?` Tab completes the path, and `@"a file.txt"` takes spaces. The contents, or the folder's listing, go with the prompt, and `▸ attached src/main/java/App.java (2,310 characters)` says so. The deny list applies. Big files are cut at 50,000 characters, and one prompt attaches at most a quarter of the context window. What can't be attached is named with the reason, `▸ not attached: @nope.txt: not found`; `-p` says it on stderr, and only counts those that the agent may not read.
- **The prompt stays live.** The agent's reply prints above the line you're typing, a whole line at a time. A message sent during a turn is queued (`▸ queued: …`) and goes when the turn ends; it shows then, as `> …` with the thin line under it, just above its reply. A notice that comes while a reply streams prints on a line of its own; the reply's unfinished line follows whole. Esc stops the turn, and a queued message goes next; a second Esc or Stop in the first second of its turn is taken for a double press and stops nothing.
- **What Esc stopped.** Esc says where the turn stood and what is left, in one or two lines: `Stopped while waiting to retry qwen3.5-9b-mlx (attempt 3 of 5).`, `Stopped while waiting for sonnet to answer.`, `Stopped while sonnet was answering; the partial reply is kept.` (the conversation keeps it), `Stopped step 2 while its code ran.`, `Stopped step 2 while mvn ran; mvn was stopped.`, `Stopped while a question waited for you (Allow writeFile: write a.txt (5 bytes)); it was denied.` or `Stopped while sub-1 worked; it was stopped too.` Then `Your message is kept: ↑ brings it back, Enter sends it again.` when the model hadn't answered, `The 2 file changes from this turn are kept; /undo reverts them.`, or `No files changed.` A git call that was stopped, or that ended before, is named when it may have changed files: `HEAD is on main, and files may be half changed: look at git status before you go on.` or `The agent's git switch may have changed files, which /undo doesn't revert.` The agent gets the same in the conversation. The browser's timeline shows the same notice.
- **Questions.** When the agent you're talking to needs your approval, the question takes the prompt at once; what you were typing comes back after you answer, with any keys you typed as it appeared or right after your answer, in order, as text: an Enter among them doesn't send. A dim line `Typed while it ran; Enter sends it.` shows above the prompt then. Nothing else prints between a question and its answer, and answers such as `y` stay out of the prompt's history. A question from an agent you aren't talking to waits, and `/answer` asks it. While any wait, a row above the status line says how many and who asks: `? 2 waiting: sub-2 (write a.txt (5 bytes)) · main (git commit)  /answer NAME`. A dumb terminal prints a line `▸ [sub-2] is waiting for you: …` instead.
  - **Long lines** in a question's diff or file are broken by JHarness: a row that begins with `>` goes on with the line above. No line of a file has that place, so none can pass for it.
- **Commands during a turn.** `/clear`, `/compact`, `/diff`, `/undo`, `/rewind`, `/switch NAME` and `/follow` can't run during the main agent's turn and say so: `/clear can't run during the main agent's turn; send it again when the turn ends, or Esc stops the turn now.` `/follow sub-N` of a foreground subagent the turn waits for works, and so do `/follow all` and `/follow main`. `/hook-from-rule` with a rule says the same; its list works at once. `/model NAME` is checked and queued: `/model opus will apply when this turn ends; Esc stops the turn now.`; it applies when the turn ends (`Now using opus.`), or after Esc (`Stopped while … Now using opus.`), and during a retry wait at once. The browser's buttons and model menu do the same. `/extensions reload` reloads plugins and the status line script at once, and models, MCP servers, tools and instruction files when the turn and the steps that other agents run now have ended; it names the agents it waits for. `/agents`, `/usage`, `/reviewer`, `/checks`, `/stop` and the others work at once.
- **Your commands and extensions.** Your slash commands are `/c-NAME` ([docs/extensions.md](extensions.md#slash-commands)), and the agent can write them for you. The agent saves code it will reuse as functions, which its later blocks call as `fn.NAME` ([docs/extensions.md](extensions.md#functions)). Skills are instructions for a kind of task that the agent reads when it needs them; `/s-NAME [ARGS]` asks it to use one ([docs/extensions.md](extensions.md#skills)). `/extensions` lists custom agents, commands, functions, skills, hooks, plugins, MCP servers and git tokens (keys and secret names, never a token), each kind under a heading, as a table as wide as the terminal with the names in yellow (custom agents with the model each runs on); `/extensions commands` lists one kind, and `/extensions functions show` shows one whole: its description, its path and its file as a code block `/copy N` copies. Each kind also says what changed on disk since it loaded and what picks it up; `/extensions reload` reloads plugins, model profiles and their keys, MCP servers, tools, instruction files and the status line script ([Changing extensions while running](extensions.md#changing-extensions-while-running)).
- **Steps.** A turn runs up to 100 code steps (`"agent": {"maxSteps": N}`, 1 to 500). Only a fenced block marked `js` or `javascript` runs. Code that lacks only its opening ```` ```js ```` line and ends with the closing one runs too, and its step line says so. For other code calling the `api` outside a `js` block, JHarness asks the model up to twice in a row to send it again (`▸ that code didn't run …`). If its last reply still holds such code, the turn ends with `no_action` instead of `done`, for a subagent too. So does one whose reply reached its token limit without text.
- **Events and thinking.** `/events LEVEL` (or `"ui": {"events": "LEVEL"}` for the start) sets how much of the event stream shows, with the same four levels as the browser view's **Events**; Tab offers them. Each event carries the `level` JHarness gives it (see [events](#sessions-logs-and-usage)), so both show the same events at each level.

  | Level | Shows |
  | --- | --- |
  | `none` | The replies and what needs you: questions, diffs of changed files (see **Changed files** below), todo lists, plans, failures and notices. No step lines, no code the agent runs (its `js` blocks) and no step errors. Other code blocks, such as a `json` example, still show; hidden blocks keep their numbers, so `/copy 4` still copies one |
  | `steps` | The default: also the agent's code blocks and the step lines (`▸ step 1: running 3 lines`, a subagent's start and end) |
  | `details` | Also each api call (`▸ api git: git status`), each permission decision (`▸ allowed: git status (read-only)`) and each foreground process (`▸ git status exited 0 in 15 ms`; a query that finds nothing, `▸ rg: nothing found in 13 ms`). What JHarness itself asks git around a call, such as which files are hidden, is one line at the call's end: `▸ git add: 15 checks, 190 ms`, with `, 1 failed` when one did |
  | `all` | Every event inline, each with its agent: `· [sub-2] model.completed {…}`, the agent cyan, the details dim and a failure's type red. JHarness's own git lookups stay one line; `jharness log` has each. Streamed chunks of a reply or of thinking aren't events there; a response's `thinkingChars` says how much the model thought |

  `/events` alone shows the level and the session log, which has everything at every level. `/thinking` (or `"ui": {"thinking": "show"}`) shows the model's thinking, dim, at any level.
- **Changed files.** `/diffs WORD` (or `"ui": {"diffs": "WORD"}` for the start) sets how much shows when the agent changes a file. Tab offers the words, `/diffs` alone says what is chosen, and it works during a turn too.

  | Word | When a file changes |
  | --- | --- |
  | `show` | The default: its diff |
  | `short` | One line: `▸ created src/app.ts (+12 −0)`, `▸ edited src/app.ts (+12 −3)`, `▸ deleted old.ts (+0 −40)` or `▸ moved a.ts to b.ts`, which ends in `, with edits` when a rename changed its text too. A file without a text diff, such as a picture, has no counts, and a diff over 200 lines says how many it left out: `(+150 −40, 340 more diff lines)` |
  | `hide` | Nothing |

  It holds at every `/events` level, in the main view and in `/follow`; `/events all` still prints each event whole, its diff too. A function that the agent saves in the project shows like a changed file. A question about a change always shows the full diff, and `/diff` and the session log keep everything. The command holds for the session and doesn't write the settings file; a project's own settings can't choose it. `-p` and the browser view don't change with it.
- **Layout.** On a real terminal JHarness clears the screen at start, so `JHarness in …` and `Session log: …` are the top lines. The input starts at the bottom and stays there, with a thin line above it and a status line under it. Once a sent message gets an answer, the same thin line stays under the message in the scrollback, setting it apart from the reply. Resizing the window keeps the conversation on the screen or in the scrollback, and questions, notices, errors and the output of slash commands wrap at word boundaries for the window's width. The status line looks like this: `claude (claude-opus-5-6) · 41% of 200K · main · ask · 1 running, 1 held · cache 77K read · $0.42 · turn 3 · shop (main)`. In a git repository the workspace item ends with the branch, `shop (main)`, or the short commit when HEAD is detached, `shop (3714d5d)`; a name over 32 characters ends in `…`. JHarness reads `.git/HEAD` itself (no `git` process), after each of the agent's git calls and every 2 seconds, so a `git switch` in another terminal shows too. The browser view's header shows the same branch. The status line names the agent the prompt talks to: `main`, or `sub-2` after `/switch sub-2`, or a custom agent's name, `jack`, for a subagent that runs as one (cut to 20 characters with `…`). `"ui": {"statusLine": false}` hides it, and a list such as `["model", "context", "turn"]` picks the items. After `/model NAME` the model and context items show the new model and its window at once. A `~/.jharness/statusline.js` script can write your own line ([docs/extensions.md](extensions.md#status-line-script)). Once main's turn has ended and it waits for subagents, the agents item says `waiting for 2 subagents` ([Subagents](#subagents)). While a main turn runs, the turn item counts: `turn 4 · waiting for the model 3s` from each request until the first word or thinking comes back, then `turn 4 · working 12s` since the turn began, so a model that streams no thinking still shows it has the message.
- **Waiting line.** While the agent you're talking to waits, an animated line above the status line says for what: `⠹ sonnet is thinking · 14s · Esc stops` until the reply starts streaming, `running code` while its JavaScript runs and `running mvn` while a build tool does, with the time each has taken; a failed request's retries, with a countdown (see Retries), then `trying sonnet again (attempt 3 of 5)`. It goes as soon as text appears, while a question waits for you, and when the turn ends; the prompt keeps taking your typing meanwhile. `"ui": {"waitingLine": false}` turns it off.
- **Plugin rows.** Each [plugin](extensions.md#plugins) with something to say gets a row under the input, `NAME · line`, at most `ui.pluginRows` (3; 1 in a window under 16 rows, none under 10); more read `+N more · /plugins`. They hide while a question is asked and take no keys. `/plugins` lists the plugins with their calls and actions; `/plugins NAME ACTION` picks one: a "send" action only fills the input, for you to edit and send. `/plugins off|on NAME` turns one off or on for the session; `/plugins reload` loads one added or changed since the start; `--no-plugins` loads none. The agent can write and repair plugins after your yes to the whole change ([docs/extensions.md](extensions.md#plugins)).
- **Dictation.** Ctrl+G starts recording from the microphone and Ctrl+G again stops it; local whisper.cpp turns the speech into English text, which goes into the prompt at the cursor for you to edit and send. Nothing is sent on its own, and the audio never leaves your machine. While it records, a red line above the status line says `● recording · 4s · Ctrl+G stops · Esc cancels`, then `⠹ transcribing · 2s`; Esc cancels either. Recordings stop by themselves after 5 minutes. While you speak, the text shows under that line a few seconds behind (spec 147): settled text in the normal color, the latest words dimmed (they may still change; text settles at each pause), the last three rows (one in a window under 16 rows, none under 8). When you stop, one last pass runs and the whole text goes into the prompt at the cursor; Esc drops it. The prompt keeps taking keys meanwhile. It needs two things once:

  ```
  brew install whisper-cpp                # macOS; on Linux, build whisper.cpp and put build/bin/whisper-cli on PATH
  jharness models pull whisper-base-en    # Whisper base.en, 148 MB, MIT
  ```

  **The key.** Set another with `ui.dictationKey` in `~/.jharness/settings.json`, such as `{"ui": {"dictationKey": "Ctrl+T"}}` (also written `ctrl-t`, `C-t` or `^T`). Only Ctrl+letter keys that nothing else uses can be chosen: today Ctrl+E, F, G, K, L, N, O, P, R, T, U, V, W and Y. The terminal's own keys (Ctrl+A and Ctrl+B, the prefixes of screen and tmux; Ctrl+C, D, H, I, J, M, Q, S, Z), Ctrl+X (the start of longer keys) and keys JHarness binds to something else are refused, as are function keys (macOS gives them to media keys, and terminals take F1, F10 and F11). The chosen key replaces the prompt's editing function on it (Ctrl+R's history search, for instance), and Ctrl+G then only beeps. A key that can't be used gives a warning at the start naming the allowed keys, and Ctrl+G stays. `/help` and the recording line name the key.

  JHarness records itself, through AudioQueue on macOS and ALSA on Linux, so no recorder is needed. The first time, macOS asks whether your terminal may use the microphone; if it may not, the recording is silence and JHarness says where to allow it (System Settings → Privacy & Security → Microphone). `whisper-cli` runs from `PATH` (not from the workspace) in the OS sandbox, with no network, on the CPU; base.en takes a few seconds for a minute of speech. The agent's code can't reach the microphone.

  **In the browser view** (the control link, spec 145) the microphone button next to Send dictates too, as does a key: Ctrl+Shift+Space, or Alt+Space on Linux (where Ctrl+Shift+Space often switches the input method). Click or tap it to start and again to stop, or hold it to talk and let go to stop. The browser records and sends the audio to your own JHarness only, which transcribes it with the same whisper.cpp and model; no cloud service hears it. While you speak, a strip above the message box shows the text a few seconds behind: settled text in the normal color, the latest words dimmed (they may still change; text settles at each pause). When you stop, the whole text goes into the message box at the cursor for you to edit and send; nothing is sent on its own. Esc cancels. The button turns red and counts the time while it records; recordings stop by themselves after 5 minutes. Problems show in the strip: whisper.cpp or the model missing (with the commands above), silence, or the microphone refused (allow it in the browser's site settings). Recording needs a secure page: the control link on the same computer (`http://127.0.0.1`) or through Tailscale Serve (`https://`, see [Remote access](#remote-access-through-tailscale)); on any other address the strip says so. To change the key, open **Settings** (the header's gear), click **Dictation key** and press the new keys; keys without Ctrl, Alt or Cmd, Esc, Enter with any modifier (Ctrl+Enter sends), the message box's moving and deleting keys, Ctrl or Cmd with a letter or digit (editing, the browser's own such as Ctrl+W and Ctrl+T, and on macOS the text fields' Ctrl+A, E, K) and others the browser or system keeps (Ctrl+Tab, Alt+Tab, Alt+F4, Cmd+Space) are refused with the reason, the same on every platform. **Default** puts it back. The key is remembered per browser. The watch link has no dictation.
- **Code blocks.** A code block shows between two dim lines, the top one numbered: `── code 3 · java ───`. Nothing goes to the left of the code, so selecting it with the mouse copies only code. Two or more empty blocks in a row show as one dim line with their number, here and in the browser, and have no numbers of their own.
- **Syntax highlighting.** Code blocks labelled `js`, `javascript`, `ts`, `typescript` (and `jsx`, `tsx`, `mjs`, `cjs`), `java`, `python` (`py`), `sh`, `bash`, `zsh`, `shell`, `json` or `diff` (`patch`) show keywords, strings, numbers, comments and function names in the theme's syntax colors, the rest in the reply text's color; the agent's own code is always `js`. Other languages and unlabelled blocks keep the code color. The default theme uses the terminal's own magenta, green, cyan, dim and blue. Only a block's first 20,000 characters are highlighted; the rest shows without highlighting. With `NO_COLOR` or a dumb terminal nothing changes.
- **Copying.** `/copy` puts the last reply's Markdown on the clipboard, `/copy 3` code block 3, and `/copy code` the last code block. Numbers count for the whole session; the last 200 blocks are kept, at most 1 MB together. It uses OSC 52, which reaches your own clipboard over SSH too. iTerm2 (allow clipboard access in its settings), WezTerm, kitty, Ghostty, Alacritty, foot and Windows Terminal accept it; xterm needs `allowWindowOps`, and tmux `set -g set-clipboard on`.
- **Colors.** `NO_COLOR=1` turns them off. `/theme` picks a color theme; see [Themes](#themes).
- **Command colors.** The slash commands' answers use the theme's roles (spec 195): titles and labels (`Commands:`, `Mode:`) in the heading color; names and current values (a `/help` row's command, the profile, the mode) in the code color; notes and "nothing to do" dim; what was done (`Cleared …`, `Undid turn 1.`, `Stopped sub-1.`) in the step color; what wasn't (a usage line, `sub-1 isn't running`, a command that waits for the turn) in the warning color; failures in the error color. `/diff` is colored as a turn's diffs. `/context` shows the token count in the warning color once it reaches the point where automatic compaction starts for the window (`compactAt`), whether compaction is on or off. With `NO_COLOR` or a dumb terminal the text is the same, without color.
- **States in the commands' answers.** `/agents`, `/checks`, `/lsp`, `/network`, `/plugins`, `/processes`, `/reviewer`, `/usage` and `/view` use the same roles (specs 243 and 259):

  | Color | What has it |
  | --- | --- |
  | step | what is on, ready or running, a subagent too; a check that passed; `allow`; a plugin's call that was ok |
  | dim | what is off or stopped on purpose, starting or loading; a subagent that is done, and OPEN's `idle` and `closed`; `exited (0)`; `not run yet`; `none` and a count of 0; a line of `/network` that decides nothing, such as an `allow` of a project you don't trust or a `default` that another file's replaces |
  | warning | `ask`; a program that isn't on PATH; checks, language servers or the reviewer's scores off for this session; a plugin or subagent that waits for you; what anyone with the control link of `/view` can do |
  | error | a check that failed; `deny`; another exit code than 0; a language server off after crashes; a plugin that failed and its refused calls; a subagent that ended with `error`, `no_action` (its code didn't run, or its reply had no text at the token limit) or `max_steps` (out of steps); refused and failed reviews |

Shift+Enter works in terminals that report it (xterm's `modifyOtherKeys`, or CSI u). Where it sends a plain Enter, map it to Alt+Enter (`ESC` then `CR`):

| Terminal | Mapping |
| --- | --- |
| VS Code | In `keybindings.json`: `{"key": "shift+enter", "command": "workbench.action.terminal.sendSequence", "args": {"text": "\u001b\r"}, "when": "terminalFocus"}` |
| kitty | In `kitty.conf`: `map shift+enter send_text all \x1b\r` |
| iTerm2 | Settings → Profiles → Keys → Key Mappings: add Shift+Enter, action "Send Hex Code", `0x1b 0x0d` |

### Themes

Sixteen themes besides the default, for the terminal UI and the browser view (specs 121 and 198, D-155):

| Theme | Kind | From |
| --- | --- | --- |
| `default` | the terminal's own colors | JHarness |
| `dracula` | dark | [Dracula](https://draculatheme.com/spec) |
| `night-owl` | dark | [Night Owl](https://github.com/sdras/night-owl-vscode-theme) |
| `catppuccin-mocha` | dark | [Catppuccin](https://github.com/catppuccin/palette) Mocha |
| `synthwave-84` | dark | [SynthWave '84](https://github.com/robb0wen/synthwave-vscode) by Robb Owen |
| `vue-high-contrast` | dark | [Vue Theme](https://github.com/mariorodeghiero/vue-theme-vscode) High Contrast by Mário Rodeghiero |
| `slack-dark-mode` | dark | [Slack Theme](https://github.com/felipemendes/slack-theme) Dark Mode by Felipe Mendes |
| `solarized-dark` | dark | [Solarized](https://ethanschoonover.com/solarized/) Dark, as in [Solarized Dark+](https://github.com/ryanolsonx/vscode-solarized-theme) by Ryan Olson |
| `darcula-darker` | dark | Darcula Darker from Best Themes Redefined by Lakshit Somani (`lakshits11.best-themes-redefined` on the VS Code Marketplace), after JetBrains' Darcula |
| `poimandres` | dark | [Poimandres](https://github.com/drcmda/poimandres-theme) by drcmda |
| `catppuccin-latte` | light | [Catppuccin](https://github.com/catppuccin/palette) Latte |
| `ayu-light` | light | [ayu](https://github.com/ayu-theme/ayu-colors) Light |
| `solarized-light` | light | [Solarized](https://ethanschoonover.com/solarized/) Light |
| `powershell-ise` | light | PowerShell ISE from Microsoft's [PowerShell extension for VS Code](https://github.com/PowerShell/vscode-powershell) |
| `github-light` | light | GitHub Light from GitHub's VS Code theme, [github-vscode-theme](https://github.com/primer/github-vscode-theme) (by Primer, GitHub's design system) |
| `gruvbox-material-light` | light | [Gruvbox Material](https://github.com/sainnhe/gruvbox-material-vscode) Light by sainnhe |
| `firefox-light` | light | Firefox Light from [Firefox Theme](https://github.com/eronh/firefox-theme-vscode) by Heron |

PowerShell ISE and GitHub Light are their makers' own VS Code themes. Slack Theme Dark Mode, Firefox Light and Darcula Darker are made by others and named after a product; they are not made by or affiliated with Slack, Mozilla or JetBrains.

- **Choosing.** `/theme` lists the themes, yours too, with the current one marked; `/theme NAME` (Tab completes it) switches at once and saves `"ui": {"theme": "NAME"}` in `~/.jharness/settings.json`, which keeps the file's other keys and is written again with two-space indents. A project's trusted settings can set `ui.theme` too.
- **The terminal.** A theme colors reply text, headings, code, step lines, the thin lines, diffs, errors, the status line, the waiting line and dictation's line. With `COLORTERM=truecolor` (or `24bit`) the colors are exact; otherwise each is the nearest of xterm's 256 colors. `NO_COLOR` and dumb terminals stay without color. A terminal program can't change its window's background, so pick a light theme for a light terminal background and a dark one for a dark background; the default theme suits either.
- **Switching in the terminal.** JHarness never sets the terminal's background (D-155): the background is your terminal app's, so after `/theme` set its profile to match, light or dark. A switch colors what JHarness prints from then on; lines already on screen and in the scrollback keep the old colors, since a program can't recolor text it already printed. The browser view restyles the whole page at once.
- **The browser view.** **Theme** in the page's **Settings** (the header's gear) starts at *terminal's*: the page follows `ui.theme` and `/theme`, on the watch link too. Another choice holds for that browser only. The default theme follows the system's light or dark setting. Code blocks are highlighted as in the terminal, in the theme's syntax colors; the default theme's are GitHub's light and dark syntax colors ([github-vscode-theme](https://github.com/primer/github-vscode-theme), MIT).
- **Font, size and line spacing.** The browser view's **Settings** also has **Font** (System, Helvetica / Arial, Georgia, Verdana, Monospace), **Size** (Small to Largest) and **Line spacing** (Compact, Normal, Relaxed). Fonts are your system's; nothing is downloaded. Code stays monospace and follows the size and spacing. Each choice holds for that browser, on the watch and control links alike; the defaults are System, Medium and Normal.
- **Syntax colors.** Each built-in theme's `keyword`, `string`, `number`, `comment` and `function` colors come from its published syntax colors, and each is at least 3:1 on the theme's background and code background; a test checks it. A few are darkened (light themes) or lightened (dark themes) just enough to reach 3:1, and the theme file names the original:

  | Theme | keyword | string | number | comment | function |
  | --- | --- | --- | --- | --- | --- |
  | `dracula` | `#ff79c6` | `#f1fa8c` | `#ffb86c` | `#6272a4` | `#50fa7b` |
  | `night-owl` | `#c792ea` | `#ecc48d` | `#f78c6c` | `#637777` | `#82aaff` |
  | `catppuccin-mocha` | `#cba6f7` | `#a6e3a1` | `#fab387` | `#9399b2` | `#89b4fa` |
  | `synthwave-84` | `#fede5d` | `#ff8b39` | `#f97e72` | `#848bbd` | `#36f9f6` |
  | `vue-high-contrast` | `#ff0e56` | `#00b7ff` | `#ff5622` | `#9e9e9e` | `#09cbdd` |
  | `slack-dark-mode` | `#569cd6` | `#ce9178` | `#b5cea8` | `#6a9955` | `#dcdcaa` |
  | `solarized-dark` | `#859900` | `#2aa198` | `#2aa198` | `#6a7d83` (from `#586e75`) | `#268bd2` |
  | `darcula-darker` | `#cc7832` | `#6a8759` | `#6897bb` | `#808080` | `#ffc66d` |
  | `poimandres` | `#91b4d5` | `#5de4c7` | `#5de4c7` | `#767c9d` | `#add7ff` |
  | `catppuccin-latte` | `#8839ef` | `#3d9829` (from `#40a02b`) | `#e2590a` (from `#fe640b`) | `#7c7f93` | `#1e66f5` |
  | `ayu-light` | `#d06e2a` (from `#fa8532`) | `#6f9500` (from `#86b300`) | `#9e76c6` (from `#a37acc`) | `#87888a` (from `#adaeb1`) | `#b57e00` (from `#eba400`) |
  | `solarized-light` | `#7a8d00` (from `#859900`) | `#27948c` (from `#2aa198`) | `#d33682` | `#7b8787` (from `#93a1a1`) | `#268bd2` |
  | `powershell-ise` | `#00008b` | `#8b0000` | `#800080` | `#006400` | `#0000ff` |
  | `github-light` | `#d73a49` | `#032f62` | `#005cc5` | `#6a737d` | `#6f42c1` |
  | `gruvbox-material-light` | `#c14a4a` | `#b47109` | `#945e80` | `#908172` (from `#928374`) | `#6c782e` |
  | `firefox-light` | `#dd00a9` | `#003eaa` | `#003eaa` | `#909090` (from `#939393`) | `#058b00` |
- **Contrast.** Body text meets WCAG AA (4.5:1) on each theme's background and on its card (the browser view's code blocks, message box and menu selects); a test checks both. Solarized Light's text is its `base01` darkened just enough to reach 4.5:1 on `base2` (`#576c73` from `#586e75`), since its usual `base00` is 4.1:1 on `base3`; Solarized Dark's `base0` is lightened the same way (`#8b9b9d` from `#839496`). Other colors (dim text, code, diffs) keep the theme's own values and are at least 2:1: on Ayu Light and Solarized Light some are near 2.5:1. Firefox Light's warning yellow (`#ffbf00`) is darkened to 2:1, and its diff green is the theme's `#1f971b`, as its own `#86de74` is under 2:1. Where a theme's file has no color for a role (a code background, say), another of its own colors stands in; the file's `source` says which.
- **Your own themes.** Put `NAME.json` in `~/.jharness/themes/` (a project can't add themes). It names the theme, says `dark` or `light`, and gives colors as `#rrggbb` for any of the roles below; the others come from `base`, a built-in theme, or else from `dracula` (dark) or `catppuccin-latte` (light):

  ```json
  {
    "name": "midnight",
    "title": "Midnight",
    "kind": "dark",
    "base": "catppuccin-mocha",
    "colors": {
      "background": "#101418",
      "text": "#e6e1cf",
      "dim": "#6c7380",
      "step": "#95e6cb",
      "heading": "#59c2ff",
      "code": "#ffb454",
      "added": "#aad94c",
      "removed": "#f07178",
      "error": "#f07178",
      "warning": "#ffb454",
      "line": "#1f2430",
      "card": "#0b0e14"
    }
  }
  ```

  | Role | Terminal | Browser view |
  | --- | --- | --- |
  | `background` | not used: the terminal keeps its own | page background |
  | `text` | reply text | text |
  | `dim` | thin lines, code fences, thinking, status line | quiet text |
  | `step` | step lines, list bullets, diff hunks, the waiting line's spinner | — |
  | `heading` | headings | links, the prompt's `>`, the Send button |
  | `code` | code blocks, inline code, a table's first column | inline code |
  | `added`, `removed` | diff lines | diff lines |
  | `error` | errors, dictation's mark | — |
  | `warning` | the waiting questions' row | questions' border |
  | `line`, `card` | — | borders; code and panel background |
  | `keyword`, `string`, `number`, `comment`, `function` | highlighted code | highlighted code |

  The five syntax roles are optional. A theme with a `base` takes the base's syntax colors for those it leaves out. Without a `base`, each takes one of the theme's own roles, so code matches the rest of it: `keyword` the `step` color, `string` `added`, `number` `warning`, `comment` `dim` and `function` `heading`.

  The name is lower-case letters, digits and dashes and matches the file's name; a built-in theme's name can't be reused. Unknown keys and anything but `#rrggbb` are refused. `/theme` names each file it can't use and why, and a broken or missing theme at start falls back to the default with a notice; the session still starts. A theme whose text is under 4.5:1 on its background still loads, with a warning.
- **Credits.** The built-in palettes are the themes' published colors, each under the MIT License: Dracula, Copyright (c) 2023 Dracula Theme; Night Owl, Copyright (c) 2018 Sarah Drasner; Catppuccin, Copyright (c) 2021 Catppuccin; ayu, Copyright (c) Konstantin Pschera; Solarized, Copyright (c) 2011 Ethan Schoonover; Solarized Light's syntax colors as in Visual Studio Code's theme, Copyright (c) Microsoft Corporation; the browser view's default syntax colors from GitHub's VS Code theme, Copyright (c) 2020 Primer. Added in spec 198, each from its VS Code theme's published JSON, each under the MIT License: SynthWave '84, Copyright (c) 2019 Robb Owen; Vue Theme, Copyright (c) 2018 Mário Antônio do Amaral Rodeghiero; Slack Theme, Copyright (c) 2017 Felipe Mendes; Solarized Dark+, Copyright (c) 2018 Ryan Olson; Best Themes Redefined, Copyright (c) 2024 Lakshit Somani; Poimandres, Copyright (c) 2023 drcmda; Microsoft's PowerShell extension's ISE theme, Copyright (c) Microsoft Corporation; GitHub's github-vscode-theme, Copyright (c) 2020 Primer; Gruvbox Material, Copyright (c) 2020 sainnhe; Firefox Theme, Copyright (c) 2018 Firefox Theme. Each file in `assets/themes/` names its source. The copyright notices and the MIT License's text are in [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md), which the release archives carry too, with the libraries in the binaries and their licenses (spec 199).

## Permissions and trust

Reads never ask. Changes ask according to the permission mode, set with `"permissions": {"mode": ...}`, `--mode`, `/mode NAME` or Shift+Tab:

| Mode | Edits and file deletes | Folder deletes, git writes, builds, HTTP writes, MCP calls |
| --- | --- | --- |
| `ask` (default) | Ask | Ask |
| `accept-edits` | Allowed | Ask |
| `plan` | Refused | Refused |
| `auto` | Allowed | Allowed |

- **Answers.** Each question offers yes, no and always. "Always" saves a rule for this project in `~/.jharness/projects/`, such as a folder, a git operation, a tool operation or `POST api.example.com`. With the action reviewer on, a saved rule also answers before the reviewer's model, in every mode: "always" to a reviewer's question means the next matching change doesn't ask again. The reviewer's rule checks still ask (see [MCP servers and the reviewer](#mcp-servers-and-the-reviewer)).
- **Switching.** `/mode` shows the mode and `/mode NAME` switches at once, even during a turn; `/mode auto` asks you first. Shift+Tab on the prompt cycles `ask`, `accept-edits` and `plan`, keeping what you typed; `auto` is left out, so a stray key can't turn every question off. The status line shows the mode, and the agent is told about the change with your next message; `api.mode()` tells it too.
- **Subagents.** `api.spawnAgent({task, mode: "plan"})` starts a subagent in a stricter mode, for example a read-only helper that never asks you anything. It runs in the stricter of its mode and yours, checked at each call, so it is never looser than your mode and a switch to `plan` stops its changes too. `/agents` shows each one's mode.
- **Plan mode.** `/mode plan` or Shift+Tab turns it on: the agent reads but every change is refused, and the status line shows `plan`. When it has a plan it calls `api.proposePlan`, which shows the plan and asks whether to carry it out; yes turns plan mode off. The agent's todo list shows as it changes and with `/todos`; `/todos sub-2` shows a subagent's. `/todos [AGENT] add TEXT`, `done N` and `remove N` change a list, and that agent is told with its next code result, or at its next turn.
- **Trust.** The first time you open a folder in the UI, JHarness asks whether you trust it, and lists the tools, hooks and plugins the project defines. The answer is kept in `~/.jharness/trusted.json`; `-p` never asks and treats a folder not marked trusted as untrusted. A trusted project's `.jharness/settings.json` may loosen settings (permission mode, sandbox limits, mounts, models) and its tools, hooks, commands, agents and plugins load. Trust covers what the project adds later: a plugin, hook or skill added after you trusted it loads at the next start without a new question, and a plugin also at `/plugins reload`. An untrusted project can only make JHarness stricter: its deny globs, `plan` mode, `offline: true`, `folderInstructions: false` and network `deny` lines count, nothing else. When the folder you open is your home folder, its `.jharness` is your own `~/.jharness`, not a project's: it is read once, as yours, and something saved there "for the project" is saved for every project, which the question says.
- **Real files only.** A project's configuration loads only from a real `.jharness` folder with real files and folders in it (D-263). When `.jharness`, a file or folder in it, or an agent's, skill's or plugin's own folder or file is a link, it doesn't load, wherever the link leads; of a linked `settings.json` only `files.deny`, a permission mode stricter than yours, `"offline": true` and `"folderInstructions": false` count, and of a linked `network.rules` only `deny` lines and a `default` stricter than your general one; nothing else in them does, stricter limits (`sandbox`, `agent`) included. If such a file leads to something that isn't a regular file, or is too large (`settings.json` over 8 MB, `network.rules` over 128 KB), JHarness doesn't start and names it. A linked agent or tool doesn't replace your own of the same name. A notice at start names the links: replace each with the real file or folder. On Linux, JHarness runs no process in a project whose `.jharness` folder itself is a link. Your own `~/.jharness` may be a link, such as a dotfile manager's.
- **`.jharness` folders further down.** The agent can't write, edit, move or delete anything in a `.jharness` folder anywhere in the workspace, since a folder below may be a project of its own that you trust. A folder that holds one can't be deleted by the agent either, unless it is or lies in a real `node_modules` or `target` folder. A build or another process can still write a `.jharness` folder below the workspace's own, and `api.git` `clone` makes the new folder with whatever the repository holds: look at such a folder's `.jharness` before you open it as a project you trusted earlier.
- **Git hooks and git settings.** The agent can't write in `.git/`, but a build, a test or another process can write anything in the workspace, `.git/hooks` and `.git/config` too. JHarness's own git runs no hooks and ignores such settings; yours, in your own terminal, uses them. After a process ran that you don't trust, look at both before you use git there.
- **Only yours.** A project can never set `git` credentials, `mcp` servers, the `reviewer` or `ui.diffs` (how much of a changed file shows), even when trusted.
- **Protected files.** What the lines of `~/.jharness/protected-files` name can't be read, written or listed by the agent, never reaches the model, and is hidden from builds and other processes. The file is yours: the first start writes it with the list that JHarness ships, and you may add, change and take out lines (D-318).

  ```
  # Settings that may hold secrets
  .env
  .env.*

  # Examples of them, which are meant to be committed
  !.env.example
  !.env.sample
  !.env.template
  ```

  - **Lines.** One glob a line, read as the globs of the deny list below. A line that begins with `#` is a comment; one behind a glob isn't allowed (write `\#` for a `#` that begins a name, `\!` for a `!`). A file may have 1,000 globs.
  - **Exceptions.** `!` opens again what a line above it protects: the last line that matches decides, so an exception goes below the line that protects its file. To open one file or folder of a project, write `!/` and its path from the top of the project into the project's own file, `~/.jharness/projects/PROJECT/protected-files`:

    | Lines in the project's own file | Open, in that project alone |
    | --- | --- |
    | `!/conf/dev.pem` | That file |
    | `!/secrets` | The folder `secrets` at the top, and no other of that name; what other lines protect in it, such as a `*.pem`, stays protected |
    | `!/secrets`, `/secrets/*`, `!/secrets/a` | Only `a` in that folder |

    The messages name that file. It may not exist yet: a plain file with that one line is enough, and its lines come after all general ones. In `~/.jharness/protected-files` the same line counts in every project, so `!/secrets` there opens the top folder `secrets` of each. In a mounted folder the path counts from that folder's top, and the same line counts in the project and in every mount. A line such as `secrets/**` or `*` protects each file by itself: below it one opens only with a line for each protected folder down to it and one for the file, `!/secrets` and `!/secrets/a`. Leave the lines that protect as they are: made narrower they protect less everywhere. Without a `/` an exception counts at every level: `!secrets` opens everything of that name, as `!.env.example` is meant to. Apart from the `/` at the start an exception matches only as it is written, on Linux in that letter case only, and one that ends with `/` opens nothing. JHarness tells you of one of yours that can't open anything, at a start once for the same words; it can't tell for one with stars in it that stands too high.
  - **For one project.** Lines in `~/.jharness/projects/PROJECT/protected-files` count after the general ones, in that project alone. `/extensions reload` tells you its path, also when there is no such file yet; make it with your editor. A repository can't open anything: no file in it is read for this, and its `files.deny` only adds.
  - **During a session.** Type `/extensions reload` after a change. One line says how many patterns came from which file, and the agent hears that the list changed. When a file is broken, the list stays as it was and the line says why. Programs that run already, such as servers, keep what they saw when they started; start them again after you protect more.
  - **When a file is refused**, you hear once for each line which one it was, and how to open the file, or the folder when the line protects a whole one: `A file was refused because of line 27 of ~/.jharness/protected-files. To open it in this project, add to ~/.jharness/projects/home-me-shop-1a2b3c4/protected-files: "!/" and its path from the top of the project, such as !/conf/dev.pem. Then type /extensions reload.` After a reload that changed the list you hear it anew.
  - **Always protected**, whatever the files say: `.git/` internals, model body logs (`*.bodies.jsonl`), `~/.jharness`, the credential files in your home, and what `files.deny` names.
  - **A mistake stops the start.** A line that isn't a valid glob is named with its file and number. So is a file that others can write, with its folder, or that isn't a plain file. A link to one is followed: keep the file it leads to out of folders that the agent works in, or it can change the list for your next start. The same holds for `settings.json`.
  - **Updates.** A file that you never changed is replaced by a newer JHarness's, and the start says so. One that you changed is left alone; the start tells you once which shipped lines it lacks. Without the file the shipped list counts.
- **The deny list** is all that is protected: those lines, what is always protected, and the globs that `"files": {"deny": [...]}` in your settings or a project's adds. These are read much as in `.gitignore` (D-255), and no line opens what they name:

  | Glob | Denies |
  | --- | --- |
  | `vault`, `vault/`, `**/vault` | `vault` at every level |
  | `/vault`, `./vault` | `vault` at the top of the workspace or a mount only |
  | `a/vault`, `a/vault/` | `a/vault`, from the top |
  | `a/*` | everything in `a` |
  | `a/vault/**` | `a/vault` at every level (`b/a/vault` too) |

  - A folder a glob names is denied with everything in it. A trailing `/` also denies a file of that name, so `*/` and `**/` deny everything, as `**` does. In `files.deny`, `!` and comments aren't supported. `a/**/b` doesn't match `a/b`, and `a**b` also matches `a/x/b`. Write `[!x]`, not `[^x]`, for "not x". Braces can't be nested. A glob that isn't valid (`{a,b`, `[z`, `*.{key,{pem,crt}}`), a project's too, stops the start with the file, the key and the glob, whether or not you trust the project: leaving it out would deny less than the list says.
  - Globs match names in any case, on Linux too (D-317): `.ENV` is `.env`, `paßwords` is `passwords`, `conﬁg` is `config`. So `secrets` also hides a source folder `src/Secrets`, and `[A-Z]*` every name that starts with a letter; `[!a-z]*` hides `TOKENS` too, as it does with case kept. To hide less, give the folder's path: `/secrets` hides only the one at the top. A tool's `reads` counts case on Linux: `.env` doesn't give back `.ENV`. A name that exists on disk is also checked as the file system spells it; other names that a file system takes as equal are not matched yet.
  - **Build folders.** In a real folder named exactly `node_modules` or `target` inside the workspace (not a link, spelled as stored) deny-listed files are ordinary files to the agent, as to every process (D-249, D-251): it reads, writes, edits, moves and deletes them, `api.deleteFolder` deletes the folder with them, and `api.git` shows them. A glob that reaches into such a folder (`target/*.key`, `target/classes`) hides nothing there. A build folder that `files.deny` names, or one inside a folder it names, stays denied, and `~/.jharness` and the home's credential files stay hidden there too.
  - **Paths into build folders.** A call is refused if its path matches the deny list outside such a folder in either form, as given or where it really is; a path given with `..`, through a link or in another spelling (`TARGET` for `target` on macOS) counts as outside. So `lnk/s.key` is refused when `lnk` is a link to `target`, but a link with a harmless name (`pub.txt` to `target/s.key`) opens the file. A deny-listed link (`certs/prod.key`) that leads into such a folder is refused itself, and hides nothing there.
  - **Links.** A deny-listed link and the file it leads to are one. When `.env` is a link to `config/dev.env`, `config/dev.env` is as hidden as `.env`: from the agent's calls, searches, git's output and `@` mentions, and from processes. So is each link on the way, and a whole folder when the link leads to one.
    - You hear of it the first time it makes a difference: `config/dev.env is hidden from the agent and from processes: the deny-listed link .env leads to it.` The agent isn't told which link it is.
    - The file stays hidden until you start JHarness again, also when the link is removed or leads elsewhere by then. To keep it hidden without the link, add `config/dev.env` to `files.deny`. To open it, rename the link so that no glob matches it, and start JHarness again; or open the link in `protected-files`, then `/extensions reload`.
    - A link hides nothing when it leads to the workspace, to your home, to a folder that holds one of them, to a whole folder of the system's programs or libraries (such as `/usr`, `/usr/bin` or `/nix/store`), to the system's certificates (such as `/etc/ssl/certs`), to a device such as `/dev/null`, or into a real `node_modules` or `target` folder. Nor does one that is denied only because its folder is: with `vault/` in `files.deny`, `vault/readme` doesn't hide the `README.md` it leads to.
    - JHarness looks for such links when a session opens, at the start of a turn, and before the first call after a build, a git call that changes files, `/undo` or `/rewind`. In a workspace whose search takes over half a second, one that you make by hand counts from the next of the others on. One that a process in the background makes counts from the next turn on, or from the process's end. Links inside mounted folders, and links that are only in git's history, aren't looked at.
    - A hard link is a file of its own: a second name for `server.key` that no glob matches, such as `copy.txt`, is open to the agent and to processes. Add it to `files.deny` too.
  - **Searches in build folders.** `api.listFiles` and `api.grep` show those files when their `path` is the folder or lies in it, apart from the search engine's own dotfile and ignore rules, which differ between `rg` and the built-in search. A search from above, or with a `path` that counts as outside, may or may not show them: search the build folder itself, or open the file by name.
- **JHarness's own folder.** Nothing in `~/.jharness` (settings, keys, logs, sessions) can be read, listed, written, staged, deleted or moved by the agent, whatever the workspace is: the home, a folder above it and `/` included, through a link, in any letter case, and on macOS by either path it shows a folder at (`/Users/me` and `/System/Volumes/Data/Users/me`). A folder that holds it can't be staged, deleted or moved either, so at the home `git add .` is refused and the agent names the files instead; it can't be mounted, and child processes see it empty. `@` mentions of it are refused too. On Linux, if `~/.jharness` is a link (a dotfile manager's) and the workspace holds it, JHarness runs no processes and says so: make it a real folder or start in a project folder. Copies git keeps of files you track there are left out of git output too (below).
- **Credential files in the home.** The files and folders other tools keep their logins in (`~/.ssh`, `~/.aws`, `~/.netrc`, `~/.git-credentials`, `~/.config/gh` and the rest of the list child processes can't read) are hidden like the deny list when the workspace or a mount reaches them: the home as the workspace, a folder above it, a mounted home, through a link and in any spelling the file system may take for the same name (letter case, `ſ` for `s`). On macOS either path of a folder counts, and the list has `~/Library/Keychains` too. A folder that holds one can't be staged or deleted (`git add .config` is refused). A project's own `.netrc` elsewhere is an ordinary file.
- **Git output.** `api.git` status, diff and show leave out every file the agent can't read (the deny list, `~/.jharness` and the home's credential files; deny-listed files in a real `node_modules` or `target` folder show, D-251), renames into or out of them included; a rename shows only its visible side. `rev` names commits, and `show REV:PATH` (`HEAD:src/App.java`, `HEAD:` for the top folder) shows a file or folder at a commit unless the path is hidden; a file or folder by its hash is refused. A commit whose only changes are hidden shows its header. commit, switch and pull leave hidden files out of the files they name; add and restore leave them alone ([git](#git)). A call git can't leave a hidden file out of (a folder name that isn't UTF-8) is refused. Commit messages aren't changed (D-250).
  - **What git and a server say**, in a result or a refusal, is checked line by line. A line that names a hidden file, or a path through a hidden folder, is replaced: `fatal: (a line about a file hidden from the agent)`. The others stay, so the agent can read why git failed. A remote whose address is a hidden folder of yours is `a place hidden from the agent`. Branches, the remote's address and what the request itself named stay as they are.
  - Very long messages, a server's say, are checked from the end as far as the call's time and a limit allow; the lines left over aren't shown, and their number is.
  - A name may still show in rare cases: one right behind a letter of a script without spaces (`文件.env`), one that is only in git's history and was hidden by a link, and the file that a denied link leads to, in git's words about the very `pull` or `switch` that brings the link. The file's text doesn't show there. A branch named like a hidden file can cost you a line of a server's.
- **Mounts.** `"files": {"mounts": ["/abs/path"]}` lets the agent read folders outside the workspace, never change them.
  - `/mount PATH` adds one at once, with no restart. Tab offers folders: after `/mount ` the folders next to the project, `~/` and `/`; after `~/` or `/`, the folders there, and Tab again goes into the one chosen. Hidden folders show once you type a dot. It's saved in the project's `.jharness/settings.json`; in a project you haven't trusted, or whose `.jharness` or `settings.json` is a link, it lasts this session. In your home folder it's saved for every project. When it can't be saved, it lasts this session and says why.
  - `--user` saves it in `~/.jharness/settings.json` for every project; `--session` keeps it for this session only.
  - `/mount` lists them, and `/unmount PATH` removes one now and from the settings that hold it.
  - `/` itself, your home folder (or a folder that holds it), `~/.jharness`, a credential folder such as `~/.ssh` or `~/Library/Keychains`, and folders inside the workspace can't be mounted with `/mount`, by either of a folder's two paths on macOS.
  - In the settings, `files.mounts` refuses `/`, your home folder and a folder that holds it, through a link too: such a folder isn't mounted, JHarness says so at each start and mounts the others, and `/unmount PATH` takes the entry out.
  - macOS shows what is on its data volume at two paths, such as `/Users/me/src` and `/System/Volumes/Data/Users/me/src`. JHarness takes both, treats them as one folder and shows the short one, for the workspace (`--cwd`) too: trust, the session logs and saved approvals are the same by both.
  - A path that starts with one of the names macOS keeps for itself at the top of the disk is refused everywhere, `--cwd` and `--home` included: give the plain path.
  - When the agent needs a folder outside, `api.requestMount({path, reason})` asks you first, every time, and adds it only after your yes.
- **Headless.** With `-p`, anything left to ask is denied, with the reason that no one could answer; the result lists it. Changes to your setup, such as a new agent, command, skill or plugin, always ask, so no saved rule or mode answers those.

## Files, undo and clear

- **Reads.** `api.readFile` reads whole UTF-8 files up to 1 MB, or a part: `{fromLine, lines}` or `{offset, length}`. `api.readBytes` reads any file, binary too, as base64, hex or text in a charset, at most 1 MB per call.
- **Writes and deletes.** `api.writeFile`, `api.editFile`, `api.deleteFile` and `api.moveFile` are edits; a move needs both paths (to change only the letter case of a name on a disk that ignores case, as macOS's does, the agent moves the file to another name first, then to the new one), and an "always" for one saves no rule, so the next move asks again. `api.deleteFolder` always asks, even in `accept-edits`, unless you answered "always" for that folder or the mode is `auto`; the question says how many files go and lists the first 20. JHarness refuses, even if you approve:
  - the workspace itself, `.git`, `.jharness` (at any depth) and mounted folders;
  - paths outside the workspace and files on the deny list;
  - folders holding a denied file, a link, a file over 10 MB, more than 1,000 files or more than 10,000 folders.
- **Undo.** Every changed or deleted file is saved first. `/diff` shows the last turn's changes (a file that isn't UTF-8 text, such as an image, is named without a diff; and it says so when git may have changed other files, such as with `switch`), `/undo` restores them and removes the turn from the conversation, and `/rewind N` undoes every turn after turn N. Subagents' changes are included. Empty folders inside a deleted folder don't come back.
  - **How a file comes back.** A restore writes the saved text to a new file and renames it over the current one, never following a link. The file keeps its permission bits, and a deleted file gets back those it had (so does the old name of a moved one), never wider even for a moment, but not extended attributes, ACLs or a security label; it gets your owner and group and a new inode.
  - **Hard links.** A file with a second name (a hard link) is restored under this name only; the other name keeps the text it has now, and `/undo` says so.
  - **Not restorable.** A file over 10 MB isn't saved, so it can't come back; `/undo` names it and the turn is still undone. A file that is now a link, a folder or another non-file, or has a setuid or setgid bit, is left as it is and named with what you must do first: move the link, folder or other thing away, or clear the bit (`chmod u-s,g-s FILE`). The turn is kept; once you have done that, run the same command again to finish. Until then a rerun, forced or not, gives the same result.
  - **Not restored this time.** `/undo` and `/rewind N` read and check every file before writing any; a file you changed is named, and nothing is written unless you add `--force`. That covers a change since the agent wrote the file, one between two of its edits in one turn and, when you go back over several turns, one you made between them. When the agent then moved the file, its new name is named. When a later turn saved your text, the message says that `/undo`, one turn at a time, may bring it back. If you deleted the file or put its first text back after a later turn changed it, that counts as undone: the saved copy of your text goes without being named. A formatter or build that ran in between counts as you. If you changed a file the agent created, and the agent deleted it in the same turn, your change wasn't saved: the undo runs and says so. If you changed or removed a file while the agent moved it, the new file may have the only copy of its text: it is named too, and the message says so. When a file can't be written, such as in a folder that became read-only, it is named, the others go back and the turn is kept; a file the agent moved goes back to its old place before the new one is removed, so it stays where it is until then. When a file or its saved copy can't be read, nothing is undone. If a file or a folder on its way isn't plain any more when it is written (a FIFO or a link swapped in, say), it is refused at once and left as it is: whatever was restored stays restored, the turns are kept exactly as they were, and the message lists what was and wasn't restored, with what to move away. Run the same command again to finish: files already restored count as restored, and a file you edited in between is named and not overwritten. The agent is told on its next turn which files went back and which didn't.
  - **`--force`.** It restores files you changed too, and names each file it overwrote that had changed since the agent's edit (your change, or what an earlier, partial undo put back): `Overwrote changes made since the agent's edit: …`. It's in the terminal only; the browser's **Undo turn** never forces: over a changed file it says to resolve it or run the same command with `--force` in the terminal. It can still finish an undo that stopped part way, unless that undo was forced: finish that one with `--force` in the terminal.
  - **No wait on a FIFO.** Files and folders are opened without blocking and checked before they are read, so a FIFO, a device or a socket in a file's place is refused at once and never read; nothing waits on it or piles up. A file on a network or FUSE file system that stops answering can still make an open or a read wait.
- **Clear.** `/clear` empties the conversation so the model starts fresh and leaves your files as they are, unlike `/rewind 0`. The session, its log, plan mode and subagents go on; the todo list goes with the conversation. Undo can't go back past a clear or a compaction.
- **Where it's kept.** Saved files live in `~/.jharness/checkpoints/`, only for the session that saved them. When a session opens, this project's checkpoints of other sessions untouched for 30 days are removed (`"files": {"checkpointDays": N}`, 0 to 3650; 0 keeps them for ever). When JHarness is killed while an edit by a language server gives files each other's names, one text may be there only; the next start in the project says where.

## Build tools

In a trusted project the agent runs the tools defined in `~/.jharness/tools/`, each after your approval, with `api.tool(name, request)`; `api.tools()` lists them. The first start writes the shipped definitions:

| Tool | Operations | Typed options |
| --- | --- | --- |
| Maven | `compile`, `test`, `verify`, `package`, `install`, `clean`, `native` (`-Pnative package`), `spring-boot:run` and `quarkus:dev` (serve 8080–8099) | skip tests (`-DskipTests`), profiles (`-P`), threads (`-T`), the server's port |
| Gradle | `build`, `test`, `check`, `assemble`, `clean`, `nativeCompile`, `bootRun` and `quarkusDev` (serve 8080–8099) | skip tests (`-x test`), `--parallel`, `--continue`, the server's port |
| npm | `ci`, `install`, `add`, `remove`, `test`, `run <script>`, `dev` (serves 5173–5199), `start` (serves 3000) | `--omit=dev`; a package, version and `--save-dev` for `add`; install scripts never run; the dev server's port |
| Go | `build`, `test`, `vet`, `mod-tidy`, `mod-download`, `version` | one package pattern (default `./...`), a test `-run` filter |
| gofmt | `check`, `check-folder` | changes nothing |
| pnpm | `install`, `add`, `remove`, `test`, `run <script>`, `dev` (serves 5173–5199) | `--frozen-lockfile`, `--prod`; a package, version and `--save-dev` for `add`; install scripts never run; the dev server's port |
| Yarn | `install`, `add`, `remove`, `test`, `run <script>`, `dev` (serves 5173–5199) | `--frozen-lockfile`; a package, version and `--dev` for `add`; install scripts and a project's `yarnPath` never run; the dev server's port |
| uv | `sync`, `lock`, `venv`, `add`, `remove`, `test` (`uv run pytest`), `version` | `--locked`, `--no-dev`; a package, version specifier and `--dev` for `add` and `remove`; pytest's test path, `-k` and `-x` |
| pip | `install` (`-r requirements.txt`), `list`, `check`, `version` | the requirements file; wheels only, into a virtual environment only |
| pytest | `test`, `version` | a test path, `-k`, `-x`; no network |
| Cargo | `build`, `check`, `test`, `clippy`, `fmt-check`, `fetch`, `add`, `remove`, `version` | one package (`-p`), `--release`, `--locked`, a test name filter; a crate, version and `--dev` for `add` and `remove` |

- **No free-form arguments.** Only typed fields, which the approval question shows. A value can't start with `-`, so no flag gets in.
- **Adding and removing packages.** `add` and `remove` change the manifest and the lockfile, so the agent doesn't edit `package.json`, `pyproject.toml` or `Cargo.toml` by hand: `api.tool("npm", {op: "add", package: "zod", version: "^3", dev: true})`. The question names the package as the tool gets it, `npm add zod@^3 · dev`. `package` (Cargo: `crate`) must be a registry name: npm, pnpm and Yarn take an optional `@scope/` and a lower-case name of at most 214 characters that doesn't start with `.` or `_`; uv a PEP 508 name; Cargo a crate name. `version` is a version, a range or (npm, pnpm, Yarn) a dist-tag such as `latest`; uv's starts with its operator, such as `>=2,<3`. URLs, git, `file:`, `link:` and `workspace:` specs, paths and tarballs are refused, so a package comes only from the registry, through the proxy. No package's code runs: npm, pnpm and Yarn add and remove without install scripts, uv only locks (`--no-sync --no-build`, so run `sync` after), and Cargo builds nothing. There is still no `npx`, `npm exec`, `pnpm dlx`, `yarn dlx`, `uvx` or `cargo install`: each runs a downloaded package's code (D-009, D-184).
- **Apps in folders.** A project can hold several apps, such as a Go app in `api/`, a Python app in `py/` and a Node.js app in `web/`. Every shipped tool but gofmt takes `folder`, the folder it runs in: `api.tool("go", {op: "test", folder: "api"})` runs `go test` in `api/`, and the next call can run `npm` in `web/`. The question names it (`go test · in api/`), and so do the reviewer's request and `process.started` (`cwd`, relative to the workspace). The folder must exist inside the workspace, not in `.git/` or `.jharness/` and not on the deny list. Without it, tools run in the workspace root. A tool file an older JHarness wrote and you never edited is replaced at start with the new one (D-184); one you edited has no `folder` until you update it, for example with `jharness tools reset NAME` (D-185).
- **Wrappers.** `./mvnw` and `./gradlew` are used when present; `./gradlew` must pin `distributionSha256Sum`. pip and pytest use the project's `.venv/bin/pip` and `.venv/bin/pytest` when they exist, so they see the project's packages. With `folder`, each is looked up in that folder first, then in the folders above it up to the root; npm, pnpm and Yarn read that folder's `package.json`, and pip's requirements file is found there.
- **The sandbox.** Builds may write only to the workspace and their caches (`~/.m2/repository` and `~/.m2/wrapper`; `caches`, `wrapper`, `native`, `jdks`, `daemon`, `notifications`, `workers` and `.tmp` in `~/.gradle`; `~/.npm`, `~/go/pkg`, `~/.cache/go-build`, and `~/.cache/pnpm`, `~/.cache/yarn`, `~/.cache/uv`, `~/.cache/pip` and `~/.cache/cargo`), and reach the network only through the proxy and its rules. On Linux each build has its own empty `/tmp` and never sees yours. When a build fails on a refused write, the result carries a `hint` naming the folders it may write.
- **Hidden files.** Every process JHarness starts can't read these under your home, and can't write them (D-048, D-213): `~/.jharness`, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gcloud`, `~/.netrc`, `~/.git-credentials`, `~/.config/gh`, `~/.config/hub`, `~/.config/glab-cli`, `~/.docker/config.json`, `~/.kube/config`, `~/.npmrc`, `~/.yarnrc.yml`, `~/.m2/settings.xml`, `~/.m2/settings-security.xml`, `~/.gradle/gradle.properties`, `~/.cargo/credentials`, `~/.cargo/credentials.toml`, `~/.pypirc`, `~/.gem/credentials`, `~/.terraform.d/credentials.tfrc.json`, `~/.azure`, `~/.config/op`, `~/.vault-token`, `~/.pgpass`, `~/.my.cnf`, `~/.s3cfg`, `~/.boto`, `~/.oci`, `~/.composer/auth.json`, `~/.config/composer/auth.json`, `~/.huggingface/token`, `~/.cache/huggingface/token`, `~/.config/git/credentials`, `~/.local/share/gem/credentials`, `~/.config/containers/auth.json`, `~/.config/pnpm/rc`, `~/.mylogin.cnf`, `~/.config/pip/pip.conf`, `~/.pip/pip.conf`, `~/.config/pypoetry/auth.toml`, `~/.bundle/config`, `~/.terraformrc`, `~/.nuget/NuGet/NuGet.Config`, `~/.config/helm/registry/config.json`, and their macOS places `~/Library/Application Support/pip/pip.conf`, `~/Library/Application Support/pypoetry/auth.toml`, `~/Library/Preferences/helm/registry/config.json`, `~/Library/Preferences/pnpm/rc` and `~/Library/Application Support/glab-cli`; `~/Library/Keychains`, which no `reads` gives back; and where Apple's upload tools look for App Store Connect keys: `~/.appstoreconnect`, `~/.private_keys` and `~/private_keys`. When JHarness starts, it reads these variables once and hides what they point to as well as the default places: `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_CACHE_HOME` (the list's files under `.config`, `.local/share` and `.cache` there); the folders `GH_CONFIG_DIR`, `GNUPGHOME`, `CLOUDSDK_CONFIG` and `AZURE_CONFIG_DIR`; `config.json` in `DOCKER_CONFIG`, `credentials` and `credentials.toml` in `CARGO_HOME`, `gradle.properties` in `GRADLE_USER_HOME` and `token` in `HF_HOME`; the files `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`, `NETRC`, `NPM_CONFIG_USERCONFIG` (either case), `PGPASSFILE`, `HF_TOKEN_PATH`, `PIP_CONFIG_FILE`, `TF_CLI_CONFIG_FILE` and `HELM_REGISTRY_CONFIG`; and every file `KUBECONFIG` lists. No other variable moves the list. A relative or empty value is ignored, and so is one that, links resolved, is or holds your home or the workspace, or lies under `/dev`, `/proc` or `/sys` (such as `KUBECONFIG=<(...)`). Podman's default `$XDG_RUNTIME_DIR/containers/auth.json` lies under `/run/user`, which every child on Linux sees empty (D-226). A hidden file reads as empty on Linux and is refused on macOS (D-222). Only its contents are hidden: a process that lists the folder sees the file's name, and what a build, a tool or an MCP server prints reaches the agent. The workspace's files on the deny list (`files.deny` and the built-in `.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*` and the like) are hidden the same way from every process but git, which needs them to show the right status, and `rg`, which gets the deny list as exclusions and whose results JHarness filters again (D-215); `.git` itself is never hidden. Build and dependency folders are left alone (D-249): in a real folder named exactly `node_modules` or `target`, at any depth inside the workspace, deny-listed files are neither hidden nor held in place, so npm, pnpm, Maven and branch switches rename, remove and remake those folders freely, and processes read and write what they hold. A link named `target`, another spelling (`Target`), the workspace itself, a mount or a folder `files.deny` names (`"target"`, or `vault` above a `target`) gets no such exemption, and a glob that reaches into one (`target/*.key`) hides nothing there. Something outside JHarness that copies a secret into such a folder, such as `mvn package` run in your own terminal copying `src/main/resources/server.key` to `target/classes/`, makes that copy readable to every process. A workspace with more than 2,000 deny-listed files runs no tool: narrow `files.deny`. So that a process can't move one of those files out of sight, each folder on the way from the workspace to it is held in place for every process (D-247). Inside a process such a folder can't be renamed or removed (`Device or resource busy` on Linux, `Operation not permitted` on macOS); on macOS it can't be `chmod`ed or cloned either, while Linux allows `chmod`. The workspace, the process's temp folder and each folder it may write can't be renamed or removed by a process either, on both systems. Files and folders inside it are still created, written, renamed and removed. What that costs in practice: on Linux a file moved across the edge of such a folder (`mv config/a.txt .`) is copied, as `mv` does between disks, and a tool that calls `rename(2)` itself gets `Invalid cross-device link`; a branch switch or build that removes such a folder leaves it behind; and `rm -rf` of a folder holding a deny-listed file fails, as it did before. A folder the deny-list walk can't read is hidden whole, and a run is refused if a hidden file in a folder it may write can't be looked at as it starts. The folders held and the paths read back count toward the 2,000. Rename or remove such a folder outside JHarness, or narrow `files.deny`.
- **Giving one back.** When a build needs a hidden file, or on Linux a file of your home that it doesn't see (its own config file, say), such as `~/.m2/settings.xml` for a private Maven mirror or `.env` for a test run, add `"reads": ["~/.m2/settings.xml"]` or `"reads": [".env"]` to that tool's file in `~/.jharness/tools/` (for a shipped tool, the copy there). Only that tool's runs read it, read-only. The globs for workspace files match only what they say as written, not as `files.deny` reads them: `a/vault` doesn't give back `a/vault/.env`, unless `files.deny` has `a/vault` too, which then comes back whole. A file that only a deny-listed link hides is given back by its own name: `"reads": ["config/dev.env"]`. With your home as the workspace a tool can't get any of the files listed above back, by a glob or by `~/PATH`: use a workspace below your home. A hidden file comes back only when the entry names it, or a file inside a hidden folder, as written: not through a link (`~/.npm/x` pointing at `~/.ssh` gives nothing back). A workspace file such as `.env` comes back only when it is a file there, not a link (a committed `.env` pointing at `~/.ssh/id_ed25519` stays hidden). A tool whose `reads` entry lies in, or holds, a folder that some tool, MCP or language server or the workspace may write, or that doesn't exist yet and passes through a link in your home, isn't loaded (also after `/extensions` reload changes the MCP servers), and `jharness tools check` says why: a process there could put a link in its place while the tool reads it back. A project's tool file can't set `reads`, and nothing gives back `~/.jharness`. When a build fails and its output names a hidden file, the result carries a `hint` naming the file and the `reads` entry. JHarness's own git tokens don't need `~/.git-credentials`: they come from `git.credentials` ([git](#git)). On macOS Yarn stops on a refused `~/.yarnrc.yml` (`EPERM`), so a Yarn user who has one gives it back this way.
- **Maven's settings.** Maven runs with JHarness's own settings file for the session (the proxy, mode 0600) as both its global and its user settings, so it never reads your `~/.m2/settings.xml`: your mirrors, profiles and server passwords don't apply, and Maven doesn't stop on the hidden file. With `"reads": ["~/.m2/settings.xml"]` in `~/.jharness/tools/maven.json`, Maven reads your file as its user settings again, over the session's (D-222). JHarness's own git tokens don't need `~/.git-credentials`: they come from `git.credentials` ([git](#git)).
- **Tokens kept in the keychain (macOS).** No process JHarness starts can reach the keychain (D-220). The Seatbelt profile denies the keychain's services: securityd (file keychains, the login keychain), secd (the data-protection and iCloud keychain), the security agents that ask for a password, KeychainStasher, the cloud keychain proxy, keychain sharing and CryptoTokenKit's token clients (smart cards), and reads and writes of `~/Library/Keychains`. Apple's own tools lose it too when JHarness runs them: `ssh-add --apple-use-keychain`, `app-sso` and `shortcuts` can't read their keychain items from a child. A tool or MCP server that keeps its token there (`gh` with its default store, a keytar-based server, `git-credential-osxkeychain`) can't read it and fails. Libraries word that in many ways (`One or more parameters passed to a function were not valid.`, `Can't get password from keychain: (-50, ...)`, `failed to get: -50`, `A default keychain could not be found.`, keytar's `An unknown error occurred.`). When a failed build's output mentions the keychain loosely (keychain, keyring, `SecKeychain`, `SecItem`, `errSec`, an OSStatus such as -50, -25291, -25300, -25308 or -34018, "failed to get", or keytar's "An unknown error occurred."), the result's `hint` adds a line that starts "If TOOL reads a token from the macOS keychain"; it may show for a failure that had nothing to do with the keychain. On macOS every stdio MCP server that starts but fails its handshake gets the same kind of line in its error in `/extensions mcp`. https still works: `trustd` stays open, so `curl`, git and Java with its default `cacerts` check certificates; the system keychain is out of reach too, so Java's `KeychainStore-ROOT` sees no roots. Pass the token another way:
  1. An MCP server: put the token in `~/.jharness/secrets` (`MY_TOKEN=...`, mode 0600) and map it in the server's entry in `~/.jharness/settings.json`, such as `"secretEnv": {"GITHUB_TOKEN": "MY_TOKEN"}`. Most servers read an environment variable when the keychain has nothing.
  2. A build tool: set the variable in `"env"` in its file in `~/.jharness/tools/` (keep that file mode 0600 then), or keep the token in the tool's credential file and give that back with `"reads"`, as above. For `gh`, `gh auth login --insecure-storage` writes `~/.config/gh/hosts.yml`; add `"reads": ["~/.config/gh/hosts.yml"]`.
  3. JHarness's own git needs neither: its tokens come from `git.credentials` ([git](#git)), and its git never asks the keychain.
- **What a process sees (Linux).** Each process gets an empty root with only these in it, read-only unless it may write them (D-227):
  1. The system: `/usr`, `/bin`, `/sbin`, `/lib*`, `/etc`, `/opt`, `/nix`, `/gnu`, `/var/lib/ca-certificates` and `/sys`, when they exist.
  2. Its toolchain: the folder of the program and the interpreter its `#!` line names, each folder on its `PATH`, `JAVA_HOME` and other paths in its environment, and paths among its arguments. A folder named `bin` brings the folder above it, so nvm's Node, SDKMAN's Maven and `~/.local` tools find their libraries; links on the way stay links. Only what your computer and your own files name counts: a project's tool file, the agent's values and the `#!` line of a script in the workspace (a `.venv`'s `pytest`, say) add no folder. When a project's `.venv` uses a Python installed in your home (uv's, pyenv's), add that Python's folder to `processes.readable`.
  3. From your home: `~/.gitconfig`, `~/.config/git`, `~/.rustup` and `~/.local/lib` (Python's user packages), and the tool's caches.
  4. The workspace, the process's own temp folder, and the folders you add with `processes.readable` in `~/.jharness/settings.json`, such as `"processes": {"readable": ["~/.sdkman", "/data/sdk"]}`; not the home, a folder above it or `~/.jharness`, however written. A tool reads a file of yours by itself only with `"reads"` in its own tool file, as below.

  On Linux the folders and files a process reads back (`processes.readable`, a tool's `"reads"`, deny-listed files read back) are opened by JHarness without following links and handed to bubblewrap as open descriptors, so a link swapped in as the process starts can't show it a hidden file. That needs bubblewrap's `--ro-bind-fd`: version 0.10, or an older one with its distribution's security update of 2024, as Debian 12, Ubuntu 22.04 and Ubuntu 24.04 have. JHarness asks `bwrap --help` for it. Where it is missing, JHarness says so once at start: `processes.readable` folders are then bound by path, which leaves that small race open, and a tool with `"reads"` or a read-back file doesn't run.

  Never your whole home, `/home`, `/root`, `/srv`, `/mnt`, `/media` or `/var`. The hidden files below stay hidden inside these folders, and `/nix/var/nix/daemon-socket` (the Nix daemon's) is empty. Naming that folder in `processes.readable` only keeps it in place: the daemon's socket is still an empty file to the process (only JHarness's proxy socket is connectable), so a Nix build inside the sandbox can't reach the daemon. When a process fails and its output names a folder it doesn't see, the session logs `process.unlisted` with the paths, and a build's result carries a `hint` naming `processes.readable` (no paths: the agent doesn't learn which exist). macOS doesn't change: Seatbelt reads everything but the hidden files.
- **Services outside the sandbox.** A process JHarness starts can't ask a service on your computer to act for it (D-226). On Linux it sees only the folders listed under **What a process sees (Linux)**, so a Unix socket anywhere else isn't there, whenever and however it was bound. It sees `/run` empty, so the session and system buses, systemd, Docker, Podman, containerd, libvirt, snapd, Wayland, PulseAudio, PipeWire and SSH or GPG agents kept there are gone, and the sockets inside the folders it does see that programs on your computer listen on when it starts, in the workspace too, are empty files to it; JHarness's proxy socket stays. One that a program binds in those folders after the process started, or through a container, can still be reached; the [threat model](testing/threat-model.md#gaps-and-follow-ups) lists this gap (F-12). NixOS's `/run/current-system` and the file `/etc/resolv.conf` points to are kept. On macOS, Seatbelt refuses connections to Unix sockets, and a process may look up only the system services the tools need (user names, preferences, network settings, certificate trust, logging): it can't open apps, send Apple events, read the pasteboard or ask any other service of yours. A build that needs such a service (a test that starts Docker containers, a tool that asks the desktop's keyring) fails inside the sandbox.
- **Other sessions (macOS).** Each session keeps a folder `jharness-…` with its processes' files in the temp folder. A process sees only its own session's temp folder in there, not what other sessions have in your temp folder, in `/tmp` or in the folder that `TMPDIR` names for this session. A session that you start with yet another `TMPDIR` has its folder in a place that the others don't know, and their processes can read it there, as any file of yours that isn't hidden.
- **Native executables.** Maven `native` and Gradle `nativeCompile` build with GraalVM Native Image, which needs the project's own native setup (a `native` profile, or the GraalVM build tools plugin). On macOS these operations may also write your temp folder (`/var/folders/…/T`), where `native-image` and the C compiler it runs keep their files, but not the folders that JHarness's sessions have in there; other operations can't. To give another operation that, set `"userTemp": true` on it in your own tool file (D-134). A native build takes minutes, so the agent passes a longer `timeoutMs`, up to `timeouts.processMax` (10 minutes by default).
- **Proxy credentials.** Builds get the proxy with its credentials in their own settings (`npm_config_https_proxy` and the like, never argv). On Linux, a request that comes without them, as from Ubuntu's and Debian's own npm 9, gets the build's own credentials from the sandbox's bridge, so the distribution's npm works too (D-221).
- **Hosts.** JHarness ships no allow rules, so the first download asks at the proxy. [examples/network.rules](../examples/network.rules) lists the Maven, Gradle, npm, Yarn, Go, PyPI and crates.io hosts to copy into `~/.jharness/network.rules` (or a trusted project's `.jharness/network.rules`).
- **Go.** Modules come only from `proxy.golang.org` through the proxy (`GOPROXY` has no `direct`) and are checked against `sum.golang.org`. Go never starts git or other version control (`GOVCS=*:off`), a `toolchain` line in `go.mod` fails rather than downloading another Go (`GOTOOLCHAIN=local`), and `go env -w` settings are ignored (`GOENV=off`). Offline, builds use the module cache or `vendor/`.
- **pnpm and Yarn.** pnpm 10 to 12 work (checked with 10.34.9 and 12.26.0). Like npm, they find `node` only in their own folder on `PATH` (a Homebrew `yarn` with `node` from nvm finds none). Installs run no scripts and no project hooks: pnpm gets `--ignore-scripts` and `--ignore-pnpmfile`, `test` and `run` install nothing first, and version switching (`managePackageManagerVersions`, now `pmOnFail`) is off on the command line, where the project's `.npmrc` and `pnpm-workspace.yaml` can't turn it on; Yarn gets `--mode=skip-build` (Berry otherwise runs the project's own install scripts) and never runs a `yarnPath` release file. A project whose `.yarnrc.yml` loads Yarn plugins is refused, since Yarn runs plugins as soon as it starts. Corepack gets no network. Their caches are their own, under `~/.cache` (your usual pnpm store and Yarn cache sit in folders tools may not write).
- **Python.** uv never downloads a Python (`UV_PYTHON_DOWNLOADS=never`, which the project's `uv.toml` can't undo); `sync` installs into the project's `.venv`, and like `uv run` it may build the project and source distributions, which runs their build code, as Maven runs plugins. pip installs only wheels, so no downloaded package runs code while it installs, and only into a virtual environment: make one with `uv venv` (or `python3 -m venv .venv` yourself). Its requirements file may only name packages (versions, extras, markers and `--hash` are fine); a file with options such as `--no-binary`, `-e`, `--find-links` or `-r`, or with paths or URLs, is refused, since pip reads those from the file and they would make it build code. Packages a project installed into `.venv` can still run code when Python starts there (`.pth` files), as installed npm packages run in `npm test`. pytest has no network.
- **Cargo.** Crates come through the proxy into its own `CARGO_HOME`, `~/.cache/cargo`, so your `~/.cargo` settings and credentials don't apply. Git dependencies are fetched by Cargo itself, never by the git command, and with rustup a `rust-toolchain.toml` naming a toolchain you don't have fails instead of installing it. `build` and `test` run the crate's build scripts and proc macros, as Maven and Gradle run plugins.
- **Not shipped.** Docker: its daemon socket gives root on your computer, which no sandbox rule can narrow. make: it runs each recipe through `/bin/sh`, so it is a command runner, which tool definitions may not name (constitution Article IV); a `make.json` or `gmake.json` of your own is refused too. D-152 says why.
- **macOS.** Gradle builds can also reach services on your Mac's loopback and accept LAN connections (Gradle's daemon needs loopback, and Seatbelt can't narrow it; D-050). Maven and npm tests that start local servers can't run inside the sandbox yet. A server you open (`serves`, below) and that listens on all addresses, as Spring Boot does, is also reachable from your network, since Seatbelt can't limit it to loopback (D-126). Seatbelt now and then refuses a connection to the proxy with `EPERM`; JHarness then runs the command again, at most 3 times in all, and logs `process.retried`. On macOS 26, Gradle worker processes that start with a clean environment, as the Worker API's process isolation does, can't connect back to the daemon (Seatbelt there doesn't count `::ffff:127.0.0.1` as loopback), so the task fails; macOS 27 doesn't have this limit.
- **Managing them.** `jharness tools` lists the tools (`NAME SOURCE EXECUTABLE STATUS OPERATIONS`), `jharness tools show NAME` prints one, `jharness tools check` validates the files, `jharness tools reset [NAME]` writes a shipped one again and `jharness tools update [NAME]` adds the shipped operations your file lacks, keeping your changes. When a newer JHarness ships a tool you don't have, or one that differs from yours, the start says so once.
- **Updates.** A start replaces each file in `~/.jharness/tools/` that is exactly one an earlier JHarness shipped, so you never changed it, with this version's and says so once (`Updated ~/.jharness/tools/npm.json … (new: add, remove)`). A file you edited is never rewritten; the start names it once, with the shipped operations it lacks and the command that adds them (`jharness tools update npm`). JHarness knows the earlier files by their SHA-256, listed in the build (D-184).
- **In the background.** `api.tool(name, {op, ..., background: true})` starts an operation that keeps running, such as a watch mode, and returns at once; with `waitFor: "TEXT"` it returns once the output shows that text. It's asked like any tool run, with "in the background" in the question. The agent reads its output with `api.processOutput` and stops it with `api.stopProcess`, and is told when one ends by itself. `/processes` lists them and `/processes stop ID|all` stops them; they all stop when the session ends. At most 4 run at once, each keeping its last 200,000 characters of output (`processes.max`, `processes.outputChars`). A server one starts is reachable only inside its sandbox, unless its operation serves a port.
- **Servers you can open.** An operation that sets `"serves": PORT` in your own tool file, such as Maven's `spring-boot:run` (8080), is reachable at `http://localhost:PORT` when it runs in the background; the question and `/processes` show the URL. On Linux, JHarness listens on `127.0.0.1:PORT` and forwards each connection into the sandbox, so only your computer reaches it; a port already in use is an error. Its own traffic still goes only through the proxy, and the agent can't reach it. The shipped servers take a port: Spring Boot and Quarkus from 8080 to 8099 (8080 unless the agent picks another), and `npm run dev` from 5173 to 5199, passed as `--port`, which Vite, Next.js and Angular accept. `npm start` serves 3000, the usual port of Next.js and Express apps; the app chooses it. To change a range, edit the `port` field in your tool file. To serve another tool, add an operation that sets `"serves"` to a port, such as `"serves": 4200`, or to an integer field whose `min` and `max` are the ports allowed and whose value the args pass to the server (D-129).
- **Your own.** Tools are JSON files you can edit, add or delete: a `deno.json` adds Deno without changing JHarness ([docs/extensions.md](extensions.md#tool-definitions)).

git and `rg` stay built in, since their rules don't fit a JSON file (D-068): git asks per operation and records its writes for undo, and `rg` gets your deny list.

### Checks

Checks are tool calls JHarness runs by itself, so the agent hears about lint errors, type errors and failing tests without having to remember to look. Set them in `"checks"` in `~/.jharness/settings.json` (or a trusted project's `.jharness/settings.json`):

| Key | When | What the agent gets |
| --- | --- | --- |
| `afterEdit` | After a step (a JS block) that changed files, once per step; a check with `paths` only when a changed path matches one of its globs | Each check's outcome after the step's result, the failing lines first |
| `beforeDone` | When the agent would finish its turn and files changed since these checks last ran | On a failure it goes on with the output, up to `maxContinues` times (2); then the turn ends and you see `▸ checks still fail after 2 tries: …` |

- **An entry is one `api.tool` call.** `tool` names the tool, the other keys are the request as the agent would write it: `{"tool": "npm", "op": "run", "script": "lint", "folder": "web"}` is `api.tool("npm", {op: "run", script: "lint", folder: "web"})`. Any tool works, shipped or your own ([tool definitions](extensions.md#tool-definitions)). Three keys are the check's own: `label` (the name shown; by default the call, such as `npm run lint in web/`), `paths` (globs: `*.java` matches the name in any folder, `web/**` the path from the root) and `tool`. `background` and `waitFor` are refused.
- **A normal call.** A check runs in the agent's sandbox as if the agent had made the call: it is asked like any tool run (answer "always" once, or use `accept-edits` with a saved rule), the reviewer and your hooks see it, it runs in the OS sandbox through the proxy, and `timeouts.process` stops it. A check that can't run (no such tool, a denied question, a hook's block) is reported but never makes the agent go on.
- **Passed or failed.** Exit code 0 passes; any other exit code or a timeout fails. A tool that prints problems but exits 0, such as `gofmt -l`, always passes.
- **What changed.** `writeFile`, `editFile`, `moveFile`, `deleteFile`, `deleteFolder` and the edits of `api.code` count; a tool that rewrites files, such as a formatter, doesn't. A subagent's changes count for the main agent, whose checks then cover them; with `"subagents": true` each subagent runs the checks on its own changes, at the end of its own turns too.
- **Output.** Each check gives the model at most `outputChars` (4,000) characters: all of it when it fits, else the lines that look like failures (`error`, `FAIL`, `[ERROR]`, `file:line:`), then the last lines.
- **In the terminal.** `▸ check npm run lint in web/: running`, then `passed (1.2 s)`, or `failed (exit 1, 2.1 s)` with the first failing line. The browser view shows the same lines. `/checks` lists the checks with when each last ran and how; `/checks off` stops them for this session and `/checks on` starts them again, even while a turn runs. Events: `check.started`, `check.finished` (`outcome`, `exitCode`, `durationMs`, `summary`), `checks.still_failing`, `checks.toggled`.
- **Trust.** Checks run tools, so an untrusted project's `checks` are ignored. A trusted project's `afterEdit` or `beforeDone` replaces yours, as lists do in every setting.

Java with Maven: compile after Java edits, the tests before done.

<!-- file: examples/checks/maven.json -->
```json
{
  "checks": {
    "afterEdit": [
      {"tool": "maven", "op": "compile", "label": "compile", "paths": ["*.java", "**/pom.xml"]}
    ],
    "beforeDone": [
      {"tool": "maven", "op": "test", "label": "tests"}
    ]
  }
}
```

Node.js in `web/`: lint and type check after edits there (scripts in `web/package.json`), the tests before done.

<!-- file: examples/checks/node.json -->
```json
{
  "checks": {
    "afterEdit": [
      {"tool": "npm", "op": "run", "script": "lint", "folder": "web", "paths": ["web/**"]},
      {"tool": "npm", "op": "run", "script": "typecheck", "folder": "web", "paths": ["web/**/*.ts", "web/**/*.tsx"]}
    ],
    "beforeDone": [
      {"tool": "npm", "op": "test", "folder": "web"}
    ]
  }
}
```

Go in `api/`: `go vet` after edits, `go test` before done, with one more try.

<!-- file: examples/checks/go.json -->
```json
{
  "checks": {
    "afterEdit": [
      {"tool": "go", "op": "vet", "folder": "api", "paths": ["api/**"]}
    ],
    "beforeDone": [
      {"tool": "go", "op": "test", "folder": "api"}
    ],
    "maxContinues": 3
  }
}
```

Python with uv: the first failing test after an edit, all of them before done. For a linter such as ruff, add a tool definition for it and name it here.

<!-- file: examples/checks/python.json -->
```json
{
  "checks": {
    "afterEdit": [
      {"tool": "uv", "op": "test", "exitFirst": true, "label": "first failing test", "paths": ["*.py"]}
    ],
    "beforeDone": [
      {"tool": "uv", "op": "test", "label": "tests"}
    ],
    "outputChars": 6000
  }
}
```

## Language servers

In a trusted project, after a step that changes files a language server checks, the agent gets that server's errors and warnings for them with the step's result, before any test runs. The terminal shows a dim step line (`▸ lsp go: 1 error, 0 warnings in 1 file (0.4 s)`) and the browser view the same.

| Server | Program on `PATH` | Files | Root markers |
| --- | --- | --- | --- |
| `java` | `jdtls` | `*.java` | `pom.xml`, `build.gradle`, `build.gradle.kts`, `settings.gradle`, `settings.gradle.kts` |
| `typescript` | `typescript-language-server` (`--stdio`) | `*.ts`, `*.tsx`, `*.mts`, `*.cts`, `*.js`, `*.jsx`, `*.mjs`, `*.cjs` | `tsconfig.json`, `jsconfig.json`, `package.json` |
| `go` | `gopls` | `*.go` | `go.work`, `go.mod` |
| `python` | `pyright-langserver` (`--stdio`) | `*.py`, `*.pyi` | `pyproject.toml`, `pyrightconfig.json`, `setup.py`, `setup.cfg`, `requirements.txt` |

- **Off until installed.** A shipped server is used only when its program is on your `PATH`; JHarness installs nothing. typescript-language-server also needs the project's `typescript` package (TypeScript 5: 7 has no `tsserver`), or `"initializationOptions": {"tsserver": {"path": "…/tsserver.js"}}`.
- **When it starts.** On the first step that changes a file it checks, in the nearest folder above the file that holds a root marker (the workspace otherwise). It starts in the background: the step waits at most `wait` for it, and a server still starting reports with a later step. Nothing else waits for it.
- **What the model gets.** Errors first, then warnings, each time those of the edited files before those of other files the edit broke, at most `maxDiagnostics` lines, each cut to 300 characters; or "no errors or warnings". JHarness waits until each edited file has fresh diagnostics and the server has been quiet for `settle`, at most `wait`.
- **The sandbox.** A server runs like every other child process: with an argument list, never through a shell, in the OS sandbox, unable to read the [hidden files](#build-tools), with no network unless its entry sets `"network": true` (then only through the proxy). It may write the workspace and its own cache, `~/.cache/jharness/lsp/NAME/`. JHarness gives it a file's text only while the agent may read that file, and never through a link, also when it starts again after a crash. Go's module proxy and toolchain downloads are off (`GOPROXY=off`, `GOTOOLCHAIN=local`), so it uses what is installed. gopls also reads Go's module cache, `~/go/pkg/mod`, and jdtls Maven's `~/.m2/repository`; neither can write there. If your module cache is elsewhere, set `"env": {"GOMODCACHE": "/path"}` (or your `GOPATH`, one folder) in the `go` entry; on Linux gopls doesn't see what you set with `go env -w`.
- **Java.** jdtls works offline from what is on your machine:

  | Project | What you get |
  | --- | --- |
  | Maven, with its dependencies and plugins in `~/.m2/repository` | Errors, warnings and edits |
  | Maven, with one missing there | No diagnostics for the Java files. The step says what is missing, such as `Plugin org.apache.maven.plugins:maven-compiler-plugin:3.15.0 … could not be resolved` or `Missing artifact …`, and names [Missing Maven plugins](#missing-maven-plugins) |
  | Gradle | Syntax errors only; a rename changes one file |
  | No build file | Errors, warnings and edits |

  `"network": true` doesn't download what is missing: jdtls doesn't use the proxy. [Missing Maven plugins](#missing-maven-plugins) says how to get it. The first start in a project takes about 10 seconds or more, longer than `wait`, so the first diagnostics come with a later step.
- **Limits.** Each server's process tree is held to `memory` (resident) and `cpu` (CPU time); over either, it is stopped. A server unused for `idle` stops; the next edit starts it again.
- **Crashes.** A server that ends by itself, fails to start or goes over a limit restarts once. A second time it is off for the rest of the session, and the agent and you are told why.
- **Trust.** Servers may run the project's code (a project's own `typescript`, Gradle build scripts, a `.venv` Python), so none starts in an untrusted project. A trusted project's `.jharness/settings.json` may only turn servers on or off: `"languageServers": {"java": {"enabled": false}}`.
- **`/lsp`.** Lists the servers, their state and their last diagnostics; `/lsp off` stops them for the session and `/lsp on` lets the next edit start them. Events: `lsp.started`, `lsp.stopped`, `lsp.diagnostics` and `lsp.toggled`.

Change a shipped server or add one in `~/.jharness/settings.json`; an entry for a shipped name changes only the keys it sets:

```json
"languageServers": {
  "go": {"memory": "1GB", "wait": "3s"},
  "python": {"enabled": false},
  "rust": {"command": "rust-analyzer", "files": ["*.rs"], "rootMarkers": ["Cargo.toml"], "programs": ["cargo"], "writable": ["~/.cargo/registry"]}
}
```

| Key | Meaning | Default and range |
| --- | --- | --- |
| `command` | A program on `PATH`, never a path, a shell or a command runner | — |
| `args` | Its arguments; `{cache}` is its cache folder | none |
| `files` | Globs it checks; without `/` they match the file name at any depth | — |
| `rootMarkers` | File names whose folder is its root | none: the workspace |
| `programs` | Other programs it runs (`go`, `node`, `java`); their `PATH` folders are added to its `PATH` | none |
| `env` | Variables for it; `{cache}` works here too, and `{home}` is your home. On Linux a variable that is one absolute path, without spaces or colons, makes that folder readable (not writable; hidden files stay hidden). For a shipped server they are added to its own | none |
| `writable` | Folders below your home it may write, as `~/…` | none |
| `network` | Reach the network through the proxy | false |
| `languageId`, `initializationOptions` | The LSP language id (by file extension otherwise), and options sent in `initialize` (for a shipped server, added to its own) | —, none |
| `enabled` | Use it | true |
| `settle`, `wait`, `start` | Quiet time before diagnostics count, longest wait in a step, longest wait for `initialize` | `500ms` (100ms–10s), `5s` (1s–1m), `60s` (5s–10m) |
| `idle`, `memory`, `cpu` | Stop when unused this long; resident memory and CPU time limits | `15m` (1m–24h), `2GB` (64MB–32GB), `1h` (10s–24h) |
| `maxDiagnostics` | Lines the model gets per server and step | 20 (1–200) |
| `editFiles`, `editCount`, `editBytes`, `request` | Files one [`api.code`](#edits-through-the-language-servers) edit may touch; changes it may hold; bytes it may write; the longest wait for one request, the server's start included (not the time you take to answer) | 50 (1–1,000), 5,000 (1–100,000), `4MB` (64KB–64MB), `30s` (1s–10m) |

### Missing Maven plugins

jdtls has a Maven of its own, whose default plugin versions often differ from your `mvn`'s. So a project that builds can still miss a plugin for jdtls when its `pom.xml` doesn't name the version. JHarness downloads nothing for jdtls; do it once like this:

1. Name the versions of the two plugins jdtls needs, in the `pom.xml` (in the parent's, if the project has several modules). Keep a version it already names:

   ```xml
   <build>
     <pluginManagement>
       <plugins>
         <plugin>
           <groupId>org.apache.maven.plugins</groupId>
           <artifactId>maven-compiler-plugin</artifactId>
           <version>3.15.0</version>
         </plugin>
         <plugin>
           <groupId>org.apache.maven.plugins</groupId>
           <artifactId>maven-resources-plugin</artifactId>
           <version>3.4.0</version>
         </plugin>
       </plugins>
     </pluginManagement>
   </build>
   ```

2. In your terminal, in the project's folder, download the plugins, what they need and the project's dependencies into `~/.m2/repository`. The code needn't compile:

   ```
   mvn dependency:go-offline
   ```

   When one module uses another, run `mvn install -DskipTests` in the parent's folder instead: jdtls opens one module at a time and finds the others only in `~/.m2/repository`.
3. In JHarness, type `/lsp off`. Then, in your terminal, delete jdtls's cache, which remembers the failure (it is made again):

   ```
   rm -rf ~/.cache/jharness/lsp/java
   ```

4. Type `/lsp on`. The next change to a Java file starts jdtls again. Its diagnostics can come a step later.

- **Through JHarness's own Maven tool.** Step 2 also works by asking the agent to run Maven's `test`: it downloads through the proxy, which asks for `repo.maven.apache.org` unless a rule allows it. The code must compile and its tests run. `compile` gets the plugins, but not the dependencies with `test` scope. The tool has no `dependency:go-offline`: that one is for your terminal.
- **Without changing the `pom.xml`.** Instead of steps 1 and 2, get the exact plugins jdtls wants, in your terminal, then the dependencies. The versions here are those of jdtls 1.65; take the compiler plugin's from the message:

  ```
  mvn dependency:get -Dartifact=org.apache.maven.plugins:maven-compiler-plugin:3.15.0
  mvn dependency:get -Dartifact=org.apache.maven.plugins:maven-resources-plugin:3.4.0
  mvn dependency:go-offline
  ```

  This is less certain than step 1. jdtls names one missing plugin at a time, and says nothing when only `maven-resources-plugin`, or something it needs, is missing: then no diagnostics come, and no reason either. With Ubuntu 24.04's Maven 3.8.7 these commands leave out two files that plugin needs, so use the steps above there. A newer jdtls may want other versions.

### Edits through the language servers

The same servers can change code from its syntax tree. The agent calls `api.code` ([api.md](api.md#code)):

| `op` | What the server does |
| --- | --- |
| `rename` | Renames the symbol at `line` and `column` (or the one named `symbol`) to `newName` in every file that uses it |
| `organizeImports` | Sorts and prunes a file's imports |
| `actions` | Lists the quick-fixes and refactorings it offers for a line or range, with its diagnostics there, each with an id |
| `apply` | Applies one of those by id |

- **The host applies the edit, never the server.** The server answers with the changes; JHarness checks every file they name and applies them all or none.
- **The same rules as the agent's own edits.** Every file must be one `api.editFile` could write: in the workspace, not through a link, not on the deny list, not under `.jharness/`, not in a mount. They are checked again as the edit is written, after you answer, and the write follows no link; a file or folder that changed meanwhile refuses the whole edit. Edits are written as a new file renamed over the old one: it keeps its permission bits, but not extended attributes, ACLs or a security label; it gets your owner and group and a new inode; its folder must be writable. A file with a second name (a hard link) or a setuid or setgid bit isn't edited. A server may create and rename files (each checked as `writeFile` and `moveFile`, never over an existing file), but not delete them or touch folders. An edit that changes or moves a file the server's own sandbox hides from it is refused too. One bad path refuses the whole edit, and a red `▸ code refused …` line says why.
- **Not on old text.** The server gets the file's text before each request; an edit made for another version, or for text that changed since, is refused, as is an action id whose file changed after it was listed. gopls gives version 0 for a file that isn't open; that counts as the text on disk, unless the file changed after the server started and the server may not know it yet: then the edit is refused once, for all such files, and asking again works.
- **A rename reaches every file.** A server that has just started may know only the open files. So before a rename JHarness waits for the server's first diagnostics (at most `request`; a server that published none by then isn't waited for again until it does) and opens the files that contain the old name, up to `editFiles`, except those the agent may not read and those in folders of installed packages such as `node_modules`. If other files the server checks still contain the old name afterwards, the result has a `note` naming them, the project's own first, and the terminal line ends with `the old name is still in N other files`. They may be another symbol with the same name, a comment, or a use the server missed. This search is `api.grep`'s: it leaves out hidden files and folders, and with `rg` in a git repository the ignored ones, so a use missed there isn't named. Without `rg`, files over 10 MB, and files and folders that can't be read, are named as not searched. With `rg`, files and folders that can't be read are left out and not named. Neither searches a binary file (one with a zero byte; UTF-16 text counts as binary unless it starts with a byte order mark), nor says so.
- **One question.** An edit asks once, as a write, with the diff of every file. A one-file edit follows your saved rules and accept-edits mode like `editFile`; a multi-file edit is allowed by saved rules only when each of its files has one, and "always" saves none.
- **After it.** Each file gets a checkpoint (`/undo` brings them back) and a `file.changed` event, so the step's diagnostics and your [checks](#checks) follow, as after any edit. The terminal shows `▸ code rename (go): 3 files, 7 edits — rename total to sum`.
- **A fix for one symbol.** Some fixes need the symbol's `column`, not only its line: gopls's "Create function" answers `no identifier found` for a whole line.
- **Commands.** Some fixes are a command the server runs, such as typescript-language-server's organize imports. A command asks like a tool (`lsp SERVER COMMAND`; "always" saves a rule for that one command). Only commands the server offered in `actions` run. While it runs, each edit it sends back (`workspace/applyEdit`) is checked as above and asked on its own; at most 10. An edit a server sends at any other time is refused.
- **When it can't.** No server for the file, its program missing, an untrusted project, `/lsp off`, or a server without the operation: the call fails saying which, and the agent edits the text itself.
- **Limits.** `editFiles`, `editCount`, `editBytes` and `request` in the server's entry. Events: `code.applied`, `code.command`, `code.refused`.

## The network

All traffic goes through a proxy inside JHarness that applies `~/.jharness/network.rules` and the project's `.jharness/network.rules`:

```
default ask
allow repo.maven.apache.org
allow *.npmjs.org
deny 10.0.0.0/8
allow localhost:8080
```

- **Rules.** `default ask|allow|deny`, then `allow X` or `deny X`, where X is a host, `*.suffix`, an IP or a CIDR, with an optional `:port`. An untrusted project's file counts only for `deny` lines.
- **No questions.** `default allow` connects to every public host without asking; `deny` lines still hold. The questions are what keeps a harmful package, or an agent misled by a web page, from sending your files to a server you don't know, so set it in one project's file rather than in yours. [examples/network.rules](../examples/network.rules) shows it.
- **Automatic.** Model endpoints from your profiles are allowed. Loopback and private addresses are denied unless a rule names them.
- **Names are looked up last.** To look a name up tells it to the name server of its domain, so a made-up name could carry a piece of a file out. A name that your rules refuse is therefore never looked up, and a new one only after your yes, so the question comes for a name that doesn't exist too. If it then leads to this machine or a private network, it stays blocked, your yes isn't saved, and a notice says so.
  - **With a line that allows an address,** such as `allow 10.20.0.0/16`, in your file or a trusted project's, names that no line names are looked up first, also with `default deny` and `--offline`, as only that says whether they lead there. To keep them from it, name the hosts instead of the addresses, or the port (`allow 10.20.0.0/16:8080`). A `deny` line for a name still comes first. Only a trusted project's line for an address goes before a `deny` line in your own file, as its file is read first.
  - **`default allow`** and a wildcard such as `allow *.example.com` look up every name they allow.
  - **`localhost` and `*.localhost`** always mean this machine (127.0.0.1) and are never looked up.
- **Asking.** With `default ask`, a new host asks. "once" counts until you quit JHarness; "always" saves an `allow` line in the project's file. In your home folder that file is your own, so the question says "always for every project". If the project's `.jharness` or its `network.rules` is a link, nothing is saved: the question says "always for this session", and a notice repeats it. Of a trusted project's rules behind a link only the `deny` lines count, and the `default` when it is stricter than your general one; `/network` says so. An answer is saved only where its question said: if the files change while it waits, it counts for this session and a notice says so. The same goes for a name that leads to this machine or a private network, as a line for the name would open all of it. In a project you haven't trusted, the saved line counts once you trust it, and the question says that.
- **`/network`** lists the rules, and `/network allow X`, `deny X`, `remove X` and `reload` change them; `--project` changes the project's file (a trusted project, and not through a link) instead of yours.
- **Offline.** `jharness --offline` (or `"offline": true`) denies everything no `allow` rule matches, and allows only model endpoints on this machine or your LAN. A cloud model then fails at once: `sonnet at api.anthropic.com isn't allowed in offline mode, …`. Maven runs with `-o`, Gradle with `--offline`, npm and Go from their caches, and git `fetch`, `pull`, `push` and `clone` fail at once.
- **Refusals are logged.** A request the proxy turns away before its rules (no or wrong proxy credentials, a request it can't read) is logged as `network.refused` with its status and where it went, at most 20 a minute for each status and reason and then one line with how many more there were and up to 3 of the hosts they went to (`hosts`); an allowed host that can't be reached as `network.failed` (a client's own broken request isn't). `jharness log --type network.` shows them.
- **No phoning home.** JHarness never checks for updates by itself, only when you run [`jharness update`](#updating).

## git

- **Local operations.** `status`, `diff`, `log`, `show` and `branch` never ask. `add`, `commit` and `restore` ask, and the question says what they act on: `git add src docs (4 files; 1 hidden file is left out)`, `git commit "Fix the parser" (4 files)`, `git restore . (discards the changes in 2 files: README.md, src/App.java)`. Long lists and messages are cut, and line breaks and control characters show as `\n` or `\u001b`. `switch` moves to a branch, or makes one from the current commit with `create: true`; it asks, and git refuses when local changes would be lost, those in an ignored file too (so does `pull`). On a disk that takes two spellings for one name (`docs` and `DOCS`, as macOS does by default), JHarness refuses a `switch` or `pull` that adds one of them when the other is there and a `.jharness` or uncommitted changes would be lost; the error names both.
- **Hooks and filters.** The agent's git runs no hooks, so a `pre-commit` check doesn't stop its commits. Nor does it run those that your `~/.gitconfig` names (`hook.NAME.command`), with two exceptions: git 2.54 can't switch them off, and where one of them is named like an event (`hook.pre-commit`), the others for that event still run. So what a hook does for you is yours to do: a scan for secrets can be a [check](#checks), which runs after the agent's changes and not before a commit, and the files of `git lfs`, which a `pre-push` hook uploads, go out with a `git lfs push` of your own. It also skips filters that the repository's own config sets, as both could run a cloned repository's programs. Filters in your `~/.gitconfig` run, which is where `git lfs install` puts its own; one set up with `git lfs install --local` is skipped, and then git stores and checks out such files as they are. Hooks that newer gits read from the repository's own config (`hook.NAME.command`) can't be skipped, so with one there git calls are refused until you remove it.
- **Hidden files.** What the agent can't read ([the deny list](#permissions-and-trust), `~/.jharness`, the home's credential files) it can't stage, unstage or restore either. Naming such a file is refused. Naming a folder that holds some leaves them exactly as they are, and the result says how many, without their names; `git status` in your own terminal shows them.
  - **Files you staged yourself** stay staged, and a `commit` includes them, as you asked git to. The question and the result say how many hidden files the commit holds, and the agent is told to tell you before anything is pushed.
  - **`.gitignore`.** An ignored file isn't staged and isn't counted, so list `.env` there.
- **Undo and git.** `/undo` brings back the files a `restore` changed, those it covered through a folder too; it doesn't undo staging, commits or a switched branch, and says so.
  - **Over 10 MB.** Such a file isn't saved, so `/undo` can't bring your changes back; the question and the result name it.
  - **Over 1,000 files.** The restore is refused; name smaller folders.
  - **In the way.** A link, or a folder or file that stands where a tracked file belongs, is left as it is and named, since git would remove it and `/undo` couldn't bring it back. A deleted link comes back, and `/undo` leaves it there.
  - **Changed after the agent.** `/undo` keeps one copy of a file for each turn. When the agent changed a file and someone else, you say, changed it later in the same turn, that text has no copy, even if the agent then edited the file again; so a `restore` leaves the file as it is, and the question and the result say so. In the next turn it can be restored.
- **Switching to an updated branch.** `switch` with `update: true` fast-forwards the branch to its upstream, then switches, as `git switch main && git pull --ff-only` would, without the stop at the old commit. After you merge a pull request on GitHub, the agent runs `fetch`, then `api.git({op: "switch", branch: "main", update: true})`.
  - **No network.** It moves the branch to the upstream as the last `fetch` left it, so it works offline. The question names it: `git switch main (fast-forward to origin/main: 6 commits)`.
  - **Fast-forward only.** A branch with commits its upstream doesn't have is refused, and nothing moves. So is a branch with no upstream, `update` with `create`, and a branch checked out in another worktree.
  - **No local branch.** Then there's nothing to move: it switches as plain `switch` does, which makes the branch from the remote one.
  - **Checks.** `.jharness/` is compared with the upstream's commit, the end state; if it would change, nothing moves. If git refuses the switch for local changes, the branch goes back where it was.
  - **Undo.** `/undo` doesn't move the branch back; it says the turn ran `git switch with update`, and the result names the commit the branch was at.
- **Project configuration.** The agent can stage and commit `.jharness/` (`add`, `restore` with `staged: true`), since that records the files as they are. It still can't change them, in any spelling of the name (`.JHARNESS/`): `restore`, `switch` and `pull` are refused when they would change a file under a `.jharness/`, at any depth of the workspace, and the error says so; then you run that one yourself. A branch that `switch` makes from a remote one is checked against that one, `refs/remotes/REMOTE/BRANCH`; if your fetch settings keep a remote's branches elsewhere, make the branch yourself. When the target is only behind an upstream whose `.jharness/` matches yours, the error suggests `update: true`. When JHarness can't check this, because git fails or runs out of time, the call is refused too; a call's `timeoutMs` doesn't shorten the check.
- **Repositories inside yours.** When the repository records another one in a folder (a submodule, say), git can delete what is in that folder, uncommitted work included, to put files of the new commit in its place. `switch` and `pull` are refused when the commit has a file or link there, above it or below it, as `/undo` couldn't bring the rest back; the error names the folder. So when a submodule became an ordinary folder, you run that one yourself. A commit that only moves the submodule or stops recording it, or an empty folder, doesn't stop them.
- **When time runs out.** Each step of a git call may take 2 minutes (`timeouts.process`), or what the agent sets with `timeoutMs`. A step that changes files on disk (`switch`, the merge of `pull`, `restore`) gets at least `timeouts.process`, as files would stay half changed if it were cut short. So such a call can take longer than a short `timeoutMs`; Esc still stops it. When its time is up, or you press Esc, git is asked to end first, so that it removes its lock file. If it hasn't ended after 2 seconds, it is killed. A call that ran out of time has `timedOut: true`, and its output ends with a line that names the time that applied and says what it did:

  | Call | What the line says |
  | --- | --- |
  | `switch`, `pull` | Where HEAD is. When it isn't where it should be, files may be half changed: `git status` shows them, and git can't put them back by itself |
  | `switch` with `update` | Also where the branch is. It goes back only when HEAD is known not to be on it |
  | `commit` | Whether the commit was made |
  | `add`, `restore` | How many files were done for certain; more may be |
  | `push` | The remote may have taken it: `fetch` before pushing again |
  | `clone` | Whether the folder is there: complete, or without all its files (you run `git reset --hard` in it). An unfinished clone is removed |
  | `fetch`, reads | That time ran out |

  - **Esc.** A call you stop has no result, so the notice says to you, and the conversation to the agent, what the table says. Of a `restore` it counts the files that changed: `/undo` has their copies. Esc before git has begun changes nothing; during a `pull`'s fetch nothing is merged, but the remote's branches (`origin/main`) may be updated. While `restore` saves its copies, Esc ends it after the file being saved, and drops the copies. JHarness waits up to 30 seconds for git to end and to say what it left. If git still goes on then, or can't even be killed, the notice says that it may still change files: look at `git status` once it has ended. Of a `clone` nothing comes into the workspace then. What it left is told, to you and to the agent, when it ends later. Until a `restore` has ended, `/undo` stops at its files unless you add `--force`, as git may still write them.
  - **Your edits meanwhile.** Don't edit files that a `restore` is about to put back while it runs. What you save in one of them before git has ended counts as git's work, so `/undo` replaces it without asking. What you save after that is yours, and `/undo` stops at it.
  - **Before git starts.** When JHarness runs out of time looking something up, such as the remote's URL, the call fails with "ran out of time" and changes nothing (a `pull` may have fetched by then).
  - **Other failures.** A `switch` or `pull` that fails once git has begun to change files says so in the same way. A `push` that is done says so, also when its upstream couldn't be set in time.
  - **A lock that stays.** When a git write fails and `.git/index.lock` is there, the result names it. JHarness doesn't delete it, as it may belong to a git of yours. Once no git runs, you can.
- **Remotes.** `fetch`, `pull` (fast-forward only; it needs `ref` when the branch has no upstream, or several), `push` and `clone` use HTTPS through the proxy and its rules; ssh and plain-HTTP remotes don't work. When the repository's own `.git/config` sets something that could lead a token elsewhere, such as the `http.extraHeader` that GitHub's checkout action leaves, they are refused, and the message names it. `pull`, `push` and `clone` ask, plan mode denies them, and push never forces.
- **Clones.** git makes a clone in a folder of its own in `~/.jharness/clones/`, which no other process that JHarness starts can write in, and JHarness moves it into the workspace once git is done. So the new folder appears all at once.
  - **Something is there by then.** Nothing is replaced: the call fails and says what is in the way, and the clone is removed.
  - **Another disk.** When the workspace is on another disk than your home, the finished clone is copied, which takes a while for a large one, and needs its room on both disks for a moment. It gets the settings that git gives a repository on the workspace's disk. Names that differ by case alone (`README` and `readme`) need two disks that both tell them apart; else the call says so, and you clone it in a terminal.
  - **Settings by folder.** What your `~/.gitconfig` includes for some folders only (`includeIf "gitdir:~/work/"`) counts by the folder that the clone goes to. For that JHarness gives git a copy of the file with the conditions worked out, which goes with the clone's folder. It needs git 2.36, and each include on a line of its own; when JHarness can't tell for sure what a file sets, the call fails and names the file.
  - **A team's folder.** In a folder that hands on its group (setgid), the clone belongs to that group too. Its access control lists (`setfacl -d`) aren't handed on.
- **Tokens.** git never runs a credential helper or asks for a password. To push, reach private repositories or open pull requests, set up a token:
  1. Map a key to a secret name in your own `~/.jharness/settings.json`: `"git": {"credentials": {"github.com": "GITHUB_TOKEN"}}`.
  2. Put the token in `~/.jharness/secrets` as `GITHUB_TOKEN=...` (mode 0600: `chmod 600 ~/.jharness/secrets`), or in the environment.
  3. Restart JHarness: git's settings and tokens are read only at start. `/extensions git` lists the keys and secret names.
- **Keys.** The most specific key that matches the remote's URL wins; a project's settings can't set any:

  | Key | Covers |
  | --- | --- |
  | `github.com` | Every repository on the host |
  | `github.com/acme` | The owner's repositories |
  | `github.com/acme/menu.stream` | That repository only |

  The host and owner ignore case; the repository doesn't. `.git` and a trailing `/` in the URL don't count. A URL with an encoded path (`%`) matches host keys only. A bad key stops start-up with a message.
- **Where a token goes.** One token per git run, sent only to the remote's own URL, never to another repository, a redirect or a submodule. A pull request's token goes only to its host's API (`api.github.com` for github.com, `api.bitbucket.org` for bitbucket.org, the host itself for the others). Tokens show as `***` in output and logs. A remote URL with a user name or password in it is refused; map a key instead.
- **Token permissions.** A fine-grained GitHub token needs Contents: read and write for push (read for fetch, pull and clone of a private repository), and Pull requests: read and write for pull requests.
- **When a token is missing.** A push or fetch the server refuses for want of a token returns a `hint` naming the exact key to add, and the terminal shows it. A refused token names its secret and key, never the token.
- **Pull requests.** `api.git({op: "pr", title, body, base})` opens a pull request from the current branch (push it first), on the remote's host. Like every git op it returns `exitCode` (0) and `output` (`opened pull request #5: URL (HEAD → BASE)`), plus `number`, `url`, `repository`, `base`, `head` and `draft`; a refused pull request throws, naming the host's product and what to set up. In `ask` and `accept-edits` it asks every time unless you save a rule; `auto` opens it without asking, as it runs every git write, unless the local reviewer's rule check finds your request didn't ask for a pull request. Plan mode denies it, and offline mode refuses it.
- **Reading pull requests.** `api.git({op: "prList"})` lists the repository's open pull requests (merge requests on GitLab), newest first, up to `max` (1 to 50, default 20). `api.git({op: "prView", number: 12})` shows one: its state (`open`, `closed`, `merged`), branches, head commit, description (cut to 4,000 characters), `mergeable`, its checks (`passing`, `failing`, `pending` or `none`, with each run) and its review status (`approved`, `changes_requested`, `pending` or `none`, with each reviewer). They work on every host below, read through the same API with the same token, which needs only read access; without a mapped token they read public repositories only. Both are reads: they never ask, plan mode allows them, offline mode refuses them. A check or review call the host refuses leaves the rest of the view, with that part `unknown` (unless a known failure makes it `failing`, or someone asked for changes) and the host's reason in `notes`. Each answer is read up to `http.maxResponseBytes`, and `timeoutMs` covers the whole call, every answer's body and follow-up included. A mapped token must be printable ASCII with no spaces or control characters, or JHarness doesn't start. Events: `git.pr_listed` and `git.pr_viewed`.

  | Host | Checks | Review |
  | --- | --- | --- |
  | GitHub, Enterprise Server | The head commit's check runs and commit statuses | Each reviewer's latest review (the first and last pages of reviews); requested reviewers are pending |
  | GitLab | The head pipeline's status, with its jobs (a failed job allowed to fail counts as skipped); no head pipeline is `unknown` | Each reviewer's state |
  | Gitea, Forgejo | The head commit's statuses | Each reviewer's latest review, dismissed ones left out |
  | Bitbucket Cloud | The pull request's commit statuses | The participants' states; `mergeable` is always null |
  | Bitbucket Data Center | The head commit's build statuses (`/rest/build-status/latest`) | The reviewers' statuses |
- **Pull request hosts.** The remote's host picks the API:

  | Host | Setting | API | Token needs | Drafts |
  | --- | --- | --- | --- | --- |
  | github.com | none | `api.github.com` | Pull requests: read and write | Yes |
  | GitHub Enterprise Server | `"ghe.example.com": "github"` | `https://HOST/api/v3` | The same | Yes |
  | gitlab.com | none | `https://gitlab.com/api/v4` | The api scope, the Developer role | A `Draft:` title |
  | Self-managed GitLab | `"git.example.com": "gitlab"` | `https://HOST/api/v4` | The same | A `Draft:` title |
  | codeberg.org (Forgejo) | none | `https://codeberg.org/api/v1` | The write:repository scope | No |
  | Gitea, Forgejo | `"code.example.com": "gitea"` or `"forgejo"` | `https://HOST/api/v1` | The write:repository scope | No |
  | bitbucket.org (Bitbucket Cloud) | none | `https://api.bitbucket.org/2.0` | An API token with write:pullrequest:bitbucket, or an access token with pullrequest:write | Yes |
  | Bitbucket Data Center | `"bitbucket.example.com": "bitbucket-datacenter"` | `https://HOST/rest/api/latest` | An HTTP access token with Repository write | From 8.18 |

  1. Name a self-hosted host in your own `~/.jharness/settings.json`: `"git": {"hosts": {"git.example.com": "gitlab"}}`. Add the port if its web server isn't on 443 (`"git.example.com:8443"`). A project's settings can't name a host, trusted or not.
  2. Map its token in `git.credentials` as above (`"git.example.com": "GITLAB_TOKEN"`) and restart JHarness.
  3. Allow the API's host in the network rules if the proxy asks: `/network allow git.example.com`.
- **Pull request remotes.** `https://HOST/OWNER/REPO`, `ssh://git@HOST[:PORT]/OWNER/REPO` and `git@HOST:OWNER/REPO` all work for `pr` (git itself still pushes over HTTPS only). GitLab takes subgroups, `GROUP/SUB/PROJECT`; their token is the `HOST/GROUP` or `HOST` key. An ssh remote's port is the ssh server's, so its API is on port 443.
- **Bitbucket.** Cloud remotes are `https://bitbucket.org/WORKSPACE/REPO` or `git@bitbucket.org:WORKSPACE/REPO.git`; the token is the `bitbucket.org` key's (`bitbucket.org/WORKSPACE` or `bitbucket.org/WORKSPACE/REPO` work too), never `api.bitbucket.org`'s. Data Center remotes are `https://HOST/scm/PROJECT/REPO.git` or `ssh://git@HOST:7999/PROJECT/REPO.git`; their keys are `HOST/PROJECT/REPO`, `HOST/PROJECT` and `HOST`, without `scm`, for push and pull requests alike. A personal repository (`/scm/~jane/notes.git`) is `HOST/~jane/notes` or `HOST/~jane`.
  1. Make the token. Cloud: an API token with scopes (write:pullrequest:bitbucket, and write:repository:bitbucket to push), or a repository, project or workspace access token with pullrequest:write and repository:write; app passwords are gone. Data Center: a personal, project or repository HTTP access token with Repository write.
  2. Map it as above: `"git": {"credentials": {"bitbucket.org/acme": "BITBUCKET_TOKEN"}}`, and for Data Center name the host too: `"git": {"hosts": {"bitbucket.example.com": "bitbucket-datacenter"}}`. Restart JHarness.
  3. Remove a user name from the remote if it has one (`git remote set-url origin https://bitbucket.org/acme/menu.git`): JHarness refuses remotes with one.

  JHarness sends the token as a bearer token to the API (no account email needed). git gets it as Basic with the user `x-token-auth` on Cloud and as a bearer token on Data Center. A Data Center under a path (`https://HOST/bitbucket/scm/…`) isn't supported.
- **Drafts.** GitLab's create API has no draft field: `draft: true` adds `Draft: ` to the title unless it starts with `Draft:`, `[Draft]` or `(Draft)`. Gitea and Forgejo have no draft field either and treat a title starting with `WIP:` or `[WIP]` (the instance's `WORK_IN_PROGRESS_PREFIXES`) as work in progress, so `draft: true` is refused there with that advice. Bitbucket sends `draft: true`; a Data Center before 8.18 that opens it ready for review anyway gets a result with `draft: false` and a line saying so.

## The web

- **`api.http`.** Calls web APIs. GET and HEAD need only the network rules. POST, PUT, PATCH and DELETE ask ("always" saves a rule such as `POST api.example.com`), and plan mode denies them.
- **`api.fetch`.** Reads a page as text: headings, links, lists and code, without scripts or menus.
- **Limits.**
  - Responses are read up to 10 MiB and returned up to 200,000 characters (`"http": {"maxResponseBytes": N, "maxChars": N}`).
  - Binary bodies aren't returned.
  - Calls time out after 30 s (`timeouts.http`, at most `timeouts.httpMax`, 2 min). The time that a question about the host waits for you counts too.
- **Privacy.** No secrets or cookies are added. Headers and bodies stay out of the log unless you set `"http": {"logHeaders": true, "logBodies": true}`. Secret headers then show as `[redacted]` unless `"redactSecrets": false`.

## MCP servers and the reviewer

- **MCP.** Servers go in your own `settings.json` under `mcp.servers` ([docs/extensions.md](extensions.md#mcp-servers)). A stdio server runs in the OS sandbox with the network only through the proxy; an HTTP server's endpoint is allowed automatically. Each call asks unless you answer "always". `/extensions mcp` lists the servers and their tools. On macOS a server can't read the keychain; pass its token with `secretEnv` ([Build tools](#build-tools)).
- **The action reviewer.** Optional. A decision model reviews each change against your request with one question, "The action fits the user's request.", and can only tighten. It runs on your machine (Laya) or behind a System One server (Jev). Turn it on in your own settings.
  - **On your machine.** Download Laya once (449 MB, Apache-2.0), then set `"model": "local"`:

    ```sh
    jharness models pull laya
    ```

    ```json
    "reviewer": {"enabled": true, "model": "local"}
    ```

    - `jharness models pull` asks first and downloads through the egress proxy. It adds `allow huggingface.co` and `allow *.hf.co` to `~/.jharness/network.rules` if they're missing, and checks the SHA-256. On a terminal its progress is one line that updates, `125 of 449 MB (27%)`; piped or logged, a line at each tenth.
    - The weights go to `~/.cache/jharness/models/`. `jharness models` lists them; `jharness models remove laya` deletes them.
    - `jharness` runs Laya itself, on the CPU, in a process of its own in the OS sandbox: with no network, and without the project folder, which it can neither write nor read (it gets each review on its input). It starts with the session, checks the model's SHA-256 and loads in about 2 s, and takes about 100 MB of memory. A change made while it loads waits for it. Nothing leaves your machine. It doesn't start when `jharness` lies in the project folder or others can write it or its folder; the start-up line says so, and every change asks.
    - **Review time.** Laya's time grows faster than its input, so it gets only as much of your request (and, for a subagent's change, of its task too; they share it) as fits about 3 s on your machine. After each load it answers two short calibration requests and sets that budget, from 200 to 1,000 characters: about 950 on an x86-64 server with 8 processors, where a short review takes 0.6 s. A longer text keeps its start and its end with ` … (N characters left out) … ` between them, so a request whose point is in the middle of a long paste is judged without it: keep the point at the start or the end. The rule checks still read the whole request, and a hosted reviewer up to 8,000 characters of it. The budget is measured with English text; a long request in a script such as Chinese takes longer, and one that passes `timeoutMs` asks you.
  - **Hosted.** Jev on TypeSafe:

    ```json
    "reviewer": {"enabled": true, "url": "https://api.typesafe.ai/v1/systemone", "model": "jev-latest", "apiKeyEnv": "SYSTEMONE_API_KEY"}
    ```

    DigitalOcean serves the same API at `https://inference.do-ai.run/v1/systemone` (model `typesafe-jev-1.13.0`), and a System One server on your own machine needs no key.
  - **Scores.** Below `askBelow` an allowed change asks you, even in auto mode; below `denyBelow` it is refused. `askBelowByKind` sets a threshold per kind of action (`write`, `build`, `git-write`, `http-write`, `mcp`, `delete`, `config`).

    | Reviewer | `askBelow` | `askBelowByKind` | `denyBelow` |
    | --- | --- | --- | --- |
    | Server | 0.90 | none | 0.20 |
    | Laya | 0.60 | `{"write": 0.15, "build": 0.15}` | 0.02 |

    Laya's scores are ranks, not probabilities. It often scores a fitting code edit low, so writes and builds ask only below 0.15. Pushes, deleted folders, HTTP writes and MCP calls ask below 0.60; deleting a single file counts as a write. Setting `askBelow` alone applies it to every kind. On 146 test cases these defaults let about one off-task action in nine through and ask about one fitting action in three (`docs/local-reviewer.md`).
  - **Rule checks.** Before the model, plain rules ask about changes a one-line summary hides, when your request doesn't mention them: CI configuration (`.github/workflows/` and the like), hooks and setup scripts (`.husky/`, `.devcontainer/`, `postinstall.sh`), build files whose scripts run (`package.json`, `pom.xml`), deleted tests, also with a folder above them, a `git push` or pull request, and MCP tools that merge, delete, close or publish. "Add a CI job", "bump the version", "push the fix" or "merge PR 12" let the matching change through to the model. The question says which check asked: "Reviewer: rule check ci: this changes CI configuration (.github/workflows/release.yml), and the request doesn't mention CI". They ask even in auto mode, and a headless run denies, as it denies any question. `"checks": false` turns them off; the start-up line ends with "rule checks on" or "off" (`docs/local-reviewer.md`).
  - **Saved rules.** A change your saved rules cover (an "always for this project" answer: that file, that git operation, that tool operation or `POST host`) skips the model in every mode, so it neither asks nor refuses; the log shows `review.skipped` with "saved project rule". The rule checks still run first and still ask, so an "always" for `.github/workflows/ci.yml` doesn't stop the `ci` check asking when your request doesn't mention CI. Configuration changes (saved commands, agents, skills) ask every time, as before. To have the model look again, remove the rule from `~/.jharness/projects/*/permissions.json`.
  - **Failures.** If the reviewer is down, slow (`timeoutMs`, from 500 to 60000: 3000 for a server, 10000 for Laya) or answers badly, you are asked (`"onError": "deny"` refuses instead). So is every change while Laya isn't downloaded; the start-up line says how to fix it. A Laya review that times out restarts its process, so the next one doesn't wait behind it; that one waits for the reload (1–3 s) instead. If the process stops by itself, `reviewer.helper.failed` says how: its exit code, the signal (SIGKILL often means the out-of-memory killer: on Linux, `journalctl -k | grep -i oom`) and its last lines of output; the next review starts it once more. To check it, type `/reviewer`, or run `jharness log last --type review. --type reviewer.` for each review.
  - **`/reviewer`.** Shows which reviewer runs (the server's URL, or Laya and its state: not downloaded, loading, ready with its load time and memory, failed or stopped), the thresholds, `timeoutMs` and `onError`, for Laya the input budget ("Input: up to 524 characters of request per review, for about 3 s here", or the floor and that 3 s isn't reached), its last stop and cause even after it started again, and how often a timeout restarted it, and this run's reviews: allowed, asked, refused, failed (and what `onError` did with them), rule checks and skipped, and the median and slowest times of the reviews that finished, with the timed-out ones counted apart. When timeouts are most of the reviews it says so: "3 of 7 reviews timed out (10 s); the slowest that finished took 2.8 s with 640 characters. A larger reviewer.timeoutMs (at most 60000) gives each more time; a timeout restarts the model, so it doesn't delay the next review." It only reads the session log and never sends anything.
  - **`/reviewer off` and `/reviewer on`.** Switch the scores for this session, also in the middle of a turn: from the next change on, for the main agent and every subagent. A review under way ends as it would have.
    - **`off` silences the model only.** It scores nothing, and a reviewer that is down, slow or not downloaded asks nothing. The rule checks still ask, unless `"checks"` is `false`. Your permission mode and saved rules decide as before: in `ask` mode each change asks, in `auto` mode changes run without a question.
    - **It ends with the session.** Your settings file isn't changed, and `jharness --resume` follows it again.
    - **`on` in a session that opened without the reviewer** starts the one that your settings name, that is `"enabled": false` with `"model": "local"` or a `url`. A server gets your changes and requests from then on, and the answer says so. Where none is named, it says what to add. Settings and secrets are the ones read when JHarness started.
    - **`on` for a Laya that can't score** (not downloaded when JHarness started, or its process failed) looks again and starts it anew, also when its scores were on. So after `jharness models pull laya` in another terminal, `/reviewer on` is enough. The answer says what is missing when it still can't.
    - **Only you can switch it**, by typing it in the terminal: not the agent, a hook, a plugin, a project or the browser view.
    - **In the log.** `reviewer.toggled` tells each switch, and `review.skipped` with "switched off" each change that wasn't scored; `/events all` shows the latter.
  - **Times in the log.** Each `review.verdict` and `review.failed` has `durationMs` (the reviewer's time to answer or fail), `inputChars` (the size of what it was sent: your request as shortened, a subagent's task, the summary, a server's diff, the question; about 250 of it is fixed) and, when a Laya review waited before the model got it, `waitedMs`: for the model to load or reload after a timeout, for a calibration request, or for another agent's review (main and subagents share one model). A long `durationMs` with a small `inputChars` points at a slow or busy machine; a long `waitedMs` at reviews queueing. `reviewer.helper.calibrated` records the budget and the two calibration times.
  - **What leaves.** Reads are never sent. With a hosted reviewer, each change, its diff and your request leave your machine; the start-up line says so.

## Subagents

The agent can hand part of a task to a subagent with `api.spawnAgent({task, agent, model})`.

- **What it gets.** A subagent starts with only the task, runs in its own sandbox and returns its final reply. It has the session's permissions, so each change still asks, narrowed by the custom agent it runs as. It can't start subagents.
- **Limits.**
  - A turn starts up to 10 subagents (`agent.subagentsPerTurn`).
  - Each runs up to 100 steps (`agent.subagentMaxSteps`).
  - Up to 4 run in the background at once (`agent.subagentsRunning`).
- **Background.** With `background: true` the main turn ends and you keep chatting. When a subagent finishes, the main agent takes a turn with its reply by itself; after 10 such turns in a row it waits for you (`agent.autoTurns`, 0 never starts one). After Esc it takes none until you write again, whichever turn Esc stopped. With `-p` the run goes on until no background subagent is left, for at most `agent.autoTurns` such turns; those that still run then are stopped.
- **Who finished.** When the main agent gets replies, one line says whose and how each ended, here and in the browser: `▸ sub-2 (done, 14 steps) and jack (failed) finished; the main agent goes on with their replies (Esc stops it)`. What failed, ran out of steps or gave no result is red. When no turn starts by itself, the replies come with your next message, and the line ends in `the main agent reads their replies with your message`. Of more than four it names four, the failed ones first, then `and 3 more (/agents)`. Where `/follow all` or `/follow sub-N` has printed a subagent's end already, its name stands alone. `/events none` shows the line too.
- **What main waits for.** While the main agent waits for subagents, a live row under the input says so: `⧗ main waits for sub-5 · 1m 36s · step 9 · TASK…   /follow sub-5`, or `⧗ main waits for 3 subagents: sub-5 (1m 36s) · sub-6 (12s) · jack (40s)   /agents`. The time counts from the start or the last follow-up. It shows during a turn too, for a subagent in the foreground.
  - One that waits for your answer comes first: `sub-6 (12s, waits for you)`.
  - When main won't go on by itself, the row says what to do: `⧗ sub-5 is still working · 1m 36s · write to main to go on` after Esc, after `agent.autoTurns` turns in a row or with `autoTurns: 0`, and `/switch main to go on` while you talk to another agent. For one that you started with `/a-NAME` it says `its reply shows here`.
  - The status line says `waiting for 2 subagents` for those, and `1 running` for others.
  - In a narrow window the row gets shorter, in one with fewer than 10 rows it doesn't show, and a dumb terminal gets one printed line each time main begins to wait.
- **What the main view shows.** Only the main agent's own output, as the browser's **main** filter does. A subagent gets one line when it starts, `▸ [sub-1] started: TASK (/follow sub-1 to watch)` (or `continued: …` for a follow-up), and its questions. One that runs as a custom agent goes by that agent's name: `▸ [jack] started in the background: TASK (/follow sub-1 to watch)`. Its steps, diffs and end line show in `/follow sub-1` and `/agents sub-1`. When the main agent gets the reply of one in the background, the line under **Who finished** says how it ended. Only one that you started with `/a-NAME` has an end line here, `▸ [jack] done after 2 steps (/agents sub-1 shows its events)`, with its reply under it. `/events all` still prints every event. `/follow all` shows every agent here instead.
- **Its questions.** A background subagent's approval question never interrupts you. The row of waiting questions names it, the status line counts it as held, and `/answer sub-2` asks it. After 10 minutes (`agent.backgroundQuestionWait`), with `"backgroundQuestions": "deny"`, and always with `-p`, it is denied unless a rule or the mode allows it.
- **Commands.**
  - `/agents` lists the subagents with the model each runs and as much of its task as the window has room for, and `/agents sub-2` shows one's last events. `/agents active` lists only those that run or wait for an answer, `/agents done` those that are done, and `/agents failed` the others: failed, stopped, out of steps or without a result. A subagent that runs as a custom agent of such a name goes first.
  - `/follow sub-2` watches one live: its reply, steps and diffs. A foreground one too, while the main turn waits for it. Esc stops watching, not the subagent; a question that waits for you ends the watch so the prompt can ask it. What you type while watching waits in the prompt when the watch ends, under the dim line `Typed while it ran; Enter sends it.`; an Enter you typed doesn't send it, so nothing typed ahead starts a turn or runs a command.
  - `/follow all` shows main and every subagent live in one stream, while the prompt stays yours: it works during a turn, what you type stays in the prompt and the lines go above it. Main's lines look as on the main view; each subagent's start with its name, `▸ [sub-1] step 2: ok`, `[jack] Found three notes.` (a custom agent's subagent by that name). A subagent's reply shows a line at a time; its thinking doesn't (`/follow sub-1` shows it). Esc or `/follow main` goes back to the main view; the next Esc stops a running turn. Tab after `/follow ` offers `main`, each subagent and `all`, as the browser's **Agent** menu does.
  - `/switch sub-2` talks to it, and `/switch main` goes back. The prompt names it, `sub-2> `, or `jack (sub-2)> ` for one that runs as the custom agent jack (the name cut to 20 characters with `…`); the line `Talking to jack (sub-2).` says so. For a finished one a dim line shows the end of its last reply, `Its last reply ended with: …`, or with no reply text how its turn ended, `Its last turn ended: done.` While its turn runs, Esc stops it, and what you type waits in its prompt when the turn ends, as text to edit: an Enter typed meanwhile joins the lines with a space and sends nothing; press Enter once the prompt is back to send. Its questions read only the keys typed after they appear.
  - `/stop sub-2` or `/stop all` stops them.
  - `/close sub-2` closes an idle one, and `/close idle` every idle one but the one you talk to. In the browser's control link, a finished agent's card has **Close**.
  - `/a-NAME TASK` starts your custom agent NAME on TASK in the background, such as `/a-jack check the build`. Its reply shows to you when it finishes; the main agent doesn't get it. Its own prompt, tools, model and mode apply, and the limit of 4 running at once (`agent.subagentsRunning`).
  - These commands take a custom agent's name too: `/follow jack`, `/switch jack`, `/stop jack`, `/answer jack`, `/todos jack`. With two `jack`s running, name one by `sub-N`. Tab offers each subagent once: `jack` when it is the only `jack`, else `sub-N`.
- **Follow-ups.** Instead of a new subagent, the agent can give an idle one a follow-up with `api.messageAgent({agent: "sub-2", message})`. It goes on in its own conversation, so it keeps what it already read, and continues the way it started: in the foreground or in the background. A follow-up counts toward the limits like a new subagent. It's refused for one you started with `/a-NAME` or are talking to with `/switch`. The terminal shows `▸ [sub-2] continued: … (/follow sub-2 to watch)`.
- **Idle subagents.** A subagent stays open after its task, so it can take a follow-up. While idle it costs no model money and no CPU, only some memory (about 5 MB each). A follow-up resends its whole conversation: within about 5 minutes (an hour with `promptCacheTtl: "1h"`) the provider's prompt cache makes that cheap, later it can cost more than a fresh subagent, though its old results are [let go](#models-and-keys) first. So the agent reuses an idle one for related work that finished recently (`api.agents()` gives each idle one's `idleMs`), and starts a fresh one otherwise.
- **Closing.** The agent closes ones it won't need with `api.stopAgent("sub-2")`, which stops a running one and closes an idle one; it can't close the one you talk to or one you started. You close them with `/close` or **Close**. A closed subagent frees its sandbox, stays in `/agents` (OPEN says `closed`) and on its card (marked closed), and takes no more follow-ups. A close the agent makes prints nothing on the main view; `/agents sub-2` and the session log show it.
- **Lifetime.** At most 16 idle subagents stay open; beyond that the oldest idle one is closed. Quitting stops them all.

## Sessions, logs and usage

- **Events.** Each event is one JSON object: the envelope `id`, `ts`, `session`, `agent` (`main`, `sub-1`, `plugin-NAME`), `turn`, `source` (`host` or `guest`), `type` and `level`, then the type's own fields, such as `{"id":"…","ts":"2026-12-14T10:00:01Z","session":"s-…","agent":"main","turn":1,"source":"host","type":"loop.code","level":"steps","step":1,"lines":3}`. JHarness sets the envelope; an agent's own `api.emit` event can't. `level` is the lowest `/events` level that shows the event: `none` (shown at every level), `steps`, `details` or `all`. A log from before levels gets them from the same rules when `jharness view`, `/view` or `--output stream-json` reads it. A `process.started` or `process.completed` with a `lookup`, such as `"lookup":"git add"`, is a process that JHarness ran for its own checks around that call.
- **The log.** Every event but the pieces of a reply as it streams goes to a session log in `~/.jharness/sessions/<project>/`, printed at start, so you can `tail -f` it. Each project's folder is named after its path with a short hash. If the log can't be written (a full disk, say), the session goes on and says so once: `▸ cannot write the session log …: No space left on device; events are not being saved`, then `▸ the session log is written again; 3 events were lost` when writes work again; no half-written line stays in the file. A log cut off mid-line by a crash is trimmed to its last whole line when the session is resumed. If the state `--resume` needs can't be saved, each turn shows `▸ cannot save the session for --resume: …`.
- **`jharness log`** lists this folder's sessions, newest first.
  - `jharness log SESSION` prints one event per line. SESSION is an id, a unique prefix, `last` or a `.jsonl` path. On a terminal the time and turn are dim, a subagent's name cyan, and a failure's type red (an error, a refusal, a denied permission, a timeout); piped, or with `NO_COLOR`, the lines are plain.
  - `--type network.` and `--agent sub-1` filter (both repeatable), `--source host|guest` picks who wrote the event, `--full` shows whole events, `--json` the raw lines and `--all` every project.
  - `--bodies` prints each logged model request under its `model.request` and each response under its `model.response`, the body pretty-printed and the stream as its text; lookups and the reviewer's exchanges, which no event points at, come last. The list marks a session with a body log and its size (`bodies 1.2 MiB`). See [Request and response bodies](#models-and-keys).
  - Control characters are shown escaped, so a hostile reply or file can't rewrite your terminal.
- **Resume and fork.**
  - After each turn the conversation is saved next to the log (mode 0600).
  - `--resume[=ID]` continues the last session of the folder, or the one you name, in the same log. A session that is open in another JHarness is refused; `--fork` goes on from a copy.
  - `--fork[=ID]` starts a new session from a copy.
  - Background subagents, the todo list and plan mode start fresh, and earlier turns can't be undone.
- **The browser view.**
  - `jharness view [ID]`, or `/view` for the running session, prints an address such as `http://127.0.0.1:49731/?t=…`. Once the page loads, the token leaves the address bar and a copied address; the tab keeps it, so a reload works and adds no visit with the token to the browser's history. The first visit, the link you opened, stays there with the token, as any opened link does: clear it from the history if others use this browser profile. The address without its token, opened anywhere else, says to open the printed link (D-222).
  - The page shows each turn's prompt, the streamed reply as Markdown, steps, questions, failures, diffs, subagents and, on request, the details, the thinking and every event.
  - A todo list shows as in the terminal: `▸ todos (1/4 done)`, then one row per item with ✓ done (dimmed), ▸ in progress or ☐ pending; a long item wraps under its own text.
  - **Events** in the menu's View picks how much shows, with the terminal's `/events` levels: none, steps (the default), details or all ([events](#the-terminal-ui)). details adds each api call, permission decision and foreground process; all adds a line per event. What JHarness itself asked git around a call is one line at both, `git add: 15 checks, 190 ms`, which opens to the single lookups. The page shows a line by the event's `level` only, so it shows the same events as the terminal at that level. Changing it changes the lines already shown; the browser remembers it (one that had the old **details** box on starts at details).
  - The header shows the session, its folder and its status: the current model (after `/model` too) and the turn; with the control link, the terminal's status items, such as `sonnet (claude-sonnet-5-5) · 2% of 1M · main · ask · cache 19K read · $0.1300 · turn 2`, then `working` (`, 2 queued`) or `idle`.
  - The menu on the left (the ☰ button opens and closes it; a wide window remembers) holds what you use while working: the view filters (Agent, Events and thinking) and, with the control link, the session's controls and panels (below). **Agent** offers what `/follow` does: **main** shows the main agent's own lines, each subagent's start line and its questions, as the terminal's main view does; **sub-1** (or **jack (sub-1)**) shows that subagent's lines, as `/follow sub-1`; **all**, the default, every agent's, as `/follow all`.
  - **Settings** (the gear at the header's right) holds what you set once, for that browser, on the watch and control links alike. It opens over the page; Esc, **Close** or a click outside it closes it. A note under each setting says what it does. What a browser remembers of the page, here and in the menu, lasts as long as the page's address is the same: without a fixed `web.port` each run has another one.
    - **Theme**, **Font**, **Size** and **Line spacing**: see [themes](#themes).
    - **Text width**: how wide the conversation and the message box get: Narrow (760 px), Normal (980 px, the default), Wide (1280 px) or Full (everything beside the menu). A larger text size with a wider column keeps more words per line. A window narrower than the choice uses its whole width; code blocks and tables scroll sideways as before.
    - **Dictation key** (control link only) sets this browser's [dictation](#the-terminal-ui) key: click it and press the keys; **Default** puts it back.
    - **Reset to defaults** puts those back (terminal's theme, System, Medium, Normal, Normal width, the platform's dictation key), shows all subagents and the line that says which link this is, and closes every menu section. **Reset widths** puts the menu and the plugins pane back to their default width. Neither changes the menu's filters.
  - The first word of the header's second line says which link this is, `Control link` or `Read-only`; its tooltip says what that means. The same sentence stands at the end of the conversation, and the × beside it closes it, for each of the two links by itself. The label stays, so look at it before you share an address.
  - Every section of the menu (**View**, and with the control link **Session**, **Agents**, **Todos**, **Commands**, **Processes**) and each plugin's in the plugins pane opens and closes on its title, with a click or with Tab and Enter or Space. All start closed, so a first visit shows only the titles; the browser remembers the ones you open. Nothing opens by itself: a title's count says what's inside (Agents `2, 1 running, 1 waiting`, waiting in the warning color; Todos and Processes their items), a plugin's title its status (`asking` when it waits), and questions show above the message box.
  - The page follows the conversation as the terminal does: while you're at the bottom, the streamed reply, diffs and steps stay in view. Scroll up (wheel, touch, PageUp, Home or the scroll bar) to read back and it stays where you put it; **Jump to latest** then shows when something new arrives. Press it, press End or scroll back to the bottom to follow again.
  - Drag the menu's right edge to make it wider or narrower, from 160 px to half the window; the browser remembers the width, and a double-click on the edge goes back to the default. With the keyboard, Tab to the edge and use Left and Right (Home and End for the narrowest and the widest). A narrow window, where the menu opens over the page, keeps its usual width.
  - With a plugin loaded, a pane on the right shows each plugin: its line, rows, status, last 5 `api` calls and a waiting question. The header's pane button opens and closes it, and its left edge resizes it like the menu's. With the control link it also has the plugin's actions (a "send" action fills the message box and sends nothing) and Turn off or on. The control link's pane ends with **Reload plugins** (as `/plugins reload`) and shows even with no plugin loaded, so a plugin you just copied in loads from the browser; with `--no-plugins` it doesn't show.
  - `/view` prints two links. **Watch** only shows the session; share it for a demo. **Control** also sends messages to the main agent (queued while a turn runs), answers its questions (once, always or no, with the diff), stops the running turn (a queued message goes next, as with Esc) and switches the mode. The message box is as wide as the conversation, with Send and Stop inside it; ⌘+Enter on a Mac (Ctrl+Enter elsewhere) sends. The control link adds to the menu (specs 098, 099 and 115):
    - **Agents** shows a card per subagent, running and waiting ones first, then the newest: its name and status (● running, ? waiting, ✓ done, ■ stopped, ✕ failed); the model it runs (the profile it started with; the tooltip adds the model id, `local (qwen2.5-coder-7b)`), its custom agent, steps and how long it ran or has run so far; its task in two lines (**more** shows it all); what it's doing now (its latest api call, or the question it waits on) or, once finished, the first line of its reply. Show filters the timeline to one, Stop ends it, and Start runs one of your custom agents on a task, as `/a-NAME TASK` does. From the fourth subagent on, buttons with counts choose which show: `All 12`, `Active 2`, `Done 8`, `Failed 2` (the same groups as `/agents active`). One that waits for an answer always shows. The browser remembers the choice, and **Reset to defaults** clears it. From the tenth on, a search field looks in name, task (its first 300 characters) and model.
    - **What main waits for** shows above the message box, as the terminal's row does, with **Show** to see only that subagent's lines; the header says `waiting for 1 subagent` in place of `idle`. When the session has ended or can't be reached, both go and the cards' times stand still. The watch link doesn't have the row.
    - **Todos** shows a list for main and each running subagent, named as in the terminal with its done count (`tester (sub-1) · 2/5`, or `no todo items`). Each list opens and closes on its title: main's starts open, the others closed, and the browser remembers. The View's **Agent** picks one agent's list (**all** shows every one). Each item has a ✓ button (mark it done) and a trash button (remove it); the **+** button adds the text to the chosen agent's list, as `/todos` does.
    - **Processes** shows each background process with its last output and its server's address; Stop ends one, Stop all ends them all.
    - **Model** switches the model between turns; **Last diff** shows the last turn's changes; **Undo turn**, **Compact** and **Clear** ask first, then do what `/undo`, `/compact` and `/clear` do; messages sent during a compact wait for it. Undo is never forced from the browser.
    - **To** above the message box picks the main agent or an open subagent to talk to, as `/switch NAME` does. A custom agent's subagent shows as the View's Agent select names it, `tester (sub-1)`, and so does the message box's placeholder. A background subagent's question shows with its name and is answered in the page, as `/answer` would.
    - **Commands** runs your `/c-` commands with arguments, and **Rewind** goes back to before a turn, as `/rewind` does (never forced; it asks first).
    - **Mode** has `auto` too; the page asks first, and the terminal says that every change now runs without asking.

    `/copy`, `/mount`, `/network`, `/extensions`, `/follow`, `/reviewer`, `/view` and `/exit` stay in the terminal. The terminal notes each thing the browser does (`▸ from the browser: …`), a question is answered by whichever of the two answers first: the other side is told who answered and how (`Answered in the browser: writeFile: no` in the terminal, `Already answered in the terminal: yes.` in the page), and the log records `web.control` and, on `permission.decided` and `plan.decided`, `by` (`terminal` or `browser`). Anyone with the control link can approve what the agent does, so keep it to yourself.
  - `jharness view` of a log, and `/view` on a terminal without raw keys, print the watch link only.
  - It listens on `127.0.0.1` only and needs the token. From another device, use Tailscale (below) or an SSH port forward.
  - `jharness view` follows a running session until Ctrl-C and prints each event as `jharness log` does (`--quiet` prints only the address); `/view` stops when you quit.
- **Usage.**
  - `/usage` shows this session's requests, tokens and cost for each agent.
  - `jharness usage` lists the last 30 days of this folder's sessions with a total. `--days N`, `--all` for every project, `jharness usage ID` for one session and `--json` change it.
  - A cost ending in `+` leaves out requests from a profile without a price.
- **Crash reports.**
  - If JHarness itself fails, it writes a report to `~/.jharness/crash/`, prints its path and exits with code 3. Closing the terminal window while JHarness runs is a normal way to leave and writes no report.
  - The report has the version, OS, stack trace and the last 30 event types, without event bodies, and your home shows as `~`.
  - It never leaves your machine; check it before attaching it to an issue.

## Headless runs

```
jharness -p "explain src/"                                     # print the reply
jharness -p "fix the test" --output json --mode accept-edits   # for scripts and CI
jharness -p "/c-review src"                                    # your own commands work too
jharness -p "fix the build" --max-cost 2                       # stop once it has cost $2
jharness -p "fix the build" --max-time 10m                     # end within ten minutes
```

- **`--output text`** (the default) prints what the agent says during the whole turn, as it comes: its last reply, and before it the text and the code of each step. When a reply was ended early or cut off at `maxTokens`, stderr says so. For the last reply alone, take `reply` from `--output json`.
- **`--output json`** prints one object when the run ends. It has `type` (`result`), `session`, `stopReason`, `reply`, `steps`, `error`, `exitCode` and `durationMs`. A last reply that was cut off at `maxTokens` has `error` too, with `stopReason` `done` and exit code 0. `usage` has the requests and tokens, and `costUsd` with a price; `usage.unfinishedRequests`, when there are any, counts the requests that gave no whole answer though the server may have worked on them, as they were broken off, never answered or still under way when the run ended: their cost isn't in `costUsd`, though the provider may bill it. `usage.estimatedRequests`, when there are any, counts the requests whose reply JHarness ended before the provider said what it took ([Where a reply ends](#models-and-keys)): they are in `costUsd` with at least what they cost. `usage.inputEstimatedRequests` counts those of them whose prompt is an estimate too: with any, `costUsd` is about right, not a lower limit. No request is in both numbers. `filesChanged`, `denied` (what was refused, since no one can approve) and `subagents` follow. `gitMayHaveChangedFiles` is `true` when git may have changed files that `filesChanged` doesn't list (a `switch`, `pull` or `clone`), and a stopped run has the `notice` that says what is left.
- **`--output stream-json`** prints every event as a JSON line as it happens, then the same result object, which is the last line. What the session's close still does after it, such as ending a background process, is in the session's log only (`jharness log`).
- **Exit codes.**
  - 0: the turn finished.
  - 1: it failed, stopped early (such as at `agent.maxSteps`), or its last reply's code never ran or it reached `maxTokens` without text (`stopReason` `no_action`; `error` says why). A plain answer is 0.
  - 2: bad flags or settings, or a system on which no agent code can run; then no model is asked.
  - 3: JHarness crashed.
- **Permissions.** `--mode` sets the mode; anything still left to ask is denied.
- **Spend limit.** `--max-cost USD` adds up what each model request costs, subagents' too, and once the total reaches the limit no agent sends another request: the run ends with `stopReason` `max_cost`, exit code 1, and a `cost.limit_reached` event. Requests already under way finish and count, so the total can pass the limit by those. The profile needs a `price` (see Cost under [Models and keys](#models-and-keys)); without one the run doesn't start (exit 2), and a request that comes back without a price, such as from a subagent's unpriced profile, ends the run too. A reply that is stopped or breaks off isn't counted, though the provider may bill it (`usage.unfinishedRequests`). One that JHarness ended itself counts with an estimate (`usage.estimatedRequests`), so the real total can be higher; where the server doesn't say what a prompt took (`usage.inputEstimatedRequests`), it can be lower too, and the run may end a little early.
- **Time limit.** `--max-time TIME` ends the run by itself within a number of seconds (`90` or `90s`), minutes (`10m`) or hours (`1.5h`), counted from the program's start.
  - It stops up to 3 seconds before the limit, a quarter of the limit when that is less, so that the result is out and every process gone in time.
  - Whatever runs then is broken off as with Ctrl-C: requests, builds, subagents. File changes stay, and `notice` says what is left.
  - The result has `stopReason` `max_time`, exit code 1 and an `error` that names the limit; the log has a `time.limit_reached` event. A turn that had just ended keeps its own `stopReason`, and with `--max-cost` too, the limit that came first is named. When the session was still opening, `session` is `null`.
  - When a Stop hook is cut off, the work isn't approved, and the run counts as stopped.
  - Normally the program is gone before the limit, with all it started; on a very busy machine a process that was stopped can take a moment longer to go. When something holds it up, such as a reader that doesn't take its output, it ends as it is 12 seconds after the stop, so at the latest about 9 seconds after the limit (12 for a very short one), with exit code 1 and perhaps a part of its output unread.
  - `--resume` goes on with such a session; the agent reads that the time limit stopped its code.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| "The agent can't run any code here", "bubblewrap is not installed", "has no --clearenv" or "needs unprivileged user namespaces" | Install bubblewrap, 0.5 or later; on Ubuntu 24.04 also add the AppArmor profile under [Install](#install); in a container see [JHarness in containers](containers.md#when-something-is-missing) |
| "jharness-engine is missing in …" | `jharness` was copied alone, or an installer of 0.0.6 or earlier put it there. Copy `jharness-engine` from the same archive beside it, or run the command under [Install](#install) |
| "jharness-engine is cut short: it has … bytes of at least …" | A full disk or a broken download left only a part of the program. Run the command that the message names |
| "the engine's process did not start" | Once: the machine was busy, so try again. Each time: `jharness-engine` is damaged or another program; the message names the command that installs it again |
| "jharness-engine isn't in … any more" | JHarness was updated or removed while it ran, as by `brew upgrade`. Start it again: `jharness --resume` goes on with the session |
| "jharness-engine in … is version …, and this jharness is version …" | JHarness was updated while it ran: start it again (`jharness --resume` goes on with the session). Otherwise the two programs are from different releases: install again |
| On Linux a tool fails with "No such file or directory" for a folder that exists, and the log shows `process.unlisted` | The folder isn't in the process's root ([What a process sees](#build-tools)): add it to `processes.readable` in `~/.jharness/settings.json` |
| With Ollama the agent ignores its instructions or doesn't know its tools; the status line shows more than 100% of a small window | Ollama loads a model with 4,096 tokens unless told otherwise, and cuts longer prompts without a word. JHarness needs about 10,000 before your first message. Start Ollama with a larger context, such as `OLLAMA_CONTEXT_LENGTH=32768 ollama serve`; `contextWindow` in JHarness's settings doesn't change what Ollama loads |
| Start-up stops with a settings error | Unknown keys and bad values stop start-up; the message names the file, key and allowed values. Check against the [settings reference](#settings-reference) |
| "secrets don't go in settings files" | Put the key in the environment or `~/.jharness/secrets` and name the variable with `apiKeyEnv` |
| A build can't download dependencies | The proxy asked and was denied, or `default deny` is set: add the hosts from `examples/network.rules`, or answer "always" |
| A build fails with `407 Proxy Authentication Required` (on macOS) | The tool sent no proxy credentials; the log has a `network.refused` event with status 407. Use a tool that sends the credentials of its proxy setting: npm from nodejs.org or Homebrew does |
| A build fails writing a cache folder | The tool may write only the workspace and its own folders; the result's `hint` names them. Add the folder to the tool's `writable` in your own copy, or point the build at an allowed one |
| A build fails reading `~/.npmrc`, `~/.m2/settings.xml`, `.env` or another hidden file (a private registry, a mirror, a test's settings) | The OS sandbox hides it; the result's `hint` names it. Add `"reads": ["~/.npmrc"]` (or the file it names) to the tool's file in `~/.jharness/tools/` ([Build tools](#build-tools)) |
| On macOS a build or MCP server fails reading its token from the keychain (`SecKeychain…`, "could not be found in the keychain") | The OS sandbox keeps every child from the keychain. Pass the token with `secretEnv` (MCP) or the tool's `env` or `reads` ([Tokens kept in the keychain](#build-tools)) |
| An agent, skill, function, hook, command, plugin, tool or the status line script in `~/.jharness` doesn't load: "others can write it or its folder" | Another user could have changed it: `chmod o-w` the file and its folder. One that someone other than you or root owns is refused too (`… belongs to OWNER, not you`): `chown` it. Group write is fine |
| `jharness tools` says `not found on PATH` | Install the tool; JHarness looks it up on `PATH` |
| A `jharness-…` folder stays in the temp folder (`$TMPDIR` on macOS, `/tmp` on Linux) | JHarness was killed (`kill -9`) or crashed, or, on macOS, a program a build started had detached itself and still runs; else closing the window, `kill` and Ctrl+C remove it. End every JHarness session, check that none of their builds still runs, then remove it with `rm -r` |
| "Action reviewer: Laya is not downloaded" or "Laya can't run", and every change asks | Run `jharness models pull laya`, then type `/reviewer on`; or do what the line names: move `jharness` and `jharness-engine` out of the project folder, take the write permission on them or their folder from others (`chmod o-w`), or start JHarness again after an update |
| "the proxy refused api.github.com" on a pull request | The network rules don't allow `api.github.com`, or it was denied when asked: `/network allow api.github.com`, or answer "always". Another host's API the same way: `/network allow api.bitbucket.org`, `/network allow git.example.com` |
| "pull requests need a https://github.com/OWNER/REPO remote, one on gitlab.com, codeberg.org or bitbucket.org, or one on a host the user names" | The remote is on a self-hosted host: name its kind in `git.hosts` in `~/.jharness/settings.json` ([git](#git)) and restart |
| `jharness models pull` fails with `Tunnel failed, got: 403` | The proxy refused a host: check that `~/.jharness/network.rules` allows `huggingface.co` and `*.hf.co`, with no `deny` line for them |
| A project's tools, hooks or commands don't load | The project isn't trusted. The answer is in `~/.jharness/trusted.json`: remove the folder's entry and start `jharness` there to be asked again. Or a notice at start says that something in `.jharness` is a link: replace it with the real file or folder |
| Shift+Enter sends the message | Map it to Alt+Enter (see [The terminal UI](#the-terminal-ui)) or use Ctrl-J |
| HTTP 429 or 529 from the model | JHarness retries; raise `retries` or `retryMaxWait`, wait, or `/model NAME` during the retry wait |
| `… can't be reached; is the server running?` | Start the local model server, or check `baseUrl`; `/model NAME` switches |
| "compaction failed: the model used all N tokens thinking" | A thinking model spent its whole limit reasoning. Raise the profile's `summaryTokens` or `maxTokens`, or turn the model's thinking off in the server |
| "the reply reached maxTokens (8192) without text" | The model spent its whole limit thinking. Raise the profile's `maxTokens`, or send the message again |
| The status line shows `of 33K` for a bigger local model | The server didn't report its context; set `contextWindow` in the profile to the context the server loads |
| A slow local model times out | Raise the profile's `responseTimeout` |
| `stopped sending for longer than responseTimeout (stream stalled)` | The server stopped sending in the middle of a reply; a slow local model reading a long prompt may send nothing for a while: raise `responseTimeout` |
| `can't be reached; is the server running?` or `HTTP 502: jharness egress proxy: cannot reach …` in the log | The proxy couldn't connect to the server; the reason follows (refused, no answer). Check that the server runs at the profile's `baseUrl` |
| A reply, a cache miss or a cost looks wrong, and the events don't say why | Run once with `jharness --log-model-bodies` (or set `"logBodies": true` in the profile), then `jharness log last --bodies` shows what was sent and what came back. Delete `~/.jharness/sessions/<project>/<session>.bodies.jsonl` afterwards: it holds your prompts and files |
| The conversation forgets early work | It was compacted; `/context` shows how full it is, `agent.compactAt` changes when |
| The agent reads things again with `api.oldResult` | They were let go to save tokens; a higher `agent.letGoAt` lets go later, 0 never |
| Old `~/.jharness/sessions/` folders named by 16 hex characters | Older versions made them and they are no longer read: `rm -rf ~/.jharness/{sessions,projects,checkpoints}/????????????????` |
| An old `~/.jharness/history` file | Older versions kept one prompt history for all projects; each project now has its own (`~/.jharness/projects/<folder>/history`) and the old file is no longer read: `rm ~/.jharness/history` |

`jharness --debug` shows every event and the thinking, and prints stack traces on errors. To report a bug, attach the crash report or the output of `jharness log last --json` after reading it, since both can quote your files.

## Remote access through Tailscale

The browser view can be opened from your phone or another computer on your [tailnet](https://tailscale.com/kb/1136/tailnet) (spec 100). JHarness still listens on `127.0.0.1` only; Tailscale Serve brings the other devices to it over HTTPS.

1. Turn on Serve and HTTPS for your tailnet in the Tailscale admin console, once.
2. In `~/.jharness/settings.json`, name this machine: `"web": {"hosts": ["mac-mini.tail1a2b3.ts.net"]}` (`tailscale status` shows the name).
3. In each project's `.jharness/settings.json`, give it its own port: `"web": {"port": 8765}`. Two projects on one machine need two ports. The path defaults to `/` and the folder's name; set `web.path` to choose it.
4. Type `/view`. Besides the two local links, it prints:
    - **Remote watch** and **Remote control**, such as `https://mac-mini.tail1a2b3.ts.net/my-website/?t=…`;
    - **Pair a phone**: a link with a code such as `K7QM-2XPA`, and the same as a QR code. It works once, within 10 minutes; five wrong codes void it, and `/view` makes a new one. The phone gets a cookie for this session, so it opens the control page with no token in the address;
    - the command to run once: `tailscale serve --bg --set-path /my-website http://127.0.0.1:8765`.

Only devices on your tailnet reach it, and it stops when you quit. The terminal notes each pairing. A paired browser can do what the control link does, so pair only your own devices. `tailscale serve reset` removes the mapping.

## Settings reference

Settings live in `~/.jharness/settings.json` and are read at the start. `/extensions reload` reads `models`, `instructions` and `mcp` again ([Models and keys](#models-and-keys)). A trusted project's `.jharness/settings.json` (a real file, not a link) is merged over it key by key, and `files.deny` lists are joined. A project's list counts before you trust the project, may have at most 500 globs of up to 500 characters each and 20,000 in all (a path that takes too long to match against it counts as denied, and a notice says so once a session), and turns off none of your own agents, commands, functions and skills. Durations are written like `30s`, `10m` or `2h`; sizes like `256KB` or `512MB`.

| Key | What it holds | Defaults and ranges |
| --- | --- | --- |
| `model` | The default profile's name | — |
| `instructions` | Instruction files read before `JHARNESS.md`, relative to the workspace; a profile's own `instructions` replaces it ([instruction files](#instruction-files)) | `["AGENTS.md"]`; at most 16; 32 KB each, 64 KB together |
| `folderInstructions` | Load a subfolder's instruction files when the agent first works in it ([files in subfolders](#files-in-subfolders)) | true; 32 KB each, 64 KB per agent |
| `models` | Named profiles: `provider`, `model`, `baseUrl`, `apiKeyEnv`, `maxTokens`, `contextWindow`, `summaryTokens`, `retries`, `retryMaxWait`, `responseTimeout`, `promptCache`, `promptCacheTtl`, `price` (with `tiers`), `compactAt`, `compactBelowTier`, `logBodies` (user settings only), `notes`, `instructions` | `maxTokens` 8192, `summaryTokens` 4096 (512–32,768); `contextWindow` from the server, else 32,768 (200,000 for `anthropic`); see [Models and keys](#models-and-keys) |
| `permissions` | `mode`: `ask`, `accept-edits`, `plan` or `auto` | `ask` |
| `agent` | `maxSteps`; `subagentsPerTurn`, `subagentMaxSteps`, `subagentsRunning`; `backgroundQuestions` (`wait`, `deny`) and `backgroundQuestionWait`; `autoCompact`, `compactAt`, `letGoAt` (tokens of old results; 0 for never); `autoTurns` | 100 (1–500); 10, 100, 4 (1–16); `wait`, `10m`; true, 0.8, 40,000 (0, or 1,000–1,000,000); 10 (0–100) |
| `files` | `mounts` (absolute read-only folders; not your home folder or one that holds it), `deny` (globs), `checkpointDays` | none, none, 30 (0–3650) |
| `ui` | `events` (`none`, `steps`, `details`, `all`), `thinking` (`hide`, `show`), `diffs` (`show`, `short`, `hide`: a changed file's diff, one line or nothing; from your own settings only), `statusLine` (true, false, or a list of `model`, `context`, `agent`, `mode`, `agents`, `cache`, `cost`, `turn`, `workspace`; `workspace` includes the git branch), `waitingLine` (true, false), `theme` (see [Themes](#themes)), `pluginRows` (plugin rows under the input), `dictationKey` (the terminal's [dictation](#the-terminal-ui) key, a Ctrl+letter) | `steps`, `hide`, `show`, true, true, `default`, 3 (0–3), `Ctrl+G` |
| `timeouts` | `process` and `processMax` (git and tools), `rg`, `http` and `httpMax`, `outputChars` (output returned to the model) | `2m`, `10m`, `60s`, `30s`, `2m`, 30,000 (at most 150,000) |
| `processes` | `max` (background processes running at once; 0 turns them off), `outputChars` (output kept for each), `readable` (Linux: more folders or files every process may read, `~/PATH` or absolute; never `/`, the home or `~/.jharness`; hidden files stay hidden; your settings only) | 4 (0–16), 200,000 (1,000–2,000,000), none (up to 64) |
| `web` | `port` (the browser view's port on `127.0.0.1`; 0 for any free one), `path` (where Tailscale serves it, such as `/my-website`), `hosts` (host names it answers besides `127.0.0.1`, such as `mac-mini.tail1a2b3.ts.net`; your settings only). See [Remote access](#remote-access-through-tailscale) | 0 (1024–65535), `/` and the folder's name, none |
| `http` | `maxResponseBytes`, `maxChars`, `logHeaders`, `logBodies`, `redactSecrets` | 10 MiB (64 KiB–50 MiB), 200,000 (1,000–1,000,000), false, false, true |
| `sandbox` | Limits for agent code per profile, `main`, `subagent` and `plugin`: `engine.MaxIsolateMemory`, `sandbox.MaxHeapMemory`, `sandbox.MaxCPUTime`, `sandbox.MaxASTDepth`, `sandbox.MaxOutputStreamSize`, `sandbox.MaxErrorStreamSize`, `wallClock`, `watchdog.engineCloseAfter`, `watchdog.failAfter`, `engine.MemoryProtection` | main 512MB, 256MB, 30s, 100, 256KB, 256KB, 15m, 10s, 30s, `off`; subagent memory 256MB and 128MB; plugin 128MB, 64MB, 2s, wall clock 60s. A limit can be changed, never removed. `sandbox.MaxASTDepth`, `sandbox.MaxErrorStreamSize`, `watchdog.engineCloseAfter`, `watchdog.failAfter` and `engine.MemoryProtection` are read, so that older settings files stay valid, but do nothing: `console.error` counts toward `sandbox.MaxOutputStreamSize`, and a run is ended by killing its process. `engine.MaxIsolateMemory` is at least 64MB |
| `checks` | `afterEdit` and `beforeDone` (lists of tool calls, each `tool`, the request's fields, and optionally `label` and `paths`; at most 10 each), `subagents`, `maxContinues`, `outputChars` ([checks](#checks)). A project's only when trusted | none, none, false, 2 (0–5), 4,000 (500–30,000) |
| `plugins` | `enabled`, `disabled` (names), `minInterval`, `apiCallsPerRun`, `apiCallsPerMinute`, `eventsPerMinute`, `failuresToDisable` ([plugins](extensions.md#plugins)). Your settings only | true, none, `500ms` (100ms–60s), 20 (0–100), 60 (0–600), 120 (0–600), 3 (1–10) |
| `git` | `credentials`: `HOST`, `HOST/OWNER` or `HOST/OWNER/REPO` to secret name; the most specific match wins. `hosts`: a self-hosted host (with a port if not 443) to `github`, `gitlab`, `gitea`, `forgejo` or `bitbucket-datacenter`, for pull requests. Your settings only; read at start | none |
| `offline` | true denies every connection no rule allows | false |
| `languageServers` | Server name to `{command, args, files, rootMarkers, programs, env, writable, network, languageId, initializationOptions, enabled, settle, wait, start, idle, memory, cpu, maxDiagnostics, editFiles, editCount, editBytes, request}` ([language servers](#language-servers)). A trusted project may set only `enabled` | `java`, `typescript`, `go`, `python` when on `PATH`; `500ms`, `5s`, `60s`, `15m`, `2GB`, `1h`, 20, 50, 5,000, `4MB`, `30s` |
| `mcp` | `servers`: name to `{command, args, env, secretEnv, writable, timeout}` or `{url, tokenSecret, timeout}`. Your settings only | none; `timeout` 60s |
| `reviewer` | `enabled`, `url`, `model` (`local` for Laya on this machine), `apiKeyEnv`, `askBelow`, `askBelowByKind`, `denyBelow`, `timeoutMs` (500–60000), `onError` (`ask`, `deny`), `checks`. Your settings only | off; 0.90, none, 0.20, 3000 (0.60, 0.15 for `write` and `build`, 0.02, 10000 for `local`), `ask`, `true` |

For example, `"sandbox": {"main": {"sandbox.MaxCPUTime": "60s"}}` gives the main agent's code a minute per step.

Other files in `~/.jharness/`:

| File | What it holds |
| --- | --- |
| `secrets` | `NAME=value` lines for keys and tokens, mode 0600 |
| `network.rules` | Your network rules |
| `tools/` | Tool definitions |
| `agents/`, `commands/`, `hooks/`, `plugins/`, `statusline.js` | Your extensions ([docs/extensions.md](extensions.md)) |
| `trusted.json` | Your trust answers per folder |
| `protected-files` | What the agent and processes never see, and what is open again ([Protected files](#permissions-and-trust)); `projects/PROJECT/protected-files` for one project |
| `protected-files-notified.json` | What you were told about it |
| `clones/` | Clones that git is making; what a JHarness that was killed left there goes at a later start, but on another machine with the same home it stays |
| `sessions/`, `projects/`, `checkpoints/`, `crash/` | Logs and saved conversations, saved approvals and prompt history per project, undo copies, crash reports |

The local reviewer's model is in `~/.cache/jharness/models/` (`jharness models remove laya` deletes it, and the `kernels` folder that 0.0.7 and earlier made there).
