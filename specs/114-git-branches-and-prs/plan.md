# Plan 114 — Branches and pull requests

Spec: `spec.md` · Status: Draft · Created: 2026-12-08

## Approach

- `switch` joins `GitOperations` like `commit`: a typed field set (`branch`, `create`), a name check, `git switch --no-guess [-c] BRANCH`, and a place in `WRITES`. With `create`, `--` can't separate a branch name, so the name check refuses a leading `-`.
- `pr` is a git write that doesn't run git for the request itself. `GitOperations` resolves the remote's push URL (existing `remoteUrl`, HTTPS only) and the current branch (`git rev-parse --abbrev-ref HEAD`); `GitHubPulls` in `jharness-net`, from `HttpOperations.github()` so it uses the session's client, posts `/repos/OWNER/REPO/pulls` to `https://api.github.com` with an `HttpClients` client (egress proxy, network rules), `Authorization: Bearer` from the `github.com` credential, `Accept: application/vnd.github+json` and `X-GitHub-Api-Version`.
- `HostApi.git` sends `pr` to `GitHubPulls` after the approval; its summary names the repository, `head → base` and the title.
- The token is read from the secrets the session already holds for git (`git.credentials`), passed to `GitHubPulls` and redacted from errors like git's.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; Java's `HttpClient` | Yes |
| II Host owns side effects | The host runs git and calls GitHub; the agent gets JSON | Yes |
| III Untrusted | Typed fields only; branch and repository names checked; the token never enters the isolate | Yes |
| IV No shell | `git switch` through `ProcessRunner` with fixed arguments | Yes |
| V Proxy | `api.github.com` through the egress proxy and its rules (`HttpClients`) | Yes |
| VI Strings | Request and result are JSON strings | Yes |
| VII Safe by default | Both ops ask (git write); plan mode denies; offline refuses `pr`; no force, no merge | Yes |
| VIII Events | `api.call` and `process.*` as for git; `github.pr_created` | Yes |
| IX Native first | Checked in the native binary on Linux and macOS | Yes |
| X Tested | `GitOperationsTest` (switch argv, name checks), `GitHubPullsTest` against a local fake GitHub (request, headers, errors, redaction), a `HostApi` test for asking and plan mode, security tests for token leaks | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| `switch`; repository and branch for `pr` | `jharness-process/.../GitOperations.java` |
| GitHub request | `jharness-net/.../http/GitHubPulls.java`, reached through `HttpOperations.github()` |
| Routing, approval summary | `jharness-sandbox/.../HostApi.java`, `ApiServices.java` |
| Wiring the token | `jharness-agent/.../Session.java` |
| Types and examples | `api.d.ts`, `examples.md` |
| Events | `EventTypes` |

## Checks

- [x] Unit tests pass (`GitOperationsTest`, `GitHubPullsTest`, `RuleChecksTest`, `ApiTest`)
- [ ] A native session on the VPS and the Mac switches, commits and asks for a pull request; a real one, by the user
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| The `github.com` token also sent to `api.github.com` | Only to that one host, for `pr` only; D-148 records it; the token is redacted everywhere |
| Pull requests opened without the user noticing | Asks in `ask` and `accept-edits` unless the user saved a rule; plan mode denies; `auto` doesn't ask (D-159) |
| Switching branches loses work | git refuses when local changes would be overwritten; the error says so; checkpoints don't cover git history (D-044) |
