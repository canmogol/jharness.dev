# Plan 134 — Git token setup: clear errors and per-owner and per-repository tokens

Spec: `spec.md` · Status: Draft · Created: 2026-12-10

## Approach

- One place decides which token a URL gets: `GitCredentials` in `jharness-config`. It parses keys (`Key.parse`, used by `GitSettings` to reject bad keys) and turns an `https://` URL into a `Target` (host, owner, repo). `best` picks the most specific matching key.
- `GitOperations` keeps the user's map of key to token, parsed once. For each network run it reads the remote's URL (as before), picks the token for it, and adds one `http.<that URL>.extraHeader`. Before, every mapped host's header went with every run, scoped to `https://HOST/`.
- `remoteUrl` refuses a URL with userinfo and never echoes it; `withoutUserInfo` strips it from other messages.
- `credentialHint` matches git's words for a missing or refused credential and builds the hint from the target's keys, the secret name (passed in from `git.credentials`) and the op's permissions. `HostApi` adds it to the result as `hint` and publishes `git.credentials_needed`.
- `pr` reads the remote first, then picks the token for `github.com/OWNER/REPO`; with none, the message names the keys. `GitHubPulls` gets the token's source (secret and key) for its 401 and 403 messages, and `HttpException` carries the status.
- Settings and secrets are read only at start (`Main` builds `Settings` once; `Session.open` loads `Secrets` once). The messages say to restart.
- The agent's help: a "Git tokens" part in `guide.md` (what `api.help("jharness")` returns) and pointers in `api.d.ts`.
- `/extensions git` lists keys and secret names from the settings.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency, process or server | Yes |
| II Host owns side effects | Token choice and sending stay in host code (`GitOperations`, `GitHubPulls`) | Yes |
| III Untrusted | No sandbox, limit or context change | Yes |
| IV No shell | git still runs through `ProcessRunner` with typed arguments; the token goes in `GIT_CONFIG_*` entries, never argv | Yes |
| V Proxy | git and the GitHub call still go through the egress proxy; redirects stay off | Yes |
| VI Strings | The isolate sees only the JSON result and its `hint`; never a token | Yes |
| VII Safe by default | Tokens are narrower (one per run, scoped to the remote's URL); a project still can't set `git.credentials`; secrets stay out of prompts, results, events and logs; a URL with userinfo is refused | Yes |
| VIII Events | `git.credentials_needed` for a missing or refused token; the rest emit `api.call`, `process.*` and `github.pr_created` as before | Yes |
| IX Native first | No reflection, resources or dependency; CI builds the native binaries | Yes |
| X Tested | `GitTokenScopeTest` (written first: 5 of 7 failed), `GitCredentialsTest`, `GitOperationsTest`, `GitHubPullsTest`, `SettingsTest`, `LayeredSettingsTest`, `GitTokensTest`, `REPO-12` | Yes |
| XI Spec first | This spec; every task names its criteria | Yes |

## Design

| Piece | Where |
| --- | --- |
| Keys and matching | `jharness-config/.../GitCredentials.java`, `GitSettings.java` |
| Token per run, userinfo, hints | `jharness-process/.../GitOperations.java` |
| Pull request token and messages | `GitOperations.pullRequest`, `githubToken(PullRequest)`, `jharness-net/.../http/GitHubPulls.java`, `HttpException.java` |
| Result `hint` and event | `jharness-sandbox/.../HostApi.java`, `jharness-events/.../EventTypes.java` |
| Start-up message, `/extensions git` | `jharness-agent/.../Session.java`, `jharness-cli/.../TuiCommands.java`, `Completion.java` |
| TUI notice, log line | `jharness-cli/.../EventPrinter.java`, `LogFormat.java` |
| Agent help | `jharness-agent/.../guide.md`, `jharness-sandbox/.../api.d.ts`, `docs/api.md` |
| Security case | `jharness-testkit/.../security/SecuritySuite.java` (`REPO-12`), `docs/security-suites.md` |
| Docs | `docs/user-guide.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify -DskipNative` passes
- [x] The user's case with a placeholder token: the hint and the TUI notice read as expected (JVM tests for push, the native binary in tmux for `pr`)
- [x] Native build; `scripts/tui-tmux-check.py` passes
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| git matches `http.<url>.*` differently than expected | `GitTokenScopeTest` runs real git against a local HTTPS server and checks every request's `Authorization` per path |
| A remote whose push goes to several URLs | The token is scoped to the first push URL; the others get none and fail with the hint |
| A user relied on `user:token@` in a remote URL | Refused with a message that says how to remove it and map a key instead (D-169) |
| The hint's patterns miss a server's wording | The plain git output is still returned; only the hint is missing |
