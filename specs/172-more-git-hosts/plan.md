# Plan 172 — Pull requests on more git hosts

Spec: `spec.md` · Status: Draft · Created: 2026-12-14

## Approach

- `jharness-net`: a new package `dev.jharness.net.forge` with `GitRemote`, `ForgeRepo`, `Proposal`, the `Forge` interface, `ForgeClient` (send, check the address, map, redact), `Forges` (built-ins and `git.hosts`) and three adapters: `GitHubForge` (github.com and Enterprise Server), `GitLabForge`, `GiteaForge` (two instances: Gitea, Forgejo). `GitHubPulls` keeps its API and delegates to the GitHub adapter; `HttpOperations.forges()` gives the session's client.
- `jharness-config`: `GitSettings` gains `hosts` (checked host to kind, `KINDS`).
- `jharness-process`: `GitOperations.pullRequest` reads the push URL (https checked as before; ssh and scp-like read as text), finds the adapter, refuses an unsupported draft and a missing token with the product's words; `PullRequest` gains `forge` and `where` (a 7-argument constructor keeps github.com's); `token`/`tokenSource` by the git host's keys; `unmapped()` parses any product's "no token" message. The module depends on `jharness-net` at compile time.
- `jharness-sandbox`: `HostApi` opens through `forges()`, names the product in `git.credentials_needed`, emits `git.pr_created` for hosts other than github.com.
- `jharness-agent`: `Session` builds `Forges` from the settings (a bad entry stops start-up) and shows each key's API in `/extensions git`.
- Docs: user guide (git section, troubleshooting, settings reference), README and `guide.md`, `api.d.ts` and `docs/api.md`, threat model T-29 and T-31.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Same binary; no reflection, resources or library added | Yes |
| II Host owns side effects | The host builds and sends every request; the agent passes the same checked fields as before | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process change: `git remote get-url` through `ProcessRunner` as before; ssh remotes are read, never run | Yes |
| V Proxy | Every request through `HttpClients` (the egress proxy and its rules); no new client or socket; redirects not followed | Yes |
| VI Strings | No boundary change: `api.git` takes and returns JSON text | Yes |
| VII Safe by default | Tokens from the user's settings only, keyed by the git host and sent only to its adapter's API (checked before sending); hosts named only in the user's settings; no limit changed | Yes |
| VIII Events | `api.call` as before; `github.pr_created` unchanged; `git.pr_created` for other hosts; `git.credentials_needed` | Yes |
| IX Native first | Only JDK and Jackson tree APIs already used; native build in CI | Yes |
| X Tested | Fake-server tests per adapter, URL and registry tests, settings and trust tests, git and session tests; security rules (token host, project settings) have tests | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Adapters, client, registry | `jharness-net/src/main/java/dev/jharness/net/forge/` |
| GitHub entry point | `jharness-net/src/main/java/dev/jharness/net/http/GitHubPulls.java`, `HttpOperations.java` |
| Settings | `jharness-config/src/main/java/dev/jharness/config/GitSettings.java` |
| Remote and token | `jharness-process/src/main/java/dev/jharness/process/GitOperations.java`, `jharness-process/pom.xml` |
| Agent call | `jharness-sandbox/src/main/java/dev/jharness/sandbox/HostApi.java`, `api.d.ts` |
| Session | `jharness-agent/src/main/java/dev/jharness/agent/Session.java`, `guide.md` |
| Event | `jharness-events/src/main/java/dev/jharness/events/EventTypes.java` |
| Tests | `GitRemoteTest`, `ForgesTest`, `GitLabForgeTest`, `GiteaForgeTest`, `ForgeClientTest` (net); `GitHostsSettingsTest` (config); `GitPullRequestHostsTest` (process); `GitHostsSessionTest` (agent) |

## Checks

- [x] `mvn -B -ntp -pl jharness-events,jharness-config,jharness-net,jharness-process,jharness-sandbox,jharness-agent,jharness-cli,jharness-testkit -am test`
- [x] `scripts/api-reference.sh` (docs/api.md from api.d.ts)
- [x] Mutation testing of the new `dev.jharness.net.forge` code and `GitHubPulls`: 87 % (jharness-net threshold 77 %; `GitOperations` is outside jharness-process's mutation targets)
- [ ] CI green

No TUI change: no manual terminal or Mac check is needed.

## Risks

| Risk | Response |
| --- | --- |
| A repository's remote points the user's token at an attacker's host | The token is chosen by the remote's host and goes only to that host's API; a host gets an adapter only from the user's settings or the built-in list |
| An adapter bug sends the request elsewhere | `ForgeClient` refuses a request whose address isn't the adapter's API before sending |
| GitLab or Gitea change their APIs | Fields used are the stable v4 and v1 ones; refusals show the server's own words |
| gitlab.com is no longer refused as unknown | Intended; the one existing assertion moved to an unknown host |
