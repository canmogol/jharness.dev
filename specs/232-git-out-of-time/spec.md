# Spec 232 — Git calls that run out of time

Status: In progress · Phase: After 0.0.4 · Created: 2026-12-24

## Summary

A git call of the agent that runs out of time says what happened, leaves git usable, and never moves a branch that is checked out.

| Case | Now | After |
| --- | --- | --- |
| `switch` with `update` runs out of time while files change | "nothing was switched", with thousands of files changed | It says that time ran out, where HEAD is, and that files may be half changed |
| The same, just as git finishes | HEAD is on the branch, but the branch is set back, so the upstream's change shows as staged | The branch stays where it is; the result says that the switch was made |
| Any git write is stopped | `.git/index.lock` stays, and later git writes fail | git is asked to end first and removes its own lock |
| `fetch`, `pull`, `push` with a tiny `timeoutMs` | `no remote named "origin" ()` | It says that time ran out |

## Roadmap items

- A git call that runs out of time says so and what state it left, and leaves no lock file behind (F-A31, F-L31, F-L32, F-L33)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When git is cut short, I and the agent can tell what happened and go on | D-028, spec 136 |

## Design

| Piece | What it does |
| --- | --- |
| Ending git | A git process that runs out of time, or that the user stops with Esc, first gets SIGTERM, on which git removes its lock files and a clone whose commits haven't all arrived; one stopped while it checks out files stays. After at most 2 seconds everything left of it is killed, as today. JHarness goes on only when the processes are gone. Other tools are killed at once, as today |
| `switch` with `update` | The branch goes back only when git has ended and HEAD is confirmed to be elsewhere. When HEAD can't be read, the branch stays, and the text says so |
| What the result says | A call that ran out of time keeps `timedOut: true`, and its `output` ends with a line that says so and what is known: see below |
| A lock that stayed | When `.git/index.lock` is there after a git write failed, the result names it and says that the user may delete it once no git runs. JHarness never deletes it: it may belong to a git of the user's |
| Questions before the work | A lookup (the remote's URL, the repository's settings, HEAD) that runs out of time is never read as an answer: the call fails with "ran out of time" and changes nothing |
| A linked project folder | `clone` gets the same check as a file write, for the path as the agent wrote it (F-L31) |
| A step that changes files on disk | `switch`, the merge of `pull` and of `update`, and `restore` get at least the default time (`timeouts.process`, never above `timeouts.processMax`), even when the call's `timeoutMs` is shorter (D-264). A longer one counts. All files of a `restore` share that time. Lookups, the fetch, `add`, `commit` and unstaging keep the call's own time |
| Events | No new action; `process.completed` keeps `timedOut` |

| Call | What the result says when time ran out |
| --- | --- |
| `switch`, `pull` (its merge) | Whether HEAD moved. When it didn't: files may be half changed, look at `status` |
| `commit` | Whether the commit was made |
| `add`, `restore` | How many files were done for certain, and that more may be |
| `push` | The remote may have taken it: `fetch` before pushing again |
| `clone` | Whether the folder is there, and what it is: complete, without all its files, unfinished, or not known |
| `fetch`, reads | That time ran out |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `switch` with `update` that runs out of time during the checkout never says that nothing was switched; HEAD, the branch and the text agree |
| AC-02 | When git had already moved HEAD to the branch, the branch isn't set back and nothing shows as staged that the user didn't stage |
| AC-03 | A refused switch (local changes) still sets the branch back and says so, as before |
| AC-04 | After a git write is stopped by its time limit or by Esc, no lock of that git is left, in the sandbox and outside it, on Linux and macOS |
| AC-05 | A git that ignores SIGTERM is killed with all it started, within the 2 seconds; other tools get no SIGTERM first |
| AC-06 | A lock that is there after a failed write is named in the result and not deleted |
| AC-07 | `fetch`, `pull`, `push` and the pull request calls whose lookup runs out of time say so, never `no remote named`; a remote that doesn't exist gets the same message as before |
| AC-08 | Each call in the table above says what it lists |
| AC-09 | `clone` is refused wherever a file write to the same path is |
| AC-10 | The user guide and `docs/api.md` say what a call that ran out of time leaves |
| AC-11 | A `timeoutMs` below the default stops the lookups and the fetch, but not the step that changes files; that one stops at the default, or with Esc, and the closing line names the time that applied |

## What remains

| Gap | Why, and what to do |
| --- | --- |
| Files stay half changed when a checkout is stopped | git has no way back from there. The result says it; `restore` or the user puts the files right |
| Esc during `switch` with `update` can leave the branch fast-forwarded without the switch | As before. A stopped call runs no more git. HEAD isn't on that branch, nothing is lost, and the same call again finishes it |
| A machine that stops, or a git killed from outside | Its lock stays; the next failed write names it |

## Out of scope

- Putting half-changed files back.
- One lock around all git calls of a workspace.

## Dependencies and assumptions

- No new dependency, binary or process type. Builds on specs 017, 103, 136, 216 and 227.
- Measured on Linux with git 2.53, a checkout of 2,538 files stopped after 20 to 100 ms: SIGKILL left the lock in 4 of 4 runs, SIGTERM in none of 4, nor in 4 under bubblewrap. Files were half changed each time.
