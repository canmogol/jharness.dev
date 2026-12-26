# Tasks 235 — Git's words

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-26

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — One line
- [ ] T001 Tests first, run red: folders left with `..`, escapes and both sides of a rename, carriage returns, color codes, brackets, ends of sentences, names with many spaces, `.git/modules` and `.git/worktrees` (AC-03, AC-04, AC-05)
- [ ] T002 Tests first, run red: ordinary messages of every network operation, with the default and a wide deny list (AC-08)
- [ ] T003 Test first, run red: very long names and lines; times of the slowest texts written down (AC-07)
- [ ] T004 The check of a line: quotes without a regular expression, `filesNamed`, more ends of names, what isn't a file name, bounds (AC-03, AC-04, AC-05, AC-07, AC-08)

## Group 2 — Every place
- [ ] T005 Tests first, run red: failed `status`, `diff`, `show`, `add` and `restore`, a repository above the workspace, text over the limits (AC-02, AC-06)
- [ ] T006 One path check and one `message` in `GitOutputFilter`; `failed`'s rule, `namesHidden`, `QUOTED`, `namesHiddenFile` and the check in `GitWorkFiles` go (AC-02, AC-06, AC-10)
- [ ] T007 Tests first, run red: `clone`, `fetch` and `push` against the test server, with its hooks' and its error's text, and a checkout that fails in a clone (AC-01)
- [ ] T008 The results of `clone`, `fetch` and `push` go through the check, `clone`'s from the new folder too; the sign-in hint still comes (AC-01, AC-08)
- [ ] T009 [P] Test first, run red: the line about a lock file and a remote whose address is a path; then the fix (AC-05, AC-09)

## Group 3 — Docs and checks
- [ ] T010 Probes in the canary leak test, run red against the old check (AC-11)
- [ ] T011 User guide, threat model, `docs/testing/`, roadmap (AC-01 to AC-11)
- [ ] T012 Full verify and the static checks on Linux (AC-01 to AC-11)
- [ ] T013 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T007, T008 |
| AC-02 | T005, T006 |
| AC-03 | T001, T004 |
| AC-04 | T001, T004 |
| AC-05 | T001, T004, T009 |
| AC-06 | T005, T006 |
| AC-07 | T003, T004 |
| AC-08 | T002, T004, T008 |
| AC-09 | T009 |
| AC-10 | T006 |
| AC-11 | T010 |
