# Plan 234 — Fixes from the 0.0.5 release test

Spec: `spec.md` · Status: In progress · Created: 2026-12-26

## Approach

- Regression tests first, run red.
- What a stopped git call left is read from the repository after git has ended, as in spec 232, never guessed.
- One place for each answer: globs in the settings, git's state in `GitClosing`, files in `Checkpoints`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or process type | Yes |
| II Host owns side effects | Unchanged | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | Two or three read-only git lookups after a stop, typed, through `ProcessRunner` | Yes |
| V Proxy | Unchanged | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | A deny list that can't be read whole refuses the start; the deny list gets no form less than before | Yes |
| VIII Events | `api.call` gets an optional `git` object; the notice, the conversation and `-p` read it | Yes |
| IX Native first | Plain JDK; `Glob` moves from `jharness-security` to `jharness-config`, which reads the settings | Yes |
| X Tested | Each case has a test that failed first. `LetterCaseTest` finds files as a disk that ignores case does, on Linux by a stand-in and on macOS by the disk itself | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Glob check | `Glob.check`, called by `FileSettings`, `LanguageServerSettings` and a tool definition's `reads` |
| Folded forms that stay valid | `DenyList.foldGlob` |
| A stop as an exception of its own | `Interrupted`, thrown by `ProcessRunner` and right before git would start |
| What a call left | `GitClosing.stopped` and `ended`, `GitOperations.Left` |
| Following it through a turn | `GitSteps` (one for a session), `TurnStop`, `AgentLoop` |
| `/diff`'s line | `Checkpoints.gitNote`, `AgentLoop.lastTurnNote` |
| Interrupted saves, late hashes | `Checkpoints.unchanged`, `settle`, `readTheRest` |
| The letter case of a name | `HostApi.sameFile` for the words; `Checkpoints.restoreChecked` for the order |
| The hint | `BuildOperations.hiddenOnes` |
| The install message | `scripts/install.sh`, `scripts/install-check.sh` |

## What can go wrong

| Case | Answer |
| --- | --- |
| A glob is valid as written, but a form made from it isn't | NFC: refused with that reason. Folding and taking off the marks: rewritten so that the form is always valid; a test builds lists from random globs |
| A cloned project stops JHarness with a bad glob | As before, but now the message says which file to mend. Starting without the glob would deny less than the file asks |
| The lookups after a stop are interrupted too, or git hangs | The interrupt is put aside and restored; each lookup has 2 s; no answer reads as "couldn't be read", never as "nothing changed" |
| git finished just before the stop | HEAD tells: "so the switch was made" |
| Esc between the check and git's start | The interrupt is looked at right before the start; an interrupt after that counts as begun |
| `pull` is stopped in its fetch | "Nothing was merged; the fetch may have updated the remote's branches." |
| `switch` with `update` is stopped after it moved the branch | The text says where the branch is, as spec 232's does; a stopped call still moves nothing |
| A linked worktree or a repository around or inside the workspace | git is asked in the workspace, as for every call |
| The text names a hidden file | It holds counts, branches and commits; restored files passed the file policy |
| A refused switch, or one to the current branch | Not counted: git's own first line tells |
| A background subagent's git call at the same time | Its own conversation says it; it isn't in the main agent's notice, as Esc doesn't stop it |
| An interrupted save | Every copy and entry of the call goes; entries from earlier in the turn stay as they were |
| A file has the same inode number, size and time after git replaced it | `ctime` is compared too, which no program can set |
| The user edits a restored file before its hash is taken | Its stamp differs from the one taken when git ended, so it counts as changed by someone else and `/undo` stops at it |
| A link to the file is given as the new name | It is an entry of its own, so the way round isn't offered |
| On a disk that ignores case the old name is found through the new one, so `/undo` takes it for restored and then deletes the file | Removals first, over all turns, and the old name is written in any case |
| `/undo` would remove a file that only leads to the entry's name: the user's new spelling, git's, or the old name an interrupted undo brought back | Not named as the entry is, so a conflict; `--force` removes it and writes the old text |
| Writing the turn's list fails after a copy was saved, or dropping the copies fails after Esc | The entry and copy go; the first exception stays the one that counts |
| `gh` prints a known text for a real failure | Only the start of its error line counts; everything else keeps the plain message, and nothing is installed either way |

## Checks

- [x] Tests of the touched modules, then the full verify and the static checks on Linux
- [ ] CI green, Linux and macOS
- [ ] On a Mac: `LetterCaseTest`, Esc during a switch, the build hint

## Risks

| Risk | Response |
| --- | --- |
| A turn's notice gets long | At most the file line, one for ended git calls and one for the stopped one |
| The first `/undo` after a stopped restore takes longer | Only for files git had changed by then |
