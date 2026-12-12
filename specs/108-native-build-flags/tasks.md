# Tasks 108 — CI build speed and reliability

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-08

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — CI
- [x] T001 `-Ob` on pull requests for the smoke and `jharness` images (AC-01, AC-05)
- [x] T002 Nightly `future-defaults` job with a summary (AC-02)
- [x] T003 Maven cache with a fallback and `scripts/maven-resolve.sh` in ci, nightly, dependencies and release (AC-03, AC-04)

## Group 2 — Docs
- [x] T004 `CONTRIBUTING.md`, D-143, Q154, roadmap (AC-06)

## Group 3 — Check
- [x] T005 This PR's native steps use `-Ob`; CI green (AC-01, AC-03, AC-04)
- [x] T006 The next `master` run builds at `-O2` (AC-01)
- [ ] T007 The first nightly `future-defaults` report (AC-02)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005, T006 |
| AC-02 | T002, T007 |
| AC-03 | T003, T005 |
| AC-04 | T003, T005 |
| AC-05 | T001 |
| AC-06 | T004 |
