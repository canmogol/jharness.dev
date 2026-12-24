# Plan 230 — One folder at two paths, one name in two spellings

Spec: `spec.md` · Status: Done · Created: 2026-12-24

## Approach

- Each regression test was seen failing with the fix taken out. The first ones were written after their fix, those for names macOS keeps for itself before it.
- One helper, `RealPath`, gives a path its one form; every place that compares paths asks it. It is in `jharness-events`, the module all others use, as the session log's folder needs it too.
- Tests make a second path on any system (`SecondPath`, in the events test jar): a folder shown again under `vol/`, its files hard links. The same tests, and more, use the system's own second path on macOS.
- A list of names is never complete, so two checks don't rest on one: the file policy also compares what the disk says a folder is, and Seatbelt itself is asked, before anything runs, whether its rules match the paths they are given.
- For names, the check that spec 229 made for nested repositories, with the disk asked at the end.

## Design

| Piece | Where |
| --- | --- |
| `RealPath.of`, `orAbsolute`, `ofExisting`, `shorter`, `names` | `jharness-events` |
| Workspace and mount roots, paths in them | `Workspace` |
| Hidden places by both paths; other forms by the short one | `FilePolicy.credentials`, `jharnessFolders`, `forms`, `realForm`, `deniedOnDisk` |
| Names macOS keeps for itself at the top of the disk | `RealPath.reserved` and `Reserved`, thrown by every method that gives a path its form, before and after links; `Main.unnamedFolder` for `--cwd`, `--home` and the user's home, in every command |
| A folder known by what the disk says it is | `RealPath.Places`; `FilePolicy.places` holds the homes, the folders above them and the hidden places that lie elsewhere, `forms` adds the path by them |
| Asking Seatbelt | `ChildSandbox.notMatched`, in `detect`; `quote` refuses a path without a form |
| Home and `--cwd` | `Main` |
| What the disk takes for one name | `OtherSpellings`, asked by `GitOperations.lostToAnotherSpelling` in `refusal`, which `switch`, `update` and `pull` share |

### Every `toRealPath` in `src/main`

| Place | Uses `RealPath` | Why |
| --- | --- | --- |
| `Workspace` (2), `FilePolicy` (3) | Yes | Roots, and what is compared with them and the hidden places |
| `TrustStore`, `SessionLog.projectFolder`, `SessionState.find` | Yes | One key for one project |
| `MountStore` (6), `FileSettings`, `MountChoices` | Yes | Mounts are compared with the home, the workspace and each other |
| `ChildSandbox` (`real`, `realOrAbsolute`), so `WorkspaceHides` too | Yes | Seatbelt compares the short path |
| `Executables`, `Executable.pointsAtPath` | Yes | No program from the workspace; the pinned path is compared with the link's |
| `ToolDefinitions.realName` | Yes | A tool's `reads` compared with folders others may write |
| `ProcessSettings.real` | Yes | `processes.readable` compared with the home |
| `ChildSandbox.linkAsNamed` | No | Its folder has the one form already; only the link's own name is asked for |
| `ProcessRunner.cwdShown` | No | The sandbox's workspace has the one form already |
| `RootAllowlist`, `HostSockets` | No | Linux only |
| `HostApi.plainPath`, `WorkspaceEdits.path` | No | Ask whether a path below the root goes through a link: the path is compared with itself |
| `FolderInstructions` (2) | No | Which files the prompt holds already, all below the root; at worst a file shows twice |
| `Settings.setUserValue`, `UserFiles` | No | Open or check what a link leads to; nothing is compared |
| `Session` (proxy socket) | No | A short name for a socket; nothing is compared |
| `Smoke`, `SecuritySuite` | No | Test folders |

`ProjectFolder.isUsers` compares files by identity, so both paths were one to it already.

### What the check for names does

On a disk that takes `sub` and `SUB` for one name, the target adding the name and keeping what is there. Tried with git 2.56 on macOS.

| The target adds | There | Answer |
| --- | --- | --- |
| `SUB`, `SUB/S.TXT`, `A.TXT`, `A.TXT/x` | `sub/s.txt` or `a.txt` with uncommitted changes, staged, marked to be added, assume-unchanged or skip-worktree | Refused, both named |
| The same with another Unicode form or case of `é` | `é.txt`, `é/e.txt`, changed | Refused, both named |
| `SUB` | A `.jharness` in `sub/` | Refused, both named |
| `SUB` | An untracked or ignored file in `sub/` | git refuses |
| `SUB` | `sub/`, nothing uncommitted, no `.jharness` | Runs |
| `SUB/new.txt` | `sub/s.txt` | Runs, both stand |

`restore` needs no check of its own: spec 227 made it look at what stands at a file's place. A path in the request is taken as the disk has it, so `restore SUB` there is one of the folder `sub`, and the question names its files.

### What asking the disk costs

Measured with 20,000 files in 400 folders.

| | Linux, before | Linux, now | macOS, before | macOS, now |
| --- | --- | --- | --- | --- |
| Checking 20,000 results | 1.4 s | 1.2 s | 2.0 s | 1.7 s |
| One call by a path | 0.06 ms | 0.07 ms | 0.09 ms | 0.1 ms |
| Finding out whether the sandbox works, at the start | - | - | 46 ms | 57 ms |

A result of a search is known by the folder it lies in, which is asked once a second at most, as the hidden places are: a search follows no link, so a file in a folder is where that folder is. (It takes less time than before as a path's links are resolved once, not twice.) A search shows at most 5,000 results; what it reads isn't checked one by one, as the folder it starts from was.

### Rejected alternatives

| Option | Why not |
| --- | --- |
| Compare every path with every form, and keep roots as given | Deny globs, rules, trust and logs are by the path below a root, so a project would still be two |
| Take the prefix off whatever the short path is | `/usr` and `/System` are other folders there |
| Ask the system for a path by file number | It needs native code, and says nothing for a file that isn't there yet |
| Look at whether the disk ignores case, once | A repository can have folders on other disks, and on Linux single folders can ignore case |
| Refuse whenever two spellings meet | Branches with two such names are ordinary on Linux, and lose nothing on a clean macOS checkout |

## Attack list

"Any path" means both paths of a folder, one with a link in it, another case, one with `..`, one that starts with a name macOS keeps for itself, one of an open file, and one that only the disk knows to be the same folder.

| Way in | Covered | Test |
| --- | --- | --- |
| File calls | Any path to the home's hidden files, a project's deny-listed files and its `.jharness`, existing or new; the workspace at the top of the disk, above the home, the home, a project, the volume | `SecondPathPolicyTest`, `SecondPathApiTest` |
| Deleting or staging a folder | What holds the home, by any path | `SecondPathPolicyTest#foldersThatHoldTheHomesAreKnownToHoldThem`, `SecondPathApiTest` |
| Search and listing | `grep` and `listFiles` by any path and from the top, with `rg` and without | `SecondPathApiTest` |
| Git paths | `add` and the policy's `stage` by any path | `SecondPathApiTest`, `SecondPathPolicyTest` |
| `/mount`, `api.requestMount`, `/unmount`, `files.mounts` | The home, what holds it, hidden places and the workspace by any path; adding by one path and removing by the other | `MountsTest`, `SecondPathApiTest`, `ESC-11` |
| `--cwd`, `--home`, the user's home | Root, rules, trust key and log folder by both paths; a plain message for a path without a form, in every command | `SecondPathPolicyTest#aProjectIsTheSameAtBothPaths`, `SessionLogTest`, `MainTest#aFolderByAReservedNameEndsWithAPlainMessage` |
| Processes, and what runs as one: tools, MCP and language servers | Hidden files, `.jharness`, a denied link, moving a folder that holds one, by both paths; nothing runs when the project, the home or the temporary folder has no form, or Seatbelt doesn't match it | `SecondPathSandboxTest` |
| `PATH` | The workspace's own folder by any path | `ExecutablesTest` |
| Tool files' `reads` and `writable`, `processes.readable` | A path without a form counts as a conflict, or is refused | `ToolDefinitionTest#aPlaceBehindAReservedNameIsntTold`, `ProcessSettingsTest#aReadableFolderByAReservedNameIsRefused` |
| Language-server edits | The server's own paths, then `FilePolicy.write` | `WorkspaceEditsTest#aFileByAReservedNameIsRefused` |
| Hooks, plugins, agents, skills, functions | They take names, not paths; their code calls the same api | None needed |
| `switch`, `update`, `pull` | A file or link over a folder, a file over a file, a folder over a file, deeper folders, other Unicode forms, staged, assume-unchanged, skip-worktree and to-be-added entries, the workspace a folder of the repository | `OtherSpellingsTest`, `GitNetworkTest#aPullLosesNothingToAnotherSpelling`, `REPO-17` |
| A check that fails or is cut | Each of its lists | `OtherSpellingsTest#aCheckThatGetsNoAnswerRefuses` |
| `restore` | A file whose place another spelling's folder has | `OtherSpellingsTest#aRestoreTakesNoOtherSpellingsPlace` |
| Too strict | Clean branches, going back and forth, two names on a disk that tells them apart, folders only the volume has, links in a project by its long path | `OtherSpellingsTest`, `SecondPathPolicyTest`, `RealPathTest` |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary, process type or runtime | Yes |
| II Host owns side effects | Host code only | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | On macOS one more fixed probe of the sandbox at the start, with system programs only; a few more fixed git queries, none with a path from the request. A program from the workspace is known by either path | Yes |
| V Proxy | Unchanged | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | More is refused. An absolute path into the workspace by its second path is taken as the short one, under the same rules | Yes |
| VIII Events | No new action | Yes |
| IX Native first | Plain JDK APIs | Yes |
| X Tested | Each regression test seen failing with the fix taken out; `REPO-17` and `ESC-11` run on the native binary too | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Regression runs

With the fix taken out, every new test failed for its own reason, on Linux and on macOS where it runs on both (`GitNetworkTest` on Linux only), but for those that hold what was right already: `SecondPathPolicyTest#whatIsOnlyOnTheVolumeKeepsWorking`; `OtherSpellingsTest#whatLosesNothingRuns`, `#whereSpellingsAreTwoNamesBothMayStand` and `#aRestoreTakesNoOtherSpellingsPlace`; `ToolDefinitionTest`'s forms that the system itself gives no real path for; `REPO-17` on Linux, where both names stand.

## Checks

- [x] `mvn verify` on Linux, every module
- [x] Every module on macOS but the model helper; four tests of `BackgroundProcessApiTest` fail with and without the change where no system Java is installed
- [ ] CI green
