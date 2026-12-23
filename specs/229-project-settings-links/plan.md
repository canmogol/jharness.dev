# Plan 229 — Project configuration loads only from a real folder

Spec: `spec.md` · Status: Done · Created: 2026-12-23

## Approach

- Regression tests first, each seen failing for its reason.
- One question decides whether a project's kind loads, `ProjectFolder.loads`, asked where each kind is read. No second trust rule: linked settings and rules take the path an untrusted project's take.

## Design

| Piece | Where |
| --- | --- |
| `loads`, `link`, `linkNotice` | `ProjectFolder` (`jharness-config`); `RulesEditor.link` and `MountStore` use `link` |
| Settings and the reason | `Settings.layered`, `Settings.Layered.reason`; `Main` publishes it |
| Network rules | `Session.startProxy`, `TuiCommands.network` |
| Readers | `ToolDefinitions`, `HookRunner`, `CommandRunner`, `PluginLibrary`, `FunctionLibrary`, `SkillLibrary`, `AgentDefinition`, `MountStore`, `Session` (hooks changed since the start, a plugin that isn't loaded, commands) |
| Notice | `Session.build` |
| Any depth | `Spelling.inAnyProjectFolder`; `FilePolicy.write`, `FilePolicy.keepsFolder`; `GitOperations` |
| Git | Two more fixed patterns for names below a folder; on a branch without a commit the diff is against the empty tree, instead of a listing of the top level |

### Rejected alternatives

| Option | Why not |
| --- | --- |
| Protect what a link leads to | D-263 |
| Skip a linked settings or rules file | It would drop the project's `files.deny`, plan mode, offline and `deny` lines |
| `Spelling.inProjectFolder` for any depth | Instruction files and tool definitions use it for what they read; reading stays as it is |
| Leave git at the top level | The same rule needs only wider patterns, and a switch changes files as a write does |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary, process type or runtime | Yes |
| II Host owns side effects | Host code only | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No new process; one more fixed git query | Yes |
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

Never seen failing, as it was right already: `ProjectFolderHardLinkTest` (both systems), `LayeredSettingsTest#aLinkToTheUsersSettingsIsStillTheUsers`, `ProjectLinksTest#theUsersOwnFolderMayBeALink`.

## Checks

- [x] `mvn verify` on Linux, every module
- [x] The touched tests on macOS, the real-sandbox ones included
- [ ] CI green
