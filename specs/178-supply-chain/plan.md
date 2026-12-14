# Plan 178 — Supply chain: install attestation, pinned Maven artifacts, reproducible jars

Spec: `spec.md` · Status: Draft · Created: 2026-12-14

## Approach

- Read D-197, `docs/threat-model.md` (T-60, T-61, T-62, F-04, F-05), `scripts/install.sh`, `scripts/release-check.sh`, `release.yml` (how attestations are made), `ci.yml` and the host setup action.
- Confirm `gh attestation verify` on the v0.0.3 release: the flags, the exit code when logged out (4), and that a changed file fails.
- Try Maven Resolver's trusted checksums on Maven 3.9.11 (resolver 1.9) and 3.10.1 (resolver 2.0): file name, `${session.rootDirectory}`, the missing and mismatch messages, record mode (it merges and silently writes over changed checksums, so the script records into an empty folder).
- Tests first for the install outcomes (`install-check.sh`) and the pins script (`maven-pins-test.py`), then the changes.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or plugin; the binary is unchanged | Yes |
| II Host owns side effects | No runtime change | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No `ProcessRunner` change; `install.sh` and the pins script are build and install scripts, argv only | Yes |
| V Proxy | No runtime network change | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | The attestation is checked whenever it can be; a failed one refuses; requiring it is one flag; every build checks the pins and a missing pin fails | Yes |
| VIII Events | No new action | Yes |
| IX Native first | Resolver checks happen in Maven; native builds use the same pins; CI covers Linux and macOS | Yes |
| X Tested | Stand-in `gh` cases for every install outcome; a changed and a missing pin fail a build in CI; the script's merge never writes over a changed pin | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Attestation check, `--require-attestation`, `JHARNESS_ATTESTATION`, `JHARNESS_GH` | `scripts/install.sh` |
| Install outcomes against a stand-in `gh` | `scripts/install-check.sh` |
| Release check without an attestation (local build) | `scripts/release-check.sh` |
| Trusted checksums on | `.mvn/maven.config` |
| Pins | `.mvn/checksums/checksums.sha256` |
| The same clean plugin on Maven 3.9 and 3.10 | `pom.xml` |
| Spike left out | `spike/.mvn/maven.config` (empty) |
| `update`, `check`, `selftest` | `scripts/maven-pins.py` |
| Its cases | `scripts/maven-pins-test.py` |
| CI | `ci.yml` (`lint` steps, `Maven pins` job), host setup `read-build` input |
| Jar time | `pom.xml` (`project.build.outputTimestamp`) |
| Two builds compared | `scripts/reproducible-check.py`, `scripts/reproducible-check-test.py`, a step in the `Maven pins` job |
| Docs | `docs/threat-model.md`, `docs/user-guide.md`, `README.md`, `docs/releasing.md`, `CONTRIBUTING.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `scripts/install-check.sh` and a real `install.sh --require-attestation` of v0.0.3
- [x] `scripts/release-check.sh` with a stand-in binary
- [x] `python3 -I scripts/maven-pins-test.py`, `maven-pins.py check` and `selftest` on Maven 3.10.1 and 3.9.11
- [x] `maven-pins.py update --native` records the native builds
- [x] `mvn -B -ntp -pl jharness-testkit -am test -Dtest=ThreatModelTest -Dsurefire.failIfNoSpecifiedTests=false`
- [x] `reproducible-check.py`: 14 identical jars at HEAD (255 s locally), and already at the commit before the explicit timestamp (the jar plugin's default)
- [x] shellcheck, ruff, actionlint, `action-pins.py`
- [ ] CI green (Linux and macOS builds resolve only pinned artifacts)

## Risks

| Risk | Response |
| --- | --- |
| A macOS-only artifact isn't pinned (a POM profile that activates on macOS) | The macOS CI build fails naming it; `update` on a Mac adds it |
| A pin is missing for a rarely run job (nightly, weekly) | `update` runs those tools' plugins; a failure names the artifact and the command |
| A Dependabot pull request fails until someone refreshes | Expected: the `Maven pins` job says what to run; the added lines are reviewed with the bump |
| `gh` not logged in on most machines, so most installs don't check | The line says so and how; `--require-attestation` for those who want it |
| A later change writes a time or path into a jar | The check names the entry; CONTRIBUTING says where to take a time from |
| An old `gh` without `attestation` | Treated as no `gh`, with a line naming the version needed |
