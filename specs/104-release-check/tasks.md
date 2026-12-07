# Tasks 104 — Release test on clean machines

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-07

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Candidate and checklist

- [x] T001 [P] CI uploads `candidate-TARGET`; `scripts/release-candidate.sh` (AC-01)
- [x] T002 [P] `docs/release-test.md` (AC-02)
- [x] T003 [P] `findings/README.md` (AC-03)
- [x] T004 `docs/releasing.md` release step (AC-04)

## Group 2 — Dry run

- [ ] T005 Candidate from this branch's CI run (AC-01)
- [ ] T006 Dry run by a separate agent on the three machines; `findings/v0.1.0-SNAPSHOT.md` (AC-05)
- [ ] T007 Triage; fix confirmed findings with regression tests (AC-05)

## Group 3 — Docs and checks

- [x] T008 D-137, Q148, roadmap (AC-06)
- [ ] T009 CI green (AC-01)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005, T009 |
| AC-02 | T002 |
| AC-03 | T003 |
| AC-04 | T004 |
| AC-05 | T006, T007 |
| AC-06 | T008 |
