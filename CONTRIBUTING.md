# Contributing to JHarness

Thanks for helping. JHarness is planned with spec-driven development: the docs in this repository are the source of truth.

## Before you start

1. Read `product/constitution.md`. Every change must follow it.
2. Check `product/decisions.md`. Don't contradict an accepted decision (`D-NNN`); open an issue to propose a change instead.
3. Find or open an issue for the work, so it can be matched to a roadmap item in `product/roadmap.md`.

## How a change is made

1. Every feature has a spec folder `specs/NNN-<slug>/` with `spec.md`, `plan.md` and `tasks.md`. No production code without one (Article XI).
2. Work on a branch named after the spec (`NNN-<slug>`) and open a pull request to `master`.
3. Tick tasks in `tasks.md` as they are done; each task names the acceptance criteria (`AC-NN`) it proves.
4. Small fixes (typos, docs, a bug with a regression test) don't need a spec.

## Build and test

| Need | Version |
| --- | --- |
| JDK | Oracle GraalVM 25.x for Java 25 |
| Build tool | Maven 3.9+ |

Develop and run tests on the JVM. Native builds run in CI and before releases.

```sh
mvn -B install                                     # every module, with its tests
mvn -B -Pnative -pl jharness-cli -am package -DskipTests   # the jharness binary in jharness-cli/target/
GRAALVM_QUICK_BUILD=true mvn -B -Pnative -pl jharness-cli package -DskipTests   # quick build: about a third faster, slower binary
```

CI runs in two workflows that call `build.yml` (spec 116, D-149): `ci` (lint, linux-amd64, linux-aarch64) and `ci-macos` (macos-aarch64). On a pull request, `ci-macos` is cancelled when no macOS runner takes the job within 5 minutes; the commit is then checked on a local macOS machine (`mvn verify`, plus a native build and `scripts/tui-pty-check.py` when the native build, its metadata or resources change), and may be merged with every other check green. A macOS job that ran and failed always blocks. Spec 138 (D-173): a run that got no macOS runner is started again by `ci-macos-rerun`, twice at most, before the local run is needed; the watchdog doesn't count time while this repository's other runs hold the five macOS slots GitHub allows at once.

Each target's checks run as parallel jobs (spec 138): the JVM tests, one job per native image, and the local reviewer with the release scripts and the candidate archive; the job named after the target passes only when every part passed. Pull requests build the smoke, `jharness` and model helper images with `-Ob` (specs 108 and 138); `master`, where release candidates come from, and releases build them fully optimized. Every job that uses Maven sets it up through `.github/actions/host-setup`, which restores the job's Maven cache and reads the build with `scripts/maven-resolve.sh`, retrying Maven Central's 429s. Spec 187 (D-223) cuts the requests that draw them:

| Part | What |
| --- | --- |
| Cache key | `maven-OS-ARCH-HASH`, `HASH` over `.mvn/checksums/checksums.sha256`, `.mvn/maven.config` and `.github/maven-settings.xml`: a pom edit that changes no pin keeps the cache. One job per OS and architecture saves it (`save-maven-cache` on the host setup: the `Maven pins` job on Linux x64, the JVM tests job elsewhere), after resolving what every job there needs; the others only restore. A miss restores the last cache of the OS and architecture |
| Mirror | The host setup installs `.github/maven-settings.xml` as the runner Maven's global settings (`conf/settings.xml`; not `~/.m2/settings.xml`, which JHarness's sandbox hides from the Maven its tests run): Maven reads Google's copy of Maven Central (as `central`) first and Central (`central-fallback`) when a file is missing there or the request fails. The pins hold whichever served it; `maven-pins.py selftest` shows a mirror's changed file fails the build. Local builds use Central (or your own settings) |
| Prefix list | `.mvn/maven.config` turns off Maven 3.10's download of `.meta/prefixes.txt` |
| Plugin versions | A goal called by prefix (`spotbugs:check`) makes Maven read each plugin group's metadata from Central to find the plugin, even one the root pom manages (five requests on Maven 3.9). Workflows and scripts call goals as `group:artifact:goal`, with the version in the root pom's `pluginManagement`, or as `group:artifact:version:goal`; the `lint` job's `scripts/maven-plugin-versions.py` warns early on the common forms of a prefix call or a missing version (best effort: it misses some, such as a prefix reaching `mvn` through a variable). Maven's metadata isn't pinned, so what holds is the host setup's guard: it fails a CI job whose build downloaded any `maven-metadata.xml`. Locally the short forms below are fine |

### Tests and checks

Every kind of test and check, what it catches, where it runs and how to run it locally is in [docs/testing/README.md](docs/testing/README.md), with what isn't done and why. The build checks and linters, pinned actions and Maven artifacts, third-party notices and reproducible jars are in [docs/testing/static-analysis.md](docs/testing/static-analysis.md); property tests, fuzzing, mutation testing, coverage floors and sandbox skips in [docs/testing/property-fuzz-mutation.md](docs/testing/property-fuzz-mutation.md); chaos tests in [docs/testing/chaos.md](docs/testing/chaos.md); and contract tests in [docs/testing/contract-tests.md](docs/testing/contract-tests.md).

A new kind of test writes its doc into `docs/testing/` and adds its row to the index; `scripts/testing-docs-check.py` (in the `lint` job) fails when a CI job, a `scripts/*-check*` script or a file in `docs/testing/` isn't named there, or when the index names one that is gone.

### Code conventions (spec 103, D-136)

Each is a check, so the build says when one is missed:

| Convention | Check |
| --- | --- |
| Read the environment through `dev.jharness.config.Environment`, never `System.getenv` | `ArchitectureTest` "environment" |
| Give every thread a name: `Thread.ofVirtual().name("jharness-…")`, `Thread.ofPlatform().name(…)`, executors with a named `factory()` | `ArchitectureTest` "thread name" |
| In tests, wait with `Await.until("what", () -> condition)` (from `jharness-events`' test jar). A sleep that must be real time says why on its line: `// real time: a slow server` | `ArchitectureTest.testsSleepOnlyWithAReason` |
| A timed wait on the Esc watcher, retry or plugin display paths reads a `HostClock` (`HostClock.SYSTEM` in the product); a test of it passes a `SimClock` and moves time itself ([docs/testing/deterministic-sim.md](docs/testing/deterministic-sim.md), spec 183) | The tests on `SimClock` hang and fail on a wait that bypasses it |
| Case changes on identifiers use `Locale.ROOT` | Error Prone (spec 102) |
| Java files are laid out by palantir-java-format: run `mvn com.diffplug.spotless:spotless-maven-plugin:apply` before pushing | `spotless:check` in the `spotbugs` job (spec 182, D-218) |
| No code that nothing uses: remove it, or list it with its reason in `config/unused-code-allowlist.txt` | `scripts/UnusedCode.java` in the `spotbugs` job (spec 182) |
| A change to the event stream or the TUI's screen updates its golden files on purpose: `-Djharness.golden.update=true`, then review the diff | `EventStreamGoldenTest`, `TuiFramesGoldenTest` ([golden-tests.md](docs/testing/golden-tests.md)) |

### Large classes

A class that has grown several concerns is split when a spec changes it anyway: that spec moves the concern it works on
into a class of its own, with the tests that cover it. A refactor with no change in behaviour gets a spec of its own
only when it removes a real risk, since the largest classes (`Session`, `HostApi`, `Tui`) are also the ones with the
most security rules and tests.

## Rules that reviewers check

- Agent JavaScript reaches the world only through the `api` facade; only strings and JSON cross the isolate boundary.
- Processes start only through `ProcessRunner` with typed arguments. Never `sh -c`, never a command string.
- Network traffic goes only through the host egress proxy.
- Every new dependency builds and runs under Native Image on Linux and macOS.
- Security rules have tests; a security bug gets a regression test first.

## Commits and pull requests

- Short imperative subjects: `Add ProcessRunner argument checks`.
- One focused change per pull request.

## Security issues

Don't report them in public. See `SECURITY.md`.

## License

By contributing you agree that your contribution is licensed under the MIT License in `LICENSE`.
