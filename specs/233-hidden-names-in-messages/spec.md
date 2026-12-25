# Spec 233 — Hidden names in messages

Status: In progress · Phase: After 0.0.4 · Created: 2026-12-25

## Summary

Three places still named a file that is hidden from the agent, all found by the canary leak test (spec 220): two kinds of refusal of `api.git`, and the event of a search. They name none now. A deny glob that took very long to check is checked quickly.

| Case | Now | After |
| --- | --- | --- |
| `api.git` refuses a call because it would change a `.jharness` folder, or replace a repository inside this one | The message has the path, whether or not the agent may see it | A hidden path is "a file hidden from the agent" or "a folder hidden from the agent"; any other is named as before |
| Something JHarness asks git for a call fails | git's own words go into the message as they are | Their end, at most 30,000 characters, without a line that names a hidden file |
| `process.completed` of `rg` | Everything `rg` printed, also what the file policy then drops | Only results the file policy shows, and an error that ended the search |
| A deny glob with many groups in braces, or several stars | A name that almost matches can take minutes or longer, and a project's globs are checked before the user trusts it | The time grows with the length of the glob and of the name only; the same names match |

## Roadmap items

- Messages of git operations and the events of searches no longer name a hidden file, and a deny glob with many choices or stars can't hold up a start (F-35)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | My hidden files stay hidden, their names too | Spec 220 |

## Design

| Piece | What it does |
| --- | --- |
| Messages of git operations | Each path is shown only when the file policy shows it, as the check for two spellings of a name does already |
| git's words in a refusal | A refusal that repeats them is without them until they went through the file policy, at the one place every public call passes. A check added later can't forget it: its message then only has git's exit code |
| Names around git's own folder | `.git/config` and the like are named as before. The folder that holds a `.git`, a repository kept in `.git/modules` and a path that leads out of `.git` again are checked, and so are absolute paths |
| A name with a line break | Hidden when the whole name is, whichever line of it lies in a `.jharness` |
| The event of a search | What `rg` printed goes through the file policy, the same one that filters the call's answer, before the event is published. What can't be read as a result, or whose name isn't UTF-8, isn't shown. It tells of 1,000 files at most, and says when there were more |
| The call's answer | Unchanged: the agent sees neither more nor less |
| Deny globs | A matcher of our own that follows all ways to match at once, in place of a regular expression |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A refused `switch`, `pull` or `restore` that would change a `.jharness` folder names no hidden path; a path the agent may see is named as before |
| AC-02 | A refusal for a repository inside this one names no hidden path; one the agent may see is named as before |
| AC-03 | When anything JHarness asks git for a call fails, git's words in the message name no hidden file; a refusal repeats at most 30,000 characters of them, cut at a line; a failed `log`, `branch` or `status` names none either; `.git/config` and a lock file are still named |
| AC-04 | `process.completed` of `rg` holds no name and no text of a file the file policy hides, for `api.grep` and `api.listFiles`, in the workspace and in a mount, also when the search is stopped |
| AC-05 | Ordinary results, a build folder's own files too, and an error that ends a search still show in that event; the call's answer doesn't change |
| AC-06 | A name is checked against a glob of 200 groups or 60 stars in well under a second, whether it matches or not |
| AC-07 | Deny globs match the same names as before, but for one more where case is ignored (macOS): `ß` and its capital `ẞ` are one letter, which denies more |
| AC-08 | The canary leak test has a probe for each of the leaks |

## Out of scope

- The file-hiding redesign.
- What git prints itself during `clone`, `fetch` and `push`.
- The start event of a search, whose arguments are the deny list's own globs, and the events of git runs (D-250).

## Dependencies and assumptions

- No new dependency. Builds on specs 213, 216, 220, 222, 229 and 232.
