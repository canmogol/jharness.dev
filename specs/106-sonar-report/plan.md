# Plan 106 — SonarQube Cloud analysis as a report

Spec: `spec.md` · Status: Draft · Created: 2026-12-08

## Approach

- **Same job, after the tests.** The linux-amd64 job already compiles everything and writes `*/target/site/jacoco/jacoco.xml` (spec 103). The Sonar step runs `sonar-maven-plugin` on that build: no second build, and Sonar sees bytecode and coverage.
- **Full history on linux-amd64.** The checkout fetches all history there (`fetch-depth: 0`), which Sonar needs for blame and new code; the other targets keep a shallow clone.
- **Report only.** `continue-on-error: true`, `-Dsonar.qualitygate.wait=false`, `timeout-minutes: 15`.
- **No token, no analysis.** Fork and Dependabot runs don't get the secret; the step then writes a skip note to the job summary and exits 0.
- **Settings in the pom.** `sonar.organization`, `sonar.projectKey` and `sonar.host.url` are root `pom.xml` properties, so a local run uses the same project.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | CI only; the shipped binary doesn't change | Yes |
| II Host owns side effects | No runtime change | Yes |
| III Untrusted | No sandbox, isolate or limit change | Yes |
| IV No shell | No `ProcessRunner` change; the CI step runs Maven | Yes |
| V Proxy | No runtime network change; the analysis upload is CI traffic | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | The token is a secret in the step's environment only; fork PRs never get it | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No runtime dependency; the scanner is a build-time Maven plugin, pinned | Yes |
| X Tested | The first runs on this PR and on `master` are the check; actionlint checks the workflow | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where | What |
| --- | --- | --- |
| Properties | `pom.xml` | `sonar.organization=canmogol-github`, `sonar.projectKey=canmogol_jharness.dev`, `sonar.host.url=https://sonarcloud.io` |
| Plugin version | `pom.xml` | `sonar.plugin.version` 5.9.0.7382 |
| Checkout | `.github/workflows/ci.yml` | `fetch-depth: 0` on linux-amd64 |
| Step | `.github/workflows/ci.yml` | `SonarQube Cloud (report only)` after the coverage report |

## Checks

- [ ] actionlint passes (the CI lint job)
- [ ] The PR's linux-amd64 job runs the analysis, and the project page shows the PR
- [ ] After merge, `master`'s run shows on the project page with coverage
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| Sonar is down or slow | The step can't fail the job and stops after 15 minutes |
| The token leaks into logs | Only an environment variable; GitHub masks it; the command line names no secret |
| A full clone slows the job | Only on linux-amd64; the repo is small |
