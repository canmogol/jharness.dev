# Spec 236 — One list of linked files, and small fixes

Status: In progress · Phase: After 0.0.5 · Created: 2026-12-26

## Summary

The ground for D-257 (a deny-listed link and the file it leads to count as one), which spec 237 builds, and four small faults in how hidden files are kept from the agent.

| Case | Now | After |
| --- | --- | --- |
| Files that only a deny-listed link hides | The sandbox's walk knows them, the file policy doesn't | Both ask one list, one for each session. It stays empty until spec 237, so nothing changes yet |
| Whether every place gives the same answer about a file | Tested for the deny list's globs (`DenyListAgreementTest`) | Tested for links, build folders, nested repositories and other spellings too; each difference made on purpose has its reason in the test |
| Instruction files | They make a file policy of their own at each read, and open the checked file by its path | They use the session's policy, and open the checked file without following a link |
| `@` mentions of a file | Opened by its path after the check | Opened without following a link |
| A deny-listed link that leads to the workspace or a folder above it | No process starts | It hides nothing, and processes start |
| `files.mounts` in the settings names the home, a folder that holds it, or `/` | It is mounted, though `/mount` refuses it (D-115) | It isn't mounted, a notice says why, and the session starts |

## Roadmap items

- A deny-listed link and the file it leads to count as one (D-257, F-26): its first part. The item stays open until spec 237

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When a file is hidden, my agent's calls and the processes it starts give one answer about it | D-257 |
| — | When my settings ask for something JHarness refuses, I learn what and why, and can still work | D-115 |

## Design

| Piece | What it does |
| --- | --- |
| The list | `LinkedFiles`: real paths; a folder counts with everything in it. Names compare in any spelling, as those of the home's hidden files do. Made with the session, never saved. Subagents, hooks, commands and plugins use the session's file policy, so they share it |
| Who asks it | The file policy (calls by name, results, folders to delete), and with it whatever asks the policy: searches, events, git output, instruction files, `@` mentions; and the sandbox's walk for processes. What asks the deny list by itself does so as before: the libraries of skills, agents, commands and functions, and the check of a tool's folder. That is for spec 237 |
| The agent's calls | A path is refused when, as given or where it really is, it is on the list. The message says that it is hidden, not by which link |
| Results | Listings, searches, events, git output and `@` mentions leave such a file out, as they ask the policy already |
| Folders | A folder that holds such a file can't be deleted. `api.git` `add` of it leaves the file out and counts it, as for a deny-listed file |
| Processes | What is on the list is hidden from a process as the target of a deny-listed link is today, whether the link is still there or not. A path on it that is gone is left out; when that can't be told, the last folder on the way that can be seen is hidden |
| Instruction files | The link rules stay: an `AGENTS.md` that is a link to `CLAUDE.md` in the workspace is read, once; one that leads to a file the policy hides, or out of the workspace, into a mounted folder too, is refused. The file it leads to is what is checked and opened |
| A file that changes between the check and the read | An instruction file is refused with a warning, a mention is left out with the reason; nothing of it is read. When a folder on the way can't be read, the message says that instead, also for a write, a move or a delete |
| A link to the workspace or above | It hides nothing from processes, wherever it stands and by either path macOS shows a folder at. The link itself stays denied, by its name |
| Mounts in the settings | The home is the session's and the user's own. It counts by its real path, through links, and when the disk says that it is the same folder. The other mounts of the list are mounted. Other folders that `/mount` refuses (`~/.jharness`, credential folders, folders in the workspace) are no error in the settings, as before: what is hidden there stays hidden. The settings file isn't changed; `/unmount` takes the entry out |
| Events | No new type: the notice is a `session.log_notice`, which the terminal, the browser and `-p` show |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A path on the list, or in a folder on it, is refused by every call that names it (read, write, stage, delete, move), as given, through a link and in another spelling; listings, both searches, git output and `@` mentions leave it out; `deleteFolder` of a folder that holds it is refused |
| AC-02 | A process sees a file on the list as it sees a deny-listed one, also when no link leads to it any more; a listed path that doesn't exist stops nothing, and one that can't be looked at stays hidden |
| AC-03 | A session has one list: its file policy, its subagents and its sandbox hold the same one, and another session has another |
| AC-04 | With an empty list every answer is as before: the existing tests of the deny list, the build folders, the races and the canary pass with their assertions unchanged |
| AC-05 | One test asks the calls, the result filter, a real process, `rg`, the Java search and git about one set of files, and fails when two places differ without a reason written in it; with the linked files on the list, only the differences made on purpose are left |
| AC-06 | Instruction files, at the root and in subfolders, at a start, a reload, a profile switch and for a subagent, are checked by the session's own policy |
| AC-07 | An instruction file or a mentioned file that is swapped for a link after the check isn't read, and the user is told; so is one in a folder that is swapped |
| AC-08 | Links that work today still do: `AGENTS.md` to `CLAUDE.md`, a linked folder in a listed path, a mention through a link, a file in a mount |
| AC-09 | With a deny-listed link to the workspace, to the folder above it, to a folder further up or to `/`, also in a denied folder, processes run and see the workspace's ordinary files, and its deny-listed files stay hidden |
| AC-10 | `files.mounts` with the home, a folder that holds it, `/`, or a link to one of them, in the user's settings or a trusted project's: not mounted, one notice names the path and the reason, the session starts, and the other mounts work; `/mount` refuses the same folders |
| AC-11 | The user guide and the threat model say the above |

## What remains

| Limit | Why |
| --- | --- |
| A deny-listed link and its file aren't one yet | Spec 237 fills the list (F-26) |
| The names in a mentioned folder, and the Java search, are still read by path, as D-248 says | Each name is checked before it is shown |

## Out of scope

- Filling the list, and what the user hears about a linked file (spec 237).
- The messages of git (spec 235); letter case on Linux (spec 238).
- Moving the walk, the Java search or the lists of hidden places in the home.

## Dependencies and assumptions

- No new dependency, binary or process type. Builds on specs 082, 144, 165, 177, 210, 212, 217 and 222.
