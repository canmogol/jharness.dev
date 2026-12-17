# Spec 162 — Testing docs in one place

Status: Draft · Phase: After v0.1 · Created: 2026-12-14

## Summary

JHarness has many kinds of tests and checks, documented across `CONTRIBUTING.md`, a dozen files in `docs/` and the workflows. A developer who opens the repository can't see them in one place, and nothing says what isn't tested and why. This spec makes `docs/testing/`: an index (`README.md`) with one row per test type (what it catches, tools, where it runs, the local command, spec and decision), every CI job, what isn't done and why, and the planned test work; every test doc moves there. A lint check keeps the index complete and current. It also fixes the macOS watchdog failing on a GitHub API error.

## Roadmap items

- Testing docs in one place: `docs/testing/` with an index of every test type, CI job and check script, what isn't done and why, kept current by a lint check; the macOS watchdog reports an API failure as unknown (D-198, spec 162)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A developer who opens the repository finds all the test-related documentation in one place | User, 2026-12-14 |
| — | A developer sees which test catches what, where it runs and how to run it locally | User, 2026-12-13 |
| — | A reader sees what isn't tested on purpose, and why | User, 2026-12-13 |
| — | A failing GitHub API call doesn't fail the macOS watchdog | User, 2026-12-14 |

## Design

| Part | Choice |
| --- | --- |
| Folder | `docs/testing/`. Moved with `git mv`: `benchmarks.md`, `evals.md`, `manual-checks.md`, `release-test.md`, `security-suites.md`, `soak-test.md`, `threat-model.md`, `load-test.md`, `differential-tests.md`, `contract-tests.md`, `adversarial-review.md`, and the phase gate records `p0-results.md`, `p1-gate.md`, `p2-gate.md`, `p3-gate.md`. New, from `CONTRIBUTING.md`'s sections: `static-analysis.md` (build checks, linters, pinned actions, pinned Maven artifacts, third-party notices, reproducible jars), `property-fuzz-mutation.md` (with coverage floors and sandbox skips), `chaos.md`; its contract tests table joins `contract-tests.md` |
| Index | `docs/testing/README.md`: a test types table (type, catches, tools, where it runs, local command, spec and decision, doc); a CI jobs table (workflow, job id, name, when, what it runs); "Not done, and why"; "Planned and in review" (168–170, 178, 180–184) |
| Links | Every live link and path to a moved doc is updated: README, CONTRIBUTING, SECURITY, CLAUDE.md, `plan.md`, `docs/user-guide.md`, the events contract's comment, the roadmap, `findings/README.md`, `evals/README.md`, `docs/releasing.md`, workflow comments, scripts and `ThreatModelTest`. Finished specs, the changelog, findings files and accepted decisions keep their historical paths |
| Check | `scripts/testing-docs-check.py`, in the `lint` job after its cases (`scripts/testing-docs-check-test.py`): every job of `.github/workflows/*.yml` has a CI jobs row, every `scripts/*-check*` is named, every file in `docs/testing/` is linked; a CI jobs row for a job that is gone, a named `scripts/` path that doesn't exist, or a relative link in `docs/testing/` that points at nothing fails |
| Watchdog | `scripts/macos-watchdog.sh` reads each count through one helper that tries a failed or non-numeric API answer three times, then returns `unknown`. An unknown start ends the watchdog with a message and exit 0, without cancelling; an unknown count of other runs' jobs counts as not busy. Only a run no runner takes is cancelled |
| Rule | A spec that adds a kind of test, a CI job or a check script writes its doc into `docs/testing/` and its row into the index (CONTRIBUTING, CLAUDE.md) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `docs/testing/README.md` has a row per test type on `master`, each with what it catches, tools, where it runs, the local command, spec and decision, covering at least unit, property, fuzz, mutation, coverage, static analysis, SpotBugs, CodeQL, dependency-check, lint, action pins, security suites, the threat model check, native smoke, benchmarks, soak, chaos, evals, release scripts, manual browser and TUI checks and the release test. |
| AC-02 | The index has "Not done, and why" (exception tracking never; telemetry, canaries and feature flags; shadowing; A/B tests; RUM; on-call; formal proofs, with spec 181's TLA+ model planned) and the planned test work (168–170, 178, 180–184). |
| AC-03 | Every test doc is in `docs/testing/`, moved with history; no live link or path names an old location, and a link check over all Markdown finds no broken link the move made. |
| AC-04 | `scripts/testing-docs-check.py` runs in the `lint` job and fails on a missing CI job, check script or test doc and on a stale entry; its cases show each failure. |
| AC-05 | `CONTRIBUTING.md`, `README.md`, `plan.md` and `CLAUDE.md` link the index and say where new test docs go. |
| AC-06 | An API error in the macOS watchdog is tried again, then reported as unknown without failing or cancelling; `scripts/macos-watchdog-check.sh` covers it with a stand-in API error, and the new cases fail against the old script. |

## Out of scope

- New tests beyond the check and the watchdog cases.
- Rewriting the moved docs.

## Dependencies and assumptions

- No new dependency: Python's standard library and POSIX sh.
- The watchdog's stand-in `gh` stands for an error by printing a JSON error body and exiting 1, as `gh api` does.
