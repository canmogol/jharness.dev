# Tasks 126 — Routine step lines in the browser view are details

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-09

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [x] T001 `ViewerDetailsTest`: routine lines are details, what needs attention stays, the checkbox is off and wired (AC-01, AC-02, AC-03, AC-04)
- [x] T002 `viewer-check.mjs`: a step with a read and `git status`; details hidden by default, shown when checked, remembered after a reload (AC-01, AC-02, AC-04, AC-06)

## Group 2 — Browser view
- [x] T003 `jharnessDetail`, the `detail` class, `filterOne`, the stored checkbox in `app.js`; the checkbox in `index.html` (AC-01, AC-02, AC-03, AC-04, AC-05)

## Group 3 — Docs
- [x] T004 User guide, manual checks, D-161, Q172, roadmap (AC-06)

## Group 4 — Check
- [x] T005 `mvn -o verify`; `viewer-check.mjs` in Chromium, Firefox and WebKit (AC-06)
- [x] T006 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003 |
| AC-02 | T001, T002, T003 |
| AC-03 | T001, T003 |
| AC-04 | T001, T002, T003 |
| AC-05 | T003 |
| AC-06 | T002, T004, T005, T006 |
