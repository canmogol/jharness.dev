# Tasks 187 — Fewer requests to Maven Central from CI

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-15

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Survey
- [x] T001 Count the requests of one clean resolve on Maven 3.9.12 and 3.10.1 before any change; find the 429s in CI logs (AC-06)
- [x] T002 List every workflow job that runs Maven and how it caches; every goal called by prefix or without a version (AC-01, AC-02)

## Group 2 — Cache and plugin versions
- [x] T003 The host setup's cache key on the pins, `.mvn/maven.config` and the CI settings, per OS and architecture (first per job, changed in T013), with restore keys; `dependencies.yml`, `release.yml` and `nightly.yml` through the action (AC-01)
- [x] T004 `scripts/maven-plugin-versions-test.py`, then `scripts/maven-plugin-versions.py`; the spike's `dependency:build-classpath` with full coordinates; a `lint` step (AC-02)

## Group 3 — Prefix list and mirror
- [x] T005 `-Daether.remoteRepositoryFilter.prefixes=false` in `.mvn/maven.config` (AC-04)
- [x] T006 `.github/maven-settings.xml` with Google's copy of Maven Central first; the host setup installs it as the runner Maven's global settings (AC-05)
- [x] T007 Refresh the pins with Maven 3.9.12 and 3.10.1; `check` with each (AC-03)

## Group 4 — Checks
- [x] T008 Clean resolves on both Mavens after the change: no `prefixes.txt`, no group metadata, the request count; with the CI settings, downloads from the mirror; a mirror answering 429 falls back to Central (AC-04, AC-05, AC-06)
- [x] T009 `mvn verify` with `-am` of two modules and `ArchitectureTest` with a clean local repository on both Mavens, with and without the CI settings (AC-04)
- [x] T010 CONTRIBUTING, threat model T-66, D-223, Q234, roadmap; `ThreatModelTest` (AC-07)
- [x] T011 actionlint, `action-pins.py`, ruff, the touched scripts' tests (AC-07)
- [x] T013 Review fixes: one cache per OS and architecture saved by one job, the others restore only (AC-01)
- [x] T014 Review fixes: the mirror as `central`, Central as `central-fallback`; files the mirror served work in a Maven run without the CI settings; the 429 fallback again with the new ids (AC-05)
- [x] T015 Review fixes: the metadata guard action and `scripts/maven-metadata-guard-check.sh` in `lint`; the lint over the whole repository with the reviewer's bypass cases as tests (AC-08)
- [x] T016 Review fixes: a stand-in mirror serving a changed POM in `maven-pins.py selftest`, on both Mavens (AC-05)
- [x] T017 Second review: the cache savers also fetch the reachability metadata zip (cache set `s2` in the key), and the guard logs how many files each job downloaded; the lint called a best-effort early warning everywhere; per-job wording gone (AC-01, AC-08)
- [ ] T012 CI green (AC-01, AC-07, AC-08)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T003, T012, T013, T017 |
| AC-02 | T002, T004 |
| AC-03 | T007 |
| AC-04 | T005, T008, T009 |
| AC-05 | T006, T008, T014, T016 |
| AC-06 | T001, T008 |
| AC-07 | T010, T011, T012 |
| AC-08 | T015, T017, T012 |
