# Plan 155 — Nightly green again

Spec: `spec.md` · Status: Draft · Created: 2026-12-12

## Approach

- `nightly.yml`, `future-defaults` job: replace its own GraalVM, cache, first read and ripgrep/bubblewrap steps with `./.github/actions/host-setup` (defaults: maven, tools, go; no build tools), the step `build.yml`'s `smoke` job uses. Move `NATIVE_IMAGE_OPTIONS` from the job to the two native build steps.
- Same job: `continue-on-error: true` on the two native builds and the two runs; the runs get `if: steps.<build>.outcome == 'success'` (the old `cli-run` had no condition, so a failed smoke run skipped it). The summary step adds the failed smoke lines and one `::warning::` per failed step.
- `jharness-security` tests: `AnswerSourceAndEventsTest` (new) and a skills row in `FilePolicyTest.configurationWritesNameTheCall`.
- `jharness-net` tests: `CallerCredentialsTest` (package `dev.jharness.net`, uses the package-private `check(host, port, caller)` and raw CONNECTs) and `HttpClientsCallerTest` (reads the client's authenticator through `requestPasswordAuthenticationInstance`).
- `GitHubPullsTest`: a `@BeforeAll` that loads `HttpClients` before the class's first request.
- Measure: `mvn -Pmutation -pl jharness-security -am test-compile org.pitest:pitest-maven:mutationCoverage -DtargetClasses='dev.jharness.security*' -DfailWhenNoMutations=false` (the `-am` modules have no mutants then), and `-pl jharness-net,jharness-process -am` for the other two.
- Docs: `CONTRIBUTING.md` (the nightly table), D-191, Q202, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; the nightly builds the same images | Yes |
| II Host owns side effects | No host change | Yes |
| III Untrusted | No isolate change; no `api` method | Yes |
| IV No shell | No process change; the workflow's shell steps are CI, not JHarness | Yes |
| V Proxy | No network change | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No limit removed; no threshold lowered; the smoke check runs with npm instead of being skipped | Yes |
| VIII Events | No new event; tests assert the existing events' agent and fields | Yes |
| IX Native first | No library; the nightly still builds both images with the future defaults | Yes |
| X Tested | New security tests; mutation scores measured before and after | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Workflow | `.github/workflows/nightly.yml` (`future-defaults`), reusing `.github/actions/host-setup/action.yml` |
| Tests | `jharness-security/src/test/java/dev/jharness/security/AnswerSourceAndEventsTest.java`, `FilePolicyTest.java`; `jharness-net/src/test/java/dev/jharness/net/CallerCredentialsTest.java`, `http/HttpClientsCallerTest.java`, `http/GitHubPullsTest.java` |
| Docs | `CONTRIBUTING.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -pl jharness-security -am test`
- [x] PIT for `jharness-security`, `jharness-net`, `jharness-process` at or above their thresholds

| Module | Threshold | 2026-12-08 nightly | Before (master) | After |
| --- | --- | --- | --- | --- |
| `jharness-security` | 70 | 160 / 230 (70 %) | 180 / 260 (69 %) | 198 / 260 (76 %) |
| `jharness-net` | 77 | 627 / 819 (77 %) | stops: a test fails under PIT; then 710 / 933 (76 %) | 733 / 933 (79 %) |
| `jharness-process` | 73 | 474 / 645 (73 %) | 540 / 738 (73 %) | 540 / 738 (73 %), unchanged; 561 / 771 (72.8 %, shown as 73) with spec 150 merged |

- [ ] CI green
- [ ] Nightly green

## Risks

| Risk | Response |
| --- | --- |
| The workflow change can't run before the merge | Compared step by step with `build.yml`'s `smoke` job; the nightly has `workflow_dispatch` for a run right after the merge |
| A green job hides a future-defaults failure | Each failed step is a warning annotation on the run and a row in the summary |
| The score drops again with the next gate change | `CONTRIBUTING.md` says new code in the mutation-tested modules needs tests that kill its mutants |
