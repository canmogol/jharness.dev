# Spec 213 — Build folders out of the deny list's hiding

Status: Done · Phase: After v0.1 · Created: 2026-12-21 · Decision: D-249

## Summary

Spec 210 (D-247) holds in place, inside every child, each folder on the way from the workspace to a deny-listed file, so
no child can move a hidden file out of sight. Dependency and build folders hold many such files: test keys in npm
packages (`node_modules/x/test/server.key`), `.env` and `*.pem` files copied into `target/`. So npm and pnpm replacing a
package failed with `Device or resource busy`, `mvn clean` and branch switches left folders behind, and
`api.deleteFolder('node_modules')` was refused. The user decided (2026-12-20) that the deny list leaves `node_modules/`
and `target/` alone: "let the model do whatever it needs to those folders" (D-249, Q260). D-249 also states D-247's cost
as the code and tests show it.

## Roadmap items

- Build and dependency folders out of the deny list's hiding: deny-listed files in a real `node_modules` or `target` folder inside the workspace are neither hidden from children nor held in place, so builds and package managers rename, remove and remake those folders; `deleteFolder` removes one that holds such files; D-247's cost stated as measured on Linux and macOS

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | `npm install`, `pnpm install`, `mvn clean` and a branch switch replace or remove `node_modules/` and `target/` inside the sandbox, test keys in them or not | The user, 2026-12-20 |
| — | My `.env` and keys elsewhere in the project stay hidden, whatever a build or a link does in those folders | This spec |

## Design

| Piece | What it does |
| --- | --- |
| Which folders | A folder named exactly `node_modules` or `target` at any depth inside the workspace, as the deny-list walk lists it: a real folder (the walk follows no link), its stored name (not `Target`, nor `target` given for a folder stored as `Target` on a file system that ignores case). The workspace itself and folders above it, mounts and grants never count |
| OS sandbox walk | `ChildSandbox.deniedInWorkspace` doesn't go into such a folder, so nothing in it is hidden (Linux bind, Seatbelt deny, clone deny) and no folder on the way to it is pinned. An unreadable one isn't hidden whole either. The order is: `.git` skipped, a folder the deny list names hidden whole, then a build folder skipped |
| Still hidden | A folder the deny list names (`files.deny: ["target"]`, `node_modules/**`, `vault` above a `target`), whole; deny-listed files beside a build folder, their folders pinned; the home list and the files environment variables name (D-213, D-222) wherever they lie. A glob that reaches into a build folder (`target/*.key`) hides nothing there (Q-1) |
| Links | As before, the walk follows none: a link named `target` is an entry like any other, and the files where it leads are hidden or not where they lie. A link inside a build folder to a hidden file leads to the hidden file (the bind on Linux sits on the real path; Seatbelt resolves the link) |
| File policy | Calls by name keep the deny list everywhere: `readFile`, `writeFile`, `editFile`, `moveFile`, `deleteFile`, git paths, mentions and instruction files refuse a deny-listed file in a build folder, and listings and searches leave it out. What they read reaches the model, and a write's or delete's diff the approval and the event log; a build the user runs outside JHarness copies real keys into `target/` (`src/main/resources/server.key` to `target/classes/`). Only `deleteFolder` changes: a deny-listed file below a build folder no longer keeps a folder from being deleted (`FilePolicy.keepsFolder`), and the approval and event count it without naming it; its checkpoint for `/undo` names only its folder and a number, in `checkpoint.saved`, `/undo`'s messages and the model's undo note, and `/diff` shows no text of it (review R1 of PR #345) |
| Matching in the file policy | `DenyList.deniedInWorkspace(relative, buildFolder)`: the first component named `node_modules` or `target` (not the last) that `FilePolicy.buildFolder` confirms (a real folder through no link from the workspace root, its stored name read from its parent's listing) exempts what lies below it, unless that folder or one above it is denied. A path with `.`, `..` or an empty part gets no exemption |
| Events | No new action |

### Why each risk is closed

| Risk | Why it can't happen |
| --- | --- |
| A child renames a hidden file's folder to `target`, or moves the file into one | Every folder on the way to a hidden file is pinned and the file is a mount point (Linux) or denied (macOS) in every child that started while it existed (D-247). `BuildFoldersTest#aHiddenFileCopiedOrMovedIntoABuildFolderShowsNothing` |
| A child copies a hidden file into a build folder | The child reads the empty stand-in (Linux) or is refused (macOS) |
| A link named `target` to a hidden file's folder, or to `~/.ssh` | Not followed by the walk; the files where it leads stay hidden. `BuildFoldersTest#aLinkNamedLikeABuildFolderGivesNothingBack` |
| A child swaps a build folder for a link while another run starts | The walk sees a link and goes on to the real folder, which it hides as before. `BuildFoldersTest#buildFoldersSwappedWhileRunsStartShowNothingHidden` |
| The agent moves a hidden file into a build folder | `moveFile` refuses a deny-listed source, and moves only files |
| A build folder swapped for a link between `deleteFolder`'s check and the removal | Removal opens each file through the folders from the workspace root and follows no link (spec 212 R4). `BuildFoldersApiTest#aBuildFolderSwappedForALinkAfterTheCheckLeadsNowhere` |
| A child that started before a hidden file existed (F-19) moves its folder into `target` | That child can already read the file (F-19); moving it exposes nothing more |

## What was checked for D-249

| Claim | Found |
| --- | --- |
| On Linux pinned folders refuse rename and removal (`EBUSY`) | Yes: `--bind D D` makes each a mount point; `mv` and `rmdir` print `Device or resource busy` (`BuildFoldersTest#aPinnedFolderRefusesWhatD249Says`, run on Linux) |
| On Linux `chmod` of a pinned folder works | Yes: the mode changes (same test) |
| On macOS rename, removal and `chmod` fail with `EPERM` | The code denies `file-write-unlink file-write-mode` on each pin (`ChildSandbox.seatbeltProfile`); the same test asserts `Operation not permitted` for all three, and is checked on macOS. D-247's text says `deny file-write*`, which the code no longer uses (review N1 of PR #336: it made `access(W_OK)` fail and Gradle refuse the project) |
| On macOS the workspace, temp and grant folders can't be renamed or removed (F-21) | Yes: `file-write-unlink` on each, as written and resolved, and on the user's temp folder too; on Linux they are mount points (`HideRaceTest#aChildCantMoveTheWorkspaceOrAGrantOutOfSight`, and the workspace in `BuildFoldersTest#aPinnedFolderRefusesWhatD249Says`) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A deny-listed file in a real `node_modules` or `target` folder, at any depth, is read and written by a child; one elsewhere in the same workspace is still hidden. Proof: `BuildFoldersTest#aDenyListedFileInABuildFolderIsVisibleAndOneElsewhereIsNot` |
| AC-02 | A child renames, removes, `chmod`s and remakes those folders and replaces a package folder in them; the hidden file's folders elsewhere still don't move, and the next run still hides it. Proof: `BuildFoldersTest#buildFoldersAreRenamedRemovedAndMadeAgain` |
| AC-03 | The walk, the bubblewrap arguments and the Seatbelt profile name nothing in a build folder; deny-listed files beside them, another spelling (`Target`), a plural (`targets`), a file named `target`, a folder `files.deny` names and a link named `target` are hidden and pinned as before; a workspace that is itself a target folder hides its files. Proof: `ChildSandboxTest#buildFoldersAreNeitherHiddenNorPinned`, `ChildSandboxTest#aWorkspaceNamedTargetHidesItsFiles` |
| AC-04 | A link named `target` or `node_modules` to a hidden file's folder or to `~/.ssh`, and links inside a build folder to hidden files, give nothing back; a hidden file copied, moved or hard-linked into a build folder shows nothing. Proof: `BuildFoldersTest#aLinkNamedLikeABuildFolderGivesNothingBack`, `BuildFoldersTest#aHiddenFileCopiedOrMovedIntoABuildFolderShowsNothing` |
| AC-05 | A background child that keeps renaming the build folders and swapping `target` for a link to the hidden file's folder while runs start: no run reads the file, and runs still start. Proof: `BuildFoldersTest#buildFoldersSwappedWhileRunsStartShowNothingHidden` |
| AC-06 | An unreadable build folder isn't hidden whole; another unreadable folder still is. Proof: `BuildFoldersTest#anUnreadableBuildFolderIsLeftAloneAndAnotherFolderIsHiddenWhole` |
| AC-07 | D-249's account of D-247's cost holds: `EBUSY` on Linux and `EPERM` on macOS for `mv` and `rmdir` of a pinned folder; `chmod` works on Linux and fails on macOS; the workspace doesn't move. Proof: `BuildFoldersTest#aPinnedFolderRefusesWhatD249Says` |
| AC-08 | The file policy still refuses calls by name for deny-listed files in build folders; such a file no longer keeps a folder from being deleted; a link, a folder reached through a link, another spelling, a missing folder, a denied folder above, `.git` above and a workspace named `target` give no exemption. Proof: `BuildFoldersPolicyTest#callsByNameStillRefuseThemButTheyDontKeepAFolder`, `#deniedFilesElsewhereStillKeepTheirFolder`, `#aLinkNamedLikeABuildFolderIsNone`, `#aDeniedFolderAboveOrAtABuildFolderStillKeepsIt`, `#aWorkspaceNamedTargetIsNoBuildFolder`, `#anotherSpellingIsNoBuildFolder`, `#theRuleOnPaths` |
| AC-09 | Through the api with an allow-all gate: `deleteFolder` removes `node_modules` and a folder holding `target` with deny-listed files, with checkpoints as in a session, and no event, `/diff` or `/undo` result names them or shows their text, while `/undo` brings them back; calls by name and deletes of folders holding deny-listed files elsewhere are refused; a build folder swapped for a link before the delete changes nothing there; listings and searches with rg and the Java search still leave the names out. Proof: `BuildFoldersApiTest#aBuildFolderHoldingDenyListedFilesIsDeleted`, `#deniedFilesElsewhereStayOutOfReach`, `#aBuildFolderSwappedForALinkAfterTheCheckLeadsNowhere`, `#searchesStillLeaveDenyListedNamesOut` |
| AC-10 | `product/decisions.md` has D-249 and Q260, with D-247 and D-041 marked amended; `docs/testing/threat-model.md` names the tests in T-10, T-20 and T-26, corrects F-15's macOS rule and adds F-23; the user guide and `docs/api.md` say it; `ThreatModelTest` and `ApiReferenceTest` pass |

## Out of scope

- Other build folder names (`build/`, `dist/`, `.gradle/`, `vendor/`): not asked for; `build/` and `dist/` also hold hand-written files in many projects.
- A setting to change the list.
- F-19 (children started before a deny-listed file existed).

## Open questions

| ID | Question | Answer |
| --- | --- | --- |
| Q-1 | Should a `files.deny` path glob that reaches into a build folder (`target/classes/**/*.key`) still hide those files there, and so pin `target` again? Today it hides nothing there; the walk doesn't enter build folders, which also saves walking `node_modules` before every child | Open, for the user |
| Q-2 | The file policy keeps refusing deny-listed files in build folders by name (only `deleteFolder` changed). Should `readFile` and the rest treat them as ordinary files too, as children do? | Open, for the user: this spec chose no (D-249, Rejected), since a copy a build makes outside JHarness would go straight to the model |

## Dependencies and assumptions

- Spec 177 (hiding deny-listed files), spec 210 (pins, D-247), spec 212 (opens that follow no link).
- No new dependency, binary or process type.
