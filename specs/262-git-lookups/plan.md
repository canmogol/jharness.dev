# Plan 262 — Fewer and quieter git lookups

Spec: `spec.md` · Status: Done · Created: 2026-12-31

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, II, III | Nothing new runs, nothing is reached another way | Yes |
| IV | Fewer processes, all through the runner, with fixed arguments | Yes |
| V, VI | No network; nothing new crosses to the engine | Yes |
| VII | The question is the same. After the answer all is asked anew, and compared with the list that is acted on | Yes |
| VIII | Every process keeps its events; they gain one field | Yes |
| IX | No package | Yes |
| X | Files, settings and folders that change between the rounds and within the second have tests | Yes |
| XI | This spec | Yes |

## Measured first (T001, 2026-12-31)

Linux server, git 2.53, a repository of three files, one file each call; processes and their time together.

| Call | Processes | In git |
| --- | --- | --- |
| add | 37 | 456 to 533 ms |
| commit | 27 | 356 ms |
| restore | 18 | 227 ms |
| restore --staged | 21 | 293 ms |
| switch | 21 | 327 ms |
| switch -c | 14 | 214 ms |
| show, diff, status, log, branch | 6, 5, 3, 2, 2 | 88, 76, 46, 29, 35 ms |

## The lookups of a write

"Between" is what could change the answer: a background process of the agent, a build, the user, another git. They can at any moment, so what counts is how close to git's start the last answer is, and what happens when it is old.

| Lookup | Guards | add, now | add, after | commit, now | commit, after | Why that is safe |
| --- | --- | --- | --- | --- | --- | --- |
| 1 `rev-parse --git-dir` | Whether there is a repository | 7 | 0 | 7 | 0 | 2 asks it too: exit 128 and the same words without one. Any other failure still refuses |
| 2 `rev-parse --git-dir --git-common-dir`, then the walk of that folder in JHarness | git writes only in the repository's own folder: no links, no other repository | 4 | 2 | 4 | 2 | Once a round, as far from the write as the last one today. The folder git may write in is then the one that was checked, instead of what a new lookup says, which nobody checked; that it is still at its place is looked at without git, right before the write |
| 3 `config --local --get core.worktree` | A `.git` that leads out of the workspace has to name it back | 3 | 0 | 3 | 0 | It is read only in that case, and then it is still asked. If `.git` becomes such a one after JHarness decided not to ask, the check has no answer and refuses |
| 4 `config --list`, names | Filter programs are off in the listings, and in the write | 4 | 3 | 1 | 1 | One before the listings in each round, one right before the write |
| 5 `ls-files -s` | Repositories inside this one, whose filters a dry run or a status would start | 3 | 2 | 1 | 0 | Once a round. A commit gets them from 11, which is the same command |
| 6 `add --dry-run` | What git itself refuses or ignores | 3 | 2 | | | Once a round |
| 7 `diff-files` | The changed tracked files | 3 | 2 | | | Once a round |
| 8 `ls-files -o` | The new files | 3 | 2 | | | Once a round |
| 9 `rev-parse --show-prefix`, or with `--show-toplevel` | The workspace's place in the repository, for names and hidden files | 3 | 0 | 4 | 0 | In a repository's root JHarness gives git the working tree (`GIT_WORK_TREE`), which wins over every setting: the answer is always the workspace and an empty prefix. Below the root it is asked as today |
| 10 `ls-files -k` | Hidden entries that a new file would push out of the index | 3 | 2 | | | Once a round |
| 11 `ls-files -s`, as a digest | What the user agreed to is what the index holds | | | 2 | 2 | Once a round, closer to the commit than today: one lookup in between instead of nine |
| 12 `diff --cached` | How many files, how many hidden | | | 2 | 2 | Once a round |
| 13 `rev-parse HEAD^{commit}` | Whether a commit out of time was made | | | 1 | 1 | Stays |
| 14 `diff-tree HEAD` | Hidden files in the commit | | | 1 | 1 | Stays |
| The write | | 1 | 1 | 1 | 1 | |
| **All** | | **37** | **16** | **27** | **10** | |

The order after the answer:

- **add:** 2, 4, 5, 6, 7, 8, 10, the comparison, 4, `update-index`. From the listing of hidden entries (10) to the write there is one process; today there are three.
- **commit:** 2, 13, 12, 11, the comparison, 4, `commit`, 14.

**Not joined,** as it isn't clear that nothing is lost:

- 7, 8 and 10 in one `ls-files`: its output doesn't say for sure which question a name answers.
- 2 with 13: `--verify` takes one question, and its exit code is the answer.
- 4 before the listings and 4 before the write: a process may write a filter into the settings in between.
- The rounds before and after the question.
- 9 in status, diff and show: with a broken `.git` git takes `git diff A B` for a comparison of two files, whatever they are. This lookup refuses that.

## Measured after (T008)

The same machine, repository and calls.

| Call | Processes | In git |
| --- | --- | --- |
| add | 37 → 16 | 456 to 533 → 213 to 221 ms |
| commit | 27 → 10 | 356 → 150 ms |
| restore | 18 → 9 | 227 → 144 ms |
| restore --staged | 21 → 10 | 293 → 175 ms |
| switch | 21 → 12 | 327 → 137 ms |
| switch -c | 14 → 5 | 214 → 83 ms |
| show, diff, status, log, branch | as before | |

## What the tests found

`test/process/gitrounds.test.ts` makes a change right before each git that a call starts after the answer. The code before this spec fails its first 11 changes in 93 places that are closed now:

| Change | The code before | Now |
| --- | --- | --- |
| `.git` becomes a link or a file that leads to another repository in the workspace | An add stages there, and a new branch is made there | Stopped: the folder isn't the one that was checked |
| A new file | An add stages it, though nobody was asked | Left out |
| Something else is staged | A commit takes it, and an unstage drops it | Stopped |
| A filter program in the settings, or in a repository that comes into this one | It runs, in the sandbox | Stopped |

None of these needed a lookup that is gone; the last two were open in the new order too, one or two lookups long, and the look right before the start closed them.

## What decides where git works

git reads these before anything else, or could be led elsewhere by them. Right before a write JHarness looks at those that count, without a process.

| File | Counts | Why |
| --- | --- | --- |
| `.git` | Yes: which file or folder it is, its text's size and times | A link, another folder or another `gitdir:` leads to another repository |
| `commondir` in it | Yes: it is absent, or leads to the folder that was checked | One line there makes git take settings, branches and objects from elsewhere |
| `HEAD`, `objects/`, `refs/` | Yes: they are there, and `HEAD` is a file that git accepts | Without one of them git doesn't take the folder for a repository, and goes on to the workspace itself, which may have a `HEAD` and a `config` of its own, and to the folders above |
| What `HEAD` says | No | It chooses the branch, not the repository, and a switch changes it |
| `config`, `config.worktree` | Yes: which file, size and times | Filter programs, and whether `config.worktree` counts |
| `index`, `sharedindex.*` | For a commit: their entries | They are what is committed. git trusts the name of a split index's shared part and doesn't compare what it holds, so JHarness does. The shared part's times don't count: git sets them whenever it reads such an index |
| `gitdir` in `worktrees/*/` | At the check only | git doesn't go by it to find a repository; the check does, to see whether a worktree is this one's |
| `objects/info/alternates` | At the check, that it is no link | More places to read objects from. An object is named by what it holds, so another one can't take its place |
| `packed-refs`, `shallow`, `refs/`, `logs/` | At the check, that they are no links | What they say are branches, which any git may move at any time; they lead no write elsewhere |
| `info/attributes`, `.gitattributes` | No | They choose among filters, which are all off |
| `info/exclude`, `.gitignore` | No | They say which new files an add leaves out. The list was made and compared before, and git gets it by name |
| `hooks/` | No | `core.hooksPath` leads to nothing in every call, so none is looked for |
| No repository at all | The write ends with git's answer | One that is there a moment later was never checked: its branches may be a link to another repository's |

## The user's settings

Which of them make git write while it only reads, or write the index in another way (`GIT_OPTIONAL_LOCKS=0` is set in all of JHarness's calls):

| Setting | What it changes of what is compared |
| --- | --- |
| `core.splitIndex` | Every read sets the time of `sharedindex.*`, JHarness's own too. What it holds is compared, not its time |
| `splitIndex.maxPercentChange`, `splitIndex.sharedIndexExpire` | A write makes a new shared part and may delete old ones. JHarness reads the entries again, as for any index that was written again |
| `core.untrackedCache`, `index.version`, `index.skipHash`, `feature.manyFiles` | Only a write of the index follows them |
| `core.fsmonitor` | Off in every call |
| `core.preloadIndex`, `index.threads`, `core.checkStat`, `core.trustctime` | Nothing: they say how git reads, and what counts as changed |

Each is on in a test with a switch, two adds, a commit, an unstage, a restore and a new branch, with somebody's `git status` before each.

What the shared part costs: with 100,000 files it has 10 MB, and to read it and make its sum (SHA-512/256) takes about 25 ms. A round does that twice, as git's own reading sets its time in between: some 100 ms for a commit, and only for users who split their index. Above 64 MB, over half a million files, only which file it is and its size are compared, as the thread waits meanwhile.

## Tried

- **The code before and after on random repositories,** each a copy of the same one: a workspace at the root or below it, linked worktrees, a `.git` file, nested repositories with filters, links, hidden files staged by the user, merges with conflicts, branches without a commit, filters, `core.worktree`, bare and broken repositories; one to three calls each, with and without a question. 2,560 repositories, 5,000 calls: the same index, files, branches, settings, exit codes and words. Five differed at first, by the comparison's own doing: four staged their own store, where names hold a commit's time, and one had two commits of the same second, which git lists in either order. Repeated without that, they agree. After the review 2,080 more, without a difference, and 1,120 with a split index in a quarter of them. There one text differs on purpose: outside a repository a restore's question said `no changes to discard`, as `git diff` compared the two paths by themselves; now it says nothing of changes. Not compared: a split index with `feature.manyFiles`, whose entries lose their names by a mere `git status` of git 2.53, without JHarness.
- **14 faults planted by hand** in git's part, each noticed: ten by `gitrounds.test.ts`, one of them by the comparison too, and four by the comparison. Two went unnoticed at first, as another look caught the same change; the test with a `.git` file whose text changes tells them apart. The comparison missed two until its cases did more. Six more in the display and the field, and 17 in what the review changed, each noticed.

## Design

| Piece | Where |
| --- | --- |
| The field: an option of a run, on both events | `src/process/runner.ts` |
| What is a lookup: every run of `GitRuns`, but those marked as the work | `src/process/gitruns.ts`, `Git` in `gitwords.ts` |
| One round: what the folder's check found, kept for this `GitRuns` | `src/process/gitruns.ts` |
| What is compared right before the start: `beforeStart`, an option of a run | `src/process/runner.ts`, `placeOf` in `src/process/gitfolder.ts` |
| The comparison with the list that is acted on | `src/process/gitoperations.ts` |
| Index entries for the digest and the repositories inside, from one listing | `src/process/gitruns.ts` |
| One line, terminal | `src/cli/eventprinter.ts` |
| One line, browser | `assets/web/app.js` |

## What could go wrong

| Case | Answer |
| --- | --- |
| A file becomes hidden, or a hidden one gets a visible name, while the question is open | The second round asks the file policy for each name anew |
| A file comes after the second round's listing | It isn't in the list, and git gets names only |
| `.git` leads to another repository of the workspace by the time of the answer, or git takes the workspace itself for one | The question holds which repository it is about, so the call refuses |
| `.git` or its folder is replaced after the check | The write may go only where the check was; that place is looked at once more without git |
| A filter is written into the settings after the listings | Asked again right before the write, and the settings files are compared once more when it starts |
| Another terminal's git status writes the index again in the same moment | The entries are read again, at most twice; when they are those that were agreed on, the commit goes on |
| Somebody changes `.git/config` in the same moment | The call says so, and what earlier steps did; the next try works. A branch that an update moved goes back all the same |
| git fails only in the second round, or its time runs out there | Its own words are the answer, nothing was changed |
| The call's own short `timeoutMs` ends the comparison | It is said to be out of time, not that something changed |
| A call goes on after its turn | Its lookups are counted when it ends |
