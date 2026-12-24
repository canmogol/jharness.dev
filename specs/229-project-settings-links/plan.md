# Plan 229 — Project configuration loads only from a real folder

Spec: `spec.md` · Status: Done · Created: 2026-12-23

## Approach

- Regression tests first, each seen failing for its reason.
- One question decides whether a project's kind loads, `ProjectFolder.loads`, asked where each kind is read. Linked settings and rules take the path an untrusted project's take, with two values compared: the mode and the network default.

## Design

| Piece | Where |
| --- | --- |
| `loads`, `link`, `linkNotice` | `ProjectFolder` (`jharness-config`); `RulesEditor.link` and `MountStore` use `link` |
| Settings and the reason | `Settings.layered`, `Settings.Layered.reason`; `Main` publishes it |
| The stricter of two | `PermissionSettings.noLooser`, `Rule.Action.stricterThan`; `NetworkRules` gets whether a stricter default counts |
| Reading a project's file | `ProjectFolder.read`, for `Settings.layered` and `RulesFile.loadProject`; `ToolDefinitions.hashOf`, `Session.readHookFiles` and `PluginLibrary.projectPlugins` open regular files only |
| Network rules | `Session.startProxy`, `TuiCommands.network` |
| Readers | `ToolDefinitions`, `HookRunner`, `CommandRunner`, `PluginLibrary`, `FunctionLibrary`, `SkillLibrary`, `AgentDefinition`, `MountStore`, `Session` (hooks changed since the start, a plugin that isn't loaded, commands) |
| Notice | `Session.build` |
| Any depth | `Spelling.inAnyProjectFolder`; `FilePolicy.write`, `FilePolicy.keepsFolder`; `GitOperations` |
| Git | Two more fixed patterns for names below a folder; on a branch without a commit the diff is against the empty tree, instead of a listing of the top level |
| Checks | `GitOperations.answered`, `saidNo` and `checkTime`; `commitOf`, `switchTargets`, `fastForward`, `headRef` and `projectDiff` use them. "No such ref" is only git's exit code 1 without a word |
| Nested repositories | `NestedRepositories`, asked by `GitOperations.replacedRepository`: the index's repositories first (`ls-files -s`, the whole repository), those whose folder has files kept; only when there is one, the names the target adds (index against target). Compared by `Spelling.key`, folder by folder; a part that isn't UTF-8 counts as any name |
| Listings of any length | `ProcessRunner.runStreamed`: `runSeparate` with a reader that gets all of the output; same sandbox, limits, redaction and events, and it says when the reader didn't get everything |
| Branch from a remote one | `GitOperations.plainSwitch`, `remotesWith`, `defaultRemote`; every other switch has `--no-guess` |

### What git does with a nested repository's folder

Measured with git 2.53 (Linux) and 2.56 (macOS), the same on both, with its data in the folder or in the outer repository.

| The target has | The folder |
| --- | --- |
| A file or link of its name, or of a folder above it | Deleted with all it holds; so refused |
| On macOS, the same in another case or with accents written another way, also beside the recorded repository | Deleted; so refused, on Linux too |
| A file or link below it, where the repository has a folder | That folder is deleted; so refused |
| Files below it, where nothing stands | Kept, but refused too: one rule, without a look at each place |
| Nothing there, or another commit of the repository | Kept |
| Any of these, for a folder or repository the index doesn't hold | Kept: git refuses |

### Rejected alternatives

| Option | Why not |
| --- | --- |
| Protect what a link leads to | D-263 |
| Skip a linked settings or rules file | It would drop what the project denies |
| Keep stricter limits (`sandbox`, `agent`, `processes`, `http`) behind a link too | Each needs its own comparison, and the notice couldn't say in a sentence what counts; none of them decides what the agent may do |
| `Spelling.inProjectFolder` for any depth | Instruction files and tool definitions use it for what they read; reading stays as it is |
| Compare modes in the diff between the two commits | It misses a repository that is only staged, a folder above it, and another spelling |
| Ask git for what the index has at each added name | git's patterns miss some spellings and what is below a repository, and many names mean many runs or a limit on them |
| Leave git at the top level | The same rule needs only wider patterns, and a switch changes files as a write does |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary, process type or runtime | Yes |
| II Host owns side effects | Host code only | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No new process; a few more fixed git queries, none with a path from the request | Yes |
| V Proxy | Unchanged; a project's rules only count for less | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | A project's side only ever loses files, and the agent's calls only get stricter | Yes |
| VIII Events | No new action; `settings.ignored` gives the right reason, the notice is a `session.log_notice` | Yes |
| IX Native first | Plain JDK APIs | Yes |
| X Tested | Regression tests first; `REPO-16` runs on the native binary too | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Regression runs

Each on the code before the fix, on Linux.

| Test | Without the fix |
| --- | --- |
| `LayeredSettingsTest#settingsBehindALinkOnlyTighten` | The linked file's model, mode and mounts count |
| `ProjectLinksTest`, the four `...IsALink` tests | Agents load through every kind of link; every kind when `.jharness` is one |
| `ProjectLinksTest#aFolderReplacedByALinkInASessionStopsLoading` | Functions still load |
| `ProjectLinksTest#whatTheAgentWritesBehindALinkWidensNothing` | The write by the name in `.jharness` goes through |
| `ProjectLinksTest#whatASwitchChangesBehindALinkWidensNothing` | The mode is `auto` |
| `ProjectLinksTest#aMountListedBehindALinkIsNotTheProjects` | The mount counts as the project's |
| `MainTest#trustedProjectSettingsBehindALinkCantLoosenRules` | The file is written without a question |
| `TuiTest#networkSaysThatTheProjectsRulesAreALink` | The rules count whole |
| `SpellingPolicyTest` (3 new), `SpellingApiTest#noCallReachesAProjectFolderFurtherDown` | The calls are allowed |
| `GitSwitchUpdateTest` (2 new) | The switch and the restore run |
| `REPO-16` | The nested file is written |
| `GitSwitchChecksTest` (19 of 22), `GitNetworkTest#aPullIsCheckedOrRefused` | The switch, update, restore or pull runs, or a large harmless one is refused; the call's own time limit ends the check |
| `LayeredSettingsTest#theStricterModeCountsBehindALink`, `ProjectLinksTest#theStricterNetworkDefaultCountsBehindALink` | The user's looser value counts |
| `LayeredSettingsTest#settingsThatLeadToNoPlainFileStopTheStart`, `ProjectLinksTest#networkRulesThatLeadToNoPlainFileStopTheStart`, `ProjectLinksTest#listingAProjectOpensNoLinkedEntry` | The read never returns |
| `ProjectLinksTest#noListNamesWhatALinkedFolderHolds`, with each reader's check put back in turn | That reader's list names the linked entry |
| `ProjectLinksTest#aLinkedEntryLeavesTheUsersOwnInPlace` | The user's agent can't be used |
| `ProjectFolderTest#linksDeepInASkillAndBesideAnUnreadableFolderAreNamed` | The deep link isn't named |
| `SpellingPolicyTest#aLinkIntoAProjectFolderIsRefusedByWhereItLeads`, with the real-path half of the check taken out | The write is allowed |

Never seen failing, as it was right already: `GitSwitchChecksTest#gitStillAnswersForABranchItDoesntKnow`, `#aNestedRepositoryThatIsOnlyForgottenStays` and `#aBranchOnSeveralRemotesIsMadeOnlyFromTheDefaultOne`; `ProjectFolderHardLinkTest` (both systems), `LayeredSettingsTest#aLinkToTheUsersSettingsIsStillTheUsers`, `ProjectLinksTest#theUsersOwnFolderMayBeALink`.

## Checks

- [x] `mvn verify` on Linux, every module
- [x] The touched tests on macOS, the real-sandbox ones included
- [x] CI green
