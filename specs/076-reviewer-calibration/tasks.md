# Tasks 076 — Reviewer calibration

Spec: `spec.md` · Plan: `plan.md`

- [ ] T001 Calibration and check case sets with JHarness's real summaries; replace the spike's 16 cases; `HelperTest` reads the new sets (AC-01)
- [ ] T002 `ReviewerSettings.askBelowByKind`, `askBelow(kind)`, new local defaults; `ReviewerSettingsTest` (AC-02, AC-03)
- [ ] T003 Per-kind thresholds in `DecisionReviewer`; `reviewer.ready` and the start-up line; `LocalReviewerTest`, `ReviewerSessionTest` (AC-04)
- [ ] T004 `helper-cases.py` `--cases`, outcome counts and `--check` rules; CI runs both sets (AC-05)
- [ ] T005 Run both sets natively; `docs/local-reviewer.md` calibration section (AC-06)
- [ ] T006 User guide, tech-stack, D-109, Q118, D-108 note, roadmap (AC-07)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T002 |
| AC-03 | T002 |
| AC-04 | T003 |
| AC-05 | T004 |
| AC-06 | T005 |
| AC-07 | T006 |
