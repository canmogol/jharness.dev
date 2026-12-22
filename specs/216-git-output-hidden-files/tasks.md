# Tasks 216 — Git output keeps hidden files out

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-21

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests first
- [x] T001 `HiddenGitOutputTest`: show, diff, renames, status, build folders, revs, `.jharness`, credential files, a repository above the workspace (AC-01–AC-09)
- [x] T002 [P] `GitOutputFilterTest`: glued warnings, cut listings, too many paths, a change during the diff, status rendering and quoting (AC-04, AC-06, AC-12)
- [x] T003 [P] `HomeCredentialsPolicyTest`, `HomeCredentialsApiTest` (AC-10, AC-11)
- [x] T004 [P] `ChildSandboxTest#aChildCantReachTheHomesCredentialFilesWhenTheWorkspaceIsTheHome`, `#aReplacedCredentialLinkLeavesWhatItLedToHidden` (AC-08, AC-09)

## Group 2 — Git output
- [x] T005 `GitOutputFilter`: status from `-z`, listings and `:(top,literal,exclude)` pathspecs, the second listing (AC-01–AC-05, AC-12)
- [x] T006 Rev checks: commits only, `REV:PATH` checked, folders from `ls-tree`, hashes refused (AC-06, AC-07)
- [x] T007 `GitOperations.run(req, hidden)`; `HostApi.git` and `readContext` pass the file policy's `hidden` (AC-01–AC-09, AC-11)

## Group 3 — Credential files
- [x] T008 `HiddenHome` from `ChildSandbox`; `FilePolicy.credential` in `guard`, `hidden`, `keepsFolder` (AC-10, AC-11)

## Group 4 — Docs and checks
- [x] T009 [P] Refusal messages that say what to give; `api.d.ts` left as it is, at the prompt's budget (AC-13)
- [x] T010 D-250, Q261; threat model (T-10, T-20, F-22, F-24); user guide; roadmap row (AC-13)
- [x] T011 `mvn verify` on `jharness-security`, `jharness-process`, `jharness-sandbox`, `jharness-agent`; `ThreatModelTest`, `ApiReferenceTest` (AC-01–AC-13)
- [x] T012 CI green

## Group 5 — Review fixes (PR #348)
- [x] T013 F1: submodule flags on show and diff, with the test first (AC-14)
- [x] T014 F2, F3: list the excluded selection before the output and refuse a hidden path still named (AC-14)
- [x] T015 F4: revs resolved to hashes once (AC-14)
- [x] T016 F5: hidden names out of commit, switch and pull output (AC-14)
- [x] T017 F6 and F-25: macOS check, threat model row; Q-1 and Q-2 answered (AC-13)

## Group 6 — Second review fixes (PR #348)
- [x] T018 F1, F2: separate streams, whole tokens as bytes, no edited output; deny globs across line breaks (AC-15)
- [x] T019 F3: pinned merge options (AC-15)
- [x] T020 F4 and (a): status from bytes; failed runs refused (AC-15)
- [x] T021 (b): events in the spec (AC-13)

## Group 7 — Third review fixes (PR #348)
- [x] T022 R3-F1: deny globs matched as strings with DOTALL, tested in a JVM with LC_ALL=C (AC-16)
- [x] T023 R3-F2: wide stats, shortened names dropped (AC-16)
- [x] T024 R3-F3: `ProcessRunnerSeparateTest` (AC-16)
- [x] T025 macOS run at 88d09743 by the lead: HiddenGitOutputTest 17, GitOutputFilterTest 14, ChildSandboxTest 63 (8 skipped), DenyListLineBreakTest 1, HomeCredentialsPolicyTest, HomeCredentialsApiTest and JharnessHomeApiTest, all passing; the reviewer's Mac run agrees (AC-01–AC-15)

## Group 8 — Fourth review fixes (PR #348)
- [x] T026 R4-F1: deny globs and names matched in Unicode NFC (AC-17)
- [x] T027 R4-F2: proxy password redacted from `runSeparate`'s standard output (AC-17)
- [x] T028 macOS run at a57c1bf1: HiddenGitOutputTest 20, ProcessRunnerSeparateTest 7, DenyListUnicodeTest 7, GitOutputFilterTest 14, ChildSandboxTest 63 (8 skipped), GitOperationsTest 10, the home and file policy tests, all passing; the NFD case fails there without the fix (AC-17)

## Group 9 — Fifth review fixes (PR #348)
- [x] T029 R5-F1: deny globs ignore case on macOS (AC-18)
- [x] T030 R5-F2: globs matched as written and in NFC (AC-18)
- [x] T031 macOS run: HiddenGitOutputTest 21 (the case test ran), DenyListCaseTest 4, DenyListUnicodeTest 8, ChildSandboxTest 63 (8 skipped), GitOutputFilterTest 14, ProcessRunnerSeparateTest 7, the policy, home and redaction tests, all passing; the case test fails there without the fix (AC-18)

## Group 10 — Sixth review fixes (PR #348)
- [x] T032 R6-F1: full case fold on macOS and the real form on disk in `hidden` (AC-19)
- [x] T033 macOS run: HiddenGitOutputTest 21 (the case test ran, with paßwords and conﬁg), DenyListCaseTest 6, FilePolicyTest 15, ChildSandboxTest 63 (8 skipped), the other review classes, all passing; the case test fails there without the fix (AC-19)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005, T007 |
| AC-02 | T001, T005, T007 |
| AC-03 | T001, T005 |
| AC-04 | T001, T002, T005 |
| AC-05 | T001, T005 |
| AC-06 | T001, T002, T006 |
| AC-07 | T001, T006 |
| AC-08 | T001, T004, T007 |
| AC-09 | T001, T004 |
| AC-10 | T003, T008 |
| AC-11 | T003, T007, T008 |
| AC-12 | T002, T005 |
| AC-13 | T009, T010, T011, T017 |
| AC-14 | T013, T014, T015, T016 |
| AC-15 | T018, T019, T020, T025 |
| AC-16 | T022, T023, T024 |
| AC-17 | T026, T027, T028 |
| AC-18 | T029, T030, T031 |
| AC-19 | T032, T033 |
