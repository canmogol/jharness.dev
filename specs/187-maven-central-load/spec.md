# Spec 187 — Fewer requests to Maven Central from CI

Status: Draft · Phase: After v0.1 · Created: 2026-12-15

## Summary

CI jobs fail or slow down on HTTP 429 from Maven Central: GitHub's hosted runners share addresses, and Central limits them. The answers that failed were Maven 3.10's `.meta/prefixes.txt`, plugin POMs, and group metadata (`org/apache/maven/plugins/maven-metadata.xml` and five more) that Maven reads to find a plugin called by a prefix nothing in the POM has. Since spec 178 (D-214) every artifact is pinned by SHA-256, which makes the set of downloads fixed and any source of them safe. This spec keys the Maven cache on the pins instead of the POMs, one cache per job; gives every plugin a build calls a fixed version and adds a lint check that keeps it so; turns off the prefix-list download; and lets CI read Google's copy of Maven Central first, with Central as the fallback.

## Roadmap items

- Fewer requests to Maven Central from CI: the Maven cache keyed on the pins, one per OS and architecture saved by one job; every plugin called with a fixed version, checked in lint; no prefix list download; Google's copy of Maven Central first in CI, Central as the fallback (D-223, spec 187)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A CI run doesn't fail or wait on Maven Central's 429s | User, 2026-12-15 |
| — | A pull request that changes no dependency starts from a full Maven cache | User, 2026-12-15 |
| — | A maintainer who calls a new plugin goal in a workflow or script learns in lint that it needs a version | User, 2026-12-15 |

## Causes

| Request | Who makes it | Why |
| --- | --- | --- |
| `.meta/prefixes.txt` (350 KB) | Maven 3.10 (Resolver 2), once per run and repository (a dependency's POM may name more repositories, which get asked too) | Its prefix filter is on by default and downloads the repository's prefix list; Maven 3.9 (Resolver 1.9) reads only a local file |
| Group `maven-metadata.xml` (`org.apache.maven.plugins`, `org.codehaus.mojo`, and each group of the POM's plugins) | Maven 3.9, for every goal called by prefix (`spotbugs:check`), even one whose plugin the POM manages: five or six requests per clean build, again each day the metadata expires | It reads the plugin groups' metadata to map the prefix; a 429 there failed the `Maven pins` job four times in a row on 2026-12-15 (a branch's `dependency:` goal, which no plugin in the POM has) |
| Plugin and artifact POMs and jars | Every job with a cache that misses them | The cache key was the POMs' hash, so any POM edit started a new key; a cache is written only on a miss, so the first job to miss (often a small one) fixed its contents for every job after it |

## Design

| Part | Choice |
| --- | --- |
| Cache key | `maven-OS-ARCH-HASH` with `HASH` over `.mvn/checksums/checksums.sha256`, `.mvn/maven.config` and `.github/maven-settings.xml`: what decides the downloads. A POM edit that changes no dependency keeps the key |
| One cache per OS and architecture | Saved by one job that resolves the union, since a cache isn't written again under its key: the `Maven pins` job on Linux x64 (every CI build's artifacts, all three isolates, SpotBugs, PIT, dependency-check), the JVM tests job on Linux arm64 and macOS. Before saving a new cache each also loads the native-image plugin (`-Pnative -DskipNativeBuild=true package` on `jharness-testkit`). Every other job only restores (`actions/cache/restore`), so a pull request that changes no pin writes no cache. A first try kept one cache per job, which filled GitHub's 10 GB limit (one ref held 5.8 GiB) and gave nightly's five `fuzz` legs one key |
| Fallback | `restore-keys`: the last cache of the OS and architecture |
| Size | About 0.5 GB (Linux x64) + 0.2 GB (Linux arm64) + 0.2 GB (macOS) per pinned set: about 0.9 GB for master, 0.9 GB more for each open pull request that changes pins |
| Every Maven job | Through `.github/actions/host-setup`: `dependencies.yml`, `release.yml` and `nightly.yml`'s `fuzz` and `mutation` jobs had a copy of the cache step; they now use the action (GraalVM, cache, mirror, first read). `spike.yml` keeps setup-graalvm's own cache: the spike has its own POM and no pins (spec 178). `codeql.yml` runs no Maven (`build-mode: none`) |
| Plugin versions | Every plugin the builds call already had a version in the root POM. Workflows and scripts now call goals by coordinates: `com.github.spotbugs:spotbugs-maven-plugin:check`, `org.owasp:dependency-check-maven:aggregate`, `org.apache.maven.plugins:maven-surefire-plugin:test` (version from the POM), and the spike's `maven-dependency-plugin:3.11.0:build-classpath` (its own POM manages none). `scripts/maven-plugin-versions.py`, a best-effort early warning (the metadata guard is what holds), fails on a goal by prefix in its common forms (any `x:y` on a line that runs `mvn` or names `MVN`/`MAVEN_ARGS`, and a known plugin prefix anywhere; every `.yml`, `.sh`, `.py`, `.js` file and `.mvn/*.config` outside `src/`, `spike/` and the docs; an unlisted prefix through a variable or folded block, `mvnd` and other file types get past it), on `group:artifact:goal` without a managed version, on a module POM's plugin without one and on an unmanaged lifecycle plugin; `scripts/maven-plugin-versions-test.py` covers it; both run in the `lint` job. Stricter than "no unmanaged prefix": a managed prefix still made Maven 3.9 read five groups' metadata |
| Prefix list | `-Daether.remoteRepositoryFilter.prefixes=false` in `.mvn/maven.config`, so local builds on Maven 3.10 skip it too; 3.9 ignores it |
| Mirror | `.github/maven-settings.xml`, installed by the host setup as the runner Maven's global settings (`MAVEN_HOME/conf/settings.xml`), so every `mvn` in the job reads it: an active profile makes `central` Google's copy of Maven Central (`https://maven-central.storage-download.googleapis.com/maven2/`) and adds Maven Central as `central-fallback`, for artifacts and plugins. Maven tries a project's repositories in order and moves to the next when one doesn't have the file or fails, a 429 included. The id `central` makes the local repository record the mirror's files as `central`'s, so a Maven without these settings (JHarness's sandboxed Maven in the tests, a later job) uses them instead of seeing them as "present, but unavailable"; only a file the fallback served carries the other id. CI only: a developer's own settings stay theirs |
| Safety | The pins are checked whatever repository served the file (`originAware=false`), so a changed artifact from the mirror fails the build as one from Central does, with no fallback to Central (T-62, T-66). `maven-pins.py selftest` shows it: through a stand-in mirror on 127.0.0.1 the build passes, and when the mirror serves a changed plugin POM with checksums to match, it fails and the stand-in fallback is never asked for that file |
| Metadata guard | `maven-metadata.xml` isn't pinned, and Maven 3.9 reads group metadata for a goal by prefix: a changed file made `spotbugs:check` run native-maven-plugin. CI's builds read none, so `.github/actions/maven-metadata-guard` (a local JavaScript action in the host setup) drops any `maven-metadata-<repository>.xml` a restored cache brought and, after the job, fails it if one is in `~/.m2/repository` (`maven-metadata-local.xml` is mvn install's own). This holds whatever the lint misses; `scripts/maven-metadata-guard-check.sh` tests it in `lint` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Every workflow job that runs Maven against the pinned build gets its cache from the host setup action, keyed on the pins, `.mvn/maven.config` and the CI settings with OS and architecture, with a restore-key fallback; one job per OS and architecture saves it and the rest only restore; the spec names the workflows that don't use it and why. |
| AC-02 | `scripts/maven-plugin-versions.py` fails on a goal by prefix, on coordinates without a managed version, a module plugin without a version and an unmanaged lifecycle plugin, naming file and line; its test covers each; it passes on this repository and runs in `lint`. |
| AC-03 | The pins are refreshed with Maven 3.9.12 and 3.10.1, and `maven-pins.py check` passes with each. |
| AC-04 | A clean resolve requests no `prefixes.txt` and no group metadata, on both Mavens; `mvn verify` with `-am` of a module or two and `ArchitectureTest` pass with a clean local repository on both, with and without the CI settings. |
| AC-05 | With the CI settings Maven downloads from Google's copy first, and a mirror that answers 429 to everything still gives a passing build from Central; a mirror that serves a changed artifact fails the build with no fallback (`maven-pins.py selftest`); files the mirror served are usable by a Maven run without the CI settings. |
| AC-08 | A CI job fails when one of its Maven builds downloaded `maven-metadata.xml`; the lint warns early on a known prefix in a folded block, an env value, a variable and `.mvn/maven.config` (best effort). |
| AC-06 | The number of requests to Central in one clean resolve is measured before and after and recorded in the plan. |
| AC-07 | `CONTRIBUTING.md` (both Mavens for the refresh, the cache key, the mirror), the threat model (T-66), D-223, Q234 and the roadmap say so; actionlint, `action-pins.py`, ruff and `ThreatModelTest` pass. |

## Out of scope

- A Maven repository manager or proxy of our own.
- Pinning GraalVM, Maven itself or the runner images.
- The mirror for developers' builds.
- The spike's build (thrown away; no pins).

## Open questions

| Question | Note |
| --- | --- |
| Should JHarness's `maven` tool pass `--settings` with its own file when `~/.m2/settings.xml` exists and is hidden? | Found here: since D-213 the sandbox binds an empty file over `~/.m2/settings.xml`, and Maven stops with `Error executing Maven` on an empty settings file, so every user with that file can't run the `maven` tool unless a tool file gives it back with `reads`. Outside this spec; needs its own regression test |

## Dependencies and assumptions

- Google's copy of Maven Central is public, free and kept in step with Central; when it lags (a release minutes old) Central answers.
- Not `~/.m2/settings.xml`: JHarness's sandbox hides that file from the children it runs (D-213), binding an empty file over it, and Maven fails on an empty settings file; the first try did that and failed `BuildToolsTest.mavenRunsInTheSandbox`. The Maven runs through JHarness pass their own `--global-settings`, so they don't see the mirror.
