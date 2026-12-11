# Spec 138 — Faster CI

Status: Draft · Phase: After v0.1 · Created: 2026-12-11

## Summary

A pull request's checks took 40 minutes on macOS and 25 on linux-amd64, because one job per target ran the JVM tests, four native builds and their checks one after another. Each target's build now runs as parallel jobs: the JVM tests, one job per native image, and a package job that needs the `jharness` and model helper binaries. Every check that ran before still runs and still gates. SonarQube Cloud gets its own job off the build's path, the model helper builds with `-Ob` on macOS pull requests, the macOS watchdog stops cancelling runs it shouldn't, and a run that got no macOS runner is started again automatically.

## Roadmap items

- Faster CI: each target's build as parallel jobs, `-Ob` for the model helper on macOS pull requests, SonarQube Cloud off the build's path, a macOS watchdog that counts only GitHub's wait, and automatic reruns when no macOS runner came (D-173, spec 138)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Pull request checks finish sooner, without dropping any integrity, security or functionality check | User, 2026-12-11 ("without reducing the fundamental checks; such as integrity, security, functionality") |
| — | A macOS run that got no runner doesn't need a manual `gh run rerun` | User, 2026-12-11 (several pull requests needed one) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `build.yml` runs each target as parallel jobs: `JVM tests` (JVM tests, coverage on linux-amd64, the pnpm 12 cases, the skipped-case report), `native smoke`, `native jharness` (its native checks, the P3 gate and the TUI pseudo-terminal check), `native model helper` (with Laya's weights cached, the reviewer case sets too), and `local reviewer and package` (the weights pull, the local reviewer session, the release scripts, the candidate archive), which needs the two binaries. Each native job builds with `mvn -Pnative -pl MODULE -am package -DskipTests`. Every step the single job ran before runs in one of them, unchanged. |
| AC-02 | A job named after the target (`build (TARGET) / TARGET`, the old check name) needs every part and fails when any part didn't succeed. It merges the parts' files into `smoke-TARGET`; `candidate-TARGET` and `coverage` keep their names, so `release-candidate.sh` works unchanged. |
| AC-03 | `-Ob` for the model helper on pull requests is measured on every target and kept where it shortens the run (macOS); `master`, `nightly.yml` and `release.yml` keep full optimization. |
| AC-04 | SonarQube Cloud runs in its own job after the JVM tests (linux-amd64), on their coverage report; it stays report-only and nothing waits for it. |
| AC-05 | The macOS native smoke build's ten minutes are explained and recorded here (Findings). |
| AC-06 | The macOS watchdog exits once any macOS job of the run has a runner, doesn't count time while this repository's other runs hold five or more running macOS jobs (the Free plan's limit), and checks the jobs once more before it cancels. `ci-macos-rerun.yml` starts a pull request's `ci-macos` run again, twice at most, when a macOS job got no runner; never a superseded run, a release branch, or a macOS job that ran and failed. `scripts/macos-watchdog-check.sh` checks both scripts against a stand-in `gh` in the lint job. |
| AC-07 | Parallel JVM test execution is measured locally (three full runs each); the measurements and the decision are recorded here. |
| AC-08 | `CONTRIBUTING.md`, D-173, Q184 and the roadmap say so. |

## Findings

### Baseline (PR #241, run on `master`'s code)

| Target | Wall time | Longest steps (s) |
| --- | --- | --- |
| macos-aarch64 | 40 min | JVM tests 581, native smoke 578, jharness 313, model helper 208, local reviewer 426, TUI check 45 |
| linux-amd64 | 25 min | JVM tests with coverage 398, Sonar 70, native smoke 137, jharness 156, helper 119, local reviewer 341 |
| linux-aarch64 | 17 min | JVM tests 324, native smoke 89, jharness 104, helper 79, local reviewer 224 |

### After (this pull request)

| Target | Before (#241) | First split run | With the case sets in the helper job |
| --- | --- | --- | --- |
| macos-aarch64 | 40 min | 22.3 min (JVM tests got a runner after 5 minutes) | 19.1 min (the smoke job waited 11 minutes for one of the account's five macOS slots, which other runs held) |
| linux-amd64 | 25 min | 14.1 min | 11.3 min |
| linux-aarch64 | 17 min | 11.5 min | 8.6 min |

Every run passed with the same counts as #241: 67 smoke checks on Linux, 66 and one known exception on macOS; 1,100 JVM tests on Linux and 1,122 on macOS, none failed; the three reviewer case sets with `--check`. Without waiting for a slot, macOS's longest job is about 11 minutes.

### The macOS native smoke build (AC-05)

The smoke image isn't bigger than `jharness` (86,000 against 95,000 reachable methods), and nothing is downloaded during the build. Across eleven recent runs its build took 137 to 578 s, and `jharness`'s 154 to 627 s, with the same flags and inputs, so the cause isn't the image. The slow builds share one signature in Native Image's own report: a few hundred long GCs instead of 1,200 to 1,600 short ones (126 s in 430 GCs against 16 s in 1,266), a CPU load of 1.6 to 1.8 of 3 instead of 2.4, and a peak RSS stuck near 2.7 GB, with "GC warning: 55 % of the time" on #241.

Two parts, measured on this pull request:

1. **Memory.** Native Image sizes its heap from the runner's total memory when `CI` is set (5.68 GB of 7). `runner-memory.sh` shows a fresh macOS runner with only 120 MB free and 4 GB in file-backed pages; the heap then lands in the memory compressor. It wasn't the JVM tests: the first split run built on fresh runners and was as slow (smoke 799 s, `jharness` 651 s, again with the GC warning and a 2.6 GB peak). `sudo purge` before the build frees about 4 GB; with it the peak RSS rose to 3.2 GB, the GC warning went away and the GC share fell from 31 % to 24 %. The jobs keep it, with Spotlight indexing off.
2. **The runner.** With memory free, the same build still took 418 s on one runner and 141 s on another (#241's fastest run): the CPU load stays at 1.7 of 3 and "Compiling methods" alone takes 143 s against 32. That variance is the hosted macOS runner's and can't be fixed in the workflow; the split takes the native builds off each other's path, so a slow one no longer delays the others.

### Why the macOS watchdog cancelled runs (AC-06)

From the 120 `ci-macos` runs of 2026-12-08 to 12-11: 25 runs had a job that never got a runner. In 23 of them, zero to two of this repository's macOS jobs were running, so GitHub had no runner, not the account limit; in two (the 07:51 and 23:10 bursts), five were running. Jobs that miss GitHub's first placement start at about 303 s (11 runs) or 604 s (3 runs), or GitHub cancels them at 901 s (3 `master` runs). The 5-minute watchdog therefore cancels exactly the jobs that missed two placements; that is D-149 working as decided, and the manual `gh run rerun` after it was the cost. With the split, a run has four macOS jobs at once, so the old watchdog would also have cancelled runs that only waited for this account's own five slots, and would have watched one job by name. The fix: exit once any macOS job of the run has a runner, don't count time while other runs hold the slots, check once more before cancelling, and rerun automatically (D-117 had kept automatic reruns for later "if cancellations continue").

### `-Ob` for the model helper (AC-03)

Measured on this pull request's first run (helper built with `-Ob` on every target, case sets after it):

| Target | Helper build | Reviewer step | Reviewer step before (#241, `-O2`) |
| --- | --- | --- | --- |
| macos-aarch64 | 104 s | 432 s | 426 s |
| linux-amd64 | about 45 s | 432 s | 341 s |
| linux-aarch64 | about 40 s | 330 s | 224 s |

On macOS `-Ob` halves the build and the case sets take as long. On Linux the case sets ran about 100 s longer than the build saved, and with the sets in the helper job that time is on the path. So the helper builds with `-Ob` on macOS pull requests only.

### Parallel JVM tests (AC-07)

`mvn -o verify` of the whole build (1,122 tests) on an 8-core Linux machine, three runs each:

| Mode | Runs (s) | Failures |
| --- | --- | --- |
| Serial (as CI runs it) | 460, 366, 364 | none |
| `-T 4` (modules in parallel, each in its own surefire JVM) | 300, 299, 300 | none |

`-T 4` passed every time and was 18 % faster here. Not adopted: after the split, the JVM tests job is off the longest path on every target (linux-amd64: tests 9.5 minutes, the jharness and package path 14), so it wouldn't shorten any run; CI's runners have 3 (macOS) and 4 cores, not 8, so the gain shrinks; and the TUI tests have timed out on the 3-core macOS runner before (D-117), which parallel modules would make likelier. Revisit if the JVM tests become a target's longest job.

## Out of scope

- Fewer or weaker checks of any kind.
- Changing `release.yml` or `nightly.yml` (their builds keep their own jobs and flags).
- A larger macOS runner (paid) or self-hosted runners.

## Dependencies and assumptions

- D-143 (`-Ob` on pull requests), D-149 (the macOS watchdog), D-139 (SonarQube Cloud as a report), D-137 (release candidates from CI).
- No branch protection: the aggregate job keeps the old check names anyway.
- GitHub's Free plan runs at most five macOS jobs at once per account; a run now uses four, so two runs at once queue part of their jobs.

## Open questions

None.
