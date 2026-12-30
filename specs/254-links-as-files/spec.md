# Spec 254 — A denied link and its file are one

Status: Draft · Phase: Bun · Created: 2026-12-30

## Summary

`.env` as a link to `config/dev.env` is a common setup. Today `.env` is refused to the agent, and `config/dev.env`, the same file, is open to it by its own name. Builds see neither, as long as the link is there. From this spec on both count as one, for the agent's calls, searches, git's output and processes (D-257).

| Case | Now | After |
| --- | --- | --- |
| The agent names the file that a deny-listed link leads to | It is read, changed, moved, deleted | Refused, as the link is; the user hears once which link does it |
| Searches, listings, git's output, `@` mentions, instruction files, skills, commands, agents, functions | They show it | They leave it out |
| A build removes or changes the link, or closes its folder | The file is open to later builds, and to the agent | It stays hidden until JHarness is started again (Q1, user, 2026-12-26) |
| The link leads to a whole folder | The folder is hidden from builds, open to the agent | Hidden from both, with a word that names the link (Q4) |
| The file lies in a real `target` or `node_modules` | Hidden from builds, open to the agent | Open to both, as all that lies there is (Q2) |
| A tool's `reads` names a file that only a link hides | It isn't given back | It is, read-only |
| A denied link leads to the system's certificates | Every build has an empty certificate file, and TLS fails | It hides nothing |

## Roadmap items

- A deny-listed link and the file it leads to are one: the file stays hidden from the agent and from processes whatever happens to the link (user, 2026-12-22; D-257, F-26; specs 236 and 237 as planned for Java, in one)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When I hide `.env`, my agent doesn't read its text by another name | D-257 |
| — | When a file of mine is refused because of a link, I learn which link, and how to change that | D-257 |

## Design

**The list.** One for each session, in memory: the real paths that deny-listed links lead to, every step of a chain of links included. A folder counts with all that it holds. Names compare in any spelling, as the home's hidden files do. The file policy asks it, and so does whoever asks the policy; the sandbox's walk for processes fills it and asks it too.

**What doesn't go on it.** What spec 253 spares (the workspace, what holds it, the folders of the system's programs), the home and what holds it; the system's certificates, by place; devices such as `/dev/null`, and the session's temp folder; the target of a link that is denied only because its folder is (D-255); what lies in a real build folder (Q2).

**When it is filled.**

| When | What happens |
| --- | --- |
| A session opens | The walk runs beside the rest. What needs an answer waits for it: `readContext`, instruction files, the first call; the opening itself at most 0.5 s |
| After a build, a git call that changes files, `/undo`, `/rewind` | The next call that asks the policy waits until a new walk has ended |
| A turn starts | A walk in the background, if the last one took under 0.5 s |
| Before a process starts | The walk that it has today, which fills the list too |

**When the walk can't end.** Processes: as today, nothing runs. File calls go on with what was found and all earlier entries, and the user hears once that links may have been missed. With more than 2,000 hidden files the walk goes on to its end, so that the list is whole, and refuses the process then.

**How long an entry stays.** Until this run of JHarness ends, whatever becomes of the link. A resumed session starts with an empty list and fills it from the disk.

**What the user hears**, as a notice in the terminal, the browser, `-p` and the log, and never the agent:

- The first time a link makes a call fail or a result go missing: `config/dev.env is hidden from the agent and from processes: the deny-listed link .env leads to it.` Once for each link; after five links one sentence stands for the rest, as a listing may leave out thousands.
- When the link is gone and the file stays hidden: `… until you start JHarness again. To keep it hidden, add config/dev.env to files.deny.`

**What the agent hears.** That the path is hidden, as for any other; not by which link.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A file that a deny-listed link leads to, directly, by a chain, or in a folder, is refused by every call that names it, as given, through another link and in another spelling; listings, both searches, git's status, diff and show, `@` mentions, instruction files, skills, commands, agents and functions leave it out; `deleteFolder` of a folder that holds it is refused; `git add` of its folder leaves it out and counts it |
| AC-02 | The same holds after the link was removed, renamed, led elsewhere, or its folder closed, by a build, by git or by hand, until JHarness is started again; and for a process that starts then |
| AC-03 | A link that a build, `git switch`, `/undo` or the user brings during the session counts from the next call on |
| AC-04 | What isn't put on the list is as open as before: each row of "What doesn't go on it" has a test, on Linux and macOS |
| AC-05 | With 2,001 deny-listed files, a folder that can't be opened, or a listing that stops half-way, file calls go on with what was found, and processes are refused as today |
| AC-06 | The notices come once for each link, reach the terminal, the browser, `-p` and the log, and never the model; the canary's row for F-26 becomes an ordinary one, and its only exception is this event |
| AC-07 | A tool's `reads` gives back a file that only a link hides, read-only; it gives back nothing of the home's hidden list |
| AC-08 | The rows of `test/process/hiddenagreement.test.ts` that differ for D-257 agree |
| AC-09 | The benchmarks' limits hold. A session in a project of 20,000 files opens at most 100 ms later than before, and a call after a build waits for one walk at most |
| AC-10 | Existing tests of the deny list, build folders, races and the canary pass, with their assertions unchanged but for F-26's |
| AC-11 | User guide and threat model say the above, and that a hard link with a harmless name to a hidden file is a file of its own |

## What remains

| Limit | Why |
| --- | --- |
| A link that is only in git's history: `show OLD:config/dev.env` shows the file | Finding it takes a look at every old tree |
| A denied link in a mount doesn't hide what it leads to | Mounts can be huge and aren't walked |
| Two sessions: one removes the link before the other starts | A list belongs to one session |
| A link that a process in the background brings counts from the next turn on, or from that process's end | Looking for links before each call while a server runs would cost each call a walk |
| A project's own globs get 250 ms in a search for links, all entries together; the user hears when that wasn't enough. The built-in ones and the user's always count | Such a list may be slow on purpose, and it is asked before anyone trusts the project |
| A process that is already running reads a file that becomes hidden later | F-19 |

## Out of scope

- One check for every word of git's (spec 235).
- Deny globs that ignore case on Linux (Q3 of 2026-12-26, planned as spec 238).
