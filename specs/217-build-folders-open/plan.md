# Plan 217 — Build folders fully open to the agent

Spec: `spec.md` · Status: Done (D-251) · Created: 2026-12-22

## Approach

- Read specs 213 and 216, D-215, D-247 to D-250, gaps F-19, F-22 to F-25, `DenyList`, `FilePolicy`, `Workspace`,
  `JavaSearch`, `RipgrepSearch`, `GitOutputFilter`, `HostApi`'s file calls and `PlainFiles`.
- Keep one rule: `DenyList.deniedInWorkspace` (spec 213) for calls by name, `hidden` and `keepsFolder`, with the build
  folder confirmed on disk as the OS sandbox's walk sees it.
- Judge a call's path where it really is and as given, so `..`, links and other spellings can't choose the exemption.
- Probe rg by hand: a link given as its path is followed; an explicit folder ignores the parent's `.gitignore`; `-g`
  whitelists bypass ignore and hidden rules, so rg globs can't say "the deny list, except under `target`".
- Tests through the policy, the real OS sandbox with rg, real git and the api; macOS's case rules on the Mac.

## Design

| Piece | Where |
| --- | --- |
| The rule | `DenyList.deniedInWorkspace` (asks about a build folder only when the answer can change), `inBuildFolder`, `buildFolder(root, prefix)` (moved from `FilePolicy`) and `inBuildFolder(root, rel)` |
| Calls by name | `FilePolicy.checkWorkspace` in `read`, `write`, `stage` (and `delete` through `write`); `givenRelative`. Mounts keep `check` |
| Results | `FilePolicy.hidden` and `deniedOnDisk` use `deniedInWorkspace` for workspace-relative paths |
| Searches | `Search.inBuildFolder`; `JavaSearch.walk` skips no deny-listed name at or in a build folder; `RipgrepSearch` drops the exclusions there and runs with `IN_BUILD_FOLDER` (`Grants.NONE`), decided once per search. `HostApi` passes `FilePolicy.givenInBuildFolder(path)`, the same rule for the folder as given; the engine needs both (review F5) |
| Git | No change: `GitOutputFilter` asks `hidden` |
| Tests | `BuildFoldersPolicyTest`, `BuildFoldersApiTest`, `HiddenGitOutputTest#denyListedFilesInBuildFoldersShow` (rewritten from spec 213's and 216's), `BuildFoldersSearchTest` (new) |
| Docs | `product/decisions.md` (D-251, Q262, D-249 and D-250 amended), `docs/testing/threat-model.md` (T-10, T-26, F-22, F-23, F-24), `docs/user-guide.md`, `product/roadmap.md` |
| Model-facing docs | None: a line in `api.d.ts` took the system prompt to 25,501 characters, over its 25,500 budget (`SystemPromptTest`, `SkillsTest`) |

### Rejected alternatives

| Option | Why not |
| --- | --- |
| Exempt a call's path by its real form only | A link or `..` would reach a build folder's files through another name; the user's rule is that only a path that is in the folder counts |
| Exempt by the given form only | `target/x.key` through a link inside the build folder, or with `target` swapped, would name a hidden file elsewhere |
| rg from above a build folder: re-include `**/target/**` after the exclusions | An rg whitelist bypasses the agent's glob, `.gitignore` and the hidden-file rule, so it would bring back files the search didn't ask for |
| A second rg run over each build folder | Needs a walk to find them and to know which ones rg would enter (`.gitignore`); D-215 removed a run per search |
| rg without exclusions and with D-215's grant in a build folder | rg follows a link given as its path, and that grant reads deny-listed files back: a folder swapped for a link after the check would print a hidden key (`BuildFoldersSearchTest` fails so) |
| Every rg run without exclusions and with the walk | D-215: the user chose no walk per search |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary, process type or runtime | Yes |
| II Host owns side effects | Host code only; rg and git still run through `ProcessRunner` | Yes |
| III Untrusted | No isolate, engine or context change; no limit removed. The file policy opens build folders as the user decided (D-251); everything else it hides stays hidden | Yes |
| IV No shell | Typed argv only; rg's arguments lose only the exclusions in a build folder | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | The exemption is the user's (D-251); `..`, links and other spellings fail closed; a search without exclusions runs with the OS sandbox's walk | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency, no reflection | Yes |
| X Tested | Every rule and race named in the spec has a test; the macOS case rules run on the Mac | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Checks

- [x] `mvn -B -ntp -pl jharness-security,jharness-process,jharness-sandbox,jharness-agent -am verify`
- [x] `ThreatModelTest`, `ApiReferenceTest`, `SystemPromptTest`, `SkillsTest`
- [x] macOS: `BuildFoldersPolicyTest` 12, `BuildFoldersApiTest` 5, `BuildFoldersSearchTest` 3, `HiddenGitOutputTest` 21, `FilePolicyTest` 15, `DenyListCaseTest` 6, `SearchTest` 7, `BuildFoldersTest` 7, `HomeCredentialsApiTest` 2, `JharnessHomeApiTest` 3, `PathSwapApiTest` 1, all passing. The first run found that on macOS rg fails, rather than prints nothing, when the swapped link leads to a folder Seatbelt denies; the test accepts either
- [x] Review fixes: the touched modules' tests on Linux, the touched tests on macOS
- [x] CI green
