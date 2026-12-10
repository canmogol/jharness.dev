# Plan 135 — Consistent pull request result

Spec: `spec.md` · Status: Draft · Created: 2026-12-10

## Approach

- `GitHubPulls.create` already builds the `pr` result that `HostApi` returns as it is. It adds git's five fields after GitHub's 201: `exitCode` 0, the `output` line, `truncated` and `timedOut` false, and `durationMs` around the request.
- `output` is built by `GitHubPulls.output`: `opened pull request #N: URL (HEAD → BASE)`, ` (draft)` for a draft, and a newline, as git's output ends with one.
- Failures stay errors. Other git ops throw for failures the host finds (bad fields, no remote, offline, a missing proxy, a denial) and return a non-zero `exitCode` only when git ran and failed. `pr` runs no process, so each of its failures is the first kind; a thrown error can't be read as success, so it doesn't set the trap the report describes.
- The help in `api.d.ts` says the result is `GitResultJson` plus the pull request's fields, and that a pull request that wasn't opened throws; `docs/api.md` is regenerated.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new process, server or dependency | Yes |
| II Host owns side effects | Unchanged: the host calls GitHub after approval; only the result's JSON grows | Yes |
| III Untrusted | No change to sandbox policy, limits, engine or contexts | Yes |
| IV No shell | No process | Yes |
| V Proxy | Unchanged: `api.github.com` through the egress proxy | Yes |
| VI Strings | The result stays a JSON string | Yes |
| VII Safe by default | Approvals, token handling and errors unchanged; the token is still kept out of the result | Yes |
| VIII Events | No new action; `api.call` and `github.pr_created` unchanged | Yes |
| IX Native first | No new dependency; plain JSON fields | Yes |
| X Tested | `GitHubPullsTest` against the local fake GitHub: the new fields, the old ones, a draft, the token kept out | Yes |
| XI Spec first | This spec; every task names its AC | Yes |

## Design

| Piece | Where |
| --- | --- |
| The result's fields and line | `jharness-net/.../http/GitHubPulls.java` |
| Routing note | `jharness-sandbox/.../HostApi.java` (`pullRequest`) |
| Help and reference | `api.d.ts`, `docs/api.md` (generated) |
| Guide | `docs/user-guide.md`, "Pull requests" |

## Checks

- [x] Unit tests pass (`GitHubPullsTest`, `ApiReferenceTest`, `ApiTest`)
- [x] `mvn -o verify -DskipNative`
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| Agent code that branches on `exitCode` expects git's text in `output` | The line names the number and URL, which is what the agent needs next |
| An end-to-end test through the isolate would need TLS for `api.github.com` | Spec 114 has none to extend; `HostApi` writes `GitHubPulls`' result as it is, and the fake GitHub test pins that result |
