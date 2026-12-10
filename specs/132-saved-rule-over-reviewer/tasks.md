# Tasks 132 — A saved project rule answers before the reviewer

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-10

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests
- [x] T001 `SavedRuleOverReviewerTest`: covered actions in every mode, the skip event, other paths, rule checks, CONFIG and plan, "always" then the same action, no reviewer, moves; fails on the old order (AC-01, AC-02, AC-03, AC-04, AC-05, AC-06, AC-07)

## Group 2 — Gate
- [x] T002 `ActionReviewer.checks`; `DecisionReviewer` runs its rule checks through it (AC-04)
- [x] T003 `PermissionEngine.decide`: a saved rule runs only the checks, then allows with `review.skipped` (AC-01, AC-02, AC-03, AC-05, AC-07)
- [x] T004 `review.skipped` in `EventTypes`, `LogFormat`, `EventPrinter` (AC-02)

## Group 3 — More tests
- [x] T005 [P] `ReviewerGateTest`: the saved rule now answers before the reviewer's question (AC-01)
- [x] T006 [P] `LocalReviewerTest`: `checks` asks or keeps and never calls the model (AC-04)
- [x] T007 [P] `ReviewerSessionTest`: the user's report end to end in `auto`; a rule check asks again after "always" (AC-04, AC-06)
- [x] T008 [P] `LogFormatTest`: the skip's log line (AC-02)

## Group 4 — Docs
- [x] T009 User guide, `docs/local-reviewer.md`, D-166 (D-031's note), Q177, roadmap (AC-08)

## Group 5 — Check
- [x] T010 `mvn -o verify -DskipNative` (AC-08)
- [x] T011 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003, T005 |
| AC-02 | T001, T003, T004, T008 |
| AC-03 | T001, T003 |
| AC-04 | T001, T002, T006, T007 |
| AC-05 | T001, T003 |
| AC-06 | T001, T007 |
| AC-07 | T001, T003 |
| AC-08 | T009, T010 |
