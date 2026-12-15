# Plan 187 — Fewer requests to Maven Central from CI

Spec: `spec.md` · Status: Draft · Created: 2026-12-15

## Approach

- Count what one clean resolve asks Maven Central for, on Maven 3.9.12 (CI's runners) and 3.10.1, before any change: the full build with coverage, SpotBugs, and the tools run of `maven-pins.py` (SpotBugs, PIT, dependency-check), each with `-Dmaven.repo.local` in an empty folder and the transfer log on.
- Read the failing CI jobs' logs for the 429s: which files, which Maven.
- `.github/actions/host-setup/action.yml`: the new cache key and restore keys, and a step that copies `.github/maven-settings.xml` to `~/.m2/settings.xml` (user settings, so `maven-pins.py` and `reproducible-check.py` read them too; the workflows' `MAVEN_ARGS` env would win over a value written to `GITHUB_ENV`).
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

MEASUREMENTS

## Checks

- [ ] `python3 -I scripts/maven-plugin-versions-test.py` and the script on the repository
- [ ] `maven-pins.py update` with both Mavens; `check` with each
- [ ] Clean resolves before and after on both Mavens; with the CI settings; with a 429 mirror
- [ ] `mvn verify -pl jharness-events,jharness-config -am` and `ArchitectureTest` with a clean repository on both Mavens
- [ ] actionlint, `action-pins.py`, ruff, shellcheck, `ThreatModelTest`
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| Google's copy lags a new release (a Dependabot bump) | Maven falls back to Central for the missing file |
| A cache per job uses more of the 10 GB cache space | About 15 caches of 160 to 480 MB; a pull request that changes no pin writes none, where every POM edit wrote three before |
| A runner image ships `~/.m2/settings.xml` | The host setup keeps it and warns; builds read Central only |
| Maven 3.10 needs a file Maven 3.9 doesn't (or the reverse) | Pins are refreshed and checked with both |
