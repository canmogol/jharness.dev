# Spec 212 — Keep the agent out of the JHarness home

Status: Done · Phase: After v0.1 · Created: 2026-12-20 · Decision: D-248

## Summary

The file policy (D-041) refuses writes under the workspace's `.jharness/`, and the OS sandbox hides `~/.jharness` from
children. But when the workspace is the home folder, holds it (its parent, or `/`), or reaches `~/.jharness` through a
link, the agent's own path calls could read the user's settings, keys, logs and sessions there, list them, stage them
(`git add .`), delete or move them. The user decided (2026-12-20, option 1) that the agent never reads, lists, writes,
stages, deletes or moves anything in the JHarness home folder, whatever the workspace is (D-248, Q259).

## Roadmap items

- Keep the agent out of the JHarness home: no path call reads, lists, writes, stages, deletes or moves anything in `~/.jharness`, whatever the workspace is (threat-model gap F-22)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I run JHarness in my home folder, and the agent can't read my keys or sessions in `~/.jharness` or `git add` them | The user, 2026-12-20 |
| — | A link to `~/.jharness` or another spelling of it (`~/.JHarness` on macOS) leads nowhere either | This spec |

## What was checked

The research handed to this spec, checked against the code:

| ID | Claim | Found |
| --- | --- | --- |
| R-1 | The only home override is the hidden test option `--home` | Yes: `--home` on `jharness`, `view`, `tools` and `log`; no `JHARNESS_HOME`. Guarded: `<session home>/.jharness` and the real user's `~/.jharness` |
| R-2 | Every path-taking api goes through `FilePolicy.read`, `write`, `stage`, `delete`, and listings and searches through `FilePolicy.hidden` | Yes (`HostApi`, `Mentions`, `InstructionFiles`); `api.readContext()`'s file list uses `hidden` too |
| R-3 | `delete`, `stage` and `write` must also refuse a path that holds the folder | Yes: `git add .` at the home, `deleteFolder`/`moveFile` of the home or a folder above it |
| R-4 | `MountStore` needs the same check | Yes: it compared only `<real session home>/.jharness`, case-sensitively, not where a linked `~/.jharness` leads, not the user's own |
| R-5 | The OS sandbox hides `~/.jharness` from children | Yes on both (`HOME_HIDDEN`). Two gaps: with `--home` the real user's `~/.jharness` was not hidden; and on Linux the empty folder over it was writable, so with the workspace at the home the start-up probe's write into `.jharness` succeeded and the sandbox reported itself unavailable (no process ran at all in a home workspace). With the workspace above the home, children's writes went into that throwaway folder; the real one was never reached |
| R-6 | In a git repository at the home, `git switch`, `pull` or `stash` could rewrite tracked `~/.jharness` files | No: every git process is a sandboxed child, which sees the folder empty and read-only (Linux) or denied (macOS); spec 136's checks also refuse a switch or pull that changes `.jharness/` when the workspace is the home. Tested with `git switch`, `checkout -f` and `stash` |

## Design

| Piece | What it does |
| --- | --- |
| JHarness folders | `.jharness` in the session's home and in the real user's home, each as written and with its links resolved (the home's, and `~/.jharness`'s own when it is a link), worked out at each check (`FilePolicy.jharnessFolders`) |
| Matching | A path is compared as resolved by the workspace or mount (links followed in its existing part) and once more with links resolved; by name components, ignoring case (macOS file systems mostly ignore it; on Linux `~/.JHARNESS` is refused too) |
| `read` | Refuses a path in a JHarness folder (workspace or mount): reads, listings, searches, `stat`, git read paths, mentions |
| `write`, `stage`, `delete` | Refuse a path in a JHarness folder or one that holds it: the home, a folder above it, `.` at the home or above. Paths beside it still work |
| `hidden` | Results (listings, searches, `readContext`'s files) in a JHarness folder are dropped, as written and through links |
| `MountStore.check` | Refuses a folder in or holding a JHarness folder |
| OS sandbox | With `--home`, the real user's `~/.jharness` is hidden too. On Linux the empty folder over a JHarness folder is remounted read-only after the binds inside it, so no child writes there and the start-up probe works with the workspace at the home |
| Linked `.jharness` | A JHarness folder or the workspace's `.jharness` reached through a link that lies in a folder processes may write (a dotfile manager's `~/.jharness` with the workspace at the home or above it): a child could remove the link, make a real folder in its place and plant settings the next start reads as the user's. On Linux no process runs then, and the message says why and how to fix it (bubblewrap can't mount over a link). Seatbelt denies removing or renaming the link, and its write deny names where it leads too (review R1 of PR #343). Every link counts, as `realpath` meets them: on the path as written and on the way to where each leads (`~/.jharness -> ~/proj/lnk/jh` with `~/proj/lnk -> ~/proj/real` and the workspace `~/proj`: `lnk`; review R5), each in the folder that really holds it and compared ignoring case, so a target written in another case on macOS (`~/PROJ/lnk/jh`) finds it too (review R8) |
| Missing JHarness folder | The session's or the real user's (with `--home`) JHarness folder doesn't exist and would be made in a folder processes may write: on Linux no process runs, with a message; Seatbelt denies the write by path (review R6) |
| Listings with rg | A folder rg can't read leaves the rest of a listing, as grep already did: on macOS a glob such as `**/*` in a home workspace brought the denied `~/.jharness` into rg's walk and failed the whole `listFiles` (found by CI on this spec's api test). rg lists paths ending in NUL, so a name with a newline is one file (review R7), and prints no message about what it can't read: exit 2 with paths marks the listing `truncated`; text after the last path (a bad glob) or a missing folder fails it, never comes back as a file name (review R3) |
| Instruction files | `InstructionFiles` and `FolderInstructions` get the session's home; `FilePolicy` has no constructor without one, so no caller can leave it out (review R2) |
| Opening what was checked | `readFile`, `readBytes`, `writeFile`, `editFile`, `moveFile`, `deleteFile`, the files `deleteFolder` removes and the old text a write's diff shows open the checked path through the folders from the workspace (or mount) root, none followed if it is a link (spec 180's `PlainFiles`, spec 203's non-blocking opens). A folder swapped for a link between the check and the use is refused (review R4). A write replaces the file by a rename in its folder, so a file with other names (hard links) gets only this name changed |
| Events | No new action: refusals are the existing `api.call` errors |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Workspace = home: read, write, stage, delete and listing of `.jharness`, a file in it, another case, an absolute path and a link into it are refused; `.` and the home can't be staged or deleted; files beside it work. Proof: `FilePolicyTest#theJharnessFolderIsOutOfReachWhenTheWorkspaceIsTheHome` |
| AC-02 | The workspace holds the home (its parent, or a stand-in for `/`): the same, and the folders on the way can't be staged, written or deleted. Proof: `FilePolicyTest#theJharnessFolderIsOutOfReachWhenTheWorkspaceHoldsTheHome` |
| AC-03 | `~/.jharness` is a link into the workspace: where it leads is out of reach, and the folder holding that can't be staged or deleted. Proof: `FilePolicyTest#aLinkedJharnessFolderIsOutOfReachWhereItLeads` |
| AC-04 | A mount that holds the home reads all but its `.jharness`; a folder in or holding a JHarness folder (through a link, in another case) can't be mounted. Proof: `FilePolicyTest#aMountedHomeHidesItsJharnessFolder`, `MountsTest#aJharnessFolderIsNeverMountedThroughALinkOrAnotherCase` |
| AC-05 | The real user's `~/.jharness` is guarded with any session home. Proof: `FilePolicyTest#theUsersOwnJharnessFolderIsAlwaysGuarded` |
| AC-06 | Through the api with an allow-all gate, for a home that is the workspace, its child and its grandchild: every file, listing, search, delete, move and git call on the folder, or holding it, is refused; listings, searches and `readContext` never name it, with rg and the Java search; nothing on disk changes and nothing is staged. Proof: `SearchTest#anUnreadableFolderLeavesTheRestListed`, `JharnessHomeApiTest#nothingReachesTheJharnessFolderWhenTheWorkspaceIsTheHome`, `JharnessHomeApiTest#nothingReachesTheJharnessFolderWhenTheWorkspaceIsTheHomesParent`, `JharnessHomeApiTest#nothingReachesTheJharnessFolderWhenTheWorkspaceIsRoot` |
| AC-07 | A child (workspace = home, and workspace = the home's parent) reads, lists, writes, moves, copies, links and deletes nothing in the folder, and `git switch`, `checkout -f` and `stash` change nothing there; with the workspace at the home the sandbox stays available. Proof: `ChildSandboxTest#aChildCantReachTheJharnessFolderWhenTheWorkspaceIsTheHome`, `#aChildCantReachTheJharnessFolderWhenTheWorkspaceHoldsTheHome`, `#aChildCantReachALinkedJharnessFolderInAHomeWorkspace` |
| AC-08 | With another home, the real user's `~/.jharness` is hidden from children too. Proof: `ChildSandboxTest#theUsersOwnJharnessFolderIsHiddenWithAnotherHome` |
| AC-09 | `docs/testing/threat-model.md` has F-22 (fixed) and the tests in T-10, T-11 and T-20; the user guide says it; `ThreatModelTest` passes |
| AC-10 | `~/.jharness` is a link to `~/dotfiles/jh`, tracked as a link by a repository at the workspace (the home, or the home's parent): on Linux no process runs and the reason names the link; with Seatbelt a child that removes or moves the link, makes a folder there with settings, or checks out a branch with a real `.jharness` leaves the link and where it leads as they were. Proof: `ChildSandboxTest#aLinkedJharnessFolderCantBeReplacedWhenTheWorkspaceIsTheHome`, `#aLinkedJharnessFolderCantBeReplacedWhenTheWorkspaceHoldsTheHome`, `#theSeatbeltRulesKeepALinkedJharnessFolderInPlace`, `#aChildCantReachALinkedJharnessFolderInAHomeWorkspace` |
| AC-11 | With another home in the workspace, an instruction file (listed or per folder) linked into its `.jharness` is refused. Proof: `InstructionFilesTest#aFileLinkedIntoTheSessionHomesJharnessFolderIsRefused`, `FolderInstructionsTest#aFileLinkedIntoTheSessionHomesJharnessFolderIsRefused` |
| AC-12 | An rg listing with a bad glob fails; one that leaves out an unreadable folder says `truncated`. Proof: `SearchTest#anRgErrorFailsTheListing`, `SearchTest#anUnreadableFolderLeavesTheRestListed` |
| AC-14 | A link further along where `~/.jharness` leads, in the workspace, can't be replaced: Linux runs no process, Seatbelt denies removing it. Proof: `ChildSandboxTest#aLinkFurtherAlongALinkedJharnessFolderCantBeReplaced`, `#aLinkReachedInAnotherCaseIsFound` (file systems that ignore case) |
| AC-15 | With `--home`, a missing real `~/.jharness` in the workspace can't be made by a child. Proof: `ChildSandboxTest#aMissingUsersJharnessFolderCantBeMade` |
| AC-16 | A file name with a newline is listed as one file, whole or partial listing; a missing folder fails. Proof: `SearchTest#aFileNameWithANewlineIsOneFile` |
| AC-13 | A workspace folder swapped for a link to the JHarness folder after the check: reads (whole, by lines, by bytes), writes, edits, moves and deletes there are refused and nothing in the folder is read or changed. Proof: `PathSwapApiTest#aFolderSwappedForALinkAfterTheCheckLeadsNowhere` |

## Covered and not covered

| Case | Covered |
| --- | --- |
| api file calls, listings, searches, git paths, mentions, mounts | Yes |
| Child processes (builds, tools, git, MCP and language servers) | Yes, by the OS sandbox: hidden as before, read-only on Linux now, and the user's own folder with `--home` |
| JHarness's own asked-for saves (`api.saveAgent`, `saveCommand`, `saveSkill`, `saveFunction`, a mount saved to settings) | Unchanged: JHarness writes its own files there after the user's yes, not through a path call |
| Copies git keeps of files the user tracks under `~/.jharness` in a repository at the home (`api.git` `diff`, `show HEAD:path`, `log`) | No: git reads its own objects, not the folder. JHarness's git runs with `--literal-pathspecs`, so leaving the folder out needs a change to that hardening (open question Q-1) |
| A hard link to a file in the folder made before the session | No: it is another name for the file; no api or child can make one |
| A workspace inside a JHarness folder | Every path call there is refused |
| A folder swapped for a link between the check and the use (review R4) | Yes for reads, writes, edits, moves and deletes of files. No for `api.stat` (a file's type, size and times), the emptied folders `deleteFolder` removes (`rmdir` of an empty folder), `@` mentions, instruction files and the Java search used without rg: they still use the path checked |
| Those opens on Linux without `/proc` | Refused, as spec 203's are (D-242); where a platform has no non-blocking open (none JHarness ships for), by path as before |

## Out of scope

- Changing what JHarness itself writes to `~/.jharness`, or where.
- Git's copies of tracked files (Q-1).

## Open questions

| ID | Question | Answer |
| --- | --- | --- |
| Q-1 | In a git repository at the home that tracks files under `~/.jharness`, should git's reads leave them out (`:(exclude)` pathspecs, which needs `--literal-pathspecs` replaced by `:(literal)` on each path, and `rev:path` refused)? | Open, for the user |

## Dependencies and assumptions

- Spec 082 (mounts), spec 114 (staging), spec 136 (`.jharness/` checks for switch and pull), spec 177 and 210 (hidden
  paths and pins in the OS sandbox).
- No new dependency, binary or process type.
