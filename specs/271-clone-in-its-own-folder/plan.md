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
| The folder: where, made, removed, leftovers of other sessions | New, `src/process/clonefolder.ts`. A file that the session holds locked tells its own from a dead one's (`src/events/filelock.ts`, as far as it fits) |
| One run's own folder in `~/.jharness` | `Grants.own` in `policy.ts`. `bubblewrap.ts` binds it after the covers, `seatbelt.ts` allows it after the deny. Refused unless it is a real folder directly in `clones/` |
| The clone's run | `gitoperations.ts` `#network`: `noWorkspace`, `own`, and the folder as git's current one, with the same arguments. So git's words are the same |
| What is left | `GitClosing.clones` and `cloneIn` look at the folder that git made; the words have the one in the workspace |
| The move | `Folder` in `safefs.ts`: folders above, one by one; `rename` between two open folders (`renameat`, in `libc.ts` for macOS) |
| The copy | New in `safefs.ts`, a generator in slices, each file by exclusive creation in an open folder; `copyFile` where the system copies by reference |
| Names in git's words | `withoutHiddenNames` with the folder in the workspace, which is there by then |

## Steps of a call

1. The question and the checks of today.
2. The folder is made; git clones in it. Its time is the call's.
3. git has ended, by itself or not. JHarness looks at what it made.
4. Complete, without all files, or without a commit: it goes to the workspace. Unfinished: it is removed.
5. The first folder is removed, whatever happened.

Esc in 2 ends git as today. Esc in 4 ends a copy, and removes what was copied. A rename can't be stopped.

## What could go wrong

| What | Against it |
| --- | --- |
| The new folder's place, or one above it, becomes a link between the check and the move | Each is opened in the one above it, without following links, and the move is between open folders |
| Another process sees the folder by a tool's own `writable` or `readable` | Tool definitions can't name `~/.jharness`; a test with one that tries |
| A rename that replaces an empty folder | It holds nothing. Its mode is lost, which is told nowhere |
| `~/.jharness` is a link, or on another file system than the home | The folder's own file system counts, by its real path |
| The disk is full in the copy | What was copied is removed; the call says it |
| A clone of some gigabytes in a temp folder that is memory | The home comes first |
| The move of a folder that the sandbox's walk knows | The walk starts anew after a clone, as today |

## Measure first (T001)

- A bind of one folder in `~/.jharness` on Linux, and the Seatbelt rule on macOS: others can't write there, this one can.
- Rename and copy of large clones, here and on macOS.
- Whether git-lfs's own way works today in a clone through the proxy. If it doesn't, the checkout could go without the token after all.
