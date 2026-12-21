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
| AC-13 | T009, T010, T011 |
