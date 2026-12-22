# Plan 216 — Git output keeps hidden files out

Spec: `spec.md` · Status: Done (D-250) · Created: 2026-12-21

## Approach

- Read specs 212 and 213, D-247 to D-249, gaps F-15, F-22 and F-23, `GitOperations`, `HostApi.git`, `FilePolicy`,
  `DenyList` and `ChildSandbox` (home list, `forSession`, `real`, pins).
- Probe git 2.53 by hand: pathspec magic with and without `--literal-pathspecs`, `show` with excludes, blob ranges, status
  `-z` and its quoting.
- Check every path git names with the file policy's own `hidden`, rather than turn the deny list's globs into git
  pathspecs: one rule, the same results as the file calls.
- Tests through real git in the real OS sandbox, the policy and the api; unit tests with git output written by hand for
  what real git rarely prints.

## Design

| Piece | Where |
| --- | --- |
| The filter | `GitOutputFilter` (new, `jharness-process`): status rendering and quoting, listings, exclusions, rev checks, `REV:PATH`, tree listings |
| Wiring | `GitOperations.run(req, hidden)`, `filtered` (one filter-driver query, `diff.relative=false`, the call's deadline), `HARDENING_MAGIC`; `HostApi.git` and `readContext` pass `s.files()::hidden` |
| The home list | `HiddenHome` (new, `jharness-security`): `PATHS`, `envHidden`, `HOST_ENV`, moved from `ChildSandbox`, which keeps `HOME_HIDDEN`, `envHidden` and `HOST_ENV_HIDDEN` as references |
| File policy | `FilePolicy.credentials` (made once per policy), `credential(path, holding)`; `guard`, `hidden` and `keepsFolder` use it |
| Model-facing docs | None: a line in `api.d.ts` took the system prompt over its budget (`SystemPromptTest`, `SkillsTest`), so the refusals name what to give instead (`REV:PATH`, commits) |
| Tests | `HiddenGitOutputTest`, `GitOutputFilterTest`, `HomeCredentialsPolicyTest`, `HomeCredentialsApiTest` (new); `ChildSandboxTest` (two tests) |
| Docs | `product/decisions.md` (D-250, Q261), `docs/testing/threat-model.md` (T-10, T-20, F-22, F-24), `docs/user-guide.md`, `product/roadmap.md` |

### Rejected alternatives

| Option | Why not |
| --- | --- |
| Deny globs as `:(exclude,glob)` pathspecs, one run | Java's glob and git's wildmatch differ (`{a,b}`, `**` inside a name); a pattern read differently leaks. JHarness's folders and credential files are absolute paths, and build folders aren't globs either |
| Filter the patch text after git prints it | `diff --git` headers are ambiguous with spaces, `--stat` cuts long names (`.../x.key`), and a missed header leaks the text |
| Refuse `diff` and `show` when any hidden path is touched | Most repositories track `.env.example`; every diff would fail |
| Status in two runs (list, then the plain output) | A file made in between would be named; one `-z` run is checked whole |
| Hide where credential links lead in `ChildSandbox.Policy.forSession` | Not needed: `ChildSandbox.detect` already makes the policy's hidden paths real at start (`aReplacedCredentialLinkLeavesWhatItLedToHidden` passes on master's sandbox code) |

## Regression runs

| Run | Result |
| --- | --- |
| `HiddenGitOutputTest` with `run(req)` (no filter), Linux | `show HEAD~1` prints `SECRET-ENV-2` (asserted as the control in AC-01); the rest fail the same way |
| `HomeCredentialsPolicyTest` on master's `FilePolicy` | `read .aws/credentials` is allowed with the home as the workspace |
| `ChildSandboxTest#aReplacedCredentialLinkLeavesWhatItLedToHidden` on master's `ChildSandbox` | Passes: the gap suspected (R-4) wasn't there |

## Review of PR #348

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| F1 | `show` and `diff` run with `--ignore-submodules=all --submodule=short` | `HiddenGitOutputTest#aSubmodulesInnerDiffShowsNothing` |
| F2, F3 | Before the output run, the selection with its exclusions is listed and the call refused if it still names a hidden path | `HiddenGitOutputTest#aHiddenFileUnderANameThatDoesntRoundTripShowsNothing`, `GitOutputFilterTest#anExclusionGitDoesntMatchRefusesTheOutput` |
| F4 | Revs resolved to full hashes once, used by every run | `HiddenGitOutputTest#everyRunOfACallReadsTheSameCommits`, `GitOutputFilterTest#revsAreResolvedOnceForEveryRun` |
| F5 | Lines naming hidden paths dropped from commit, switch and pull output; `--no-stat` on their fast-forward merges | `HiddenGitOutputTest#commitAndSwitchNameNoHiddenFile`, `GitOutputFilterTest#commitSwitchAndPullLinesNamingHiddenFilesAreFound` |
| F6 | The macOS check ticked with the lead's run | — |
| Outside the diff | Children read `.git` (D-213): accepted risk F-25 in the threat model | — |

Second review, at `ecec8386`:

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| F1 | git's standard output read apart from its messages (`ProcessRunner.runSeparate`); every whole `-z` token checked as bytes; deny globs match names with line breaks | `HiddenGitOutputTest#aHiddenNameWithALineBreakIsCheckedWhole`, `GitOutputFilterTest#everyWholeTokenIsChecked`, `DenyListLineBreakTest#namesWithLineBreaksAreMatched` |
| F2 | The message scrub over output removed: the result is git's standard output, or the call is refused | `HiddenGitOutputTest#patchFileAndCommitTextIsNeverEdited`, `GitOutputFilterTest#patchAndFileTextIsNeverEdited` |
| F3 | `--diff-merges=separate` in the show listing, `dense-combined` in its output, `log.showRoot=true` | `HiddenGitOutputTest#aMergeIsFilteredWhateverLogDiffMergesSays` |
| F4 | status quotes names from git's bytes | `HiddenGitOutputTest#statusWritesANameThatIsntUtf8AsGitDoes`, `GitOutputFilterTest#quotesAsGitDoes` |
| (a) | A failed listing or output run is refused, git's message only if no word of it is hidden | `GitOutputFilterTest#aFailedRunIsRefused` |
| (b) | The spec says the output runs' arguments name the excluded paths | — |

Third review, at `88d09743`:

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| R3-F1 | `DenyList` compiles its globs itself with `DOTALL` and matches strings; no `Path` from a substituted name | `DenyListLineBreakTest#namesWithLineBreaksAreMatchedWithAnAsciiFileNameEncoding` (a second JVM with `LC_ALL=C`: `InvalidPathException` before); `#theGlobReadingMatchesTheJdksMatcher` |
| R3-F2 | `--stat=4096,4096` on diff and show; shortened names dropped from commit, switch and pull output | `HiddenGitOutputTest#aStatNeverShortensANamePastADenyGlob`, `GitOutputFilterTest#commitSwitchAndPullLinesNamingHiddenFilesAreFound`, `GitOperationsTest#everyCallCarriesTheHardeningPrefix` |
| R3-F3 | Direct tests of `runSeparate` | `ProcessRunnerSeparateTest` (new code under test, so they pass on it; each covers one listed behaviour) |

Fourth review, at `f0a5fc69`:

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| R4-F1 | `DenyList` puts each glob and each name in Unicode NFC before matching, in every match it makes | `DenyListUnicodeTest` (NFC globs against NFD names and the reverse, folder and name globs), `HiddenGitOutputTest#denyGlobsMatchNamesWhateverTheirUnicodeNormalization` |
| R4-F2 | `runSeparate` redacts the proxy password from standard output as it arrives, before the cap, as `run()` does | `ProcessRunnerSeparateTest#theProxyPasswordIsRedactedFromStandardOutput`, `HiddenGitOutputTest#filteredOutputHidesTheProxyPassword` |

Fifth review, at `eb18b65d`:

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| R5-F1 | On macOS `DenyList` compiles its globs with `CASE_INSENSITIVE` and `UNICODE_CASE`, as its file system ignores case; Linux keeps case | `DenyListCaseTest` (the mode forced, so it runs on Linux), `HiddenGitOutputTest#anotherSpellingOfAHiddenFileStaysOutOnMacOs` (macOS only) |
| R5-F2 | Each glob compiled as written and in NFC; a name matches as given or in NFC | `DenyListUnicodeTest#compositionExclusionsMatchAsWritten` (U+0958, U+0344, U+FB2A) |

Sixth review, at `1aed93c4`:

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| R6-F1 | On macOS globs and names also compared folded fully (lower then upper case), on top of the forms as written and in NFC; `FilePolicy.hidden` also checks a path's real form on disk, failing closed | `DenyListCaseTest#ignoringCaseFoldsCharactersThatBecomeSeveral`, `#theFoldKeepsGlobSyntax`, `FilePolicyTest#hiddenChecksThePathsRealFormOnDisk`, `HiddenGitOutputTest#anotherSpellingOfAHiddenFileStaysOutOnMacOs` (`paßwords`, `conﬁg`) |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary, process type or runtime | Yes |
| II Host owns side effects | Host code only; git still runs through `ProcessRunner` | Yes |
| III Untrusted | No isolate, policy, engine or context change; no limit removed; new caps on the paths one call leaves out | Yes |
| IV No shell | Typed argv only; new git runs (`rev-parse`, `cat-file -t`, `ls-tree -z`, listings) carry the hardening prefix; the exclusions run without `--literal-pathspecs`, with every path of the request `:(literal)` | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Stricter: git output and file calls hide more; a failure to check refuses the output | Yes |
| VIII Events | No new action; `api.call` and `process.*` as before; listing events name hidden paths, never their text | Yes |
| IX Native first | No dependency, no reflection | Yes |
| X Tested | Every leak closed has a test through real git, the policy or the api | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Checks

- [x] `mvn -B -ntp -pl jharness-security,jharness-process,jharness-sandbox,jharness-agent -am verify`
- [x] `ThreatModelTest`, `ApiReferenceTest`, `SystemPromptTest`, `SkillsTest`
- [x] macOS: `HiddenGitOutputTest` 9, `GitOutputFilterTest` 9, `ChildSandboxTest` 62 (8 skipped), `HomeCredentialsPolicyTest` 4, `HomeCredentialsApiTest` 2, `JharnessHomeApiTest` 3, all passing (the lead, on the Mac, at `d595a4aa`; to run again after the second review's fixes)
- [x] CI green
