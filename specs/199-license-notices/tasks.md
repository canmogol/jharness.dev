# Tasks 199 — License notices for the release binaries

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-16

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Generator
- [x] T001 `scripts/third-party-notices.py`: `dependency:list` per binary and target, POM licenses through parents, copyright lines, NOTICE files, copied license files, the Native Image row (AC-01, AC-02)
- [x] T002 `config/license-allowlist.json` and the license texts in `third-party-licenses/` (AC-02, AC-03)
- [x] T003 `check`: compare the file and the folder, name what differs; fail on unmapped, not allowed and missing licenses (AC-03)
- [x] T004 `scripts/third-party-notices-test.py` (AC-03)
- [x] T005 `THIRD-PARTY-NOTICES.md` split into the generated libraries part and the hand-written themes part; `update` run (AC-01, AC-02)

## Group 2 — CI and shipping
- [x] T006 `ci.yml`: `check` in the Maven pins job, the unit tests in lint (AC-04)
- [x] T007 [P] `package.sh` and `release-check.sh`: the folder in the archive, every linked file checked (AC-05)
- [x] T008 [P] `install.sh` and `install-check.sh`: `share/doc/jharness` and `JHARNESS_DOC_DIR` (AC-05)
- [x] T009 [P] `homebrew-formula.sh`: `doc.install`, checked by `release-check.sh` (AC-05)

## Group 3 — Safari driver
- [x] T010 `viewer-check.mjs --safaridriver-url`: no spawn or kill, setup message, address checks, `--help` and header (AC-06)
- [x] T011 `docs/manual-checks.md` (AC-06)

## Group 4 — Docs and checks
- [x] T012 `CONTRIBUTING.md`, `README.md`, `docs/user-guide.md`, `docs/releasing.md`, `product/tech-stack.md`, D-230, Q241, roadmap (AC-07)
- [x] T013 Lint tools, the script's tests, `install-check.sh`, `release-check.sh` with a stand-in binary
- [x] T014 CI green

## Group 5 — Review of eca8ff18
- [x] T015 `install.sh`: a doc folder that can't be written warns, naming it, and the install carries on; both cases in `install-check.sh` (AC-05)
- [x] T016 The list parser accepts ` (optional)` and fails on a line it can't read under "resolved:" (AC-01)
- [x] T017 Tests that drive `main`: `check` on a changed, missing and no longer shipped file, `update` removing stale files (AC-03)
- [x] T018 Copied file names that collide, case included, fail (AC-02)
- [x] T019 `ci.yml` runs on a change to `THIRD-PARTY-NOTICES.md` alone; `release.yml` runs `check` before building (AC-04)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005, T016 |
| AC-02 | T001, T002, T005, T018 |
| AC-03 | T002, T003, T004, T017 |
| AC-04 | T006, T014, T019 |
| AC-05 | T007, T008, T009, T015 |
| AC-06 | T010, T011 |
| AC-07 | T012 |
