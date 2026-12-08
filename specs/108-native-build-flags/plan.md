# Plan 108 — CI build speed and reliability

Spec: `spec.md` · Status: Draft · Created: 2026-12-08

## Approach

- **`-Ob`.** `NATIVE_IMAGE_OPTIONS` on the two native steps in `ci.yml`, set to `-Ob` only when the event is a pull request. No pom change, so local and release builds are untouched. Measured locally (`jharness`, linux-amd64): 165 s and 219 MB with `-Ob`, 243 s and 238 MB without; `--version` 29 ms against 21 ms.
- **Future defaults.** A `future-defaults` job in `nightly.yml` with `NATIVE_IMAGE_OPTIONS=--future-defaults=all` and `continue-on-error: true`; a summary step lists each step's outcome.
- **Maven.** `setup-graalvm`'s `cache: maven` keys on the poms only, so any pom change (every Dependabot bump) started empty and downloaded everything. `actions/cache` with `restore-keys` falls back to the last cache. `scripts/maven-resolve.sh` reads the build first, where #203's 429 hit (an imported BOM), and retries; later downloads already have the resolver's retries.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Releases and release candidates are still built at `-O2`; `-Ob` binaries are only checked, never shipped | Yes |
| II Host owns side effects | CI only | Yes |
| III Untrusted | No sandbox, isolate or limit change | Yes |
| IV No shell | CI only; no `ProcessRunner` change | Yes |
| V Proxy | No runtime network change | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Shipped binaries unchanged | Yes |
| VIII Events | No new action | Yes |
| IX Native first | Native builds are the subject; the nightly report watches future GraalVM defaults | Yes |
| X Tested | This PR's CI runs `-Ob` and the cache and retry; the nightly report after merge | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| `-Ob` | `.github/workflows/ci.yml` (Native smoke binary, Native jharness binary) |
| Future defaults | `.github/workflows/nightly.yml` (`future-defaults`) |
| Cache and read | `ci.yml`, `nightly.yml`, `dependencies.yml`, `release.yml`; `scripts/maven-resolve.sh` |
| Docs | `CONTRIBUTING.md` |

## Checks

- [x] `native-image` 25.0.5.1 accepts `-Ob` and `--future-defaults=all`; a local `-Ob` build is faster
- [x] `scripts/maven-resolve.sh` passes on a complete local repository
- [ ] This PR's native steps log `optimization level: b`; `master`'s next run logs level 2
- [ ] The first nightly `future-defaults` report
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A bug only `-O2` shows slips through a pull request | `master` runs every check again on the optimized build before a candidate is made |
| The cache grows with old versions | It is rebuilt when the poms change and GitHub evicts unused caches after 7 days |
