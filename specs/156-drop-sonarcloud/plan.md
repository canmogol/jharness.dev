# Plan 156 — Drop SonarCloud and fix its findings

Spec: `spec.md` · Status: Draft · Created: 2026-12-12

## Approach

- `build.yml`: delete the `sonar` job and its comment; the header says no Sonar job. `ci.yml`, `ci-macos.yml`: drop `secrets: inherit` (`SONAR_TOKEN` was the only secret `build.yml` read; `github.token` needs no inherit).
- `pom.xml`: delete the four `sonar.*` properties and the `sonar-maven-plugin` entry in `pluginManagement`. JaCoCo (`-Pcoverage`), `coverage-summary.py` and the `coverage` artifact are untouched: they come from spec 103, before Sonar.
- Pins: resolve each `OWNER/REPO@TAG` once with `gh api repos/OWNER/REPO/git/ref/tags/TAG` (and `git/tags/SHA` for an annotated tag), then rewrite every `uses:` to `@SHA # TAG`.

  | Action | Release | Commit |
  | --- | --- | --- |
  | `actions/attest-build-provenance` | v4.2.2 | `4d101475d8b20a2381f78447822ac1eab6504dd8` |
  | `actions/cache` | v6.1.0 | `55cc8345863c7cc4c66a329aec7e433d2d1c52a9` |
  | `actions/checkout` | v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
  | `actions/download-artifact` | v8.0.2 | `9000827ccba6bdab643e8b6fd33ac0654aef8333` |
  | `actions/setup-go` | v7.1.0 | `d8cbb8045d7f43706b9177cceb36c1f91a6644d5` |
  | `actions/upload-artifact` (and `/merge`) | v7.0.2 | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` |
  | `github/codeql-action` (`init`, `analyze`) | v4.39.5 (annotated tag) | `915412ff23e8b7659517e607487dbeae018f2934` |
  | `graalvm/setup-graalvm` | v1.6.11 | `aa9f8f0403ea5923f3136e7d965d41f98c28ac37` |

- Pin check: `scripts/action-pins.py ROOT` reads `.github/workflows/*.y*ml` and `.github/**/action.y*ml` line by line (no YAML library: `uses:` is always one line), and `scripts/action-pins-test.py` runs it as a process on small trees and on this repository. Both run in the `lint` job, with ruff covering them as `scripts/*.py`. A script rather than zizmor: one rule, no new binary to pin and hash.
- `dependabot.yml`: `directories: ["/", "/.github/actions/*"]` for `github-actions`.
- `HookRunner`: an `IsolateMaker` seam (package-private overload of `load`; the old signature passes the real one) so a test sees every isolate a load made. `read` wraps the probe in `try`/`finally` that closes the isolate unless the hook was kept; `check` turns the probe into a `Hook` or an `IOException`.
- `EgressProxy.serveUnix`: `bind` in a `try`; on `IOException` or `RuntimeException` close the channel and rethrow.
- `ContextProbe.probe`: catch `InterruptedException` first, re-interrupt and `break`; then `ExecutionException | TimeoutException | RuntimeException` as before.
- `SystemOneReviewer`: `failure(Throwable, long)` holds the message choice, with `instanceof HttpTimeoutException`.
- Docs: `CLAUDE.md` merge rule, `CONTRIBUTING.md`, D-192 (index, section, D-139 superseded, D-186 and D-173 amended), Q203, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency or process added; one Maven plugin removed | Yes |
| II Host owns side effects | No new side effect; the fixes close host resources | Yes |
| III Untrusted | Hook isolates keep their policy and limits; a failed hook's isolate is now closed instead of left running | Yes |
| IV No shell | No process change; the new script runs in CI, not in JHarness | Yes |
| V Proxy | The proxy's Unix listener is unchanged when it binds; a failed bind closes the channel. No new connection | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No approval or secret change; CI passes no secrets to `build.yml` now | Yes |
| VIII Events | No new action; `hooks.loaded` reports the new load error as it reports the others | Yes |
| IX Native first | No library; a native build checks the changed host code | Yes |
| X Tested | Each fix has a test that failed first; the pin check has its own cases | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Workflows | `.github/workflows/{build,ci,ci-macos,ci-macos-rerun,codeql,dependencies,nightly,release,spike}.yml`, `.github/actions/host-setup/action.yml`, `.github/dependabot.yml` |
| Pin check | `scripts/action-pins.py`, `scripts/action-pins-test.py`; `ci.yml` `lint` job |
| Build | `pom.xml` |
| Code | `jharness-agent/.../HookRunner.java`, `jharness-net/.../EgressProxy.java`, `jharness-llm/.../ContextProbe.java`, `jharness-net/.../review/SystemOneReviewer.java` |
| Tests | `HookTest.aHookThatFailsItsCheckLeavesNoIsolateBehind`, `EgressProxyTest.aUnixSocketThatCannotBeBoundIsClosed`, `ContextProbeTest.anInterruptStopsTheWaitAndIsKept`, `SystemOneReviewerTest.timeoutsAreKnownByType` |
| Docs | `CLAUDE.md`, `CONTRIBUTING.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] Each new test failed before its fix (the hook test against the old probe code: "hook-odd's isolate was never closed"; 200 failed binds left 200 descriptors; the interrupt was lost after 20 s; a connect timeout read "cannot reach it")
- [x] `scripts/action-pins.py` on master's `.github` before the pins: 64 unpinned uses; after: none
- [x] `mvn test` for `jharness-agent`, `jharness-llm`, `jharness-net` and the modules they need
- [x] Native build (`mvn -Pnative package -DskipTests`)
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A wrong SHA breaks a workflow that runs only nightly or on release | Every SHA was read from the tag by the API, not typed; `nightly` and `release` use the same actions as `ci` |
| Dependabot stops updating actions | SHA pins with a version comment are supported; the composite action's folder is now listed too |
| The descriptor-count test is noisy | 200 binds against a margin of 50; other tests in the class run one after another |
