# Spec 116 — macOS CI: a 5-minute queue limit and local runs

Status: Draft · Phase: After v0.1 · Created: 2026-12-08

## Summary

GitHub's macOS arm64 runners are scarce, and a job that gets none is cancelled after 15 minutes with no steps run. The macOS build moves into its own workflow run, so it can be cancelled alone; on a pull request a watchdog cancels it after 5 minutes in the queue. A pull request whose macOS job never started may then be merged after a local macOS run of the same commit passes.

## Roadmap items

- macOS CI in its own run with a 5-minute queue limit on pull requests; merging after a local macOS run when no runner came (D-149, spec 116)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A missing macOS runner doesn't hold a pull request that was already checked on macOS | User, 2026-12-08 ("we don't have to wait for the macOS CI runner, and we can merge the PR"; "I agree") |
| — | CI stops waiting for a macOS runner after 5 minutes | User, 2026-12-08 ("I think it should be 5 minutes") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The build steps live once, in `build.yml` (`workflow_call`, inputs `target` and `runner`). `ci.yml` runs lint and the two Linux targets through it; `ci-macos.yml` runs macos-aarch64 through it, with the same triggers and its own concurrency group. The steps are unchanged. |
| AC-02 | On a pull request from a branch not named `release-*`, a watchdog job cancels the `ci-macos` run when the macOS job is still queued after 5 minutes, and says why in the run summary; it exits at once when the job starts. Pushes to `master`, release branches and manual runs have no watchdog. |
| AC-03 | `scripts/release-candidate.sh RUN_ID` takes the Linux archives from the `ci` run and the macOS archive from the successful `ci-macos` run of the same commit, and fails without one. |
| AC-04 | The merge rule is written down: a macOS job that never started may be stood in for by a local macOS run of the exact head commit (`mvn verify`; plus a native build and `tui-pty-check.py` when the native build, its metadata or resources change), with every other check green and the results reported before merging. A macOS job that ran and failed always blocks. |
| AC-05 | `CONTRIBUTING.md`, `docs/release-test.md`, the P2 and P3 gate docs, D-149, Q160 and the roadmap say so. |

## Out of scope

- Re-running cancelled jobs automatically (D-117 kept it for later).
- Self-hosted runners.

## Dependencies and assumptions

- D-117 (CI on pull requests and `master`), D-135 (actionlint and shellcheck on workflows and scripts), D-137 (release candidates from CI).
- No branch protection: check names may change.

## Open questions

None.
