# Spec 107 — Dependency and code checks

Status: Draft · Phase: After v0.1 · Created: 2026-12-08

## Summary

Three checks from the user's other projects, sized for JHarness:
- **OWASP dependency-check** finds dependencies with known vulnerabilities. It runs nightly and on pull requests that change a pom; CVSS 7 or higher fails the run unless a suppression with notes and an end date says why it doesn't apply.
- **SpotBugs with FindSecBugs** looks for bug patterns and security issues in the bytecode. Nightly, as a report only; its findings join the SonarQube Cloud comparison (D-139).
- **Checkstyle** with a minimal configuration of our own: rules that catch mistakes or keep files tidy, checked in every module's build. No naming or Javadoc rules; lines of Java code stop at 210 characters (Javadoc, imports, packages and URLs have no limit).

## Roadmap items

- Dependency and code checks: dependency-check gate, SpotBugs and FindSecBugs reports, minimal Checkstyle gate (D-141, spec 107)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A dependency with a known vulnerability is caught before it ships | User, 2026-12-07 (dependency-check-maven from the spring-boot-test pom; the NVD_API_KEY secret) |
| — | Bug patterns and security issues our other checks miss are visible, to compare before deciding on a gate | User, 2026-12-07 (SpotBugs; "include them in Monday's comparison") |
| — | Style rules that help without getting in the way | User, 2026-12-07 ("the checkstyle.xml might be a bit restrictive … we might write our own … to loosen the restrictions at the beginning"); 2026-12-08 ("line length can be 210"; "only … java code. No limits for Javadoc, import and package lines, and URLs") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `dependencies.yml` runs `dependency-check:aggregate` nightly, by hand, and on pull requests that change a pom, the suppressions file or the workflow. CVSS 7 or higher fails it. Only Java analyzers run. The NVD key comes from the `NVD_API_KEY` secret; runs without it skip with a note. The NVD data is cached between runs. |
| AC-02 | `config/dependency-check-suppressions.xml` exists; its header says each suppression needs notes and an `until` date at most 90 days ahead. |
| AC-03 | The job summary lists each known vulnerability with its CVSS score and dependency; the HTML and JSON reports are an artifact. |
| AC-04 | The nightly workflow runs SpotBugs with FindSecBugs on every module; it never fails the run; the job summary shows findings by category, module and type; the XML reports are an artifact. |
| AC-05 | `config/checkstyle.xml` is checked in `validate` on main and test sources of every module and fails the build on a violation. The code passes it. A file with a tab, an empty statement or a line of code over 210 characters fails it; a longer Javadoc or URL line passes. |
| AC-06 | Plugin and tool versions are pinned in the root `pom.xml`. |
| AC-07 | `CONTRIBUTING.md`, D-141, Q152 and the roadmap say so. |

## Out of scope

- A SpotBugs gate, and fixing its findings (after the comparison, D-139).
- sb-contrib (more noise than signal for this code), and the user's Sun-based Checkstyle rules.
- Non-Java analyzers in dependency-check (no npm, Python or .NET dependencies ship).

## Dependencies and assumptions

- The `NVD_API_KEY` secret is set (user, 2026-12-07).

## Open questions

None.
