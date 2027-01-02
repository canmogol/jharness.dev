# Spec 271 — A clone is made in a folder of its own

Status: Draft · Phase: Bun · Created: 2027-01-02

## Summary

`api.git` `clone` writes into the workspace while the server still sends, and the workspace is shared: a build or a test that runs at the same time writes there too. From this spec on git makes the clone in a folder that only this git can write, and JHarness puts the finished folder in its place in the workspace. A clone holds then what the server sent and git made of it, and nothing else.

| Case | Now | After |
| --- | --- | --- |
| While the server sends | The new folder grows in the workspace | The workspace stays as it is |
| The clone is done | It is there | The same folder, with the same files, settings and words of git's |
| Something has come to the new folder's place meanwhile | git goes on in its folder | Nothing is replaced: the call says that the clone was made, what is in its way and that it was removed |
| Time runs out, or Esc | What is there is told: complete, without all files, unfinished | The same words. An unfinished one, or one without a commit, doesn't come into the workspace |

## Roadmap items

- A clone is made where no other process writes, and then moved into the workspace (spec 271)

## Design

**Where git clones.** In a new folder in `~/.jharness/clones/`, always. No process may write in `~/.jharness`, and on Linux none sees it. This one git gets its own folder there, and nothing else of it. It gets no workspace: it can write in its folder alone. In a folder that hands on its group, the new one has that group too.

**Settings by folder.** The user's settings can include files for some folders only (`includeIf "gitdir:…"`), and git decides by the folder that it works in. So when a file has such a condition, git gets a copy of it in which the condition is turned to the folder that the clone is made in when it holds for the clone's place, and left out when it doesn't. git itself says what holds: its conditions on a remote's address compare in the same way, and take any path. What git starts to talk to the server works in the workspace instead, so `worktree:` is asked for both. Nothing else of a file changes. What can't be told for sure refuses the clone, but only for who has such a condition; for everybody else git goes by the files as always. The copies are this run's alone and go with it.

**What is left behind.** Beside each folder in `clones/` is a file that its JHarness keeps locked, with the machine's identity. When a session starts, it removes the folders whose lock is free and that this machine made since its last start, or before that when they are older than a day, as a copied machine can have the same identity. Another machine's stay, as a lock may not reach across a shared home, and so does one that nobody can tell about.

**How it comes into the workspace.** JHarness makes the folders above the new one, each in the one above it, without following a link, and moves the clone there by one rename, which fails when anything has the name (`RENAME_NOREPLACE`, `RENAME_EXCL`). Where a file system has no such rename, JHarness looks right before a plain one, which could then replace an empty folder at most. Right before the move the file policy and the place are asked again, as the question may be long ago. On another file system it copies the clone, file by file, each made new and no link followed, and removes the first one after that. A copy of this repository's clone (223 MB, 9,333 entries) takes about one second; a rename takes none.

**The one git keeps the token to its end.** A filter of the user's own, such as git-lfs, runs while the files are checked out. It asks the same server with the same token, so a checkout without it would break such clones. In a folder that nobody else writes, only git and the user's own settings decide what runs.

**What stays as it is.** The question, its rules and the file policy for the new folder; the proxy and the token; the time limits; that no submodule is cloned; that hidden files are written and not named; `/undo`, which doesn't undo a clone and says so; a `.jharness` in what was cloned.

**A fetch, pull or push that takes long.** git reads the settings once, when it starts, and the programs that it starts for a transfer start none that settings name, as JHarness turns those off for all of them. That is so by git's own design and stays as it is. A test holds it: settings of every kind that could start a program, written at each request that the server gets.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | While a clone runs, nothing of it is in the workspace, and no other process that JHarness starts can write in its folder, on Linux and macOS, nor read it on Linux |
| AC-02 | What other processes write into the workspace while a clone runs, at each request that the server gets, isn't in the clone and starts no program in it. The same for a fetch, pull and push, with every setting that can name a program |
| AC-03 | The finished clone is the one that git makes in the workspace today: files, modes, links, settings, branches, words and exit code, compared on random repositories and with the user's filters. Settings that the user includes by folder count as in the clone's place |
| AC-04 | Nothing that came to the new folder's place is replaced or followed: a file, a link, a folder with something in it, and a link in place of a folder above it. The call says so, and nothing is left of the clone |
| AC-05 | Out of time or stopped with Esc, before, in and after the checkout and while JHarness moves or copies: what is told is what is there, in the words of today. An unfinished clone is removed |
| AC-06 | On another file system the copy has the same files, modes and links; it has the settings that git gives one on that disk; it can be stopped; the first one is removed whatever happens |
| AC-07 | What a session that was killed left in `~/.jharness/clones/` is removed at a later start, and nothing that another session still uses |
| AC-08 | git's words name the folder in the workspace, never the one that it was made in, and no hidden file |
| AC-09 | A clone on the same file system takes no longer than before, by more than 50 ms |
| AC-10 | User guide and threat model say it |

## What remains

| Limit | Why |
| --- | --- |
| On another file system a clone needs its room twice for a moment, and names that differ by case alone need two disks that tell them apart | JHarness looks at both disks and sets what git would, but a file that one disk can't hold is lost |
| A clone with settings by folder needs git 2.36; a `gitdir/i:` condition with a `[` is refused | Without the first git can't be asked; the second it reads by rules of its own |
| Default access control lists of the clone's place aren't handed on | git makes the clone elsewhere |
| A process that JHarness didn't start, as the same user, can write everywhere | As everywhere in JHarness |
| In a fetch, refs are written in `.git` of the workspace, as they have to be | F-35 |

## Out of scope

- The token outside of git's process (a proxy that adds it).
- Clones with a depth, a filter or submodules; `clone` takes no such fields.
