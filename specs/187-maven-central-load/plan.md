# Plan 187 — Fewer requests to Maven Central from CI

Spec: `spec.md` · Status: Draft · Created: 2026-12-15

## Approach

- Count what one clean resolve asks Maven Central for, on Maven 3.9.12 (CI's runners) and 3.10.1, before any change: the full build with coverage, SpotBugs, and the tools run of `maven-pins.py` (SpotBugs, PIT, dependency-check), each with `-Dmaven.repo.local` in an empty folder and the transfer log on.
- Read the failing CI jobs' logs for the 429s: which files, which Maven.
- `.github/actions/host-setup/action.yml`: the new cache key and restore keys, and a step that installs `.github/maven-settings.xml` as the runner Maven's global settings (`conf/settings.xml`, with `sudo` where Maven is root's), so `maven-pins.py` and `reproducible-check.py` read them too. Not `MAVEN_ARGS`: the workflows' own `MAVEN_ARGS` env wins over a value written to `GITHUB_ENV`. Not `~/.m2/settings.xml`: JHarness's sandbox binds an empty file over it in the Maven its tests run, and Maven fails on an empty settings file (the first CI run of this branch, `BuildToolsTest.mavenRunsInTheSandbox`).
- `dependencies.yml`, `release.yml`, `nightly.yml` (`fuzz`, `mutation`): their copies of setup-graalvm, the cache and the first read become `./.github/actions/host-setup` with `tools` and `go` off.
- Tests first for `scripts/maven-plugin-versions.py`, then the script and its `lint` step.
- `.mvn/maven.config`: the prefix filter off. Refresh the pins with both Mavens; `check` with each.
- Check the mirror: downloads come from it first; a stand-in mirror that answers 429 to everything still gives a passing build.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency or plugin added; the binary is unchanged | Yes |
| II Host owns side effects | No runtime change | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No `ProcessRunner` change; the checker reads files only | Yes |
| V Proxy | No runtime network change; the mirror is CI's build only | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | The pins hold for every repository; a missing pin still fails; no check is removed | Yes |
| VIII Events | No new action | Yes |
| IX Native first | Native builds resolve through the same settings and pins on Linux and macOS | Yes |
| X Tested | The checker's cases; clean resolves on both Mavens; a 429 mirror falls back | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Cache key, mirror step | `.github/actions/host-setup/action.yml` |
| CI settings (the mirror) | `.github/maven-settings.xml` |
| Jobs through the host setup | `.github/workflows/dependencies.yml`, `release.yml`, `nightly.yml` |
| Spike goal with coordinates | `.github/workflows/spike.yml` |
| Plugin version check | `scripts/maven-plugin-versions.py`, `scripts/maven-plugin-versions-test.py`, `ci.yml` `lint` |
| Prefix filter off | `.mvn/maven.config` |
| Pins | `.mvn/checksums/checksums.sha256` |
| Docs | `CONTRIBUTING.md`, `docs/threat-model.md`, `product/decisions.md`, `product/roadmap.md` |

## Workflows that run Maven

| Workflow | Jobs | Cache |
| --- | --- | --- |
| `ci.yml` | `Maven pins`, `spotbugs` (and `build.yml` through it) | Host setup |
| `build.yml` | JVM tests, smoke, `jharness`, model helper (package: no Maven) | Host setup |
| `ci-macos.yml`, `ci-macos-rerun.yml` | `build.yml` on macOS; the rerun runs no Maven | Host setup |
| `nightly.yml` | `fuzz`, `mutation`, `native future defaults`, soak and load | Host setup (fuzz and mutation moved to it) |
| `dependencies.yml` | dependency-check | Host setup (moved) |
| `release.yml` | build | Host setup (moved) |
| `spike.yml` | spike builds | setup-graalvm's `cache: maven`: own POM, no pins, thrown away |
| `codeql.yml` | analyze | None: `build-mode: none` runs no Maven |

## Measurements

One clean resolve: an empty local repository, then the three runs CI's builds make (`install -Pcoverage -Dtest=VersionTest`, the `maven-pins.py` tools run with SpotBugs, PIT and dependency-check, and `package` with the SpotBugs gate), counted from Maven's transfer log (`Downloading from`; Maven 3.10's prefix list from its `auto-discovered prefixes` lines). 2026-12-15, this machine.

| Requests | 3.9.12 before | 3.9.12 after | 3.9.12 after, CI settings | 3.10.1 before | 3.10.1 after | 3.10.1 after, CI settings |
| --- | --- | --- | --- | --- | --- | --- |
| To Maven Central | 1,125 | 1,119 | 0 | 1,071 + prefix list | 1,071 | 0 |
| Group `maven-metadata.xml` | 6 | 0 | 0 | 0 | 0 | 0 |
| `.meta/prefixes.txt` | 0 | 0 | 0 | loaded 3 times (one per run), and 3 failed tries at `maven.java.net`, a repository a dependency's POM names | 0 | 0 |
| To Google's copy | 0 | 0 | 1,119 | 0 | 0 | 1,071 |
| Build | passes | passes | passes | passes | passes | passes |

The six metadata files came from the two goals called by prefix (`spotbugs:spotbugs`, `dependency-check:aggregate`): one prefix call alone (`spotbugs:spotbugs` on `jharness-events`) asked for five of them, the same call by coordinates for none. They expire daily, so a cache older than a day asked again.

Fallback, with a stand-in mirror on `127.0.0.1` that answers 429 to every request (`-pl jharness-events -am test-compile`, an empty repository, one retry): Maven 3.9.12 asked it for 401 files twice each and got all 401 from Maven Central, build passing; Maven 3.10.1 the same with 390 files. With `Retry-After: 1` Maven 3.9 waits and still asks twice. Maven 3.10 ignores CI's `aether.connector.http.retryHandler.*` (its keys are `aether.transport.http.retryHandler.*`); CI runs 3.9.

In CI the larger saving is the cache: a pull request that changes no pin restores its job's exact cache, so it downloads nothing; before, a POM edit missed the key and every job's cache held only what the first job to miss had downloaded.

## Checks

- [x] `python3 -I scripts/maven-plugin-versions-test.py` and the script on the repository
- [x] `maven-pins.py update` with both Mavens; `check` with each
- [x] Clean resolves before and after on both Mavens; with the CI settings; with a 429 mirror
- [x] `mvn verify -pl jharness-events,jharness-config -am` and `ArchitectureTest` with a clean repository on both Mavens
- [x] actionlint, `action-pins.py`, ruff, shellcheck, `ThreatModelTest`
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| Google's copy lags a new release (a Dependabot bump) | Maven falls back to Central for the missing file |
| Google's copy answers 429 or fails for every file | Each file falls back to Central after CI's retries (6, 10 s apart, on Maven 3.9), so a run gets slow, not red; if it lasts, delete the `activeProfile` line in `.github/maven-settings.xml` |
| A cache per job uses more of the 10 GB cache space | About 15 caches of 160 to 480 MB; a pull request that changes no pin writes none, where every POM edit wrote three before |
| A user's own `~/.m2/settings.xml` breaks JHarness's `maven` tool: the sandbox hides it as an empty file and Maven refuses that (found here, a product bug from D-213, not fixed in this spec) | Reported as an open question; CI avoids it by using the global settings |
| Maven 3.10 needs a file Maven 3.9 doesn't (or the reverse) | Pins are refreshed and checked with both |
