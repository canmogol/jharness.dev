# Tasks 159 — Soak test

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-13

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Driver and sampling
- [x] T001 `scripts/soak.py run`: home, trusted git workspace, MCP server, network rule, local server, the recording; the TUI in a pseudo-terminal, a turn after each `turn.completed`, `/clear` every 25, Ctrl-D (AC-01)
- [x] T002 Samples on Linux (`/proc`) and macOS (`ps`, `lsof`): RSS, fds, threads, children, session log, temporary folder; written as taken (AC-02)

## Group 2 — Verdict
- [x] T003 Slope over the second half, bounds and floors, the log rate, the exit checks, `summary.md`, `soak.py analyze` (AC-03)
- [x] T004 `scripts/soak-test.py` for the analysis; in the `lint` job; `ruff` (AC-04)

## Group 3 — CI
- [x] T005 `nightly.yml` job `soak` on linux-amd64 and macos-aarch64, `soak-minutes`, summary and artifact; `actionlint`, action pins (AC-05)

## Group 4 — Runs and docs
- [x] T006 Short and longer runs of this branch's native binary on Linux; findings in `spec.md` (AC-06)
- [x] T007 `docs/soak-test.md`, `CONTRIBUTING.md`, D-195, Q206, roadmap (AC-07)
- [x] T008 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T006 |
| AC-02 | T002, T006 |
| AC-03 | T003, T006 |
| AC-04 | T004, T008 |
| AC-05 | T005, T008 |
| AC-06 | T006 |
| AC-07 | T007 |
