# Tasks 158 — Performance benchmarks in CI

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-13

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Measuring
- [x] T001 `Bench` and `jharness-smoke --bench N`; `BenchTest` (AC-01)
- [x] T002 `perf-bench.py measure-isolates` and `measure-cli` with stand-in binaries in `perf-bench-test.py` (AC-02)

## Group 2 — Comparing
- [x] T003 [P] `perf-bench.py compare`: the table, the factor and floor, the hard limits, a missing baseline (AC-03)
- [x] T004 [P] `perf-bench.py update` (AC-04)

## Group 3 — CI
- [x] T005 Benchmark steps and artifacts in `build.yml`'s `native smoke` and `native jharness` jobs; the script's tests in the `lint` job (AC-05)
- [x] T006 linux-amd64 baseline from a `-Ob` native build on this machine (AC-06)
- [x] T007 All three baselines from this PR's CI runs (AC-06)

## Group 4 — Docs and checks
- [x] T008 `docs/benchmarks.md`, `CONTRIBUTING.md`, a pointer in `docs/p0-results.md`, D-194, Q205, roadmap (AC-07)
- [x] T009 `mvn -pl jharness-testkit -am test`, the script's tests and the linters
- [x] T010 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T002 |
| AC-03 | T003 |
| AC-04 | T004 |
| AC-05 | T005, T010 |
| AC-06 | T006, T007 |
| AC-07 | T008 |
