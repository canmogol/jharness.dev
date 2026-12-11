# Plan 136 — Switch with update

Spec: `spec.md` · Status: Draft · Created: 2026-12-10

## Approach

- **No fetch.** `update` uses the remote-tracking ref as the last `fetch` left it. The question can then name the exact commit count before anything runs; the op stays local (no proxy, no token, works offline); `fetch` is already a read the agent runs first. Fetching inside would mean either network before the question or a question that can't say where the branch goes.
- **Checks first** (`GitOperations.fastForward`, local refs only): `refs/heads/B` exists, its `%(upstream)` is under `refs/remotes/`, the upstream ref exists, and `rev-list --count UPSTREAM..B` is 0. Then the `.jharness/` diff between HEAD and the upstream commit, then `worktree list --porcelain` for the branch elsewhere.
- **Move, then switch.** `update-ref -m … refs/heads/B NEW OLD`, then `git switch B`. If the switch fails, `update-ref refs/heads/B OLD NEW` puts it back. On the current branch: `merge --ff-only NEW`.
- **No local branch.** Nothing to move; the request runs as a plain switch (git makes the branch from the remote branch).
- **Plain switch fix.** `switchTargets` checks the local branch, or each `refs/remotes/R/B` git could make it from. `configChange` returns the first changed file so the plain switch can add the `update: true` hint.
- **Summary.** `git switch B (fast-forward to origin/B: N commits)`, computed by the same checks, so refusals come before the question.
- **Undo.** `HostApi` records the op as `switch with update` for undo's "Git state was not undone" note.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency, no new process kind | Yes |
| II Host owns side effects | The host runs git after the approval; the agent gets JSON | Yes |
| III Untrusted | No sandbox change; typed fields only (`update` is a boolean) | Yes |
| IV No shell | git through `ProcessRunner` with fixed argv: `for-each-ref`, `rev-parse`, `rev-list`, `diff`, `worktree list`, `update-ref`, `switch`, `merge --ff-only` | Yes |
| V Proxy | No network connection: local refs only | Yes |
| VI Strings | Request and result are JSON strings | Yes |
| VII Safe by default | A git write: asks, plan denies; fast-forward only, old value checked, no force; `.jharness/` checked against the end state before anything moves | Yes |
| VIII Events | `api.call` and `process.*` for each git call, as for every git op | Yes |
| IX Native first | No reflection, resources or dependency; CI builds the native binaries | Yes |
| X Tested | `GitSwitchUpdateTest` (the user's scenario, `.jharness/` refusal with no ref moved, diverged and ahead branches, no force, other worktree, local changes, unchanged plain switch, the remote-branch regression), `ApiTest.switchWithUpdateAsksWithTheFastForward` | Yes |
| XI Spec first | This spec; every task names its criteria | Yes |

## Design

| Piece | Where |
| --- | --- |
| `update` field, checks, move, switch, hint, plain switch fix | `jharness-process/.../GitOperations.java` |
| Undo note | `jharness-sandbox/.../HostApi.java` |
| Tests | `jharness-process/.../GitSwitchUpdateTest.java`, `jharness-sandbox/.../ApiTest.java` |
| Types | `api.d.ts`, `docs/api.md` |
| Docs | `docs/user-guide.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn verify` passes
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A stale remote-tracking ref | The branch moves to it, still a fast-forward; the question names the target; `fetch` first is in the help |
| The branch moves, then the switch fails | The ref goes back with `update-ref OLD NEW`; the result says where it is if that fails too |
| Another process moves the branch meanwhile | `update-ref` with the old value fails; nothing is switched |
| Undo can't reverse it | The note and the result name the old commit; the user can move it back |
