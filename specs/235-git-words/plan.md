# Plan 235 — Git's words

Spec: `spec.md` · Status: In review · Created: 2026-12-26

## Approach

- A failing test for each case first, then the fix.
- Tests for ordinary messages beside those for hidden names: hiding too much is a defect as well.
- The check stays where it is, in `GitOutputFilter`; the others are removed and their callers moved to it.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or process type | Yes |
| II Host owns side effects | Unchanged | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | The same git calls through `ProcessRunner`, typed | Yes |
| V Proxy | Unchanged | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | Hidden names are left out in more places; what shows again (the rest of a failed read's message, the remote's address, branch names) names no file | Yes |
| VIII Events | Unchanged | Yes |
| IX Native first | Plain JDK; no regular expression that can recurse on git's text | Yes |
| X Tested | Each case has a test that failed first, and probes in the canary leak test, on the JVM and the native binary | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The check of a line | `GitOutputFilter.mentions`. A line in one of the forms git lists files in is checked by its names; every other line by each stretch that could be a name |
| Quoted names | A loop over the line's quotes instead of a regular expression; the text between two quotes also counts as one name, however many spaces it has |
| Folders on the way | `filesNamed` also gives the path as it is at each `..`, before the folder is removed |
| `.git/modules/NAME`, `.git/worktrees/NAME` | `filesNamed` gives NAME; the last part isn't part of it when it is a file of git's own, such as `config` |
| From where a name counts | One `hides` in `GitOutputFilter`: the repository's top, the workspace, an absolute path, and the folders the call adds (`clone`'s). `GitWorkFiles.hides` and `withoutHidden` go |
| Refusals and failed reads | `GitOutputFilter.message`, moved from `GitWorkFiles`: cuts, then checks. `failed`, `repository`, `toAdd`, `check`, `list` and `GitSaid` use it. `failed`'s own rule, `namesHidden` and `QUOTED` go |
| Results | `withoutHiddenNames` for every operation whose result holds git's words; `add`, `restore` and `commit` at the step that runs git, as JHarness's own lines come after it. What JHarness decides by git's words (a proxy retry, whether files may have changed, the sign-in hint) it reads in git's own text. When the output was cut, `full` holds no more than it |
| `namesHiddenFile` | Goes. Its four forms still say which lines are left out without a word instead of replaced |
| Not file names | The call gives the filter its remote's address, and it is passed over with an ending `.git` or `/`; what follows it is checked, from each of its parts on. In git's own lines `refs/heads/`, `refs/remotes/` and `refs/tags/` begin a ref. For a call to a remote and a switch the request's `ref` or `branch` is passed over as a whole word or as a link's end; not in the lines that list files. No other word is passed over |
| Where a name starts and ends | Three kinds of characters (`Kind`): of a name, around one, and either. A stretch ends next to one around names, or at a run of the last kind with nothing of a name behind it, and goes on over it as well |
| Names that aren't there | `FilePolicy.hidden` finds the last folder of a path that exists and looks up only that, once a second for all names in it. Past it there is no link, no other spelling and no build folder, so the name alone decides |
| Without a policy | A refusal has neither git's words nor an address when no policy was given. `summary`, `pullRequest` and `pullTarget` can't be called without one any more |
| Lines about refs | One strict form for them, also ` = [` and ` + 1a2b3c4...5d6e7f8`; `From https:` goes, as the address is known. The reason in brackets at the end is checked: it can be the server's. In what git prints on its way to a remote only this form counts, and the line about a new upstream |
| Carriage returns and color codes | A line is checked in the parts its carriage returns make, and a color code ends a name. Only the first part can have a form that isn't checked, and a `remote:` line has none |
| Bounds | `NameChecks`: 40,000 parts of paths looked up on the disk (some 10,000 files), 500,000 stretches tried by name, each with its slashes, 4,096 characters a line, and 130 parts a name (the 260 characters of a path that Windows tools keep to); past one, a name counts as hidden |
| Room | `NameChecks.lines` stops at the limit and counts what is left; equal parts of a line with carriage returns that follow each other stand once |
| The line about a lock file | `GitClosing` asks the same check about the lock's path |
| Probes | `LeakRemote`, `LeakProbes` |

Why not a class of its own: the check needs the repository's top and the workspace's place in it, which `GitOutputFilter` looks up already, and moving it would hide the change in the review.

## What can go wrong

| Case | Answer |
| --- | --- |
| The call's time is used up | The check gets at least a second, as now. What it doesn't reach isn't shown, and its lines are counted; the last lines, with git's own reason, go first |
| git can't say where the repository is | No name can be told, so only lines without file names are shown. Outside a repository, as for most clones, names count from the workspace and the new folder |
| A repository in the workspace | The part before its `.git` is checked, as now |
| A submodule or a linked worktree | By NAME. The workspace may be one: the folders above it aren't hidden, its NAME in the other repository is checked |
| The workspace is a folder of the repository | Names count from both places, so a file above the workspace is checked too |
| A repository at the home | The home's credential files are absolute places and are found from the repository's top in every operation |
| Another spelling of a name (Unicode forms, letter case on macOS, a link) | The file policy answers, as for file calls |
| `core.quotePath` on or off | JHarness sets it on. git prints a name with its escapes in listings and as it is in most messages, so both are read whatever the setting |
| A name that isn't UTF-8 | Read with a replacement character in both forms, as file calls see it; one that can't be a path counts as hidden |
| A name with a line break | Each line is checked by itself: the one with the hidden folder or the ending is replaced |
| Translated messages | git runs with `LC_ALL=C.UTF-8`. The check doesn't depend on the wording; only the forms that aren't about files do, and an unknown wording is checked |
| Progress lines with `\r` | A server's progress is one long line: checked part by part, so that a long one isn't left out as a whole; what grows past the limit is counted |
| A server sends much ordinary text | Only names that begin with something that is there cost a look at the disk, so 30,000 characters come through whole |
| A name with thousands of folders | Counts as hidden before the disk is asked |
| Someone calls without the policy | The refusal says less, not more |
| Windows line ends from a server | The carriage return ends the name |
| A very long line or name | Over 4,096 characters a line isn't shown. No recursion, and the stretches tried are limited for the whole call |
| A server's text that looks like a line of git's | No form counts after `remote:` or a carriage return. An error of the server can have several lines and `remote:` on none, so in the words of a call to a remote no form counts but the ones about refs, whose names are checked to be refs |
| A folder with an ordinary name is hidden (`secrets`) | A sentence of a server that uses the word is replaced, as `pull` does it; the model sees that it was a `remote:` line, and git's own lines after it |
| The line about a failed sign-in is hidden, so its hint doesn't come | The hint is decided by git's own text; a test has a repository with a deny-listed name |
| JHarness decides by git's words whether files may have changed | It reads git's own result, as now |
| JHarness's own lines are taken for git's | They are added after the check |

## Checks

- [x] The affected tests after each fix
- [x] Full verify and the static checks on Linux
- [ ] CI green, Linux and macOS

## Risks

| Risk | Response |
| --- | --- |
| A message the model needs is hidden | A list of ordinary messages of each network operation, with a default and a wide deny list, that must come through unchanged |
| More candidates in a line cost time | Measured before and after on the texts that were slowest |
