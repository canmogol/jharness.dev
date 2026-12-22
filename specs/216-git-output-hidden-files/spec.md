# Spec 216 — Git output keeps hidden files out

Status: Done · Phase: After v0.1 · Created: 2026-12-21 · Decision: D-250

## Summary

The file calls hide deny-listed files (D-041, D-249) and JHarness's own folder (D-248), but `api.git` read git's own
objects: `show` of a commit that touched `.env` printed its text, `diff` printed a changed `server.key`, `status` named
untracked `id_rsa`, and `diff` with `rev: "HEAD~1:.env..HEAD:.env"` or `show HEAD:.jharness/settings.json` printed a
hidden file outright (spec 212's open Q-1). With the home folder as the workspace, the home's credential files
(`~/.aws/credentials`, `~/.netrc`, `~/.config/gh/hosts.yml`, `~/.git-credentials`) were hidden from children but not from
the file calls at all. This spec makes git output hide exactly what the file calls hide, and the file calls hide the home's
credential files like the deny list (D-250, Q261).

## Roadmap items

- Git output keeps hidden files out: `api.git` show, diff, log and status leave out `~/.jharness` and deny-listed files (spec 212's Q-1); with the home as the workspace, home credential files (`~/.aws/credentials`, `~/.netrc`, `~/.config/gh/hosts.yml`, `~/.git-credentials`) are hidden like the deny list (spec 216, after spec 213)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | My repository tracks `.env.example` and once committed a key; `git show` and `git diff` through the agent show neither | Spec 212 Q-1 |
| — | I run JHarness in my home folder, which is a dotfiles repository; the agent can't read `~/.aws/credentials` or `~/.netrc`, by a file call or through git | The roadmap row |

## What was checked

| ID | Claim | Found |
| --- | --- | --- |
| R-1 | `api.git` status, diff and show print hidden files | Yes, all three, by name and text; `diff` of a blob range (`HEAD~1:.env..HEAD:.env`) and `show HEAD:.env` print the file |
| R-2 | `log` prints hidden files | No: it takes no patch or stat (built-in `medium` or `oneline` format); `log HEAD:.env` prints nothing. Commit messages are the user's text and stay |
| R-3 | With the home as the workspace, the file calls read `~/.netrc` | Yes: only `~/.jharness` was guarded; the home list (`ChildSandbox.HOME_HIDDEN`) was the OS sandbox's alone |
| R-4 | Children see those files with the home as the workspace | No: the home list is hidden from every child and its folders pinned (D-247); where a link such as `~/.aws -> ~/dotfiles/aws` led is hidden too, as the policy is made real at start, so a child that replaces the link exposes nothing (`ChildSandboxTest` below) |
| R-5 | Git children see the home's credential files | No: git reads deny-listed workspace files back (D-213), not the home list. In a home repository tracking them it sees empty stand-ins, so an unfiltered `diff` printed their committed text as removed lines |
| R-6 | Pathspecs can leave paths out | Yes, `:(top,literal,exclude)PATH`, but not under `--literal-pathspecs` (spec 015); `show` with a pathspec drops a commit whose only changes are left out, unless `--full-history --sparse` |

## Design

| Piece | What it does |
| --- | --- |
| Which paths | Each path git names is checked with the file policy's `hidden` (the same check listings and searches use): workspace-relative, or for a file of a repository above the workspace, absolute and by its repository path. So deny-listed files (in `node_modules` and `target` too, D-249), JHarness's folders and the home's credential files |
| `status` | Runs once with `-z`; each entry is checked and the porcelain v1 lines are written again from their bytes, quoted as git quotes them (a name that isn't UTF-8 too, review F4 of round 2). A rename or copy with one hidden side shows only the other side (`A` for the new name, `D` for a renamed-away source). No second run, so nothing changes in between |
| `diff`, `show` | First list the paths the command touches (`--name-only -z --no-renames`, both sides of a rename, `-m` for every parent of a merge); none hidden, the command runs as before. Otherwise it runs without `--literal-pathspecs`, the request's paths as `:(literal)PATH`, and `:(top,literal,exclude)PATH` for each hidden one; `show` adds `--full-history --sparse`, so a commit whose only changes are hidden keeps its header |
| Fails closed | Before the output run, the same selection with the exclusions is listed (`--name-only -z`); if it still names a hidden path, nothing runs and the call is refused. That catches an exclusion git doesn't match: a stored name that isn't UTF-8 (decoded here as U+FFFD, sent back as other bytes), or on macOS a decomposed name that `core.precomposeunicode` composes (review F2, F3). A `diff` of the working tree or the index lists once more after the output and refuses it if a hidden path changed in between |
| Fixed commits | Every rev is resolved to full hashes once (`rev-parse --verify X^{commit}`; a tag or `REV:PATH` to its object), and every run of the call uses the hashes, so a branch or HEAD moved meanwhile by another agent or a child changes nothing between the listing, the check and the output (review F4) |
| Submodules | `diff` and `show` run with `--ignore-submodules=all --submodule=short`, so a user's or repository's `diff.submodule=diff` prints no submodule's own files (review F1) |
| Commit, switch, pull | Their output names changed files, never their text: lines naming a hidden path are dropped (`create mode 100644 src/.env`, `M\t.env`, renames and stat lines, braces expanded); the fast-forward merges of `pull` and `switch` with `update` run with `--no-stat` (review F5) |
| `rev` | `diff` and `show` take commits: each side of a range (`A..B`, `A...B`) or one commit, with `^!`, `^@` or `^-N` (diff); checked with `rev-parse --verify X^{commit}`. A rev with `:` outside `@{...}` is refused (`HEAD:a..HEAD:b` would diff two files), except `show REV:PATH`, `:PATH` and `:N:PATH`, whose path is checked first (`./` and `../` from the workspace's place in the repository). A folder there is listed from `ls-tree` without hidden entries. A blob or tree by its hash, `HEAD^{tree}` and `:/text` are refused: their path is unknown. A tag shows if it points to a commit |
| Streams | Every git run of the filtered ops reads standard output apart from git's own messages (`ProcessRunner.runSeparate`, review F1 and F2 of round 2). Listings are parsed as bytes, one whole `-z` token at a time; a listing that can't be read whole, a hidden name that isn't UTF-8 (no exclusion can name it) and any token of the check listing that is hidden refuse the call. Patch, file and commit text is never edited: the result is git's standard output, or the call is refused. A run that fails is refused, with git's message only if no word of it is a hidden path (review (a)). On macOS git's messages about the files its child is refused (`.netrc: Operation not permitted`) stay on the error stream and are dropped |
| Pinned options | `--diff-merges=separate` in the `show` listing, `--diff-merges=dense-combined` in its output, `-c log.showRoot=true` and `-c diff.relative=false` on every run, whatever the user's or the repository's config says (review F3 of round 2) |
| Deny globs and line breaks | The JDK's glob matcher reads `**` as a regular expression whose `.` stops at a line terminator, so `vault/**` missed `vault/a\nb` in the file policy, listings and the OS sandbox's walk. `DenyList` now compiles each glob itself, as the JDK reads it on Linux and macOS (checked against the JDK's matcher), with `DOTALL`, and matches paths as strings, so no name has to be encodable in the file name encoding (`LC_ALL=C`, review R3-F1; a Native Image build reads the same encoding at run time, and nothing there builds a `Path` from a name either). A name is denied when the glob as written or in Unicode NFC matches the name as given or in NFC, on both systems, so `données/**` and `*.clé` match those names in decomposed form (NFD, as macOS and git with `core.precomposeunicode=false` give them) and the other way round; the JDK's macOS matcher used `CANON_EQ` for that, which has gaps (review R4-F1). Both forms count because NFC lengthens some characters (U+0958, U+0344, U+FB2A become two), so `secret-?.txt` still matches as the JDK's glob does (review R5-F2) |
| Case | On macOS a name is also denied when a glob matches it ignoring case (`CASE_INSENSITIVE` and `UNICODE_CASE`, one character to one), or when both are folded fully (lower then upper case, `Locale.ROOT`: `ß`, `ẞ` to `SS`, `ﬁ` to `FI`, `ﬆ` to `ST`, `ſ` to `S`), so index entries `.ENV` and `paßwords/x.txt` are hidden as `.env` and `passwords/x.txt` are (reviews R5-F1, R6-F1). `hidden` also checks the real form on disk of a workspace path that exists (or its deepest existing folder), links resolved and names as the file system spells them; a real form that can't be read for another reason than that it is missing hides the path. Linux keeps case. A case-sensitive APFS volume then hides more, which fails closed. Other equivalences a file system may apply to names (beyond case and Unicode normalization) are left to the file-hiding redesign. JHarness's folder and the home's credential files are compared ignoring case on both systems, as before (review R5-F1) |
| Proxy password | `runSeparate` redacts the proxy password from standard output as `run()` does, as it arrives and before the 1 MiB cap, in the result and in `process.completed` (T-34, D-025, review R4-F2) |
| Stats | `diff` and `show` take `--stat=4096,4096`, so git never shortens a name to `.../tail`; a commit, switch or pull line naming a shortened path is dropped (review R3-F2) |
| Limits | At most 1,000 hidden paths (256 KiB) left out of one call; a listing cut short (1 MiB) or timed out is refused. Every git run of a call shares the call's time |
| Unchanged | `log`, `branch`, `add`, `restore` and the network ops other than `pull`; the hardening prefix (spec 015) on every run; `diff.relative` is turned off for the filtered ops so paths come from the top |
| Credential files in the file policy | `HiddenHome.PATHS` (moved from `ChildSandbox.HOME_HIDDEN`, which now refers to it) under the session's and the user's home, and where the host's environment moves them (D-222), as written and where their links led when the policy was made, compared ignoring case as D-248 does. `read`, `write`, `stage`, `delete` refuse a path in one; `write`, `stage` and `delete` refuse a folder holding one (`git add .config`); `hidden` drops them from listings, searches, mentions and `readContext`; `keepsFolder` keeps a folder holding one from `deleteFolder`. One the environment names that is or holds the workspace or a home is skipped, as the OS sandbox skips it |
| OS sandbox | Unchanged; tests added for the four files with the home as the workspace, and for a replaced credential link |
| Events | No new action. The listing runs' `process.completed` events name hidden paths (names only); every output run's `process.started` arguments name the paths it leaves out (`:(top,literal,exclude)PATH`, names only), and its `process.completed` holds its error stream and standard output, the text the model gets. All in the user's own session log |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `show` of one commit, a root commit, a commit whose only change is hidden and a range, as patch and stat, names no deny-listed file (a user glob too) and shows no text of one; the commit header stays; no event holds the text. Proof: `HiddenGitOutputTest#showLeavesOutTheHiddenFilesACommitTouched` |
| AC-02 | `diff` of the working tree, the index, a commit, `..` and `...` ranges, stat and by folder leaves them out; only hidden changes give an empty diff. Proof: `HiddenGitOutputTest#diffLeavesOutChangedHiddenFiles` |
| AC-03 | A rename into a hidden name and out of one, staged and committed, in status, diff and show, names only the visible side; a visible rename stays a rename. Proof: `HiddenGitOutputTest#renamesInvolvingAHiddenFileShowOnlyTheVisibleSide` |
| AC-04 | `status` leaves out untracked, changed, deleted and folder-glob entries, and every other line is git's own (quoting of spaces, tabs, quotes and non-ASCII). Proof: `HiddenGitOutputTest#statusLeavesOutHiddenEntriesAndKeepsGitsLines`, `GitOutputFilterTest#statusRendersGitsLinesWithoutHiddenEntries`, `#aStatusCutShortDropsItsLastPartialEntry`, `#quotesAsGitDoes` |
| AC-05 | Deny-listed files in `target` and `node_modules` stay out of git output, as the file calls refuse them (D-249). Proof: `HiddenGitOutputTest#denyListedFilesInBuildFoldersStayOut` |
| AC-06 | Blob ranges, `REV:PATH` of hidden files and folders (`./`, `..`, `:0:`, `@{0}`), blobs and trees by hash, `^{tree}`, `:/text` and unknown revs are refused; `HEAD:` and a folder list without hidden entries; a visible file, a tag and `log` work. Proof: `HiddenGitOutputTest#revsThatReachHiddenFilesAreRefusedOrFiltered`, `GitOutputFilterTest#findsThePathColonOutsideReflogBraces` |
| AC-07 | In a repository at the home tracking `.jharness/` files, no git op names or shows them, in any case. Proof: `HiddenGitOutputTest#pathsInTheJharnessFolderStayOut` |
| AC-08 | In a repository at the home tracking the credential files, no git op names or shows them, while children see stand-ins; children can't read them or move their folders. Proof: `HiddenGitOutputTest#homeCredentialFilesStayOutOfGitOutput`, `ChildSandboxTest#aChildCantReachTheHomesCredentialFilesWhenTheWorkspaceIsTheHome` |
| AC-09 | A workspace inside a repository hides the repository's files above it too; a replaced credential link exposes nothing to later children. Proof: `HiddenGitOutputTest#aRepositoryAboveTheWorkspaceHidesItsFilesToo`, `ChildSandboxTest#aReplacedCredentialLinkLeavesWhatItLedToHidden` |
| AC-10 | The file policy refuses and hides the credential files with the home as the workspace, above it, mounted, through a link, in another case; a folder holding one can't be staged or deleted; a project's own `.netrc` is ordinary. Proof: `HomeCredentialsPolicyTest` |
| AC-11 | Through the api with an allow-all gate, for a home that is the workspace and its child: every file call, listing, search, `readContext` and git op refuses or leaves out the credential files, deny-listed files and `.jharness`, and no event of the reads holds their text. Proof: `HomeCredentialsApiTest#credentialFilesStayOutOfReachWhenTheWorkspaceIsTheHome`, `#credentialFilesStayOutOfReachWhenTheWorkspaceIsTheHomesParent` |
| AC-15 | A hidden name with a line break and ": " in it, patch, file and commit lines that mention `.env` with ": ", merges under any `log.diffMerges`, a failed run naming a hidden path, and status of a name that isn't UTF-8: nothing hidden shows, nothing else is dropped, status writes git's bytes. Proof: `HiddenGitOutputTest#aHiddenNameWithALineBreakIsCheckedWhole`, `#patchFileAndCommitTextIsNeverEdited`, `#aMergeIsFilteredWhateverLogDiffMergesSays`, `#statusWritesANameThatIsntUtf8AsGitDoes`, `GitOutputFilterTest#everyWholeTokenIsChecked`, `#patchAndFileTextIsNeverEdited`, `#aFailedRunIsRefused`, `DenyListLineBreakTest#namesWithLineBreaksAreMatched`, `ChildSandboxTest#aDenyListedNameWithALineBreakIsHidden` |
| AC-16 | Names with line breaks match with an ASCII file name encoding, the glob reading agrees with the JDK's, stats name paths whole, and `runSeparate` caps, times out, drains both streams, logs, cancels and refuses bad input. Proof: `DenyListLineBreakTest#namesWithLineBreaksAreMatchedWithAnAsciiFileNameEncoding`, `#theGlobReadingMatchesTheJdksMatcher`, `HiddenGitOutputTest#aStatNeverShortensANamePastADenyGlob`, `GitOperationsTest#everyCallCarriesTheHardeningPrefix`, `GitOutputFilterTest#commitSwitchAndPullLinesNamingHiddenFilesAreFound`, `ProcessRunnerSeparateTest` |
| AC-17 | A deny glob written in NFC or NFD, for a folder or a name, matches the name in the other form, in the file policy, the OS sandbox's walk and git output; `runSeparate` and the filtered git ops show `***` for the proxy password, and no event holds it. Proof: `DenyListUnicodeTest`, `HiddenGitOutputTest#denyGlobsMatchNamesWhateverTheirUnicodeNormalization`, `ProcessRunnerSeparateTest#theProxyPasswordIsRedactedFromStandardOutput`, `HiddenGitOutputTest#filteredOutputHidesTheProxyPassword` |
| AC-18 | On macOS an index entry spelled in another case (`.ENV`, `VAULT/...`, `.JHARNESS/...`, `.NETRC`) stays out of status, diff and show; the deny list ignores case on macOS only; a glob with a composition exclusion matches the name as written. Proof: `DenyListCaseTest`, `DenyListUnicodeTest#compositionExclusionsMatchAsWritten`, `HiddenGitOutputTest#anotherSpellingOfAHiddenFileStaysOutOnMacOs` |
| AC-19 | On macOS `paßwords/x.txt`, `paẞwords`, `conﬁg/`, `*.liﬆ` and `ſecret` are denied by `passwords/**`, `config/**`, `*.list` and `secret*` and the other way round, glob syntax surviving the fold; `hidden` checks a path's real form on disk and fails closed when it can't be read. Proof: `DenyListCaseTest#ignoringCaseFoldsCharactersThatBecomeSeveral`, `#theFoldKeepsGlobSyntax`, `FilePolicyTest#hiddenChecksThePathsRealFormOnDisk`, `HiddenGitOutputTest#anotherSpellingOfAHiddenFileStaysOutOnMacOs` |
| AC-14 | A submodule's inner diff with `diff.submodule=diff`, a hidden file under a folder whose name isn't UTF-8 or is decomposed, a rev that could move between runs, and commit and switch output naming hidden files: none shows a hidden file's name or text; the runs that print use hashes. Proof: `HiddenGitOutputTest#aSubmodulesInnerDiffShowsNothing`, `#aHiddenFileUnderANameThatDoesntRoundTripShowsNothing`, `#everyRunOfACallReadsTheSameCommits`, `#commitAndSwitchNameNoHiddenFile`, `GitOutputFilterTest#revsAreResolvedOnceForEveryRun`, `#anExclusionGitDoesntMatchRefusesTheOutput`, `#commitSwitchAndPullLinesNamingHiddenFilesAreFound` |
| AC-12 | Hidden paths left out with git's own output, a listing cut short, too many hidden paths and a hidden file changed during a diff don't leak. Proof: `GitOutputFilterTest#hiddenPathsAreLeftOutAndTheOutputIsGitsOwn`, `#aListingCutShortIsRefused`, `#tooManyHiddenPathsAreRefused`, `#aHiddenFileChangedWhileTheDiffRanFailsIt`, `#hiddenPathsAreLeftOutAndTheOutputIsGitsOwn` |
| AC-13 | `product/decisions.md` has D-250 and Q261; `docs/testing/threat-model.md` names the tests in T-10, T-20 and F-22 and adds F-24 and F-25; the user guide says it; `api.d.ts` is unchanged (the system prompt is at its size budget, `SystemPromptTest`, `SkillsTest`), and refusals say what to give instead; `ThreatModelTest` passes |

## Covered and not covered

| Case | Covered |
| --- | --- |
| `status`, `diff`, `show` names and text | Yes |
| `log` | Prints no file names or text; commit messages naming a file stay |
| Git's own messages naming a hidden path (an error) | Not filtered: an error names at most a path |
| Events | The listing runs' output and the output runs' arguments name hidden paths, never their text |
| A hidden file changed between the listing and a diff of the working tree | Refused by the listing after the output; one changed and changed back in between is not caught (children can't write hidden files; only the user can), and the output run's own `process.completed` event would hold it |
| A child that runs git itself (a script in a trusted project: `git show HEAD~1:.env`) | No: children read `.git` (D-213), accepted risk F-25 |
| Instruction files and `FolderInstructions` | Build their own policy per read, so a credential link replaced mid-session is judged as it is then |

## Out of scope

- Spec 212's other leftovers (D-248, F-22): `api.stat`, `deleteFolder`'s emptied folders, `@` mentions, instruction reads and the Java search use the checked path.
- Staging a folder that holds a deny-listed file (`git add src` with `src/.env`): unchanged, git stages it (spec 114).

## Open questions

| ID | Question | Answer |
| --- | --- | --- |
| Q-1 | Should `log` leave out commits whose only changes are hidden files? | No: keep them listed (the user, 2026-12-21) |
| Q-2 | In a home repository tracking credential files, git sees empty stand-ins, so `status` would count them as changed and `git add` of a folder holding one is refused. Should git read them back, as it reads deny-listed workspace files? | No: tracked home credential files stay unreadable to git (the user, 2026-12-21) |

## Dependencies and assumptions

- Spec 015 (git hardening), 177 and 186 (home list), 210 (pins), 212 (JHarness folder), 213 (build folders).
- git 2.39 or later (pathspec magic, `--sparse`, quoted spaces in status). No new dependency, binary or process type.
