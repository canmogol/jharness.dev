# Tasks 106 — SonarQube Cloud analysis as a report

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-08

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Analysis
- [x] T001 Sonar properties and plugin version in the root `pom.xml` (AC-01, AC-03)
- [x] T002 Full checkout on linux-amd64; the report-only Sonar step with the skip note and the summary link (AC-01 to AC-04)

## Group 2 — Docs
- [x] T003 D-139, Q150, roadmap (AC-05)

## Group 3 — Check
- [ ] T004 The PR's analysis shows on the project page; CI green (AC-01, AC-02)
- [ ] T005 After merge, `master`'s analysis shows with coverage (AC-01)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T004, T005 |
| AC-02 | T002, T004 |
| AC-03 | T001, T002 |
| AC-04 | T002 |
| AC-05 | T003 |
