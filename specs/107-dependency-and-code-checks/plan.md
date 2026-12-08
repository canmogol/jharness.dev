# Plan 107 — Dependency and code checks

Spec: `spec.md` · Status: Draft · Created: 2026-12-08

## Approach

- **dependency-check** in its own workflow, so it runs only when dependencies change and nightly. `aggregate` at the root scans every module's runtime dependencies in one report. The NVD data is cached weekly; the first download with a key takes minutes.
- **SpotBugs** after a build in the nightly workflow: `effort=Max`, `threshold=Medium`, FindSecBugs as a plugin, `failOnError=false`. Measured locally: about 2 minutes, 293 findings, no analysis errors on Java 25 bytecode.
- **Checkstyle** bound to `validate` in the root `pom.xml`, so every module and every local build checks it. The rule set started from the agreed list and kept only rules the code passes after small fixes: LineLength at 130 would hit 1,722 lines (779 in main code, about two thirds of them code rather than long strings), so the limit is 210 for Java code only, with Javadoc, imports, packages and URLs exempt; the 10 code lines over it were wrapped (a long keystore string became a text block). Unused imports (12), one tab and one long lambda in tests were fixed too.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Build and CI only; the shipped binary doesn't change | Yes |
| II Host owns side effects | No runtime change | Yes |
| III Untrusted | No sandbox, isolate or limit change | Yes |
| IV No shell | No `ProcessRunner` change | Yes |
| V Proxy | No runtime network change; NVD downloads are CI traffic | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | A vulnerable dependency fails the run; suppressions need a reason and expire | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No runtime dependency; build-time plugins, pinned | Yes |
| X Tested | Checkstyle proven on a bad file; summaries tried on sample reports; the PR runs dependency-check | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Versions, plugin config | root `pom.xml` (`pluginManagement`; Checkstyle bound in `build/plugins`) |
| Rules | `config/checkstyle.xml` |
| Suppressions | `config/dependency-check-suppressions.xml` |
| Workflows | `.github/workflows/dependencies.yml` (new), `nightly.yml` (`spotbugs` job) |
| Summaries | `scripts/dependency-check-summary.py`, `scripts/spotbugs-summary.py` |

## Checks

- [x] `mvn validate` passes on every module; a file with a tab and an empty statement fails it; a 238-character code line fails while longer Javadoc and URL lines pass
- [x] `mvn spotbugs:spotbugs` runs on every module; the summary script reads its reports
- [x] The dependency-check summary reads a sample report (CVSS v2 and v3)
- [ ] This PR's `dependencies` run scans and passes (or lists what to fix or suppress)
- [ ] The first nightly `spotbugs` job after merge
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A new CVE fails the nightly run | That's the point: update the dependency, or suppress with notes and an end date |
| The NVD download is slow or rate-limited | API key, weekly cache, 60-minute timeout |
| Checkstyle blocks a contributor on style | The rule set is small and catches mistakes, not taste |
