# Tasks 119 — Richer summaries for the local reviewer

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-09

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Measure
- [x] T001 `helper-cases.py --before`: a case's `before` summary (AC-06)
- [x] T002 52 new cases and the new forms of spec 076's git and edit cases, written before any run (AC-06)
- [x] T003 Native helper on the VPS: before and after on the new cases and both sets; adopt git and MCP, reject diffs (AC-06)

## Group 2 — Code
- [x] T004 `ReviewSummary` with git paths, commit message and the whole MCP input; `LocalReviewer.summary` (AC-01 to AC-04)
- [x] T005 Redaction by key and token shape; `ReviewSummaryTest`, `LocalReviewerTest.layaGetsTheRicherSummaryWithoutSecrets` (AC-05)
- [x] T006 `reviewer-summaries.json`; spec 076's git cases in the new form; `HelperTest` and CI run three sets (AC-07)

## Group 3 — Docs
- [x] T007 `docs/local-reviewer.md`, roadmap, D-153, Q164 (AC-06)

## Group 4 — Check
- [ ] T008 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T004 |
| AC-02 | T004 |
| AC-03 | T004 |
| AC-04 | T004 |
| AC-05 | T005 |
| AC-06 | T001, T002, T003, T007 |
| AC-07 | T006 |
