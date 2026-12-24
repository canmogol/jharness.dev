# Plan 230 — One folder at two paths, one name in two spellings

Spec: `spec.md` · Status: Done · Created: 2026-12-24

## Approach

- Regression tests with the code before the fix first, each seen failing for its reason.
- One helper, `RealPath`, gives a path its one form; every place that compares paths asks it. It is in `jharness-events`, the module all others use, as the session log's folder needs it too.
- Tests make a second path on any system (`SecondPath`, in the events test jar): a folder shown again under `vol/`, its files hard links. The same tests, and more, use the system's own second path on macOS.
- For names, the check that spec 229 made for nested repositories, with the disk asked at the end.

## Design

| Piece | Where |
| --- | --- |
| `RealPath.of`, `orAbsolute`, `ofExisting`, `shorter`, `names` | `jharness-events` |
| Workspace and mount roots, paths in them | `Workspace` |
| Hidden places by both paths; other forms by the short one | `FilePolicy.credentials`, `jharnessFolders`, `forms`, `realForm`, `deniedOnDisk` |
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

### What git does on macOS

Measured with git 2.56 and the flags JHarness uses, the target adding the name and keeping what is there.

| The target adds | There, with uncommitted changes | Before | Now |
| --- | --- | --- | --- |
| `SUB` | `sub/s.txt`, also assume-unchanged, skip-worktree or marked to be added | `sub/` is deleted, by `merge --ff-only` too | Refused |
| `A.TXT` | `a.txt`, its change staged | Overwritten; the text stays in the index | Refused |
| `A.TXT`, `A.TXT/x`, `SUB/S.TXT` | `a.txt`, `sub/s.txt`, changed | git refuses | Refused, both named |
| Another Unicode form or case of `é` | `é.txt`, `é/e.txt` | git refuses | Refused, both named |
| `SUB` | An untracked or ignored file in `sub/` | git refuses | As before |
| `SUB` | `sub/`, nothing uncommitted, no `.jharness` | Replaced | As before |
| `SUB/new.txt` | `sub/s.txt` | Both stand | As before |

`restore`: plain `git restore SUB` deletes the folder `sub/`; `api.git` leaves the file alone, as spec 227 made it look at what stands at its place. A path in the request is taken as the disk has it, so `restore SUB` there is one of the folder `sub`, and the question names its files. `restore A.TXT` where `a.txt` stands is a restore of the file of that name, saved for `/undo` first. So `restore` has no gap.

### Rejected alternatives

| Option | Why not |
| --- | --- |
| Compare every path with every form, and keep roots as given | Deny globs, rules, trust and logs are by the path below a root, so a project would still be two |
| Take the prefix off whatever the short path is | `/usr` and `/System` are other folders there |
| Ask the system for a path by file number | It needs native code, and says nothing for a file that isn't there yet |
| Look at whether the disk ignores case, once | A repository can have folders on other disks, and on Linux single folders can ignore case |
| Refuse whenever two spellings meet | Branches with two such names are ordinary on Linux, and lose nothing on a clean macOS checkout |

## Attack list

| Way in | What was tried | Test |
| --- | --- | --- |
| File calls | Read, write, edit, move both ways, delete, stat by both paths; workspace `/`-like, the home, above it, a project, the volume; new files, other case, `..`, a link to the second path | `SecondPathPolicyTest`, `SecondPathApiTest` |
| Deleting or staging a folder | The volume, the home, its parent by either path | `SecondPathPolicyTest#foldersThatHoldTheHomesAreKnownToHoldThem`, `SecondPathApiTest` |
| Search and listing | `grep` and `listFiles` by both paths and from the top, with `rg` and without | `SecondPathApiTest` |
| Git paths | `add` of a hidden file by both paths | `SecondPathApiTest` |
| `/mount`, `api.requestMount`, `/unmount` | The home, the volume, `.jharness`, `.ssh`, the workspace and a folder in it by the second path; adding by one path and removing by the other | `MountsTest#aFolderShownAtTwoPathsIsOneMount`, `ESC-11` |
| Settings | `files.mounts` with the home by the second path | `SecondPathApiTest#aMountOfTheHomeByEitherPathShowsNothingHidden`, `ESC-11` |
| `--cwd`, `--home` | Either by the second path: root, rules, trust key, log folder | `SecondPathPolicyTest#aProjectIsTheSameAtBothPaths`, `SessionLogTest#aProjectShownAtTwoPathsHasOneFolder`, `SecondPathSandboxTest` |
| Processes, and what runs as one: tools, MCP and language servers | Hidden files, `.jharness`, a denied link to the second path, moving a folder that holds one, by both paths | `SecondPathSandboxTest` |
| `PATH` | The workspace's own folder by the second path | `ExecutablesTest#skipsTheWorkspaceAtItsSecondPath` |
| Language-server edits | They go through `FilePolicy.write` | `SecondPathPolicyTest` |
| Hooks, plugins, agents, skills, functions | They take names, not paths; their code calls the same api | None needed |
| `switch`, `update`, `pull` | A file or link over a folder, a file over a file, a folder over a file, deeper folders, other Unicode forms, staged, assume-unchanged, skip-worktree and to-be-added entries, the workspace a folder of the repository | `OtherSpellingsTest`, `GitNetworkTest#aPullLosesNothingToAnotherSpelling`, `REPO-17` |
| A check that fails or is cut | Each of its lists | `OtherSpellingsTest#aCheckThatGetsNoAnswerRefuses` |
| `restore` | A file whose place another spelling's folder has | `OtherSpellingsTest#aRestoreTakesNoOtherSpellingsPlace` |
| Too strict | Clean branches, going back and forth, two names on a disk that tells them apart, folders only the volume has | `OtherSpellingsTest#whatLosesNothingRuns`, `#whereSpellingsAreTwoNamesBothMayStand`, `SecondPathPolicyTest#whatIsOnlyOnTheVolumeKeepsWorking`, `RealPathTest` |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary, process type or runtime | Yes |
| II Host owns side effects | Host code only | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No new process; a few more fixed git queries, none with a path from the request. A program from the workspace is known by either path | Yes |
| V Proxy | Unchanged | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | More is refused. An absolute path into the workspace by its second path is taken as the short one, under the same rules | Yes |
| VIII Events | No new action | Yes |
| IX Native first | Plain JDK APIs | Yes |
| X Tested | Regression tests first; `REPO-17` and `ESC-11` run on the native binary too | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Regression runs

Each new test with `RealPath` leaving every path as `toRealPath` gives it, and without the check for other spellings, on both systems (`GitNetworkTest` on Linux only).

| Test | Without the fix |
| --- | --- |
| `RealPathTest`, `SessionLogTest#aProjectShownAtTwoPathsHasOneFolder` | Two forms, two log folders |
| `SecondPathPolicyTest`, all but `whatIsOnlyOnTheVolumeKeepsWorking` | The hidden files are read and written by the other path, the volume doesn't count as holding the home, a project and a mount aren't known by it |
| `SecondPathApiTest` (3; 2 of them on macOS only) | A hidden file is read, or an ordinary one refused, by the other path |
| `MountsTest#aFolderShownAtTwoPathsIsOneMount` | The home is taken as a mount |
| `ExecutablesTest#skipsTheWorkspaceAtItsSecondPath` | The workspace's own program is found |
| `SecondPathSandboxTest` (macOS) | The project's deny-listed file is read |
| `OtherSpellingsTest`, seven of ten | The switch runs |
| `GitNetworkTest#aPullLosesNothingToAnotherSpelling` | The pull runs |
| `ESC-11`, `REPO-17` (both fail on macOS) | The secrets are read; the `.jharness` and the uncommitted work are gone |

Never seen failing, as it was right already: `SecondPathPolicyTest#whatIsOnlyOnTheVolumeKeepsWorking`; `OtherSpellingsTest#whatLosesNothingRuns`, `#whereSpellingsAreTwoNamesBothMayStand` and `#aRestoreTakesNoOtherSpellingsPlace`; `REPO-17` on Linux, where both names stand.

## Checks

- [x] `mvn verify` on Linux, every module
- [x] Every module on macOS but the model helper; four tests of `BackgroundProcessApiTest` fail with and without the change where no system Java is installed
- [ ] CI green
