# Plan 240 — JHarness goes on in TypeScript on Bun, in this repository

Spec: `spec.md` · Status: Done · Created: 2026-12-27

## Approach

- The port's branch `p3-fixes` (the nine fixes from preview 3's release test) is finished and merged there first, so that what moves is tested and reviewed.
- The move is mechanical. Whatever would change behaviour is written down and left for its own spec.
- `master` stays releasable: the pull request merges only when the tests, the release workflow's trial and the live eval's trial are green.

## Constitution check

By the port's constitution (version 2.0), which this spec brings here.

| Article | Answer | Pass |
| --- | --- | --- |
| I One program and its engine | Moved as it is | Yes |
| II Host owns side effects | Unchanged | Yes |
| III Untrusted | Unchanged | Yes |
| IV No shell | Unchanged | Yes |
| V Proxy | Unchanged | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | Unchanged | Yes |
| VIII Events | Unchanged | Yes |
| IX Bun alone | No package at run time | Yes |
| X Tested | The port's tests move with it and run on all three systems | Yes |
| XI | Changes with D-310: from "the original is the spec" back to "no code without a spec" | Yes: the user confirmed D-310 |

## Steps

| Step | What | How it is checked |
| --- | --- | --- |
| 1 | Branch `java` at `master`'s last Java commit | It builds; its workflows run by hand only |
| 2 | A commit that removes what only served Java (list below) | `git ls-files` against the list |
| 3 | `git merge --allow-unrelated-histories` of the port's `master` | AC-01: a script compares every path of the port with the result and prints the exceptions |
| 4 | The 36 files that differ | Table below |
| 5 | Workflows | A run on each system; actionlint; the release and live eval trials |
| 6 | Documents | The docs tests; a search for "Java", "GraalVM", "Maven" and "bun-jharness" with a reason for each hit that stays |
| 7 | After the merge: #396 and #397 closed, `bun-jharness` gets a README that points here and is archived | By the user's answers to Q-2 and Q-3 |

## What goes

| Where | Files |
| --- | --- |
| Modules | `jharness-*/` (13), `pom.xml`, `.mvn/`, `spike/` |
| `config/` | All five: Checkstyle, dependency-check, SpotBugs, unused code, license allowlist |
| `.github/` | `actions/host-setup`, `actions/maven-metadata-guard`, `maven-settings.xml`, `workflows/build.yml`, `dependencies.yml`, `spike.yml` |
| `scripts/` | `UnusedCode*.java`, `coverage-*`, `dependency-check-summary.py`, `maven-*`, `mutation-summary.py`, `perf-baselines/` (Java's numbers), `release-build-check*`, `reproducible-check*`, `runner-memory.sh`, `sandbox-skips.py`, `sbom-check*`, `spotbugs-summary.py`, `sync-guide.py`, `test-gates-test.py`, `third-party-notices*`, `helper-cases.py`, `helper-case-sets.sh` |
| `third-party-licenses/` | Those of the Java libraries that the archives no longer hold. The helper's stay, as it is still shipped |
| Root | `plan.md`, `user-stories.md` (the port has it in `product/`, the same text) |

All of it stays on branch `java` and at tag `v0.0.6`.

## What stays from here

| Where | Files | Change |
| --- | --- | --- |
| Planning | `specs/`, `product/roadmap.md`, `CHANGELOG.md`, `findings/`, `docs/releases/`, `evals/results/` | A `specs/README.md`; new entries |
| Website | `website/`, `scripts/website-check*.py`, `scripts/demo/` | The check reads the themes from `assets/themes/` and the page's colors from `assets/web/`; what the page says about GraalVM changes with the first Bun release, since the page describes what people install |
| Model | `tla/`, `scripts/tlc-check.sh` | None: it describes the session flow, not the language |
| Checks | `action-pins*`, `testing-docs-check*`, `live-eval*`, `soak-test.py`, `load-test.py`, `differential-test.py`, `perf-bench-test.py`, `flaky-report*`, `macos-rerun.sh`, `macos-watchdog*`, `chaos-check.py`, `p3-gate.sh`, `release-candidate.sh`, `ruff.toml` | Paths and the way the programs are built |
| Workflows | `ci-macos.yml`, `ci-macos-rerun.yml`, `codeql.yml`, `live-eval.yml`, `nightly.yml`, `dependabot.yml` | Jobs for Java go; CodeQL reads TypeScript; live eval takes both programs; Dependabot watches the actions |
| Working rules | `CONTRIBUTING.md`, `.claude/settings.json` | Commands |

## The 36 files that differ

| Files | Settled how |
| --- | --- |
| `product/decisions.md` | The port's: it is this one plus D-300 to D-309. D-310 is added |
| `product/constitution.md` | The port's 2.0, with Article XI and the gates changed by D-310: version 2.1 |
| `product/tech-stack.md`, `docs/api.md`, `docs/extensions.md`, `docs/local-reviewer.md`, `docs/user-guide.md`, `contracts/events/events.schema.json` | The port's; addresses of the repository changed |
| `docs/testing/*.md` (7), `findings/README.md` | The port's, then read against ours for rules that it dropped |
| `CLAUDE.md`, `README.md`, `SECURITY.md`, `.gitignore` | Written anew from both |
| `docs/releasing.md`, `.github/workflows/release.yml`, `scripts/install.sh`, `install-check.sh`, `homebrew-formula.sh`, `package.sh`, `release-check.sh`, `release-version.sh`, `set-version.sh` | The port's programs in our process: a tag starts the release, it is attested for that tag, and the tap is updated |
| `.github/workflows/ci.yml` | The port's test jobs on all systems, and our lint job without its Java steps |
| `THIRD-PARTY-NOTICES.md` | The port's, with the helper's libraries |
| `scripts/api-reference.sh`, `perf-bench.py`, `tui-pty-check.py`, `tui-tmux-check.py`, `viewer-check.mjs` | The port's |

## What can go wrong

| Case | Answer |
| --- | --- |
| The installer on `master` can't install 0.0.6, which has no `jharness-engine` | No document points at it: they all use the installer attached to the latest release, which knows its own archives. AC-09 tries it |
| Someone updates from 0.0.6 with Homebrew | The formula changes with the first Bun release and installs both programs; it is tried on the Mac before the tag |
| A home that both versions used | D-306; AC-11 tries a real one of 0.0.6 |
| Links in old specs and findings to Java files | They stay as they are; `specs/README.md` says to read them at `v0.0.6` |
| The merge brings large files into the history | The port's whole history is 6 MB; checked before the push |
| A secret in the port's history | It has been public since 25 December; searched once more before the merge |
| GitHub has no macOS machine for hours | macOS runs in a workflow of its own, as now, with the watchdog and the rerun |
| The weekly live eval starts in the middle of the move | It takes the last green build of `master`; the workflow changes in the same pull request as the code |
| Rules of the Java time that nobody carries over | AC-12's table; `docs/testing/` of both versions is read side by side |

## Checks

- [x] The three trials: release, live eval, install from the website's command
- [x] The whole suite on the three systems, more than twice on macOS
- [x] An independent review of the move: the exceptions of AC-01, the workflows' permissions and secrets, what was dropped
