# Plan 124 — git and diffs: pull requests per mode, git-style line counts, a refused GitHub host

Spec: `spec.md` · Status: Draft · Created: 2026-12-09

## Approach

- F-03: no code change. `PermissionEngineTest.pullRequestsAskExceptInPlanAndAuto` pins the per-mode rule; the docs that said "asks every time" name the modes.
- F-08: `Diffs.lines` drops the empty string after a final newline; an unterminated last line carries a marker while diffing and gets git's `\ No newline at end of file` line after it. Hunk headers drop `,1`.
- F-09: `GitHubPulls.unanswered` recognises the JDK's message for a refused tunnel (403) and names the host and `/network allow`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | No new side effect | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | The request still goes through the proxy; only its error text changes | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | No approval weakened; the pull request rule is pinned by a test | Yes |
| VIII Events | No new action; emits none | Yes |
| IX Native first | No reflection, resources or dependency; CI builds the native binaries | Yes |
| X Tested | `DiffsTest`, `GitHubPullsTest.aRefusedTunnelSaysHowToAllowApiGithubCom`, `PermissionEngineTest.pullRequestsAskExceptInPlanAndAuto` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Pull request rule | `jharness-security/.../PermissionEngineTest.java`; docs |
| Diffs | `jharness-sandbox/.../Diffs.java`, `DiffsTest.java` |
| Refused tunnel | `jharness-net/.../http/GitHubPulls.java`, `GitHubPullsTest.java` |
| Docs | `docs/user-guide.md`, `docs/local-reviewer.md`, `CHANGELOG.md`, `specs/114-git-branches-and-prs/plan.md`, `product/decisions.md`, `product/roadmap.md`, `findings/v0.1.0-SNAPSHOT-2.md` |

## Checks

- [x] `mvn verify` passes
- [x] The findings' steps with `--replay` and a placeholder token: the diff and the error read as expected
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A file containing the marker text | The marker starts with a NUL character, which text files don't hold |
| A JDK that words the refusal differently | `ProxyWiringTest` pins the message; both JDK wordings are matched |
