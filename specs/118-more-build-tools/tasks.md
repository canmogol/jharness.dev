# Tasks 118 — More build tools: pnpm, Yarn, uv, pip, pytest and Cargo

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-09

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Code
- [x] T001 [P] `pnpm.json` and `yarn.json`; the `yarn` proxy method; proxy variables refused in definitions (AC-01, AC-02)
- [x] T002 [P] `uv.json`, `pip.json`, `pytest.json`; wrappers in a folder below the root (AC-03, AC-04)
- [x] T003 [P] `cargo.json` (AC-05)
- [x] T004 `ToolDefinitions.DEFAULTS`; one prompt line for a tool that isn't installed (AC-06, AC-07)

## Group 2 — Tests
- [x] T005 `MoreBuildToolsTest`: argv, refused values, environment, offline, wrappers, proxy variables, the shipped list (AC-01 to AC-06)
- [x] T006 `BuildToolsTest` with real pnpm, Yarn, uv, pip, pytest and Cargo; real pnpm and Yarn locally (AC-08)
- [x] T007 `SystemPromptTest.toolsThatArentInstalledGetOneLine`; shipped-tool lists in the other tests (AC-07)
- [x] T008 CI installs pnpm, Yarn, uv and pytest on Linux (AC-08)

## Group 3 — Docs
- [x] T009 User guide, extensions, README, the agent's guide, `examples/network.rules`; D-152, Q163, roadmap (AC-06, AC-09)

## Group 4 — Review fixes
- [x] T011 Failing tests first, with the real tools: `.pnpmfile.cjs`, project `.npmrc`/`pnpm-workspace.yaml`, `.yarnrc`/`.yarnrc.yml`, Yarn plugins, requirements files with options, paths and URLs, `.venv/pip.conf`, `uv.toml`, `.cargo/config.toml` (AC-10)
- [x] T012 `--ignore-pnpmfile`, pnpm's `--config` flag, Yarn `--mode=skip-build` and no Berry-unknown settings, the `yarn-plugins` and `pip-requirements` checks, `PIP_ONLY_BINARY` (AC-10)
- [x] T013 `make` and `gmake` refused; CI lists skipped real-tool cases; D-152 Accepted (AC-06, AC-09)
- [x] T014 The pnpm, Yarn, uv, pytest and Cargo cases run on macOS CI too (AC-05, AC-10)
- [x] T015 pnpm 12: `pnpm_config_` settings, `pmOnFail`, `verifyDepsBeforeRun` and a `pnpm` proxy method with an owner-only lock folder; the pnpm cases run on pnpm 10 and 12 in Linux CI and pnpm 12.26.0, pinned, on macOS (AC-01, AC-02, AC-10)

## Group 5 — Check
- [x] T010 CI green on Linux; macOS rerun after the queue watchdog

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005, T006 |
| AC-02 | T001, T005, T006 |
| AC-03 | T002, T005, T006 |
| AC-04 | T002, T005 |
| AC-05 | T003, T005, T006 |
| AC-06 | T004, T005, T009, T013 |
| AC-07 | T004, T007 |
| AC-08 | T006, T008 |
| AC-09 | T009, T013 |
| AC-10 | T011, T012 |
