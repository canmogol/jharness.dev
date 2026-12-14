# Tasks 178 — Supply chain: install attestation, pinned Maven artifacts, reproducible jars

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-14

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Survey
- [x] T001 Read the threat model rows, `install.sh`, `release.yml`'s attestation step and CI; confirm `gh attestation verify` flags and exit codes on v0.0.3 (AC-01, AC-02)
- [x] T002 Try trusted checksums on Maven 3.9.11 and 3.10.1: file name, root path, messages, record mode (AC-03)

## Group 2 — Install attestation
- [x] T003 `scripts/install-check.sh` with a stand-in `gh`: pass, fail, logged out, missing, old, required, tampered (AC-01, AC-02)
- [x] T004 `install.sh`: the check, `--require-attestation`, `JHARNESS_ATTESTATION`, `JHARNESS_GH`; `release-check.sh` without `gh`; a real install of v0.0.3 (AC-01, AC-02)

## Group 3 — Pinned Maven artifacts
- [x] T005 `scripts/maven-pins-test.py`: file format, merge never writes over a changed pin, messages for Maven 3.9 and 3.10 (AC-04)
- [x] T006 `scripts/maven-pins.py` `update`, `check`, `selftest` (AC-04)
- [x] T007 `.mvn/maven.config`, the clean plugin's version, `spike/.mvn/maven.config`; record the pins with `update --native` (AC-03)
- [x] T008 `check` and `selftest` pass on Maven 3.10.1 and 3.9.11 (AC-03, AC-04)

## Group 3b — Reproducible jars
- [x] T015 `scripts/reproducible-check-test.py`: changed entry, timestamp, order, one build only (AC-07)
- [x] T016 `scripts/reproducible-check.py`; `project.build.outputTimestamp` made explicit (the jars already matched); a step in the `Maven pins` job (AC-07)

## Group 4 — CI and docs
- [x] T009 `ci.yml`: `install-check.sh` and `maven-pins-test.py` in `lint`; the `Maven pins` job; host setup `read-build` (AC-05)
- [x] T010 `docs/threat-model.md` and `ThreatModelTest` (AC-06)
- [x] T011 User guide, README, `docs/releasing.md`, CONTRIBUTING (AC-06)
- [x] T012 D-214, Q225, roadmap (AC-06)

## Group 5 — Checks
- [x] T013 Lint and the touched tests
- [ ] T014 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003, T004 |
| AC-02 | T001, T003, T004 |
| AC-03 | T002, T007, T008, T014 |
| AC-04 | T005, T006, T008 |
| AC-05 | T009, T013, T014 |
| AC-06 | T010, T011, T012 |
| AC-07 | T015, T016, T014 |
