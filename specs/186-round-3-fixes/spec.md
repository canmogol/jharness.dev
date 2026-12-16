# Spec 186 — Release test round 3 fixes

Status: Draft · Phase: After v0.1 · Created: 2026-12-15

## Summary

Since spec 177 the OS sandbox hides `~/.m2/settings.xml`, and on Linux Maven stopped on it ("Error executing Maven" for the file it may not open, "Non-readable settings … input contained no data" for an empty one), so the `maven` tool failed there for every user who has one; on macOS Maven 3.10.1 runs with the refused file. It also turned out that on Linux a hidden file was never empty: bubblewrap's binds are `nodev`, so the `/dev/null` bound over it refused every read (`EACCES`), which also stopped Yarn on a hidden `~/.yarnrc.yml`. Maven now gets the session's settings file as its user settings too, unless the user's own tool file reads the real one back, and Linux binds an empty regular file. Release test round 3's low findings F-02 to F-07 are fixed. Three hardening items: the viewer drops its token from the address bar, an architecture test keeps the isolate classes free of process, network and MCP code, and the proxy's summary of refused requests without proxy credentials names a few hosts, with the refusal reasons pinned.

## Roadmap items

- Maven runs with a hidden `~/.m2/settings.xml` (the session's settings, or the user's through `reads`) and a hidden file reads as empty on Linux; release test round 3's low findings: no crash report when the terminal closes, no "Still waiting" between questions, command output cut at a line not mid-word, hidden files on Linux and the `tools reset` hint, a plain `/events details` line for a failed git call; small hardening: the viewer drops its token from the address bar after load, an architecture test keeps the isolate classes free of process, network and MCP imports, and the refusal summary for requests without proxy credentials names a few hosts, with a test pinning the fixed refusal reasons (D-222, spec 186)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A Maven user with `~/.m2/settings.xml` builds with JHarness's `maven` tool, and their credentials stay hidden | Lead, 2026-12-15 |
| — | A user who needs their Maven mirror gives the file back with `reads` and Maven uses it | Lead, 2026-12-15 |
| — | A user closing the terminal window gets no crash report | Release test round 3, F-02 |
| — | A user answering two questions of one step isn't told something still waits | F-03 |
| — | A user reading slash command output in an 80-column window reads whole words | F-04 |
| — | A user waiting on a retry sees the server, "N of M" and `/model`; Esc at a question says so | F-05 |
| — | A user's hidden file reads as empty on Linux, as the guide says, and the start's note doesn't suggest dropping their `reads` | F-06 |
| — | A user at `/events details` doesn't read git's config check as a failure | F-07 |

## Design

| Part | Choice |
| --- | --- |
| Maven | `{proxySettings}` expands to `--global-settings S --settings S`, S the session's 0600 proxy settings (D-025); with `"reads": ["~/.m2/settings.xml"]` in the user's own `maven.json`, only `--global-settings S`, so Maven reads the real user settings, read-only |
| Hidden files on Linux | An empty, read-only regular file of the user's (a session's at `~/.jharness/sandbox/empty`, 0400 in a 0700 folder no child can write, made again there if gone or changed; a policy that isn't a session's makes one once under the host's temp folder and never again) bound read-only over each hidden file, in place of `/dev/null`; a hidden folder stays an empty tmpfs. Children never see the host's `/tmp` |
| Other tools | Checked with the real tool and a hidden file: npm and Gradle run with the file refused or empty; Yarn (Berry and Classic) fails on a refused `~/.yarnrc.yml` and runs with an empty one; Maven fails on both (fixed above). `.pypirc` is read by no shipped operation; Cargo uses its own `CARGO_HOME`. On macOS Seatbelt can only refuse, so Yarn there needs `reads` (the hint names it) |
| F-02 | `BufferedTerminal.Sys.writer()` no longer throws once closed (writes go to the closed buffer, which drops them), and a second close returns at once: JLine's shutdown hook closes the terminal on SIGHUP, then `Main` closes it again and the TUI writes its last lines |
| F-03 | After `/answer` (or a question taking the prompt), "Still waiting" leaves out `main` while the prompt talks to the main agent: its next question takes the prompt at once |
| F-04 | `CommandWrap` under the TUI's writer wraps a slash command's lines at word boundaries, keeping colors and the indent, on the command's thread only; the context notice is wrapped too |
| F-05 | The retry line's narrower forms keep `retry N of M`: the cause in words, then `PROFILE at SERVER (STATUS)` with and without `/model switches`, then `PROFILE (STATUS)`. `TurnStop` counts `permission.asked` as a waiting question (`Allow API: SUMMARY`), and from Esc on, what the stop ends doesn't move where the turn stood. A cancelled step's engine words (`Context execution was cancelled.`) don't print |
| F-06 | Linux as above. The start's note for a changed tool file with every shipped operation says it was kept and there is nothing to update; `tools reset` "writes the shipped file instead, without your changes" |
| F-07 | Foreground process lines name git's command (`git status exited 0`), and exit 1 with no output reads `▸ git config: nothing found in 13 ms` |
| Viewer token | `app.js` keeps the address's token in the tab's `sessionStorage` (`jharness.t:PATH`) and removes `t` with `history.replaceState`. `GET /` without `t` (and without a pairing cookie) is still a 403, now with a page whose script (`/reopen.js`, served without a token, holding none) fetches the page with the stored token and writes it in place, so a reload never navigates with the token and the browser's history keeps only the first visit; with no stored token, or one the viewer refuses, it says to open the printed link. A wrong token still gets the plain refusal. Later, in a spec of its own: a one-time link exchanged for a cookie |
| Isolate imports | `ArchitectureTest#theIsolateClassesUseNoProcessNetworkOrMcpCode` reads the constant pools of the compiled `IsolateManager` and `AgentIsolate` and their nested classes: no class of `dev.jharness.process`, `.net` or `.mcp` is referenced |
| Stand-in and the host's /tmp | Every run whose writable folders (workspace, temp, grants, serve folder) hold the stand-in's folder gets an empty tmpfs there, whether or not it hides a file; the hidden files' binds still take the host's file |
| More hidden files | `~/.config/git/credentials`, `~/.local/share/gem/credentials`, `~/.config/containers/auth.json`, `~/.config/pnpm/rc`, `~/.mylogin.cnf`; pip, Poetry, Bundler, `~/.terraformrc`, NuGet and Helm (B4), and the macOS places of pip, Poetry, Helm, pnpm and glab (C1) |
| Moved by the environment | `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `GH_CONFIG_DIR`, `DOCKER_CONFIG`, `CARGO_HOME` and `KUBECONFIG` (B3); `GNUPGHOME`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`, `GRADLE_USER_HOME`, `NETRC`, `NPM_CONFIG_USERCONFIG`, `PGPASSFILE`, `CLOUDSDK_CONFIG`, `AZURE_CONFIG_DIR`, `HF_HOME`, `HF_TOKEN_PATH`, `PIP_CONFIG_FILE`, `TF_CLI_CONFIG_FILE`, `HELM_REGISTRY_CONFIG` (C2); read once at start; both places hidden; relative or empty values, ones that hold the home or the workspace after resolving links (C3) and ones under `/dev`, `/proc`, `/sys` (C4) ignored |
| Proxy summary | After PR #294: each per-minute summary of refusals left out (the credential-less 407s above all) names up to 3 distinct hosts they went to, `host:port`, each cut to 64 characters, in a `hosts` field apart from the reason. Every reason is one of a fixed set of the proxy's texts; any other is logged as `the request was refused`. A test pins the set and that every refusal in the source names one |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | With `~/.m2/settings.xml` present, a real Maven run through the sandbox succeeds and doesn't read it (regression test first, Linux and macOS) |
| AC-02 | With `"reads": ["~/.m2/settings.xml"]` in the user's tool file, Maven reads the real file; another `reads` entry changes nothing |
| AC-03 | On Linux a hidden file reads as empty and can't be written; the stand-in stays empty, even for a run that can write the host's `/tmp` and hides no file itself; the XDG places of the hidden files are hidden too, and the places the host's XDG and tool folder variables name; Yarn runs with a hidden `~/.yarnrc.yml` and Gradle with a hidden `gradle.properties`; on macOS Yarn's failure carries the `reads` hint |
| AC-04 | Closing the terminal twice with the status open, then writing, throws nothing (pty test, failed first) |
| AC-05 | Two questions of one step: no "Still waiting" line (failed first) |
| AC-06 | `/mode`, `/reviewer`, `/checks` and `/network` at 80 columns wrap at words; a styled line keeps its colors |
| AC-07 | The retry line at 100 and 80 columns keeps the server and `N of M`; Esc at a question says a question waited (failed first); no engine words for a cancelled step |
| AC-08 | The start's note for a changed tool file names no reset as the way to update |
| AC-09 | At `details`, git's empty config query reads `nothing found`, `git status` is named, a real failure still reads as one |
| AC-10 | The viewer page drops `t` from the address; a reload reopens it through the token-less page and navigates nowhere with the token; the paired cookie and a wrong token behave as before; Playwright check on Linux and macOS |
| AC-11 | The architecture test fails when the compiled isolate classes reference a process, network or MCP class |
| AC-12 | The proxy's summary names at most 3 hosts, bounded in length, and `jharness log` shows them; a test pins the refusal reasons |
| AC-13 | D-222, Q233, the threat model, the user guide, `docs/manual-checks.md` and the roadmap say so |

## Out of scope

- Making hidden files read as empty on macOS (Seatbelt can only refuse).
- Yarn-specific settings to skip `~/.yarnrc.yml`.
- Spec 171's other items, which master already has.

## Dependencies and assumptions

- No new dependency.
- Item AC-12 builds on PR #294 (spec 185), merged first.
