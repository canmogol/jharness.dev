# Tasks 233 — Hidden names in messages

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-25

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 Refusals of `api.git`: a hidden and an ordinary path, a name with a line break, a check that fails; run red (AC-01, AC-02, AC-03)
- [x] T002 [P] The event of `rg`: hidden and ordinary results, a mount, an error, a stopped search; run red (AC-04, AC-05)
- [x] T003 [P] Globs with many groups and stars, within a time limit; run red (AC-06)
- [x] T004 [P] Probes in the canary leak test; run red (AC-08)

## Group 2 — Fixes
- [x] T005 Messages of git operations ask the file policy (AC-01, AC-02, AC-03)
- [x] T006 The output of `rg` goes through the file policy before its event (AC-04, AC-05)
- [x] T007 The matcher for deny globs, compared with the JDK's (AC-06, AC-07)

## Group 3 — Docs and checks
- [x] T008 `docs/testing/`, roadmap (AC-08)
- [x] T009 Full verify and the static checks on Linux; the canary leak test on macOS (AC-01 to AC-08)
- [ ] T010 CI green

## Group 4 — Review findings
- [x] T011 git's words go through the file policy at one place for every public call, an absolute path in them too; failed `log`, `branch` and `status` as well; run red (AC-03)
- [x] T012 Names in front of `.git`, in `.git/modules` and out of `.git` again are checked, and `.git/config` still shows; run red (AC-03)
- [x] T013 A refusal repeats only the end of git's words, in whole lines; run red (AC-03)
- [x] T014 A listed name that isn't UTF-8 stays out of the event; run red (AC-04)
- [x] T015 Globs are compared with the JDK's matcher where case is ignored too (AC-07)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005 |
| AC-02 | T001, T005 |
| AC-03 | T001, T005, T011, T012, T013 |
| AC-04 | T002, T006, T014 |
| AC-05 | T002, T006 |
| AC-06 | T003, T007 |
| AC-07 | T007, T015 |
| AC-08 | T004, T008 |
