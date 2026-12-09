# Plan 116 — macOS CI: a 5-minute queue limit and local runs

Spec: `spec.md` · Status: Draft · Created: 2026-12-08

## Approach

- `build.yml`: the former `build` job of `ci.yml`, word for word, with `matrix.target` read as `inputs.target`. Callers pass `secrets: inherit` for the SonarQube token.
- `ci.yml`: `lint`, and `build (TARGET)` calling `build.yml` for the Linux matrix.
- `ci-macos.yml`: `build (macos-aarch64)` calling `build.yml`, and `watchdog`, which runs `scripts/macos-watchdog.sh` with `actions: write`. The script polls the run's jobs every 10 s; a job whose name starts with `build (macos` that is still `queued` (or not listed yet) after 300 s gets the run cancelled. GitHub can cancel a run, not a job, which is why macOS needs its own run.
- `release-candidate.sh`: finds the `ci-macos` run by the `ci` run's head commit.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No change to the binary | Yes |
| II Host owns side effects | No runtime change | Yes |
| III Untrusted | No runtime change | Yes |
| IV No shell | CI only; the watchdog is a checked shell script, linted by shellcheck | Yes |
| V Proxy | No runtime change | Yes |
| VI Strings | No runtime change | Yes |
| VII Safe by default | A macOS job that ran and failed always blocks; `master` and release runs still wait for a runner | Yes |
| VIII Events | No runtime change | Yes |
| IX Native first | Every target still builds and checks natively in CI; macOS runs locally only when no runner came | Yes |
| X Tested | actionlint and shellcheck as in CI; the watchdog against a stand-in `gh` (queued: cancels; started: exits); the pull request's own run shows both workflows | Yes |

## Checks

- [x] actionlint (`SHELLCHECK_OPTS=-S warning`) and `shellcheck -S warning scripts/*.sh` pass
- [x] The watchdog with a stand-in `gh`: always queued cancels once; in progress exits without cancelling
- [x] This pull request: `ci` and `ci-macos` both run; the watchdog acts or exits
