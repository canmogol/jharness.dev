# Spec 106 — SonarQube Cloud analysis as a report

Status: Draft · Phase: After v0.1 · Created: 2026-12-08

## Summary

SonarQube Cloud analyzes the code on every push to `master` and every pull request from this repository, as a report only, for one week. It measures what the build doesn't yet: duplication, cognitive complexity, maintainability rules, security hotspots and secrets, with coverage from the JaCoCo reports CI already makes.
- The analysis runs in CI, on the linux-amd64 job after the tests, on the compiled classes and coverage. SonarQube Cloud's Automatic Analysis is off; it can't use either.
- No quality gate: a Sonar failure or finding never fails CI.
- On 2026-12-14 (2026-12-15 at the latest), what Sonar found is compared with Error Prone and CodeQL, and the user decides: a gate, or drop it.

## Roadmap items

- SonarQube Cloud analysis in CI as a report, for one week; then a gate or dropped (D-139, spec 106)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I see what Sonar finds that our checks don't, before deciding whether it earns a gate | User, 2026-12-07 ("let's implement SonarQube Cloud analysis in CI, as a report … observe it for 1 week … decide whether it earns a gate or gets dropped") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The linux-amd64 CI job runs the SonarQube Cloud analysis after the tests, with the tests' classes and the JaCoCo coverage, on pushes to `master` and on pull requests from this repository. It sends the project key `canmogol_jharness.dev` and the organization `canmogol-github`, both set in the root `pom.xml`. |
| AC-02 | Report only: the step can't fail the job (`continue-on-error`, `sonar.qualitygate.wait=false`), has its own 15-minute timeout, and skips with a note in the job summary when `SONAR_TOKEN` isn't available (forks, Dependabot). |
| AC-03 | The token reaches only the Sonar step, as an environment variable; it's never on a command line or in a file. The plugin is a pinned release. |
| AC-04 | The job summary links the project's SonarQube Cloud page. |
| AC-05 | D-139, Q150 and the roadmap say so, with the comparison date. |

## Out of scope

- A quality gate, or any Sonar result failing CI (decided after the comparison).
- Sonar's IDE plugin and Sonar Vortex (rejected for now, D-139).
- The comparison itself: its findings go into D-139 when the user decides.

## Dependencies and assumptions

- The user created the SonarQube Cloud project, the `SONAR_TOKEN` secret, and switched Automatic Analysis off (2026-12-08).
- The repository is public, so SonarQube Cloud's free plan covers it.

## Open questions

None.
