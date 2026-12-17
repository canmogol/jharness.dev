# Tasks 197 — A child's root from an allowlist

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-16

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 [P] `HostSocketsTest`: the F-09, F-10 and F-11 tests fail hard; a new F-08 test (relative and moved sockets outside the allowed folders) (AC-02)
- [x] T002 [P] `ChildSandboxTest`: a real child can't see a host folder outside the allowlist and can't write its root, and runs bash, Python and git (AC-01)
- [x] T003 [P] `ESC-09`: a socket the host binds after the child started (AC-02, AC-07)
- [x] T004 Run them and see each fail on the old code (AC-02)

## Group 2 — The allowlist
- [x] T005 `RootAllowlist`: system folders, links kept as links, toolchain folders from argv and environment, home defaults, never `/`, `/tmp` or the home; `RootAllowlistTest` (AC-01, AC-03)
- [x] T006 `ChildSandbox`: the root from the allowlist, read-only; `HostSockets.covered` only inside bound folders; `ProcessRunner` passes the environment (AC-01, AC-02, AC-05)
- [x] T007 `processes.readable` and `Policy.readable`; a user tool's `reads` takes any `~/PATH` (AC-04)
- [x] T008 `process.unlisted` and the build `hint` (AC-06)
- [x] T009 The process module's tests pass (git, Maven, Gradle, npm, the proxy route, hidden files, spec 194's rules) (AC-05, AC-07)

## Group 3 — Docs
- [x] T010 `docs/threat-model.md` (F-08 to F-11 fixed, T-67, the remaining gap) and `ThreatModelTest`; `docs/security-suites.md` (AC-08)
- [x] T011 `docs/user-guide.md`: the sandbox section and `processes.readable` (AC-08)
- [x] T012 D-227, roadmap (AC-08)

## Group 4 — Checks
- [x] T013 Child start time before and after on the VPS; a native `--version` (AC-07). `ProcessRunner` running `/usr/bin/true` 100 times after a warm-up, two runs each: master 22.0 and 22.7 ms median (p90 28 ms), `wrap` 9.4 and 8.8 ms; this branch 18.9 and 16.3 ms (p90 23 and 21 ms), `wrap` 3.3 and 3.5 ms: fewer socket covers outweigh the extra binds. `--version` starts no child; the native start-up and replayed-turn numbers come from CI's perf gate
- [x] T014 `mvn test` on the changed modules on Linux; the sandbox and security suites on macOS (AC-07)
- [x] T015 CI green

## Group 5 — Deep review of PR #308 (at 7b9b056c)
- [x] T016 A1: only the host and the user add folders; a project's tool file, the model's values and a workspace script's `#!` line add none (`HostSocketsTest#aProjectsToolFileCantWidenTheRoot`, `RootAllowlistTest#confinedValuesBringNothingIn`), seen failing first (AC-01, AC-02)
- [x] T017 A2: `reads` un-hides only as written, through no link (`ChildSandboxTest#aLinkInAReadsEntryUnhidesNothing`, Linux and macOS), seen failing first (AC-04, AC-05)
- [x] T018 A3: the hint names no path; the event names no private one (`ChildSandboxTest#aFailedRunsHintNamesNoPathAndItsEventNoPrivateOne`), seen failing first (AC-06)
- [x] T019 A4: `ESC-09` fails when the late socket wasn't bound, and binds it after the child signals (seen passing with a failed bind first) (AC-02)
- [x] T020 A5: `processes.readable` refuses the home, above it and `~/.jharness` by any spelling; `~/.jharness` never bound; the Nix daemon's socket folder emptied; F-12 names the system folders (AC-04, AC-08)

## Group 6 — Second deep review of PR #308 (at 0453da7f)
- [x] T021 R1: a project's or the model's path under `/tmp` or a runtime folder gets no bind back (`ChildSandboxTest#aProjectsValuesGetNoBindBackUnderTmpOrARuntimeFolder`), seen failing first (AC-01, AC-02)
- [x] T022 R2: a user tool whose `reads` entry lies in, or holds, a folder any child may write isn't loaded (`ToolDefinitionTest#aReadsEntryInAFolderAChildMayWriteIsRefused`), seen failing first; the workspace read-back race recorded as F-13 (AC-04, AC-08)
- [x] T023 R3: `/tmp` and runtime-folder cases (T021), and the case where a child could swap a link onto a read-back path (T022) (AC-02, AC-04)
- [x] T024 R4: the docs say naming the Nix daemon's folder keeps its socket covered (AC-08)

## Group 7 — Third deep review of PR #308 (at 8dcd02c8)
- [x] T025 S1: a deny-listed workspace file read back is kept only when the workspace holds it through no link; a link's target stays hidden (`ChildSandboxTest#aReadBackWorkspaceFileThatIsALinkGivesNothingBack`, Linux and macOS), seen failing first; F-13 says what remains (AC-04, AC-05)
- [x] T026 S2: `jharness tools` counts the MCP and language servers' writable folders as the session does (`ToolsFlowTest#checkRefusesAReadsEntryInAServersWritableFolder`), seen failing first (AC-04)
- [x] T027 S3, S5: an `/extensions` reload that changes the MCP servers re-checks the loaded tools before the servers start, also while a project tool file waits (`ExtensionReloadTest#aReloadedServersWritableFolderDropsAToolThatReadsThere`), seen failing first (AC-04)
- [x] T028 S4: the model helper's kernel cache counts as writable; a `reads` entry that doesn't exist yet and passes through a link in the home is refused; another session's children are named in F-13 and D-227 (AC-04, AC-08)

## Group 8 — Fourth deep review of PR #308 (at 2182087c)
- [x] T029 L1: a writable folder or `reads` entry that doesn't exist yet is compared where its nearest existing folder really is (a case in `ToolDefinitionTest#aReadsEntryInAFolderAChildMayWriteIsRefused`), seen failing first (AC-04)
- [x] T030 L2: a reload counts the writable folders of background processes still running (`BackgroundProcessApiTest#aRunningProcesssWritableFolderRefusesANewReadsEntryThere`), seen failing first (AC-04)

## Group 9 — Fifth deep review of PR #308 (at 76cf2789)
- [x] T031 N1: links are followed one by one, dangling ones included; a looping or unreadable link on a `reads` entry or a writable folder refuses the entry (cases in `ToolDefinitionTest#aReadsEntryInAFolderAChildMayWriteIsRefused`), seen failing first (AC-04)
- [x] T032 N2: every foreground and background child holds its writable folders from just before it starts until it ends, and a reload counts them (`BackgroundProcessesTest#aForegroundRunHoldsItsWritableFolderUntilItEnds`), seen failing first (AC-04)

## Group 10 — Sixth deep review of PR #308 (at 7e197bc3)
- [x] T033 P1: a `reads` entry that passes through a link inside a writable folder is refused, wherever the link leads now (a case in `ToolDefinitionTest#aReadsEntryInAFolderAChildMayWriteIsRefused`), seen failing first (AC-04)
- [x] T034 P2: a run holds its folders under the lock the tool definitions are swapped in, and is refused when they were replaced after it was prepared; the reload checks again after the swap (`BackgroundProcessesTest#aRunPreparedFromReplacedDefinitionsIsRefused`), seen failing first; F-13 leaves any other swap between check and bind to the spec 201 native helper (AC-04, AC-08)

## Group 11 — Seventh deep review of PR #308 (at b8e761d9)
- [x] T035 Q1: a reload checks the new tools against the running children and puts the result in use in one step, under the lock runs hold their folders with (`BackgroundProcessesTest#aToolTheReloadDropsIsNeverInUse`), seen failing first (AC-04)
- [x] T036 Q2: a running child's writable folders are placed once, when it starts (`BackgroundProcessesTest#aHeldFolderStaysWhereItWasWhenTheChildStarted`), seen failing first; F-13 and D-227 say so (AC-04, AC-08)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T005, T006 |
| AC-02 | T001, T003, T004, T006 |
| AC-03 | T005 |
| AC-04 | T007, T025, T026, T027, T028, T029, T030, T031, T032, T033, T034, T035, T036 |
| AC-05 | T006, T009, T025 |
| AC-06 | T008 |
| AC-07 | T003, T009, T013, T014, T015 |
| AC-08 | T010, T011, T012, T028, T034, T036 |
