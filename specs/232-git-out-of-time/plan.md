# Plan 232 — Git calls that run out of time

Spec: `spec.md` · Status: In progress · Created: 2026-12-24

## Approach

- Regression tests first, run red.
- What happened is read from the repository after git has ended, never guessed from the exit code.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or process type | Yes |
| II Host owns side effects | Unchanged | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | Same git calls through `ProcessRunner`, typed | Yes |
| V Proxy | Unchanged | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | `clone`'s check gets stricter; the project configuration checks keep their own time | Yes |
| VIII Events | No new action | Yes |
| IX Native first | `ProcessHandle.destroy`, plain JDK | Yes |
| X Tested | Each case has a test that failed first | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| SIGTERM, a wait of at most 2 s, then the kill | `ProcessRunner` (`run`, `runSeparate`, their timeout and interrupt paths), asked for by the git runs only |
| Setting the branch back | `GitOperations.switchUpdate` |
| The closing line, the lock | `GitOperations.run`, one place for all ops |
| Lookups | `remoteUrl`, `pullRequestUrl`, `riskyRepoKeys`, `repoFilters`, `count`, the `update-ref` in `switchUpdate`, `restore`'s HEAD check, `branchList` |
| `clone`'s check | `HostApi.git` |
| Tests | `GitSwitchUpdateTest`, `GitOperationsTest`, `GitNetworkTest`, the `ProcessRunner` tests, `ApiTest` |

## What can go wrong

| Case | Answer |
| --- | --- |
| git runs inside bubblewrap | SIGTERM goes to git itself, not to bubblewrap or its first child, whose end would kill git before it cleans up |
| The kill comes before git has started | Nothing to ask: the kill as today, with its wait for bubblewrap's child |
| The thread is interrupted during the 2 seconds | The wait goes on to its end, and the interrupt is kept |
| git ends well between the time limit and the signal | HEAD tells; the result says that the work was done |
| git wrote the index but not HEAD | HEAD didn't move: "may be half changed" is true there too |
| `update-ref` itself runs out of time | The branch's value is read before anything is said |
| A detached HEAD, a branch without a commit, a linked worktree | HEAD and the lock's path come from git (`rev-parse --git-path`), not from `.git/` by name |
| The lock belongs to another git | Named, never deleted |
| The lines name a hidden file | They hold counts, branches and the lock's path only |
| Slow CI machines | No test depends on a real race: a stand-in git, or a hook between the steps, sets the moment |

## Checks

- [ ] Tests of the touched modules and those above them on Linux; the kill tests on macOS
- [ ] The `spotbugs` and `lint` jobs' commands
- [ ] CI green, Linux and macOS

## Risks

| Risk | Response |
| --- | --- |
| Esc takes up to 2 s longer | Only when git ignores SIGTERM; it ended at once in every run measured |
