# Plan 213 — Build folders out of the deny list's hiding

Spec: `spec.md` · Status: Done (D-249) · Created: 2026-12-21

## Approach

- Read D-247, D-248, specs 210 and 212, gaps F-15, F-19, F-21 and F-22, `ChildSandbox` (the walk, `hidden`, `pins`, the
  bubblewrap binds, the Seatbelt profile), `DenyList`, `FilePolicy` and every caller of the deny list (`HostApi`,
  `RipgrepSearch`, `JavaSearch`, `BuildOperations`).
- One rule in the walk, which both the Linux and the macOS sandbox use; the file policy only for `deleteFolder`.
- Tests through the real `ChildSandbox` and `ProcessRunner`, the file policy and the api; each seen failing on master's
  code where it tests the change.
- Check D-247's cost claims against the code and measure them in a test, rather than copy them.

## Design

| Piece | Where |
| --- | --- |
| The list and the rule | `DenyList.BUILD_FOLDERS`, `DenyList.deniedInWorkspace(relative, buildFolder)` |
| The walk | `ChildSandbox.deniedInWorkspace`: `preVisitDirectory` skips a build folder after the `.git` and denied-folder checks; `visitFileFailed` leaves an unreadable one alone |
| The file policy | `FilePolicy.keepsFolder` (the rule) and `buildFolder` (a real folder through no link, its stored name from the parent's listing); `denied`, `read`, `write`, `stage`, `delete` and `hidden` unchanged |
| `deleteFolder` | `HostApi.deleteFolder` asks `keepsFolder`; the approval summary and the `first` list leave out names the deny list hides; `HostApi.remove` saves such a file with `Checkpoints.beforeChange(..., hidden)`, which names it by its folder and a number and leaves its text out of `/diff` (review R1) |
| Model-facing docs | `api.d.ts` `deleteFolder`, and `docs/api.md` from it (`scripts/api-reference.sh`) |
| Tests | `BuildFoldersTest` (new, real children), `ChildSandboxTest` (walk, arguments, profile), `BuildFoldersPolicyTest` (new), `BuildFoldersApiTest` (new) |
| Docs | `product/decisions.md` (D-249, Q260, D-247 and D-041 amended), `docs/testing/threat-model.md` (T-10, T-20, T-26, F-15, F-23), `docs/user-guide.md`, `product/roadmap.md` |

### Rejected alternatives

| Option | Why not |
| --- | --- |
| Match `**/node_modules/**` and `**/target/**` as globs in the deny list's terms | A link named `target` would be matched by its name; the walk and the file policy would read different things |
| Match ignoring case | `Target` is another folder on Linux; on macOS the stored name is what the walk sees |
| The file policy treats them as ordinary files too (`readFile` of `target/classes/.env`) | A real key a build copied there outside JHarness would go straight to the model and the event log (Article VII); children are a step further away. Left as spec Q-2 |
| Keep walking build folders for `files.deny` path globs | Costs a walk of `node_modules` before every child; left as spec Q-1 |

## Regression runs

| Run | Result |
| --- | --- |
| `BuildFoldersTest` on master's `ChildSandbox`, Linux | 4 of 7 fail: `node_modules/pkg/test/server.key: Read-only file system`; `mv node_modules/pkg ...: Device or resource busy`; the unreadable `app/target` hidden whole; the control read of the key in `node_modules` empty. The copy, D-249 and race tests pass on master too, as they should: they guard what must not change |
| The same on this branch, Linux | 7 of 7 pass |
| `BuildFoldersApiTest` on master's `FilePolicy` | fails: `deleteFolder('node_modules')` refused (`holds node_modules/pkg/test/server.key`) |
| `BuildFoldersTest#aPinnedFolderRefusesWhatD249Says`, Linux | `mv` and `rmdir`: `Device or resource busy`; `chmod 750` changes the mode; moving the workspace fails |

## Review of PR #345

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| R1 | A deny-listed file a deleted build folder held was named by `checkpoint.saved`, `/undo`'s results and the model's undo note, and `/diff` showed its text. `Checkpoints` now names it by its folder and a number and shows no diff of it; `/undo` still restores it | `BuildFoldersApiTest#aBuildFolderHoldingDenyListedFilesIsDeleted`, now with checkpoints as in a session |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary, process type or runtime | Yes |
| II Host owns side effects | Host code only; `deleteFolder` keeps its approval, checkpoints and opens that follow no link | Yes |
| III Untrusted | No isolate, policy, engine or context change; no limit removed (`MAX_HIDDEN_FILES`, `deleteFolder`'s file and size caps stay) | Yes |
| IV No shell | `ProcessRunner` unchanged; fewer sandbox arguments | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Looser for children, as the user decided (D-249): deny-listed files in build folders are readable to them, and a copy a build makes there outside JHarness with them (F-23). The agent's own calls still keep those files from the model; deletes still ask | Yes, with the user's decision |
| VIII Events | No new action; `folder.deleted` and `api.call` as before, without the hidden names | Yes |
| IX Native first | No dependency, no reflection | Yes |
| X Tested | Tests through real children, the policy and the api, the changed ones failing on master; `ThreatModelTest` | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Checks

- [x] `mvn -B -ntp -pl jharness-security,jharness-process,jharness-sandbox,jharness-testkit -am verify`
- [x] `ThreatModelTest`, `ApiReferenceTest`
- [ ] macOS: `BuildFoldersTest`, `ChildSandboxTest`, `HideRaceTest`, `BuildFoldersPolicyTest`, `BuildFoldersApiTest`
- [x] CI green
