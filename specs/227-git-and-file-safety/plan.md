# Plan 227 — Git and file safety fixes from release test 4

Spec: `spec.md` · Status: Draft · Created: 2026-12-23

## Approach

- Read D-041, D-044, D-052, D-089, D-213, D-247 to D-251, D-255, D-257, the threat model, and release test 4's F-L01, F-L02, F-L04, F-L09 and F-L10.
- Regression tests first, through the api with the real git in the OS sandbox: `GitFileSafetyTest`, 15 of its 20 tests red before the fixes.
- Tried git's behavior in a scratch repository first; that showed two losses the report doesn't name: `restore` removes a folder or file that stands in a tracked file's place, and `switch` overwrites ignored files.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or process type | Yes |
| II Host owns side effects | Tighter: git acts only on files the host checked | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | git through `ProcessRunner` with fixed options and paths after `--` | Yes |
| V Proxy | Unchanged | Yes |
| VI Strings | No boundary change; the result's `output` has more lines | Yes |
| VII Safe by default | Hidden files stay out of commits; questions say more; same rules and modes | Yes |
| VIII Events | No new action; the listing runs are `process.*` events that may name hidden paths, never their text (D-250) | Yes |
| IX Native first | Plain JDK APIs | Yes |
| X Tested | Each fix has a test that failed first, on Linux and macOS | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| git's output | `GitOperations` (`PRINTED`), `GitOutputFilter` (`mentions`), `NameChecks` (bounds) |
| Listing, checking, wording | `GitWorkFiles` (new) |
| add, restore, commit, the questions, ignored files | `GitOperations` (`add`, `restore`, `commit`, `changed`, `acts`, `Undo`, `KEEP_IGNORED`) |
| Counting hidden files in a commit, git's refusal lists | `GitOutputFilter` (`count`, `withoutNames`) |
| Saving before a restore, moves | `HostApi` (`GitUndo`, `moveFile`, `writePlan`) |
| Permission bits | `Checkpoints` (`Entry`, `wantedPerms`), `PlainFiles` (`keep`, `create`, `replace`) |
| Tests | `GitFileSafetyTest`, `GitWorkFilesTest`, `GitDifferentialTest`, `GitNetworkTest`, `HostApiCodeTest#aFileRenameAndACreateAreAppliedAndUndone` |

## Checks

- [x] `mvn -pl jharness-process,jharness-sandbox -am test` and the modules above them on Linux
- [x] The security suite on Linux
- [x] The new tests on macOS
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| The result differs from plain git | `GitDifferentialTest`: 25 random repositories from a fixed seed, add, unstage and restore against plain git (300 by property, about three minutes); names that differ in case or accents; `ordinaryFilesAreStagedAsGitDoes`: modes, links, odd names, a file that became a folder, a resolved conflict; `aRepositoryInsideIsRecordedByItsCommit` |
| More git runs per call | Three to six short runs; outside the block's run clock |
| A build stages a hidden file itself with git | The commit says so (AC-03) |
| A file changes between its checkpoint and git's write | A window of milliseconds remains; files not in the listing are never touched |
