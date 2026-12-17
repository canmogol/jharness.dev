# Plan 199 — License notices for the release binaries

Spec: `spec.md` · Status: Draft · Created: 2026-12-16

## Approach

- A small script over `mvn dependency:list` rather than `license-maven-plugin`: the dependency plugin is pinned already (spec 178), it lists the absolute jar paths, `-Djs.isolate.platform` picks each target's isolate, and the script reads the jars' NOTICE files, which the license plugin doesn't carry.
- Runs offline once `~/.m2` has the artifacts (`--offline`); in CI it runs online in the Maven pins job, whose cache holds them.
- Keep the themes' credits by hand; the script owns only the part between the markers and the folders under `third-party-licenses/`, so `check` is a plain comparison.
- License texts: Apache-2.0, MIT, BSD-3-Clause and UPL-1.0 from the SPDX license list, GFTC from Oracle GraalVM 25's `LICENSE.txt`.
- Ship: the folder in `package.sh`, checked by `release-check.sh`; `install.sh` and the formula put the notices in a `doc` folder, not in the `bin` folder.
- Safari: an option in `viewer-check.mjs`'s existing argument style; the driver code path stays the same, only who starts the driver changes.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Notices are files next to the binary in the archive; the binary is unchanged | Yes |
| II Host owns side effects | No host change | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process started by JHarness; the build script runs Maven with an argument list | Yes |
| V Proxy | No network change in JHarness | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No limit changed; a license not allowed fails CI | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No library added; build tooling only | Yes |
| X Tested | Unit tests for the script; `install-check.sh` and `release-check.sh` extended; the Safari option tried against a stand-in driver | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Generator and tests | `scripts/third-party-notices.py`, `scripts/third-party-notices-test.py` |
| Allowlist | `config/license-allowlist.json` |
| Output | `THIRD-PARTY-NOTICES.md` (generated part), `third-party-licenses/` |
| CI | `.github/workflows/ci.yml`: lint step, Maven pins job step |
| Shipping | `scripts/package.sh`, `scripts/release-check.sh`, `scripts/install.sh`, `scripts/install-check.sh`, `scripts/homebrew-formula.sh` |
| Safari | `scripts/viewer-check.mjs`, `docs/manual-checks.md` |
| Docs | `CONTRIBUTING.md`, `README.md`, `docs/user-guide.md`, `docs/releasing.md`, `product/tech-stack.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `python3 -I scripts/third-party-notices.py check --offline` passes; a removed row, a removed copied file and an extra file each fail it
- [x] `python3 -I scripts/third-party-notices-test.py`
- [x] `ruff check scripts/*.py`, `shellcheck -S warning scripts/*.sh`, `actionlint`, `python3 -I scripts/action-pins.py`
- [x] `scripts/install-check.sh`; `scripts/release-check.sh` with a stand-in binary
- [x] `viewer-check.mjs --safaridriver-url` against nothing and against a stand-in driver that refuses a session (the driver keeps running); a bad address and a run without Safari refused
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| Maven 3.9 (CI) lists differently from 3.10 | The list comes from the same dependency plugin version; only the resolved artifacts are compared, sorted |
| A Dependabot pull request fails the check | Intended; `CONTRIBUTING.md` says to run `update` with the pin refresh |
| A POM names a license loosely ("The BSD License") | Mapped by URL; another URL fails until a person maps it |
| `third-party-licenses/` is large (the Rust crates' file is 0.8 MB) | Text, compressed in the archive; carried because those crates' licenses ask for it |
