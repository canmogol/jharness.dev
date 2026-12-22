# Spec 199 — License notices for the release binaries

Status: Draft · Phase: After v0.1 · Created: 2026-12-16

## Summary

The release archives carry `LICENSE` and `THIRD-PARTY-NOTICES.md`, which since spec 198 credits only the built-in color themes. The binaries themselves are built from about 30 libraries under Apache-2.0, BSD-3-Clause, MIT, UPL-1.0 and GFTC, and those licenses ask that their texts, copyright notices and NOTICE files go with every copy. This spec writes the libraries part of `THIRD-PARTY-NOTICES.md`, and the license files in `third-party-licenses/`, from the Maven build that feeds Native Image. CI fails when they differ from the build or a license isn't on an allowlist, so a new or changed dependency can't merge without its notice. The archives, `install.sh` and the Homebrew formula ship them next to the binaries.

A side task: `scripts/viewer-check.mjs` can use a `safaridriver` that is already running instead of starting its own.

## Roadmap items

- License notices for every third-party library in the release binaries: `THIRD-PARTY-NOTICES.md` lists each bundled dependency with its license and copyright, generated from the Maven build and checked in CI so a new or changed dependency can't ship without its notice (D-230, spec 199)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Someone who downloads a release finds every library in it with its license, copyright and NOTICE text, next to the binary | Roadmap, 2026-12-16 |
| — | A dependency bump or a new dependency can't merge without its notice, and an unknown license stops for a person | Roadmap, 2026-12-16 |
| — | The Safari browser check can use a `safaridriver` kept running in the desktop session, where Safari's automation works | Lead, 2026-12-16 |

## Design

| Part | Choice |
| --- | --- |
| Generator | `scripts/third-party-notices.py update` and `check`, Python standard library only. Runs `mvn test-compile` and the dependency plugin's `list` goal in one run (so this project's modules come from the reactor, never from old snapshots in `~/.m2`) with `-DincludeScope=runtime -DoutputAbsoluteArtifactFilename=true` for `jharness-cli -am` with `-Djs.isolate.platform` set to each target (linux-amd64, linux-aarch64, darwin-aarch64) and for `jharness-model-helper -am`; `--offline` adds `-o` |
| Artifacts | Every listed jar but `dev.jharness` modules and pom-only artifacts; one row per group:artifact:version with the binaries (and targets) it is in |
| Licenses | POM `<licenses>`, following `<parent>` when none; the name maps to an SPDX id in `config/license-allowlist.json` (by URL when one name means several licenses); every id must be allowed |
| Allowlist | Apache-2.0, MIT, BSD-3-Clause, UPL-1.0, GFTC (D-020), each with its text in `third-party-licenses/` |
| Copyright | `Copyright` lines (capital C, no template lines) in the jar's own `META-INF` LICENSE and NOTICE files, at most three; else the POM's organization or developers, marked "named in the POM" |
| NOTICE | Each `META-INF/**/NOTICE` file whole, in a fence longer than any in its text |
| Other files | Every other `META-INF` license, notice or copying file (and `META-INF/licenses/*`) copied to `third-party-licenses/GROUP/ARTIFACT/`, linked from a table |
| Native Image | One row the script writes: the runtime and JDK class library compiled into each binary, GFTC, Copyright Oracle and/or its affiliates |
| File | The generated part sits between `BEGIN libraries` and `END libraries` markers; the theme credits stay as written by hand under "Color themes" |
| CI | `check` in the Maven pins job (which has the Maven cache); the script's unit tests (`scripts/third-party-notices-test.py`) in lint |
| Shipping | `package.sh` copies `third-party-licenses/`; `release-check.sh` checks the archive has every file the notices link to and that the formula installs them; `install.sh` copies `LICENSE`, the notices and the folder to `share/doc/jharness` beside the install folder (or `JHARNESS_DOC_DIR`); the formula installs them in `doc` |
| Safari | `viewer-check.mjs --safaridriver-url http://127.0.0.1:PORT`: no driver started or stopped; if `/status` doesn't answer, Safari's check fails with how to start one; only with `--browsers` including `safari`; an address with a path, query or user is refused |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `update` lists every runtime library of `jharness` on the three targets and of `jharness-model-helper`, GraalVM, Truffle and the GraalJS isolates included, with group:artifact, version, binaries, license names linked to their URLs and copyright, plus Native Image's runtime. |
| AC-02 | Each library's NOTICE file is in `THIRD-PARTY-NOTICES.md` whole; its other `META-INF` license files and the texts of every license used are in `third-party-licenses/`, each linked. |
| AC-03 | `check` fails, naming what differs and the `update` command, when the file or a copied license file differs from the build or a copied file is no longer shipped; it fails on a license with no mapping, one outside the allowlist and a POM with no license. Unit tests show each, and that a new library changes the output. |
| AC-04 | CI runs `check` in the Maven pins job and the unit tests in lint. |
| AC-05 | The release archives carry `third-party-licenses/` beside `THIRD-PARTY-NOTICES.md` (checked by `release-check.sh`); `install.sh` puts them in `share/doc/jharness` beside the install folder or `JHARNESS_DOC_DIR` (checked by `install-check.sh`); the Homebrew formula installs them. |
| AC-06 | `viewer-check.mjs --safaridriver-url URL` uses the driver there without starting or stopping one, fails Safari's check with setup steps when nothing answers, refuses a bad address or a run without Safari, and is explained in `--help`, the header and `docs/manual-checks.md`; without it nothing changes. |
| AC-07 | `CONTRIBUTING.md` says how to regenerate and what to do with an unknown license; `README.md` says where the notices are; the user guide, `docs/releasing.md`, `product/tech-stack.md`, D-230, Q241 and the roadmap say so. |

## Out of scope

- The JDK's own third-party notices (GraalVM's `legal/` folder) for what Native Image compiles in: the Native Image row names GFTC only.
- Checking the licenses of works bundled inside a jar (such as the Rust crates in `backend-native`); their files are carried, not classified.
- Licenses of tools CI or users run (Maven, npm, git); they aren't in the binaries.
- A Safari check in CI (browser checks never run there).

## Dependencies and assumptions

- No new dependency or Maven plugin: `maven-dependency-plugin` 3.11.0 is already pinned and used.
- The script and tests are build tooling; nothing reaches the binary, so Native Image (Article IX) doesn't apply.
