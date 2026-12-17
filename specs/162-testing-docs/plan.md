# Plan 162 — Testing docs in one place

Spec: `spec.md` · Status: Draft · Created: 2026-12-14

## Approach

- List every workflow job, `scripts/*-check*` script and test doc on `master`, and the test sections of `CONTRIBUTING.md`.
- `git mv` the test docs into `docs/testing/`, fix their relative links, and move `CONTRIBUTING.md`'s test sections into their own files there, leaving a pointer.
- Write the index from the workflows, scripts and decisions; cite only decisions that exist.
- Write the check and its cases on small trees, as `scripts/action-pins-test.py` does.
- Fix the watchdog regression-first: add the API error cases to `scripts/macos-watchdog-check.sh`, see them fail on the old script, then fix it.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Docs, a lint script and a CI script only | Yes |
| II Host owns side effects | No product change | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No product process change; the CI scripts aren't the product | Yes |
| V Proxy | No network change | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No approval, trust or secret change | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency added | Yes |
| X Tested | The check has its own cases; the watchdog fix has cases that fail on the old script | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Index | `docs/testing/README.md` |
| Moved docs | `docs/testing/*.md` |
| Check | `scripts/testing-docs-check.py`, `scripts/testing-docs-check-test.py`, `lint` job in `.github/workflows/ci.yml` |
| Watchdog | `scripts/macos-watchdog.sh`, `scripts/macos-watchdog-check.sh` |
| Paths in code | `ThreatModelTest`, `scripts/perf-bench.py`, `scripts/tui-tmux-check.py`, `scripts/viewer-check.mjs`, `build.yml`, `release.yml` |
| Docs | `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CLAUDE.md`, `plan.md`, `product/roadmap.md`, `product/decisions.md`, `findings/README.md`, `evals/README.md`, `docs/releasing.md` |

## Checks

- [x] `python3 -I scripts/testing-docs-check-test.py && python3 -I scripts/testing-docs-check.py .`
- [x] `scripts/macos-watchdog-check.sh`; its new cases fail against the old `macos-watchdog.sh`
- [x] `shellcheck -S warning scripts/*.sh`, `SHELLCHECK_OPTS="-S warning" actionlint`, `ruff check scripts/*.py`, `python3 -I scripts/action-pins.py`
- [x] `mvn -B -ntp -pl jharness-testkit,jharness-cli -am test -Dtest='ThreatModelTest,DocsTest' -Dsurefire.failIfNoSpecifiedTests=false`
- [x] A link check over every Markdown file
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| Open pull requests edit the moved docs or `CONTRIBUTING.md`'s moved sections | Git follows the renames; their new docs move when they merge, and the check names what is missing |
| The check fails pull requests that add a job or script | That is the point; the message says which row to add |
| A watchdog that can't read the API leaves a run waiting for a runner | GitHub cancels a job it can't place after 15 minutes, and `ci-macos-rerun` starts that run again |
