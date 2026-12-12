# Spec 156 — Drop SonarCloud and fix its findings

Status: Draft · Phase: After v0.1 · Created: 2026-12-12

## Summary

SonarQube Cloud ran in CI as a report for its trial (spec 106, D-139). The comparison of 2026-12-12 found that about 3 % of its 158 bugs and vulnerabilities were real and not already reported by Error Prone, CodeQL or SpotBugs, while its quality gate failed 39 of 54 pull requests on noise. The user decided to drop it and fix what it found. This spec removes the Sonar job and settings, makes every CI check a merge condition again (D-186 excepted Sonar), pins every GitHub Action to a full commit SHA with a lint check that keeps it so, and fixes four small resource and correctness bugs in the code.

## Roadmap items

- SonarQube Cloud analysis in CI as a report, for one week; then a gate or dropped (D-139, spec 106): dropped (D-192)
- SonarQube Cloud dropped; every action pinned to a commit SHA with a lint check; the hook isolate, Unix proxy socket, context probe interrupt and reviewer timeout fixes it found (D-192, spec 156)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | No check on my pull requests is red for nothing, and every check that runs gates the merge | User, 2026-12-12 ("drop SonarCloud") |
| — | The real problems Sonar found are fixed and stay fixed without it | User, 2026-12-12 ("fix the real findings it turned up") |

## Findings fixed

| # | Where | Problem | Fix |
| --- | --- | --- | --- |
| 1 | `.github/workflows/*.yml`, `.github/actions/host-setup/action.yml` | `graalvm/setup-graalvm@v1.6.11` (8 places) and every other action pinned by a tag, which can be moved to other code; `setup-graalvm` gets `GITHUB_TOKEN` and runs in `release.yml` | Every `uses:` outside the repository names a commit SHA with `# vX.Y.Z` |
| 2 | `HookRunner.read` | A hook's isolate (its engine and thread) leaked when `iso.run` threw or the probe's value was null or short | Closed in a `finally` unless the hook is kept; a probe that doesn't name three types is a load error |
| 3 | `EgressProxy.serveUnix` | The `ServerSocketChannel` leaked when `bind` failed | Closed, then the error is thrown |
| 4 | `ContextProbe.probe` | `catch (Exception)` around `Future.get` swallowed `InterruptedException`: the interrupt was lost and the probe went on waiting | Restore the interrupt and stop waiting |
| 5 | `SystemOneReviewer.send` | A timeout known by its class's simple name, so `HttpConnectTimeoutException` read as "cannot reach it" | `instanceof HttpTimeoutException` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | No SonarQube Cloud job, step, secret use, `sonar.*` property or Sonar plugin remains in `.github/` or the poms; `ci.yml` and `ci-macos.yml` no longer pass `secrets: inherit` to `build.yml`. JaCoCo coverage is still measured, summed in the job summary and uploaded on linux-amd64. |
| AC-02 | Every `uses:` in `.github/workflows/` and `.github/actions/` that isn't a local `./` action names a 40-hex commit SHA followed by `# vX.Y.Z`, the release it was resolved from (an annotated tag dereferenced to its commit). |
| AC-03 | The `lint` job runs `scripts/action-pins-test.py` and then `scripts/action-pins.py`, which fails, naming file and line, on a tag, a branch, a short or upper-case SHA, no ref, or a missing release comment, in workflows and composite actions alike; it failed on master before the pins (64 unpinned uses). |
| AC-04 | Dependabot's `github-actions` updates cover `/` and `/.github/actions/*`, so it moves the SHA pins and their comments in the workflows and in `host-setup`. |
| AC-05 | A hook that fails its check after its isolate started (the probe throws, has no value or names fewer than three types, doesn't run, or defines no function) leaves its isolate closed; a loaded hook keeps its isolate until the runner closes. Tested first. |
| AC-06 | `EgressProxy.serveUnix` on a path it can't bind closes the channel it opened (200 failed binds leave no descriptors open), and a later `serveUnix` works. Tested first. |
| AC-07 | `ContextProbe.probe` on an interrupted thread returns at once with the interrupt still set. Tested first. |
| AC-08 | The system-one reviewer reports any `HttpTimeoutException`, a connect timeout included, as "no answer within N ms". Tested first. |
| AC-09 | `CLAUDE.md`, `CONTRIBUTING.md` (what CI runs, the pin rule and how to update a pin), D-192 (superseding D-139, amending D-186 and D-173), Q203 and the roadmap say so. |

## Out of scope

- Sonar's other findings: `volatile` references (S3077), constant arithmetic (S2184), temp folders and file modes by design, test keystores, the code smells. The comparison judged them noise or style.
- The SpotBugs findings Sonar didn't report, and `ProxyBridge`'s bind leak (the process exits right after it).
- Splitting the methods with high cognitive complexity.
- zizmor or other workflow audits.
- Deleting the SonarQube Cloud project, the GitHub app and the `SONAR_TOKEN` secret: the user does these by hand (below).

## For the user to do by hand

1. Delete the repository secret `SONAR_TOKEN` (Settings, Secrets and variables, Actions).
2. Delete the SonarQube Cloud project `canmogol_jharness.dev` (organization `canmogol-github`), or the organization if nothing else uses it.
3. Uninstall the SonarQube Cloud GitHub app from the account or repository, if it was installed.
4. If branch protection or a ruleset lists `SonarQube Cloud (report only)` or a SonarCloud check, remove it there.

## Dependencies and assumptions

- The action SHAs come from `gh api repos/OWNER/REPO/git/ref/tags/TAG` on 2026-12-12; `github/codeql-action`'s `v4.39.5` is an annotated tag, dereferenced to its commit.
- Dependabot keeps a SHA pin's `# vX.Y.Z` comment in step with the SHA it writes.
