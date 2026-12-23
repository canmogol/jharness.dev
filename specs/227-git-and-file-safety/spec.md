# Spec 227 — Git and file safety fixes from release test 4

Status: Draft · Phase: After v0.1 · Created: 2026-12-23

## Summary

Release test 4 (0.0.4) found that `api.git` `add` of a folder stages and commits deny-listed files without a word (F-L01, high), that `restore` of a folder discards work `/undo` can't bring back (F-L02, high), that `moveFile` and `/undo` of a delete give files default permission bits (F-L04), and that the questions for `add`, `commit` and `restore` don't say what they act on (F-L09). All four are fixed. F-L10 (a process can write the repository's `.git/` settings) needs a decision and is a proposal below.

The cause of the first two is the same: the file policy checked the paths of the request, then git walked the folder, and its walk knows nothing of the policy or of checkpoints. Now git only lists, JHarness checks each file, and git gets files by name, never a folder.

## Roadmap items

- Git and file safety from release test 4 (spec 227)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A user who lets the agent run `git add .` finds no `.env` or key in the commit, and is told that some files were left out | F-L01 |
| — | A user whose uncommitted work a `restore` discarded gets it back with `/undo` | F-L02 |
| — | A user's private file stays private, and a script stays executable, after a move or an undo | F-L04 |
| — | A user asked about a git add, commit or restore sees the paths or the message | F-L09 |

## Design

| Part | Choice |
| --- | --- |
| `add` | `git add --dry-run` says what git would stage and refuse (an unknown path, an ignored one, one outside a sparse checkout, with git's exit code); the names come from `diff-files -z` and `ls-files -o -z`; each checked with the file policy's `hidden` (D-250, build folders open as D-251 says); the rest staged by name: `update-index --force-remove` for what leaves the index, then `--add --remove --replace`. That takes files only, so a folder that appears at a checked name is an error and a file made after the listing is never seen |
| Hidden files in a folder | Left out, not refused: most projects hold a `.env`, and refusing would make `git add .` useless. The output says how many and that only the user can stage them. It doesn't name them, as D-250's outputs don't. A file named itself is refused as before |
| Tracked hidden files | Changed or deleted ones are left as they are in the index |
| `commit` | Has no `all` option, so it takes what is staged. Hidden files the user staged are the user's: they are committed, and the question and the output say how many. Nothing through `api.git` can stage one. Leaving them out would make a commit the user didn't ask for |
| `restore` with `staged` | The same: hidden files the user staged stay staged. By name with `git reset -q --`, since `git restore --staged` refuses all when a file and a folder of one name changed places |
| `restore` | The changed files from `git diff --raw -z`, hidden ones left out and counted; each saved for `/undo`, then restored by name. D-044's limits: a file over 10 MB is restored but not saved, and the question and the output name it. At most 1,000 files, as `deleteFolder` |
| What git would remove | A folder standing where a tracked file was, a file or link where a folder was, and what stands where a link was: left as they are and named, since `/undo` can bring none back. A deleted link is restored; nothing is lost by it |
| A file someone else changed after an edit of the agent's in the same turn | Left as it is and named, in the question and the output: `/undo` keeps one copy for each turn, from before the agent's edit, so the newer text would be lost. Text or permission bits other than the agent left count as changed, also when a later edit of the agent's builds on them: before each further change the checkpoint compares the file and marks the entry. The next turn saves the file anew. `/undo` and `/rewind` count such a file as changed too: named, and nothing is written without `--force` |
| What git prints | Every setting that changes the shape of git's output has git's default on every call, in one list (`PRINTED`); a setting that chooses what is listed, such as `status.showUntrackedFiles`, stays the user's. Decisions come from `-z` listings and plumbing, not from text: which files are gone from `diff-files --raw`, and the dry run's lines can only leave a file out. A `commit` with nothing staged answers with `status` read entry by entry. In the other messages a line that names a hidden file, in any of git's wordings, is replaced. That check is bounded (`NameChecks`): answers are remembered, and past 10,000 names, 4,096 characters in a line, the call's time (a second at least) or Esc, a line isn't shown; neither is one cut in the middle, or any when git can't say in time where the workspace is. The end of the output is checked first, and the number of lines left out is shown; a hidden file git can't read doesn't stop the others |
| `switch`, `pull` | git already refuses when changes in tracked or untracked files would be lost, but overwrites ignored ones; `--no-overwrite-ignore` makes it refuse those too. Into a branch without a commit a merge ignores that option, so `pull` uses `switch -c` there, which refuses when the branch got a commit meanwhile. Everywhere `pull` takes the one commit the fetch marked to merge, checks that it leaves `.jharness/` as it is, and merges that commit; when none or several are marked (no `ref`, and no upstream or more than one) it is refused and asks for `ref`. A hidden file in git's list shows as `(a file hidden from the agent)`. A clean tracked hidden file still changes with the branch: its text is in git |
| Hidden entries a new file would push out | A file where a tracked folder was drops the folder's entries, also those git doesn't compare with the disk (skip-worktree). `ls-files -k` finds such files; one that would push out a hidden entry is left out and counted with it |
| A workspace inside a repository | Paths are the workspace's; git's own from the top are matched through `rev-parse --show-prefix`. The sandbox lets git write nothing above the workspace, so there `add`, `restore` and `commit` fail and say so |
| Names that can't be checked | Not UTF-8, or not in the locale's character set: left out and counted |
| Too many files | A listing over 1 MiB (some 20,000 names) is refused with "name smaller folders" |
| Permission bits | A checkpoint keeps them. A moved file, one `/undo` brings back and one a language server renames is created with its own bits, so its text is never readable by more people. After an edit, bits the user set since stay, as the guide says; after a delete the saved ones count. Setuid and setgid are dropped, as before |
| Questions | `git add PATHS (N files; N hidden files are left out)`, `git commit "MESSAGE" (N files)`, `git restore PATHS (discards the changes in N files: NAMES)`. At most 10 names of 100 characters and 200 characters of message; line breaks, control, format and bidi characters written out, quotes and backslashes escaped, and a name with spaces, quotes, brackets or commas in quotes. A saved "always" rule covers the operation as before |

## Proposal: processes and `.git/` (F-L10)

**What is decided today.** Nothing accepts or refuses it by name. D-213 leaves `.git/` visible to processes, the sandbox lets them write the whole workspace, and the agent's own calls can't write there (T-11). JHarness's own git ignores hooks and risky settings (D-052). Threat model F-29 records the gap.

| Option | For | Against |
| --- | --- | --- |
| A. `.git/hooks` and `.git/config` read-only to processes | Closes the gap for these two places | Measured on Linux: `git config` in a process then fails ("could not write config file"). Tools that install hooks (husky, lefthook, pre-commit, build plugins) run it or write hooks at install, so an ordinary install could fail. Hooks kept in the working tree stay writable. Worktrees and submodules keep their settings elsewhere |
| B. Tell the user when a process changed them | Breaks nothing; the user learns of it at once | Tells, doesn't prevent |
| C. Leave it | — | The user can't tell |

**Recommendation.** B after 0.0.4, in a spec of its own: compare hooks and settings before and after each process, and show a notice and an event that name what changed. A could follow as a setting. Proposed as D-261, Q272: "Should JHarness block processes from changing a repository's hooks and settings, or tell the user?"

## Also proposed for `decisions.md`

D-261 could also record what this spec settles, since it extends D-044 and D-250: hidden files are left out of a folder `add` or `restore` and counted; the user's own staged ones are committed and counted; `restore` takes at most 1,000 files.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `add` of `.` or a folder stages no hidden file, new, changed or deleted, in any case on macOS, and the output says how many it left out without naming them; other files are staged as git stages them |
| AC-02 | A hidden file or a folder that appears between the check and the staging isn't staged |
| AC-03 | A commit that holds hidden files the user staged says how many, in the question and the output; unstaging a folder keeps them staged |
| AC-04 | After `restore` of a folder `/undo` brings back every file it changed, deletions and permission bits too, except those AC-05 names; a file someone else changed after an edit of the agent's in the same turn isn't restored, and is named, and `/undo` names it and writes nothing unless forced; hidden files aren't changed |
| AC-05 | `restore` removes no folder, file or link that stands in the way; a file over 10 MB is named in the question and the output; more than 1,000 files are refused; a failed restore leaves nothing to undo |
| AC-06 | `switch` and `pull` refuse to overwrite an ignored file, also on a branch without a commit; `pull` merges only the one commit it checked, the branch asked for or the upstream, and moves no branch that got a commit meanwhile |
| AC-07 | `moveFile`, a language server's file rename, and `/undo` of a delete, folder delete or move keep the permission bits, from the file's creation |
| AC-08 | The three questions show paths or message, counts and names, cut to length, on one line without control characters |
| AC-09 | The guide, the threat model and the roadmap say so (the api reference is unchanged: the system prompt has no room, and the outputs tell the agent); F-L10 is a proposal and a gap in general words |
| AC-10 | `add`, `restore` and unstaging of a folder leave what plain git leaves, hidden files apart; where plain git refuses to unstage (no commit yet) or would empty a file marked with `add -N`, `api.git` unstages it or leaves it alone |
| AC-11 | No output of `add`, `restore`, `commit`, `switch` or `pull` names a hidden file in a line git prints about files or shows its text, and the output is the same whatever the repository's settings; a line that wasn't checked is never shown, and checking keeps to the call's time |

## Out of scope

- F-L10's fix.
- Undoing staging, commits or a switched branch (D-044).
- A file git writes gets git's own default bits (a restored or switched file); `/undo` sets the old ones again.

## Dependencies and assumptions

- No new dependency. `--no-overwrite-ignore` on `switch` and fast-forward merges was checked with git 2.53 on Linux and 2.56 on macOS.
