# Plan 186 — Release test round 3 fixes

Spec: `spec.md` · Status: Draft · Created: 2026-12-15

## Approach

- Read D-025, D-048, D-213, specs 171 and 177, findings/v0.1.0-SNAPSHOT-3.md, `BuildOperations.args`, `ChildSandbox.bubblewrapArgs`, `BufferedTerminal`, `Talking.answer`, `WaitingLine`, `TurnStop`, `EventPrinter`, `ToolDefinitions.Updates`, `SessionViewer` and `app.js`.
- Regression tests first, each run red before its fix: `HiddenSettingsTest` (real Maven, Yarn and Gradle through the sandbox with a home of the test's own, outside `/tmp`), `ChildSandboxTest#aHiddenFileReadsAsEmptyOnLinuxAndIsRefusedOnMacOs`, `BufferedTerminalTest#closingWithTheStatusOpenIsQuiet` (a real pty), `TuiLiveTest#aSecondQuestionOfTheSameStepFollowsWithoutAStillWaitingLine`, `TurnStopTest#escAtAQuestionSaysAQuestionWaited`, `TuiTest#commandOutputWrapsAtWords`.
- What spec 171 left: the retry line and Esc at a question (F-05); the rest of 171 is on master and matches the guide.
- The proxy item waits for PR #294, then merges master.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency; two small page files in the jar | Yes |
| II Host owns side effects | Unchanged | Yes |
| III Untrusted | No isolate change; a test keeps the isolate classes off process, network and MCP code | Yes |
| IV No shell | Maven's argv gains a typed `--settings PATH` of the host's own file | Yes |
| V Proxy | Unchanged; the summary only names hosts | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Credentials stay hidden: Maven reads the session's file, not the user's; Linux's stand-in is an empty file no child can reach or write. The viewer token stays out of the address bar; the token-less page holds none | Yes |
| VIII Events | No new action | Yes |
| IX Native first | Plain JDK and JLine APIs; the viewer check runs on the native binary | Yes |
| X Tested | Each fix has a regression test that failed first; Maven on the Mac too; the browser check on both machines | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Maven | `BuildOperations.args`, `readsUserMavenSettings`; `BuildOperationsTest#mavenUsesTheSessionSettingsUnlessTheUsersAreReadBack`, `HiddenSettingsTest` |
| Hidden files | `ChildSandbox.emptyFile`, `bubblewrapArgs`; `ChildSandboxTest` |
| F-02 | `BufferedTerminal.Sys.writer`, `doClose`; `ClosingPtyChild`, `BufferedTerminalTest` |
| F-03 | `Talking.answer`; `TuiLiveTest` |
| F-04 | `CommandWrap`, `Tui` (the command loop, `contextLine`); `TuiTest` |
| F-05 | `ModelTrouble.shortCause`, `status`; `WaitingLine.retryLine`; `TurnStop` (`permission.asked`, `stopping`), `AgentLoop.interrupt`; `EventPrinter` (`STOPPED_WORDS`); `WaitingLineTest`, `TurnStopTest`, `TuiEscapeTest` |
| F-06 | `ToolDefinitions.Updates.lines`; `ToolDefinitionTest` |
| F-07 | `EventPrinter.processName`; `TuiEscapeTest` |
| Viewer | `app.js`, `reopen.html`, `reopen.js`, `SessionViewer` (`REOPEN_JS`, the 403 page); `SessionViewerTest`; `scripts/viewer-check.mjs` |
| Isolate imports | `ArchitectureTest` |
| Proxy summary | `EgressProxy` (`REFUSAL_REASONS`, `summaryHost`, the summary's `hosts`), `contracts/events/events.schema.json`; `EgressProxyTest#refusalReasonsAreAFixedSet`, `EgressProxyTest#aBurstOfRefusalsWritesABoundedLog` |
| Docs | `docs/user-guide.md`, `docs/threat-model.md` (T-01, T-20, T-49), `docs/manual-checks.md`, `product/decisions.md` (D-222, Q233), `product/roadmap.md` |

## Checks

- [x] The new tests fail before the fix: Maven hidden (Linux), Yarn hidden (Linux), the pty close, the second question, Esc at a question, the command wrap
- [x] `HiddenSettingsTest`, `ChildSandboxTest`, `BuildOperationsTest` on the Mac
- [x] The Maven test on the Mac before the fix: green (macOS Maven 3.10.1 skips a refused file; the failure was Linux's)
- [ ] `mvn -B -ntp -pl jharness-process,jharness-agent,jharness-cli,jharness-web,jharness-testkit -am test`
- [x] `node scripts/viewer-check.mjs jharness-cli/target/jharness` with a native build, every check, on Chromium, Firefox and WebKit, on Linux and the Mac (Safari not run: its remote automation is off on the Mac)
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A Maven user relied on a mirror in `~/.m2/settings.xml` | Since spec 177 that file was hidden anyway and Maven failed; now it builds from Central, and the guide says how to give the file back |
| A child writes the stand-in empty file | It is outside every child's view (the host's `/tmp`); it is bound read-only; it is made again if it ever isn't empty |
| Wrapping breaks a command's deliberate layout | Only lines wider than the window change; tables already fit; lines with links or the clipboard escape stay whole |
| The token-less page opens the page in a tab an attacker navigated | Only a tab that opened the viewer has the token; the page is top-level and same-origin, frames are refused, and control still needs the header token |
