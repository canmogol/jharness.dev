# Spec 178 — Supply chain: install attestation, pinned Maven artifacts, reproducible jars

Status: Draft · Phase: After v0.1 · Created: 2026-12-14

## Summary

Spec 161's threat model left two supply-chain follow-ups. F-04: `install.sh` checks the archive against the release's own `SHA256SUMS`, so a changed release (or a changed download path) that swaps both passes; the release's build attestation exists but nothing checks it. F-05: Maven artifacts aren't pinned, so a changed artifact on Maven Central, a mirror or in `~/.m2` goes into the build and the binary. This spec makes `install.sh` check the attestation with `gh` and refuse a failing one, with an option to require it, and pins every Maven artifact by SHA-256 with Maven Resolver's own trusted checksums, checked by every build, with a script to refresh the pins and a CI job that names a missing or changed one. CI also builds the jars twice from the same commit and compares them byte for byte.

## Roadmap items

- `install.sh` checks the release's build attestation with `gh` and refuses a failing one; every Maven artifact is pinned by SHA-256 and checked by every build; CI checks that two builds give identical jars (D-214, spec 178)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A user who installs with `install.sh` and has `gh` gets an archive this repository's release workflow built, or nothing | User, 2026-12-14 |
| — | A careful user can make `install.sh` refuse to install unless the attestation was checked | User, 2026-12-14 |
| — | A maintainer knows that the dependencies and plugins in a build are the files that were reviewed when they were added | User, 2026-12-14 |
| — | A maintainer can make a Dependabot pull request pass with one command, and sees which artifact needs it | User, 2026-12-14 |
| — | Anyone can rebuild a commit's jars and get the same bytes, so a changed build shows | User, 2026-12-14 |

## Design

### Install (F-04)

| Part | Choice |
| --- | --- |
| Check | After the SHA-256 check: `gh attestation verify ARCHIVE --repo canmogol/jharness.dev --signer-workflow canmogol/jharness.dev/.github/workflows/release.yml`, plus `--source-ref refs/tags/vX.Y.Z` when `JHARNESS_VERSION` names one. The release workflow attests every archive with `actions/attest-build-provenance` |
| Outcomes | Passes: one line says so. Fails (exit other than 0 or 4): gh's output, then "doesn't verify; nothing was installed" |
| No check possible | `gh` missing, too old (no `attestation` command), or not logged in (exit 4): installs after the checksum and prints one line with the reason and the command to check by hand |
| Require | `--require-attestation` (`sh -s -- --require-attestation`) or `JHARNESS_ATTESTATION=require`: every "no check possible" case refuses instead |
| `JHARNESS_GH` | The `gh` command to use; tests point it at a stand-in |
| `jharness update` | Doesn't exist yet (roadmap: "`jharness update` with signature verification"); it gets the same check when it is written |
| Homebrew | The formula's SHA-256 comes from the same release workflow; a compromised tap changes both. No cheap check inside Homebrew: the user guide gives the command to check the attestation of Homebrew's download (`brew --cache jharness`). Stays in F-04 |
| macOS signing | Unchanged: waits for the Apple Developer account. Stays in F-04 |

### Maven artifacts (F-05)

| Option | For | Against |
| --- | --- | --- |
| Maven Resolver trusted checksums (chosen) | Part of Maven 3.9+ (resolver 1.9 and 2.x): no plugin to trust. Checks every artifact the resolver returns, including plugins, their dependencies, POMs, BOMs and artifacts already in `~/.m2`, before any of them loads. Fails on a missing pin. Native builds resolve through it too | Trust on first use: a pin is what Maven Central served when it was added. Only SHA-256, no signer identity |
| PGP signatures with a pinned key map (`pgpverify-maven-plugin`) | Checks the signer; a new version from the same signer needs no change | The plugin and its dependencies load unchecked; key servers are slow and flaky in CI; a key map entry for every signer; runs as a goal, after other plugins have loaded |
| A lockfile plugin (`maven-lockfile`) | A readable lockfile | A third-party plugin to trust; runs as a goal, after the build loaded its plugins; plugins aren't covered by default |
| `checksumPolicy=fail` | Built in | Compares with the checksum served next to the artifact by the same repository: no pin |

| Part | Choice |
| --- | --- |
| Turned on | `.mvn/maven.config`: trusted checksums on, SHA-256, `failIfMissing=true`, one summary file `.mvn/checksums/checksums.sha256` (`originAware=false`, so Maven 3.9 and 3.10 read the same file) |
| Own modules | Trusted checksums skip snapshots and want a pin for every other artifact, the modules this build makes included, so the build failed at a release version (found with 0.0.4). The modules' Maven version is always `internal-SNAPSHOT`; JHarness's version is `jharness.version` in the root POM, and the native builds put it in the SBOM each binary embeds, which otherwise takes the Maven version. An outside artifact that isn't a snapshot needs a pin at any version; one that is can't come from a remote repository, and in `~/.m2` isn't checked. `scripts/release-build-check.py` (`Maven pins` job) and `scripts/sbom-check.py` (native builds, release) check this |
| Pin file | `<sha256>  <repository path>` per line, sorted; POMs and jars of every dependency, plugin and plugin dependency CI's builds resolve, for all three targets |
| Maven 3.9 and 3.10 | They read different POMs while resolving plugins (3.9 reads more), so the pins are recorded with both; `MVN` may list several Mavens for `update` |
| Same plugins on every Maven | `maven-clean-plugin` gets a version in the root POM (Maven 3.9 and 3.10 default to different ones); every other plugin a build runs already has one |
| Refresh | `python3 -I scripts/maven-pins.py update [--native]` runs what CI's builds run (the full build with coverage, one test so surefire loads its JUnit provider, each target's isolate, SpotBugs, PIT and dependency-check; with `--native` the three native builds) with recording into an empty folder, adds new pins, and refuses to write if a pinned checksum differs. About 4 minutes; with `--native` about 20 (the native builds fetch the reachability metadata only when they really build, so `skipNativeBuild` isn't enough) |
| CI | Every Maven build checks the pins. A `Maven pins` job in `ci.yml` runs `maven-pins.py check` (the same builds, checked, with retries for Maven Central's 429s) and prints each missing or changed artifact as an error with what to do; then `maven-pins.py selftest` shows that a changed and a missing pin each fail a build |
| Dependabot | Its pull requests fail on the new artifact's missing pin; the `Maven pins` job names it and the refresh command; the maintainer runs `update` on the branch, reviews the added lines and pushes |
| Spike | `spike/` gets an empty `.mvn/maven.config`, so its throwaway build isn't pinned |
| One-off plugins | A plugin not in the build (`help:effective-pom`) has no pin; locally it runs with `-Daether.artifactResolver.postProcessor.trustedChecksums=false`, never in CI |

### Reproducible jars

| Part | Choice |
| --- | --- |
| Fix | None was needed: two builds already matched, since `maven-jar-plugin` 3.5.1 writes a fixed entry time when none is set, sorts entries, and no resource holds a build time or path. `project.build.outputTimestamp` (2026-01-01T00:00:00Z) in the root POM makes the time explicit, so a plugin change can't drop it |
| Check | `scripts/reproducible-check.py [COMMIT]`: two `git archive` copies of the commit, in different folders two seconds apart, each `mvn package -DskipTests`; every `*/target/*.jar` (14, test jars included) compared by SHA-256; a jar that differs names each entry that differs: content, timestamp, order, or in one build only |
| Where | A step in the `Maven pins` job, after the pins are checked: the artifacts are in the cache by then, so it adds about 4 minutes there and nothing to the build jobs |
| Native images | Not byte-stable between builds, so not compared; the release attestation ties each binary to the workflow and commit |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `install.sh` checks the archive's attestation with `gh` (this repository, the release workflow, the tag for a named version) and installs nothing when it fails; `scripts/install-check.sh` shows it with a stand-in `gh`, and a real install of v0.0.3 passes. |
| AC-02 | Without `gh`, with an old one or logged out, `install.sh` installs after the checksum and prints one line with the reason and the hand check; `--require-attestation` and `JHARNESS_ATTESTATION=require` refuse instead; a tampered archive is refused before `gh` runs. |
| AC-03 | Every Maven build checks every resolved artifact against `.mvn/checksums/checksums.sha256` and fails on a changed or missing pin, on Maven 3.9 and 3.10; the pins cover every CI build, native builds and macOS included. |
| AC-04 | `maven-pins.py update` adds new pins and never writes over a changed one; `check` names each missing or changed artifact with what to do; `selftest` fails a build with a changed and with a missing pin; `scripts/maven-pins-test.py` covers the file handling, merge and messages. |
| AC-05 | CI runs `install-check.sh` and `maven-pins-test.py` in the `lint` job and `check` and `selftest` in the `Maven pins` job; lint passes (shellcheck, ruff, actionlint, action pins). |
| AC-07 | Two builds of one commit give byte-identical jars; `reproducible-check.py` fails naming each differing entry (`reproducible-check-test.py`) and runs in the `Maven pins` job. |
| AC-06 | `docs/threat-model.md` (T-60, T-61, T-62, T-64, F-04 narrowed, F-05 fixed, `ThreatModelTest` passing), the user guide's install section, README, `docs/releasing.md`, CONTRIBUTING (refreshing pins), D-214, Q225 and the roadmap say so. |

## Out of scope

- `jharness update` (its own roadmap item; it gets the same attestation check).
- macOS signing and notarization (waits for the Apple Developer account).
- Checking the attestation inside the Homebrew formula.
- Pinning GraalVM, Maven itself and the runner images (setup actions are SHA-pinned, spec 156).
- PGP signature checks on top of the checksums.
- Byte-identical native images.

## Dependencies and assumptions

- No new dependency or plugin; trusted checksums are part of Maven 3.9+ (CONTRIBUTING already asks for 3.9+).
- `gh attestation verify` exits 4 when gh isn't logged in, and needs gh 2.49 or later.
- GitHub's runners ship Maven 3.9; `${session.rootDirectory}` in `.mvn/maven.config` works on 3.9 and 3.10.
