# Plan 226 — Release test 4 fixes

Spec: `spec.md` · Status: Draft · Created: 2026-12-23

## Approach

- Read D-055, D-066, specs 055, 097, 113, 176 and 186, the release test's findings, and the code named under Design.
- Regression tests first, each run red before its fix.
- One question decides whose a file is, `ProjectFolder.isUsers`, asked where each kind is read; no second trust rule.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency | Yes |
| II Host owns side effects | Unchanged | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No new process | Yes |
| V Proxy | Unchanged; offline mode refuses what it refused before, in clearer words | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | The project's side only ever loses files: where the folder is the user's own, the project has none. A folder that can't be compared stays the project's. A link in a project to the user's folder gives the project nothing and isn't written through. No one to ask is still a no | Yes |
| VIII Events | No new event type; `model.error` gains the reason `offline`, and a 401 without a challenge now has its `model.response` | Yes |
| IX Native first | Plain JDK APIs; terminal checks run on the native binary | Yes |
| X Tested | Each fix has a regression test that failed first | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| F-A05 | `BrowserControl.stop`, `Tui.mayStop`, `AgentLoop.interrupt(long)`; `TuiBrowserControlTest` |
| F-A06, which folder | `ProjectFolder` |
| F-A06, reading | `Settings.layered`, `ToolDefinitions`, `Session.startProxy`, `AgentDefinition`, `SkillLibrary`, `FunctionLibrary`, `HookRunner`, `CommandRunner`, `PluginLibrary`, `PluginRunner`; `HomeWorkspaceTest`, `ToolsFlowTest` |
| F-A06, saving | `SkillStore`, `FunctionStore`, `CommandStore`, `AgentStore`, `MountStore`, `PlanState`, `Session.draftHook`; `HomeWorkspaceTest` |
| F-A06, network questions | `EgressProxy` (`offer`, `keepTo`, `appendProjectRule`), `RulesEditor.link`, `TerminalPrompter`, `BrowserControl`, `app.js`; `EgressProxyTest`, `HomeWorkspaceTest`, `TuiTest`, `TuiBrowserControlTest` |
| F-A06, after the yes | `Planning` (each `apply` method takes the question's detail), `HostApi`, `PlanState`, `MountStore.add`; `HomeWorkspaceTest`, `MountsTest`, `EgressProxyTest` |
| F-A06, `/network … --project` | `TuiCommands`, `RulesEditor.refuseLink`; `TuiTest` |
| F-A07 | `Tui` (`besideReply`, `endOpenLine`), `EventPrinter`, `FollowAll`, `AboveWriter`; `NoticeDuringReplyTest` |
| F-A08 | `HttpProvider`, `ModelProviders`, `ModelTrouble`, `TurnStop`, `EgressProxy.drain`; `MainTest`, `EgressProxyTest` |
| F-A09, F-L11 | `Tui.startLines`, `Session.showOn`, `EventBus.subscribeAfter`, `Tui.showKept`, `Session.takeStartNotices`, `Main`; `TuiTest`, `HomeWorkspaceTest` |
| F-L08 | `HttpProvider`; `MainTest#aRefusedKeyIsSaidAtOnce` |
| F-L13 | `Prompter`, `PermissionEngine`, `EgressProxy`; `ApprovalsTest` |

## Checks

- [x] The new tests fail before the fixes
- [x] The full tests of the changed modules
- [x] `scripts/tui-tmux-check.py` against a native build, on Linux and macOS
- [x] `scripts/viewer-check.mjs` against a native build
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| The JDK changes the words of its 401 exception | `MainTest#aRefusedKeyIsSaidAtOnce` fails then |
| A user counted on project limits for `~/.jharness` files in the home folder | They are the user's files everywhere else already |
