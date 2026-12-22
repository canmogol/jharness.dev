# Spec 217 — Build folders fully open to the agent

Status: Done · Phase: After v0.1 · Created: 2026-12-22 · Decision: D-251

## Summary

Spec 213 (D-249) made deny-listed files in a real `node_modules` or `target` folder ordinary files to every child, but kept
the agent's own calls refusing them by name (spec 213 Q-2). So a test key in an npm package
(`node_modules/x/test/server.key`) or a `.env` copied into `target/classes/` could be read by `npm test` but not by
`api.readFile`, listings and searches left it out, and since spec 216 git output did too. The user decided on 2026-12-21
to overturn that default: inside a real build folder the agent's calls work on those files, and listings, searches and
git output show them, as children already may (D-251, amends D-249; Q262). Spec 213's Q-1 stays: a deny pattern that
reaches into a build folder hides nothing there. JHarness's folder (D-248) and the home's credential files (D-250) stay
hidden everywhere, build folders included.

## Roadmap items

- Build folders fully open to the agent: inside a real `node_modules` or `target` folder the api reads, writes, edits, moves and deletes deny-listed files, and listings, searches and git output show them, as children already may (user, 2026-12-21, overturning spec 213's Q-2 default; amends D-249); a deny pattern reaching into a build folder still hides nothing there (Q-1 kept); `~/.jharness` and home credential files stay hidden (spec 217, after spec 216)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The agent reads `node_modules/x/test/server.key` and `target/classes/.env` to see why a test fails, as `npm test` can | The user, 2026-12-21 |
| — | My `.env` and keys elsewhere, `~/.jharness` and `~/.aws/credentials` stay hidden, whatever a link, `..` or another spelling says | This spec |

## Design

| Piece | What it does |
| --- | --- |
| Which folders | As D-249: a folder named exactly `node_modules` or `target` inside the workspace, real (through no link from the workspace root), by its stored name (`DenyList.buildFolder`, moved from `FilePolicy`). The workspace itself, folders above it, mounts and a folder the deny list names (or one below it) never count. A build folder that doesn't exist yet is none, so a write into it is refused until it exists |
| Calls by name | `FilePolicy.read`, `write`, `stage` and `delete` (so `readFile`, `readBytes`, `stat`, `writeFile`, `editFile`, `moveFile`, `deleteFile`, `deleteFolder`, git paths, mentions, instruction files, `api.code` edits) refuse a deny-listed workspace path only when `DenyList.deniedInWorkspace` denies it in both its forms: where it really is (links resolved, names as stored, `Workspace.resolve`) and as given (`.` and empty parts dropped, the workspace root stripped), when the two differ. So `..` anywhere in the given path, a link on the way (named like a build folder or leading into one) and another spelling (`TARGET` for `target` on macOS) give no exemption; `./target/x.key` and the absolute path do |
| `hidden` | A workspace-relative result path is hidden by `deniedInWorkspace` as given and, as since spec 216, by its real form on disk; an absolute one gets no exemption. Listings, searches, mentions, `readContext`, `deleteFolder`'s naming and git output use it, so they show those files; `deleteFolder` now names them and saves them for `/undo` like any other file |
| Searches | `Search.inBuildFolder`: a search or listing whose folder is a build folder or lies in one leaves nothing below it out: the Java search skips no deny-listed name there, and rg gets no `-g !GLOB` exclusions. The folder is judged as given too, as a call's path is (review F5, `FilePolicy.givenInBuildFolder`): with `..`, through a link or in another spelling the search still runs but leaves deny-listed files out, like any search elsewhere; the engine checks the real folder again when it runs. The searches' ordinary rules still apply in a build folder (review F1): both engines skip dotfiles (`target/classes/.env`) and rg skips files `.gitignore` names, unless rg gets a `glob` that matches them; the Java search never shows a dotfile and reads no `.gitignore`. A search from above a build folder leaves out what the deny list matches as before, with the difference under "Covered and not covered" (review F4): rg can't express "except under `target`" in its globs, and a second run per search is the cost D-215 removed. The user guide says to search the folder itself; `api.d.ts` is unchanged, as a line there takes the system prompt over its budget (`SystemPromptTest`, `SkillsTest`, as in spec 216) |
| rg without exclusions | Runs with `Grants.NONE`, so the OS sandbox's walk hides deny-listed files elsewhere, as for every other child; decided once per search, for its arguments and its grants alike. If a child swaps the folder, or one above it, for a link to a hidden file's folder after the check, rg (which follows a link given as its path) reads empty stand-ins on Linux and is refused on macOS. Other searches keep D-215's grant and no walk |
| Still hidden | `~/.jharness` (D-248) and the home's credential files (D-250) wherever they lie, build folders included; deny-listed files beside a build folder; a folder the deny list names (`target`, `node_modules/**`, `vault` above a `target`), whole |
| Q-1 kept | `deniedInWorkspace` looks at the build folder and the folders above it only, so `target/*.key` hides nothing in `target` |
| Spec 056's `.git` rule | Unchanged: `deleteFile` and `deleteFolder` still refuse a path in any `.git` folder (`node_modules/x/.git/config`); reading and writing one in a build folder works, as git's own runs ignore nested repositories (`--ignore-submodules=all`, `submodule.recurse=false`) |
| Matching cost | `deniedInWorkspace` asks the file system about a build folder only when the answer can change: for a path the deny list denies as written, or one below a denied folder |
| OS sandbox | Unchanged (D-249) |
| Events | No new action. Deny-listed files in build folders now appear in events like any other file (`file.changed` diffs, `checkpoint.saved`, `folder.deleted`, rg's and git's `process.completed`) |

### Why each risk is closed

| Risk | Why it can't happen |
| --- | --- |
| A link named `target` to a hidden file's folder, or `lnk/target/x.key` through a link | The given form's folder isn't real (`buildFolder` follows no link) and the real form isn't in a build folder: refused and hidden. `BuildFoldersPolicyTest#aPathThatOnlyLooksInsideABuildFolderGetsNone` |
| A link inside a build folder to a hidden file or folder | The real form lies outside the build folder: refused and hidden; the open follows no link anyway. Same test |
| `..` through a build folder | No exemption for a given path with `..`. Same test |
| `TARGET` on macOS, or `target` given for a folder stored as `Target` | The stored name decides, as the walk's: another spelling is refused. `#anotherSpellingIsNoBuildFolder`, `#anotherSpellingOfARealBuildFolderGetsNone` (macOS) |
| A build folder swapped for a link between the check and a read, write, edit or delete | Files are opened from the workspace root through no link (spec 212 R4). `BuildFoldersApiTest#aBuildFolderSwappedForALinkBeforeAReadOrWriteLeadsNowhere`, `#aBuildFolderSwappedForALinkAfterTheCheckLeadsNowhere` |
| The same swap before an rg search without exclusions | rg runs in the OS sandbox with the walk, which hides deny-listed files outside build folders. `BuildFoldersSearchTest#aBuildFolderSwappedForALinkBeforeRgRunsShowsNothingHidden` (fails with D-215's grant) |
| The same swap before git output | git doesn't follow a link for a tracked path, and `hidden` judges the link as no build folder. `HiddenGitOutputTest#denyListedFilesInBuildFoldersShow` |
| `~/.jharness` or a credential file inside a build folder | `guard` and `hidden` check them before the deny list, whatever the folder. `#jharnessFolderAndCredentialFilesStayHiddenInABuildFolder` |
| The agent moves a key out of a build folder to a deny-listed name elsewhere, or a hidden file in | `moveFile` is `delete(from)` and `write(to)`: either side outside a build folder is refused. `BuildFoldersApiTest#deniedFilesElsewhereStayOutOfReach` |
| A child that started before a hidden file existed (F-19) renames its folder to `target` | That child can already read and print the file (F-19); the agent reading it too exposes nothing more |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `read`, `write`, `stage` and `delete` accept a deny-listed file in a real build folder, at any depth, as given relative, with `./`, `//` or absolute; it keeps no folder and isn't hidden; a build folder that doesn't exist is none. Proof: `BuildFoldersPolicyTest#callsByNameWorkOnThemAndTheyKeepNoFolder` |
| AC-02 | Deny-listed files elsewhere stay refused and hidden, and keep their folder; a move into a deny-listed name elsewhere is refused. Proof: `BuildFoldersPolicyTest#deniedFilesElsewhereStayRefused`, `#deniedFilesElsewhereStillKeepTheirFolder`, `BuildFoldersApiTest#deniedFilesElsewhereStayOutOfReach` |
| AC-03 | A link named like a build folder, a link on the way to one, a link inside one, `..` anywhere and an absolute path through a link get no exemption. Proof: `BuildFoldersPolicyTest#aPathThatOnlyLooksInsideABuildFolderGetsNone`, `#aLinkNamedLikeABuildFolderIsNone`, `BuildFoldersApiTest#deniedFilesElsewhereStayOutOfReach` |
| AC-04 | `~/.jharness` and the home's credential files in a build folder stay refused and hidden; a folder holding them isn't deleted. Proof: `BuildFoldersPolicyTest#jharnessFolderAndCredentialFilesStayHiddenInABuildFolder` |
| AC-05 | Another spelling of a build folder gets no exemption, on Linux and on macOS (`TARGET` for a real `target`, `target` for a stored `Target`). Proof: `BuildFoldersPolicyTest#anotherSpellingIsNoBuildFolder`, `#anotherSpellingOfARealBuildFolderGetsNone`, run on Linux and macOS |
| AC-06 | Listings and searches whose folder is a build folder or lies in one, as given and where it really is, show its deny-listed files with rg and the Java search, dotfiles only with rg and a glob that matches them; from above it and elsewhere they stay out; rg there runs without exclusions and with the walk, elsewhere as before. Proof: `BuildFoldersSearchTest#aSearchInABuildFolderShowsItsDenyListedFiles`, `#ripgrepInABuildFolderRunsWithoutExclusionsAndWithTheWalk`, `BuildFoldersApiTest#searchesInABuildFolderShowItsDenyListedFiles`, `#aSearchFolderThatOnlyLeadsToABuildFolderShowsNoDenyListedFile`, `BuildFoldersPolicyTest#theRuleForSearchFolders`, `#aPathThatOnlyLooksInsideABuildFolderGetsNone` |
| AC-07 | A build folder swapped for a link to a hidden file's folder after the check shows nothing hidden to a read, a write, an edit, a delete, a folder delete or an rg search. Proof: `BuildFoldersApiTest#aBuildFolderSwappedForALinkBeforeAReadOrWriteLeadsNowhere`, `#aBuildFolderSwappedForALinkAfterTheCheckLeadsNowhere`, `BuildFoldersSearchTest#aBuildFolderSwappedForALinkBeforeRgRunsShowsNothingHidden` |
| AC-08 | `api.git` status, diff, stat, show and `show REV:PATH` show deny-listed files in build folders, text included; ones beside them, in a denied folder above a `target`, and behind a link named `target` stay out. Proof: `HiddenGitOutputTest#denyListedFilesInBuildFoldersShow` |
| AC-09 | Through the api with an allow-all gate: `readFile`, `readBytes`, `stat`, `writeFile`, `editFile`, `moveFile` and `deleteFile` work in build folders; `deleteFolder` names the deny-listed files it deletes and `/undo` brings them back. Proof: `BuildFoldersApiTest#callsByNameWorkInABuildFolderAndItsFolderIsDeleted` |
| AC-10 | Q-1 holds: a glob reaching into a build folder hides nothing there, while a folder the deny list names at or above one stays denied; the rule asks the file system only when the answer can change. Proof: `BuildFoldersPolicyTest#aDeniedFolderAboveOrAtABuildFolderStillKeepsIt`, `#theRuleOnPaths` |
| AC-11 | `product/decisions.md` has D-251 and Q262, with D-249 and D-250 marked amended; `docs/testing/threat-model.md` names the tests in T-10 and T-26 and updates F-22, F-23 and F-24; the user guide says it; `api.d.ts` is unchanged (the system prompt is at its budget); `ThreatModelTest`, `ApiReferenceTest`, `SystemPromptTest` and `SkillsTest` pass |

## Covered and not covered

| Case | Covered |
| --- | --- |
| Calls by name, listings, searches in a build folder, git output, mentions | Yes |
| A search from above a build folder | No: files in it that the deny list matches stay out of that search; search the folder itself. One difference between the engines (review F4): rg takes a `files.deny` or built-in glob with a slash (`vault/**`, `.git/**`) from the workspace's root only, while the deny list matches it at any depth, and `hidden` no longer drops the rest in a build folder. So rg shows `target/vault/v.txt` (and, with a glob that brings dotfiles in, `node_modules/x/.git/config`) from above, the Java search doesn't. Only files the agent may read by name show. `BuildFoldersSearchTest#aFolderGlobFromAboveABuildFolderDiffersBetweenTheEngines` |
| Dotfiles and ignored files in a build folder | By name, yes. In listings and searches the ordinary rules apply (review F1), see Searches above |
| A deny-listed link that leads into a build folder (`certs/prod.key` to `../target/prod.key`) | No, a known limit (review F2): the OS sandbox's walk hides a deny-listed link where it leads (D-249, unchanged), so every child, rg in the build folder included, sees that file hidden, and the folders on the way to it, the build folder too, are held in place while a child runs. `api.readFile` and the Java search still show it; rg's grep leaves it out without saying so. Nothing hidden shows. `BuildFoldersSearchTest#ripgrepMissesABuildFolderFileThatADenyListedLinkLeadsTo` |
| rg in a build folder of a very large workspace | It runs with the walk (review F3): each such search lists the whole workspace first, and fails, as every build does, when more than 2,000 deny-listed paths outside build folders (with the folders held in place) would have to be hidden. It fails closed; narrow `files.deny`, or read files by name |
| The Java search (no rg) when a folder is swapped for a link while it runs | No, as for every Java search (F-22): it reads by path on the host. rg searches aren't affected |
| `api.stat` of a path swapped meanwhile | As before (F-22) |
| Mounts, grants, the workspace itself | No exemption, as D-249 |

## Out of scope

- Other build folder names, and a setting for the list (as spec 213).
- A second rg run so searches from above a build folder show its deny-listed files.
- F-19 (children started before a deny-listed file existed).

## Open questions

| ID | Question | Answer |
| --- | --- | --- |
| Q-1 | Spec 213 Q-2: should `readFile` and the rest treat deny-listed files in build folders as ordinary files, as children do? | Yes, and listings, searches and git output show them (the user, 2026-12-21; D-251) |
| Q-2 | Spec 213 Q-1: should a deny glob that reaches into a build folder hide files there? | No, kept: it hides nothing there (the user, 2026-12-21) |

## Dependencies and assumptions

- Specs 177, 210, 212, 213 (D-249) and 216 (D-250).
- No new dependency, binary or process type.
