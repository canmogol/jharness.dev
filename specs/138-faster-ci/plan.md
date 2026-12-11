# Plan 138 — Faster CI

Spec: `spec.md` · Status: Draft · Created: 2026-12-11

## Approach

- **Host setup (`.github/actions/host-setup`).** A composite action with the setup steps the single job ran: GraalVM, the Maven cache and `maven-resolve.sh` (`maven`); ripgrep, bubblewrap, npm and the image's Maven and Gradle made owner-writable (`tools`); Go and the tool cache made not writable by others (`go`); pnpm, Yarn, uv, pytest and Rust (`build-tools`, the JVM tests only). Each job turns on what its steps use.
- **Jobs (`build.yml`).**

  | Job | Needs | Steps |
  | --- | --- | --- |
  | `JVM tests` | — | `mvn install` (`-Pcoverage` on linux-amd64), pnpm 12 cases, skipped build tool cases, coverage summary and `coverage` artifact |
  | `SonarQube Cloud (report only)` | JVM tests | linux-amd64 only; `coverage` downloaded, `mvn install -DskipTests`, `mvn sonar:sonar`; `continue-on-error` on the job and the step |
  | `native smoke` | — | native smoke binary (`-Ob` on PRs), run it |
  | `native jharness` | — | native `jharness` (`-Ob` on PRs), uploaded as `bin-TARGET-jharness`; run native jharness, P3 gate, TUI pseudo-terminal check |
  | `native model helper` | — | native helper (`-Ob` on macOS PRs, D-173), uploaded as `bin-TARGET-helper`; with Laya's weights cached, the reviewer case sets run here |
  | `local reviewer and package` | jharness, helper | both binaries downloaded (digest checked) and made executable; Laya weights; native local reviewer (the case sets only when the helper job didn't run them); release scripts; candidate archive (`candidate-TARGET`) |
  | `TARGET` | all but Sonar | `!cancelled()`; merges `part-TARGET-*` into `smoke-TARGET`; fails unless every part succeeded |

- **Native builds.** `mvn -B -ntp -Pnative -pl MODULE -am package -DskipTests`, as `release.yml` does: one reactor build of the module and what it needs, with no install.
- **Watchdog (`macos-watchdog.sh`).** Watches the run's jobs whose labels start with `macos`. Exits when any has a runner. Each poll without one counts toward the 5 minutes unless other in-progress runs of the repository hold `SLOTS` (5) running macOS jobs. At the limit it polls once more before cancelling. The watchdog job's timeout goes from 10 to 60 minutes, since slot time doesn't count.
- **Rerun (`ci-macos-rerun.yml`, `macos-rerun.sh`).** On `workflow_run` of `ci-macos` (completed, cancelled or failure, pull request): reads the run, skips a release branch, an attempt at or past 3, a run that isn't its branch's newest, or one where a macOS job concluded `failure` or `timed_out`; reruns when a macOS job was cancelled without a runner: the whole run when none had one, `--failed` otherwise. `actions: write`; only master's copy of the script is checked out.
- **Memory (`runner-memory.sh`).** Before each macOS native build: total memory, swap, `vm_stat` pages and the largest processes.
- **Parallel tests.** Measured locally: `mvn -o verify` serial against `-T 4`, three runs each, recorded in the spec.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No change to the binary; the shipped `release.yml` build is untouched | Yes |
| II Host owns side effects | No runtime change | Yes |
| III Untrusted | No runtime change; the rerun workflow checks out no pull request code | Yes |
| IV No shell | CI only; the new scripts are POSIX sh, checked by shellcheck and a stand-in `gh` | Yes |
| V Proxy | No runtime change; `jharness models pull` still goes through the binary's proxy | Yes |
| VI Strings | No runtime change | Yes |
| VII Safe by default | Every check still gates through the target's aggregate job; a macOS job that ran and failed is never rerun; release candidates still need a successful run | Yes |
| VIII Events | No runtime change | Yes |
| IX Native first | Every target still builds and checks every native image; `master` and releases stay fully optimized | Yes |
| X Tested | actionlint and shellcheck; `macos-watchdog-check.sh` in the lint job; this pull request's runs on all three targets; smoke and test counts compared with #241 | Yes |

## Checks

- [ ] actionlint (`SHELLCHECK_OPTS=-S warning`) and `shellcheck -S warning scripts/*.sh` pass
- [ ] `scripts/macos-watchdog-check.sh` passes
- [ ] This pull request: every build job green on the three targets; the same smoke checks pass as on #241
- [ ] Before and after wall times recorded
