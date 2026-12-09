# Tasks 107 — Dependency and code checks

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-08

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Checks
- [x] T001 Versions and plugin config in the root `pom.xml` (AC-06)
- [x] T002 Checkstyle rules, bound to `validate`; fix what they find; prove a bad file fails (AC-05)
- [x] T003 SpotBugs with FindSecBugs config; nightly job, summary script, artifact (AC-04)
- [x] T004 dependency-check config, suppressions file, `dependencies.yml`, summary script, artifact (AC-01 to AC-03)

## Group 2 — Docs
- [x] T005 `CONTRIBUTING.md`, D-141, Q152, roadmap (AC-07)

## Group 3 — Check
- [x] T006 This PR's dependency-check run passes, or its findings are fixed or suppressed (AC-01): first scan found one, CVE-2024-7776 on models-backend-onnx, a CPE false positive, suppressed until 2027-03-08
- [x] T007 CI green (AC-05)
- [ ] T008 The first nightly `spotbugs` job after merge (AC-04)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T004, T006 |
| AC-02 | T004 |
| AC-03 | T004 |
| AC-04 | T003, T008 |
| AC-05 | T002, T007 |
| AC-06 | T001 |
| AC-07 | T005 |
