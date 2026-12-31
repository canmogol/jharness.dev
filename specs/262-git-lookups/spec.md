# Spec 262 — Fewer and quieter git lookups

Status: Done · Phase: Bun · Created: 2026-12-31

## Summary

Around each `api.git` call JHarness asks git what the call would touch: which files, which of them are hidden, whether the repository's settings start a program. Each question is a process with a line of its own, `git exited 0 in 15 ms`. An add of one file starts 37 processes. From this spec on the lookups of a call show as one line, and an add starts 16.

## Roadmap items

- JHarness's own git lookups around a call show as one line that opens to the single ones, and an add or a commit makes less than half as many (user, 2026-12-31)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | At `Events: details` and `all` I see what the agent did with git, not what JHarness asked git before it | User, 2026-12-31 |
| — | An add doesn't take most of a second | User, 2026-12-31 |

## Design

**Quieter.** The events of a lookup, `process.started` and `process.completed`, say what they were for: `"lookup": "git add"`. The `api.call` that ends the call says it too, so that no other call's end closes the line. All else about them stays, and so does the log. A git that does the call's work, or prints what the call returns, has no such field and keeps its line.

| Where | What shows |
| --- | --- |
| Terminal, `/events details` and `all` | One line when the call ends: `▸ git add: 15 checks, 190 ms` |
| Browser, `Events: details` and `all` | The same line, which counts while the call runs and opens to the single lookups |
| `jharness log`, `--output stream-json` | Each lookup, as before, with the field |

A lookup that failed is counted in the line, `, 1 failed`. Exit code 1 without a word is an answer, as everywhere.

**Fewer.** A write asks in two rounds, one before the question and one after the answer. Neither takes anything from the other.

| Round | Today | After |
| --- | --- | --- |
| Before the question | What the question says | The same |
| After the answer | The whole question again, to compare; then the folder's check and the files again, to act | The folder's check and the files once. What comes of it is compared with the question, and the same list is acted on |

So what was compared is what git gets. Today the list that is acted on is a later one, which nobody compared. Right before git starts JHarness looks once more, without a process, whether `.git`, its settings files and, for a commit, the index's entries are still those it asked about; else nothing starts, and the agent hears why.

Within a round the same is asked once, and nothing is asked whose answer JHarness itself gave to git.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Every lookup's two events name the call's operation in `lookup`; the git that does the work has no such field. The log has every process, as before |
| AC-02 | The terminal shows one line for a call's lookups at `details` and at `all`, none at `steps`; for a followed subagent with its tag. A call that was denied, blocked or failed has its line too |
| AC-03 | The browser shows the same line, closed; it opens to one line for each lookup |
| AC-04 | An add of one file in a repository's root starts at most 16 processes, a commit 10, whoever answers the question |
| AC-05 | After the answer everything is asked anew: a file added, removed, renamed, hidden, or replaced by a link or folder while the question is open is noticed, and so is a setting that starts a program |
| AC-06 | What is staged, unstaged, restored or committed is the list that was compared with the question: a file that comes between the comparison and git's start isn't among them |
| AC-07 | git writes only in the folder that was checked, also when `.git` is replaced by a link or a file after the check, on Linux and macOS |
| AC-08 | The existing tests of git's attacks, words, output, hidden files, stops and time limits pass with their assertions unchanged, but for those that name a lookup that is gone |
| AC-09 | User guide and threat model say it |
| AC-10 | On thousands of random repositories the code before this spec and after it leave the same index and files, with the same exit code and words, but for a failure in the round after the answer, which has git's own words. The comparison is shown to fail |
| AC-11 | For each lookup that goes, a test changes just what it asked about, between the question and the second round and between that round and the write: no hidden file gets in, no program of the repository starts, git writes nowhere else, and what is staged or committed is what the question said, or the call refuses |
| AC-12 | What was looked at last is what git starts with: another `.git`, one that shares another repository or that git wouldn't take for one, other settings files, a repository that came into this one, and for a commit other entries in the index, stop the write right before it starts. It costs no process. An index that was only written again, as another git's status does, stops nothing |
| AC-13 | A write that is stopped between its steps says what the earlier ones did, and a branch that an update moved goes back whatever the settings say |
| AC-14 | A question, also one of a fetch, pull or push, is about one repository: when `.git` leads to another by the answer, the call refuses. Where the check finds none, git starts no write |
| AC-15 | None of the user's settings for git's index makes an ordinary call fail |

## What remains

| Limit | Why |
| --- | --- |
| Between JHarness's last look and the moment git has read its settings and index, some milliseconds, another process may still change them | git has no way to be given what was checked. Today up to nine lookups are in between |
| A `.git` that is swapped for a copy without the filter while the settings are listed, and swapped back before the write | It is the checked folder again by then, with the same settings files. It takes a process that hits both moments (F-35) |
| A repository that comes into this one together with its entry in the index, once those were listed | Its filter may run. Only the ones recorded then are looked for, and to list them again before each git would cost what this spec saves (F-35) |
| A filter in a file that the repository's settings include, written after the last `config --list`, isn't noticed | Only `.git/config` and `config.worktree` are compared; the sandbox holds, as before (F-35) |
| A split index whose shared part is over 64 MB, which is over half a million files: other entries of the same size aren't noticed there | Only which file it is and its size are compared, as to read all of it would hold everything else up for too long (F-35) |
| An add takes a file's text as it is when git reads it | The question names files, not their text, as before |
| status, diff and show ask as many times as before | Outside a repository `git diff A B` compares two files whatever they are, so the lookup that finds the repository stays |

## Out of scope

- Lookups of fetch, pull and push, but for the folder's check that they share.
- git's own work in one long-running process.
