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
NATIVE_IMAGE_OPTIONS=-Ob mvn -B -Pnative -pl jharness-cli package -DskipTests   # quick build: about a third faster, slower binary
```

CI runs in two workflows that call `build.yml` (spec 116, D-149): `ci` (lint, linux-amd64, linux-aarch64) and `ci-macos` (macos-aarch64). On a pull request, `ci-macos` is cancelled when no macOS runner takes the job within 5 minutes; the commit is then checked on a local macOS machine (`mvn verify`, plus a native build and `scripts/tui-pty-check.py` when the native build, its metadata or resources change), and may be merged with every other check green. A macOS job that ran and failed always blocks. Spec 138 (D-173): a run that got no macOS runner is started again by `ci-macos-rerun`, twice at most, before the local run is needed; the watchdog doesn't count time while this repository's other runs hold the five macOS slots GitHub allows at once.

Each target's checks run as parallel jobs (spec 138): the JVM tests, one job per native image, and the local reviewer with the release scripts and the candidate archive; the job named after the target passes only when every part passed. Pull requests build the smoke, `jharness` and model helper images with `-Ob` (specs 108 and 138); `master`, where release candidates come from, and releases build them fully optimized. Every job that uses Maven restores the last Maven cache even after a pom change and reads the build with `scripts/maven-resolve.sh`, which retries Maven Central's 429s.

### Tests and checks

Every kind of test and check, what it catches, where it runs and how to run it locally is in [docs/testing/README.md](docs/testing/README.md), with what isn't done and why. The build checks and linters are in [docs/testing/static-analysis.md](docs/testing/static-analysis.md), property tests, fuzzing and mutation testing in [docs/testing/property-fuzz-mutation.md](docs/testing/property-fuzz-mutation.md), and chaos tests in [docs/testing/chaos.md](docs/testing/chaos.md).

A new kind of test writes its doc into `docs/testing/` and adds its row to the index; `scripts/testing-docs-check.py` (in the `lint` job) fails when a CI job, a `scripts/*-check*` script or a file in `docs/testing/` isn't named there, or when the index names one that is gone.

### Code conventions (spec 103, D-136)

Each is a check, so the build says when one is missed:

| Convention | Check |
| --- | --- |
| Read the environment through `dev.jharness.config.Environment`, never `System.getenv` | `ArchitectureTest` "environment" |
| Give every thread a name: `Thread.ofVirtual().name("jharness-…")`, `Thread.ofPlatform().name(…)`, executors with a named `factory()` | `ArchitectureTest` "thread name" |
| In tests, wait with `Await.until("what", () -> condition)` (from `jharness-events`' test jar). A sleep that must be real time says why on its line: `// real time: a slow server` | `ArchitectureTest.testsSleepOnlyWithAReason` |
| Case changes on identifiers use `Locale.ROOT` | Error Prone (spec 102) |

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
