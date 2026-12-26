# Spec 235 — Git's words

Status: In review · Phase: After 0.0.5 · Created: 2026-12-26

## Summary

What git prints reaches the model in the results of `api.git` and in its refusals. Each such text is checked for the names of files that are hidden from the agent, but by several rules that differ, and not for every operation. One check now covers all of it. Ordinary messages stay as git wrote them, so that the model can act on them.

| Case | Now | After |
| --- | --- | --- |
| `clone`, `fetch` and `push` | Their output is shown as it is, a server's messages too | Checked as the output of `pull` is; for `clone` also from the new folder |
| A failed `status`, `diff` or `show` | A rule of its own; one line about a hidden file drops the whole message | The same check as everywhere; only that line is replaced |
| `add` and `restore` | A path check of their own | The same check |
| A name with spaces, git's escapes, both sides of a rename, a path that leaves a hidden folder again | Depends on the operation | Recognized in every operation |
| Very long messages and names | Some are checked and shown whole | Cut to their limit first, then checked, in bounded time and memory |

## Roadmap items

- One check for the names of hidden files in everything git prints, for `clone`, `fetch` and `push` too

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | My hidden files stay hidden, their names too | Spec 220 |
| — | When git refuses something, the agent sees why and can go on | Spec 232 |

## Design

| Piece | What it does |
| --- | --- |
| One check | One function decides whether a line of git's names a hidden file. The results of all operations, refusals and failed lookups go through it |
| Which files | The file policy decides, as for file calls. A name counts from the repository's top, from the workspace, as an absolute path, and for `clone` from the new folder |
| Folders on the way | A path is hidden when a folder it passes through is, also one that `..` leaves again |
| Names in git's own folder | `.git/config` and lock files are named as before. A path in `.git/modules/NAME` or `.git/worktrees/NAME` is checked by NAME, also in JHarness's own line about a lock file that was left |
| What isn't a file name | The address of the remote the call uses, but not a path that follows it; refs by their full name; the branches in git's lines about refs; a commit's subject; and in a call to a remote or a switch the branch or tag that its own request names, by itself or at the end of a link to the remote. Nothing else is passed over in a server's text: a word there that is a hidden name counts as one |
| Where a name ends | Next to every character that isn't a letter, a digit or an underscore; a dash, a full stop, a slash and the like only where nothing of a name goes on. The text is also read as if the name went on over such a character |
| A line that names a hidden file | `(a line about a file hidden from the agent)`, after git's `fatal:`, `error:`, `warning:`, `hint:` or `remote:`. Lines that only list a changed file are left out, as before |
| Limits | A result shows the last `timeouts.outputChars` characters, a refusal the last 30,000. Text is cut first and only what is left is checked, its last lines first, so that git's own reason is there however much a server sends. What can't be checked within the bounds, or has no room, isn't shown, and its lines are counted. The disk is asked only about a name that begins with something that is there: for any other the name alone decides |
| `status`, `diff`, `show`, `log` and `branch` that succeed | Unchanged, but for warnings of git's among the lines of a log or the branches |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The output of `clone`, `fetch`, `push` and `pull`, whether they succeed or fail, names no hidden file, in git's own lines and in a server's; for `clone` also one hidden only by its place in the new folder |
| AC-02 | A failed `status`, `diff`, `show`, `log`, `branch`, `add`, `restore`, `commit` or `switch` names no hidden file; the lines that name none are shown |
| AC-03 | A name is recognized with spaces in it, in single or double quotes, with git's escapes, on both sides of a rename, before a line's carriage return, in color codes, brackets or backticks, at the end of a sentence, and next to any punctuation or space of any script; a denied path also behind `a/` and `b/` and in a link to the remote |
| AC-04 | A path that passes through a hidden folder and leaves it with `..` counts as naming that folder; a path through visible folders doesn't |
| AC-05 | Messages about `.git/modules/NAME` and `.git/worktrees/NAME`, and the line about a lock file that was left, name no hidden NAME; `.git/config`, `.git/index.lock` and a visible NAME are shown |
| AC-06 | No result is longer than `timeouts.outputChars` and no refusal repeats more than 30,000 characters of git's words, with JHarness's own lines on top; a line that is cut isn't shown. When none of git's words can be shown, the agent still learns that git failed and its exit code |
| AC-07 | A name or line of any length ends no call with a stack overflow; checking 150,000 characters of the worst text found takes a few seconds at most, and never more than the call's time |
| AC-08 | git's own messages are shown as git wrote them, also when a deny-listed name is a word in the remote's address or in a ref, or the branch that the request names: a rejected push, a failed sign-in with its hint, a merge conflict, an unknown repository, a new or updated branch, a ref that can't be locked, and the link to open a pull request. A server's other text is shown as it is with the default deny list, 30,000 characters of prose or of a `git log --stat` whole |
| AC-09 | A refusal about a remote whose address is a path names no hidden folder, in every operation that takes a remote, pull requests too |
| AC-10 | One check is left: the rule of failed runs and the second path check are gone |
| AC-11 | The canary leak test has a probe for the output of `clone`, `fetch` and `push`, for a failed read and for the refusals of `pr`, `prList` and `prView` |
| AC-12 | The file policy gives a name that isn't there the same answer whether or not every step of it is looked up |

## Out of scope

- Files hidden only through a link, and letter case on Linux: the file-hiding redesign.
- Names that exist only in git's history.
- The events of git's processes (D-250), which are for the user.
- What a git host's API says about pull requests.

## Dependencies and assumptions

- No new dependency. Builds on specs 216, 227, 229, 232 and 233 and D-250.
