# Tasks 170 — Differential tests

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-14

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Driver and comparison
- [x] T001 `scripts/differential.py run`: workspace, homes, local server, the scenarios, the TUI with the plugin, the commands and the view; the stream (AC-01)
- [x] T002 Normaliser and per-agent grouping; the same binary twice matches (AC-02)
- [x] T003 `compare`, the first difference with its fields, `scripts/differential-allow.json` with reasons and pairs (AC-03)
- [x] T004 `scripts/differential-test.py`; in the `lint` job; `ruff` (AC-08)

## Group 2 — Fixes
- [x] T005 Regression test `PluginRunnerTest.theExampleShowsTheBranch`, then the example plugin reads porcelain status (AC-07)

## Group 3 — CI
- [x] T006 `build.yml`: the class path from the native build's Maven run, `jvm-vs-native` after the chaos check, the `differential-TARGET` artifact; `actionlint`, action pins (AC-04)
- [x] T007 `nightly.yml`: the soak job's binary writes its stream; `differential-os` compares Linux and macOS (AC-05)
- [x] T008 The Linux streams of this PR's CI compared (amd64 against aarch64); the `os` allow-list entries they and the known macOS differences need, each with its reason; macOS runners didn't come for this PR, so the first nightly confirms the rest (AC-05)

## Group 4 — Old logs
- [x] T009 `differential.py fixture`; logs of 0.0.1, 0.0.2, 0.0.3 and this branch, and `edge.jsonl` (AC-06)
- [x] T010 `SessionLogGoldenTest` with `viewer-dom.js`: `jharness log` and the viewer against golden files; `-Djharness.golden.update` (AC-06)

## Group 5 — Docs and finish
- [x] T011 `docs/differential-tests.md`, `CONTRIBUTING.md`, D-206, Q217, roadmap; findings in `spec.md` (AC-07, AC-09)
- [x] T012 The JVM vs native step's time in CI under about 2 minutes: 45 s on linux-amd64 and 44 s on linux-aarch64 (AC-04)
- [x] T013 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T002 |
| AC-03 | T003, T008 |
| AC-04 | T006, T012 |
| AC-05 | T007, T008 |
| AC-06 | T009, T010 |
| AC-07 | T005, T011 |
| AC-08 | T004, T013 |
| AC-09 | T011 |
