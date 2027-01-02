# Plan 271 — A clone is made in a folder of its own

Spec: `spec.md` · Status: Draft · Created: 2027-01-02

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, VI, IX | No new program, nothing new between host and engine, no package | Yes |
| II | JHarness moves the folder; the call passes permissions and the file policy for its place as today, and the place is looked at again right before the move | Yes |
| III | The engine isn't touched | Yes |
| IV, V | The same git, by `ProcessRunner`, in the sandbox, through the proxy | Yes |
| VII | No change of approvals or trust. The token goes where it goes today, and fewer processes share a folder with the git that has it | Yes |
| VIII | The same events. The move is part of the call | Yes |
| X | AC-01, AC-02 and AC-04 in the real sandbox on each system | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The folder: where, made, removed, leftovers of other sessions | New, `src/process/clonefolder.ts`. A file that the session holds locked (`lock` in `src/events/libc.ts`) tells its own from a dead one's, and `hostId` another machine's. `sessionopen.ts` removes the dead ones, and nothing waits for that |
| One run's own folder in `~/.jharness` | `Grants.own` in `policy.ts`. `bubblewrap.ts` binds it after the covers, `seatbelt.ts` allows it after the deny. Refused unless it is a real folder directly in `clones/` |
| Settings by folder | New, `src/process/clonesettings.ts`: what the user's files include, by `git config`; which conditions hold, by git's `hasconfig:` on the clone's path; the copies, read back by git |
| The clone's run | `gitoperations.ts` `#network`: `noWorkspace`, `own`, and the folder as git's current one, with the same arguments. So git's words are the same |
| What is left | `cloneIn` looks at the folder that git made, before the move. `GitClosing` hears whether it came to its place (`placed`, `notPlaced`); the words have the one in the workspace |
| The move | `Folder` in `safefs.ts`: folders above, one by one; `moveInto` between two open folders (`renameat2` and `renameatx_np` in `libc.ts`, which replace nothing). `git.ts` of the host gives `mayPlace`, which asks the file policy again |
| The copy | New in `safefs.ts`, a generator in slices, each file by exclusive creation in an open folder (`copyingInto`) |
| Names in git's words | `withoutHiddenNames` with the folder in the workspace, which is there by then |

## Steps of a call

1. The question and the checks of today.
2. The folder is made; git clones in it. Its time is the call's.
3. git has ended, by itself or not. JHarness looks at what it made.
4. git ended well, or the clone is complete or lacks only files: it goes to the workspace. Otherwise it is removed.
5. The first folder is removed, whatever happened.

Esc in 2 ends git as today. Esc in 4 ends a copy, and removes what was copied. A rename can't be stopped.

## What could go wrong

| What | Against it |
| --- | --- |
| The new folder's place, or one above it, becomes a link between the check and the move | Each is opened in the one above it, without following links, and the move is between open folders |
| Another process sees the folder by a tool's own `writable` or `readable` | Tool definitions can't name `~/.jharness`; a test with one that tries |
| A rename that replaces an empty folder | Only where the file system has no rename that refuses. It holds nothing |
| `~/.jharness` is a link, or on another file system than the home | The folder's own file system counts, by its real path |
| The disk is full in the copy | What was copied is removed; the call says it |
| The move of a folder that the sandbox's walk knows | The walk starts anew after a clone, as today |

## Measured (T001)

- A bind of one folder in `~/.jharness` on Linux, and the Seatbelt rule on macOS: others can't write there, this one can (`test/process/ownfolder.test.ts`).
- This repository's clone (223 MB, 9,333 entries): a rename takes 4 ms, a copy about one second. A small clone takes 1 ms longer than before.
- git-lfs reads its token and proxy from git's settings. A stand-in filter gets both during the checkout and reaches the server, so the checkout keeps the token.
