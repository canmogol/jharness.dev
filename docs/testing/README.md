# Testing

Every kind of test and check JHarness has, in one place (spec 162, D-198): what each catches, where it runs, how to run
it locally, and its spec and decision. Then what isn't done and why, and the test work that is planned.

Commands run from the repository root. `BIN` is a native `jharness` binary (`mvn -B -Pnative -pl jharness-cli -am
package -DskipTests` puts it in `jharness-cli/target/jharness`). Where a job name says "every target", it runs on
linux-amd64, linux-aarch64 and macos-aarch64 on every pull request and push to `master`.

## Test types

| Type | Catches | Tools | Where it runs | Local command | Spec, decision | Doc |
| --- | --- | --- | --- | --- | --- | --- |
| Unit and JVM tests | Wrong behaviour in each module, on the JVM | JUnit, Maven Surefire | `JVM tests`, every target | `mvn -B -ntp -pl MODULE -am test`; everything: `mvn -B install` | every spec (Article XI) | — |
| Architecture and code rules | A process, client, socket, engine or context built outside its file; a widened isolate; a shell; `System.getenv`; unnamed threads; sleeping tests | `ArchitectureTest` | `JVM tests`, every target | `mvn -B -ntp -pl jharness-testkit -am test -Dtest=ArchitectureTest -Dsurefire.failIfNoSpecifiedTests=false` | 102, 103; D-135, D-136 | [static-analysis.md](static-analysis.md) |
| Docs match the code | A guide that names a missing file or setting, an `api.md` or `guide.md` out of date | `DocsTest`, `ApiReferenceTest`, `scripts/sync-guide.py` | `JVM tests`, every target | `mvn -B -ntp -pl jharness-cli,jharness-sandbox -am test -Dtest='DocsTest,ApiReferenceTest' -Dsurefire.failIfNoSpecifiedTests=false` | 065 | — |
| Property tests | A rule that fails for some input: paths, file policy, ranges, escaping, units, tool arguments | plain JUnit over `Tries` | `JVM tests`, every target | `mvn -B -ntp -pl MODULE -am test -Dtest='*PropertiesTest' -Dsurefire.failIfNoSpecifiedTests=false`; another seed: `-Djharness.seed=N` | 103, 157; D-136, D-193 | [property-fuzz-mutation.md](property-fuzz-mutation.md) |
| Fuzz tests | A parser that throws something other than its own error on hostile input | Jazzer `@FuzzTest` | seeds: `JVM tests`; fuzzing: nightly `fuzz (…)`, 5 minutes each | `JAZZER_FUZZ=1 mvn -pl jharness-config test -Dtest=SettingsFuzzTest` | 103; D-136 | [property-fuzz-mutation.md](property-fuzz-mutation.md) |
| Mutation testing | Tests that run code without checking it, in the security modules | PIT, `scripts/mutation-summary.py` | nightly `mutation`; fails under each module's `mutation.threshold` | `mvn -Pmutation -pl jharness-security,jharness-net,jharness-process org.pitest:pitest-maven:mutationCoverage` | 103, 155; D-136, D-191 | [property-fuzz-mutation.md](property-fuzz-mutation.md) |
| Coverage | Nothing fails: a report of tested lines and branches | JaCoCo, `scripts/coverage-summary.py` | `JVM tests` on linux-amd64, in the job summary | `mvn -Pcoverage install && scripts/coverage-summary.py` | 103; D-136 | [property-fuzz-mutation.md](property-fuzz-mutation.md) |
| Compiler and style checks | Warnings, Error Prone bugs, tabs, unused imports, long lines | javac `-Xlint:all`, Error Prone, Checkstyle | every compile, so every Maven job | `mvn -B -ntp -DskipTests verify` | 102, 107; D-135, D-141 | [static-analysis.md](static-analysis.md) |
| SpotBugs | Bug and security patterns in the bytecode | SpotBugs with FindSecBugs, `scripts/spotbugs-summary.py` | `spotbugs`, every pull request | `mvn -DskipTests package spotbugs:check && scripts/spotbugs-summary.py` | 107, 160; D-141, D-196 | [static-analysis.md](static-analysis.md) |
| CodeQL | New security alerts in the Java code | CodeQL `security-extended` | `codeql (java)`, pull requests, `master` and weekly | GitHub only | 102; D-135 | [static-analysis.md](static-analysis.md) |
| Dependency vulnerabilities | A dependency with a known vulnerability at CVSS 7 or higher | OWASP dependency-check, `scripts/dependency-check-summary.py` | `dependency-check`: nightly, and on pull requests that change a pom | `NVD_API_KEY=… mvn -DskipTests package dependency-check:aggregate` | 107; D-141 | [static-analysis.md](static-analysis.md) |
| Script and workflow lint | Shell, workflow and Python mistakes in `scripts/` and `.github/` | shellcheck, actionlint, ruff | `lint` | `shellcheck -S warning scripts/*.sh`; `SHELLCHECK_OPTS="-S warning" actionlint`; `ruff check scripts/*.py` | 102; D-135 | [static-analysis.md](static-analysis.md) |
| Action pins | A `uses:` not pinned to a full commit SHA with its release | `scripts/action-pins.py`, its cases `scripts/action-pins-test.py` | `lint` | `python3 -I scripts/action-pins-test.py && python3 -I scripts/action-pins.py` | 156; D-192 | [static-analysis.md](static-analysis.md#pinned-actions-spec-156-d-192) |
| Security suites | Prompt injection, malicious repositories, sandbox escapes and runaway code that get out | `SecuritySuite`, real sessions | `JVM tests` and `native smoke` (`jharness-smoke --security`), every target | `mvn -pl jharness-testkit test -Dtest=SecuritySuiteTest` | 018; D-056 | [security-suites.md](security-suites.md) |
| Threat model check | A threat whose named test is gone, a row with no test or gap, a suite case no threat names | `ThreatModelTest` | `JVM tests`, every target | `mvn -B -ntp -pl jharness-testkit -am test -Dtest=ThreatModelTest -Dsurefire.failIfNoSpecifiedTests=false` | 161; D-197 | [threat-model.md](threat-model.md) |
| Native smoke | Polyglot isolates, the sandbox, git over HTTPS and the security suites broken in a native image | `jharness-smoke` | `native smoke`, every target | `mvn -B -Pnative -pl jharness-testkit -am package -DskipTests && ./jharness-testkit/target/jharness-smoke` | 001, 017; D-030 | [p0-results.md](p0-results.md) |
| Native end-to-end runs | A command, hook, MCP server, compaction, resume, headless output, the viewer or the reviewer broken in the binary | recorded model replies (`--replay`) in the workflow | `native jharness` ("Run native jharness"), every target | the step's commands in `.github/workflows/build.yml` | the spec named on each line | — |
| Benchmarks | Slower start-up, isolate creation or run, a slower or larger replayed turn | `scripts/perf-bench.py`, its cases `scripts/perf-bench-test.py`, baselines in `scripts/perf-baselines/` | `native smoke` and `native jharness`, every target; cases in `lint` | `python3 -I scripts/perf-bench.py measure-cli BIN --out target/perf.json && python3 -I scripts/perf-bench.py compare --baseline scripts/perf-baselines/linux-amd64.json target/perf.json` | 158; D-194 (reference numbers: D-030) | [benchmarks.md](benchmarks.md) |
| TUI in a pseudo-terminal | The terminal UI's approval prompt, step, reply, `/help` and Ctrl-D broken in the binary | `scripts/tui-pty-check.py` | `native jharness`, every target | `python3 -I scripts/tui-pty-check.py BIN` | 005 | [manual-checks.md](manual-checks.md) |
| P3 gate | The shipped custom agent and hook stop working | `scripts/p3-gate.sh` | `native jharness`, every target | `scripts/p3-gate.sh BIN` | roadmap P3 | [p3-gate.md](p3-gate.md) |
| Chaos tests | Hangs, lost logs and swallowed errors when a model server, MCP server, proxy upstream, child, disk or subagent fails | `ChaosServer`, `LogCheck`, `*ChaosTest`, `scripts/chaos-check.py` | `JVM tests` and `native jharness`, every target | `mvn -pl jharness-cli,jharness-testkit -am test -Dtest='*ChaosTest' -Dsurefire.failIfNoSpecifiedTests=false`; `python3 -I scripts/chaos-check.py BIN` | 163; D-199 | [chaos.md](chaos.md) |
| Evals | A task a model can no longer finish (live); a broken task or runner (replay) | `scripts/eval.py`, `evals/tasks/` | replay: `native jharness`, every target; live: before each release | `scripts/eval.py BIN --replay`; live: `scripts/eval.py BIN --model PROFILE` | 051; D-085 | [evals.md](evals.md) |
| Local reviewer case sets | The model helper's verdicts drifting from the calibrated cases | `scripts/helper-case-sets.sh` | `native model helper`, every target | `scripts/helper-case-sets.sh jharness-model-helper/target/jharness-model-helper TARGET` | 075, 076, 119; D-108, D-109 | [../local-reviewer.md](../local-reviewer.md) |
| Release scripts | `package.sh`, `install.sh` (good and tampered checksums) or the Homebrew formula broken | `scripts/release-check.sh` | `local reviewer and package`, every target; release `build (…)` | `scripts/release-check.sh BIN TARGET` | 062, 075; D-095 | [../releasing.md](../releasing.md) |
| Soak test | Memory, file descriptors, threads, child processes, session log or temporary files that grow over a long session | `scripts/soak.py`, its analysis cases `scripts/soak-test.py` | nightly `soak (…)` on linux-amd64 and macos-aarch64, 5 minutes; cases in `lint` | `python3 -I scripts/soak.py run BIN --minutes 30 --out target/soak` | 159; D-195 | [soak-test.md](soak-test.md) |
| Next GraalVM defaults | Nothing fails: what `--future-defaults=all` would break | native builds and runs | nightly `native future defaults` | `NATIVE_IMAGE_OPTIONS=--future-defaults=all mvn -B -Pnative -pl jharness-cli -am package -DskipTests` | 108, 155; D-143, D-191 | — |
| macOS watchdog and rerun | The watchdog cancelling a run that got a runner, failing on an API error, or rerunning the wrong run | `scripts/macos-watchdog-check.sh`, a stand-in `gh` | `lint` | `scripts/macos-watchdog-check.sh` | 138, 162; D-173, D-198 | — |
| Testing docs check | A CI job, check script or test doc missing from this page, or an entry here that is gone | `scripts/testing-docs-check.py`, its cases `scripts/testing-docs-check-test.py` | `lint` | `python3 -I scripts/testing-docs-check-test.py && python3 -I scripts/testing-docs-check.py` | 162; D-198 | this page |
| Viewer in browsers | The web viewer's page, console, requests or Markdown broken in Chromium, Firefox, WebKit or Safari | `scripts/viewer-check.mjs`, Playwright | on request: after viewer changes and before each release, on Linux and macOS; never CI | `node scripts/viewer-check.mjs BIN` | 053; D-086 | [manual-checks.md](manual-checks.md) |
| TUI at terminal sizes | Wrapping, resizing and redraw faults at real terminal sizes | `scripts/tui-tmux-check.py`, tmux | on request: after TUI changes and before each release, on Linux and macOS; never CI | `scripts/tui-tmux-check.py BIN` | 053; D-083, D-086 | [manual-checks.md](manual-checks.md) |
| Release test | What a new user hits installing and using the candidate on clean machines | a separate tester, `scripts/release-candidate.sh`, `findings/` | before every tag and after batches of user-visible changes | the steps in [release-test.md](release-test.md) | 104; D-137, D-156 | [release-test.md](release-test.md) |
| Phase gates | A phase's promise not kept end to end | the gate's scenario, by hand or scripted | once per phase (passed: P0–P3) | see each record | roadmap; D-030, D-045, D-056 | [p0-results.md](p0-results.md), [p1-gate.md](p1-gate.md), [p2-gate.md](p2-gate.md), [p3-gate.md](p3-gate.md) |

## CI jobs

Every job of every workflow and the test types it runs. `scripts/testing-docs-check.py` fails when a job is missing
here or a row names one that is gone.

| Workflow | Job | Name | When | Runs |
| --- | --- | --- | --- | --- |
| `ci.yml` | `lint` | lint | pull requests, `master` | script and workflow lint, action pins, benchmark, soak analysis, macOS watchdog and testing docs checks |
| `ci.yml` | `spotbugs` | spotbugs | pull requests, `master` | SpotBugs |
| `ci.yml` | `build` | build (linux-amd64), build (linux-aarch64) | pull requests, `master` | `build.yml` for each Linux target |
| `ci-macos.yml` | `build` | build (macos-aarch64) | pull requests, `master` | `build.yml` for macOS |
| `ci-macos.yml` | `watchdog` | macOS runner watchdog | pull requests | cancels a run no macOS runner takes in 5 minutes (`scripts/macos-watchdog.sh`) |
| `ci-macos-rerun.yml` | `rerun` | rerun a macOS run that got no runner | after `ci-macos` | `scripts/macos-rerun.sh`, twice at most |
| `build.yml` | `tests` | JVM tests | each target | unit, architecture, docs, property, fuzz seed, security suite, threat model and chaos tests; coverage on linux-amd64 |
| `build.yml` | `smoke` | native smoke | each target | native smoke, security suites in the binary, isolate benchmarks |
| `build.yml` | `jharness` | native jharness | each target | benchmarks, native end-to-end runs, evals replay, P3 gate, TUI pseudo-terminal check, chaos check |
| `build.yml` | `helper` | native model helper | each target | local reviewer case sets |
| `build.yml` | `package` | local reviewer and package | each target | the native local reviewer, release scripts, the candidate archive |
| `build.yml` | `result` | the target's name | each target | passes only when every part passed |
| `codeql.yml` | `analyze` | codeql (java) | pull requests, `master`, weekly | CodeQL |
| `dependencies.yml` | `dependency-check` | dependency-check | nightly, pom changes | dependency vulnerabilities |
| `nightly.yml` | `fuzz` | fuzz (…) | nightly | fuzzing, 5 minutes per test |
| `nightly.yml` | `mutation` | mutation | nightly | mutation testing |
| `nightly.yml` | `future-defaults` | native future defaults | nightly | next GraalVM defaults (report) |
| `nightly.yml` | `soak` | soak (…) | nightly | soak test on linux-amd64 and macos-aarch64 |
| `release.yml` | `check` | check the tag | a version tag | the tag matches the pom; release notes exist |
| `release.yml` | `build` | build (…) | a version tag | fully optimized native builds, a smoke check, release scripts |
| `release.yml` | `release` | publish the release | a version tag | checksums, build provenance attestation, publishing |
| `release.yml` | `homebrew` | update the Homebrew tap | a version tag | the formula; not a test |
| `spike.yml` | `native` | native (…) | changes under `spike/` | the P0 spike's native probes ([p0-results.md](p0-results.md)) |
| `spike.yml` | `model` | model | on request | the P0 spike's model probes |

## Not done, and why

| Not done | Why |
| --- | --- |
| Exception or crash tracking (Sentry and the like) | Never, not even opt-in: the user doesn't want it. A crash writes a local report the user may paste into an issue (D-059) |
| Telemetry, canary releases, feature flags | No telemetry ever (D-033): nothing phones home, so there is no fleet to watch. Testing in production is the release test on clean machines (D-137) |
| Shadow traffic, A/B tests | Need a hosted service and user traffic; JHarness is a local binary with no backend |
| Real-user monitoring (RUM) | Needs telemetry (D-033) |
| On-call and alerting | No service to page for; CI and the nightly are the alarms, and the nightly must stay green (D-191) |
| Formal proofs (Lean, Coq, Z3) | Not planned: the cost is far above what the code's risk needs. A TLA+ model of the turn and question flow is planned (spec 181) |
| A coverage gate | Rewards tests that run code without checking it; coverage stays a report and mutation testing measures the tests instead (D-136) |
| Mutation testing on every pull request | Too slow; it runs nightly on the security modules (D-136) |
| Browser and tmux checks in CI | Browsers add minutes to every run, and tmux sizes need a real terminal; they run on request (D-086) |
| SonarQube Cloud | Dropped after a trial: about 3 % of its findings were real, and its gate failed most pull requests on noise (D-192) |
| Windows | Comes after v0.1; no Windows runner or tests yet |

## Planned and in review

A spec that adds a kind of test writes its doc into `docs/testing/` and its rows into the tables above.

| Spec | Test work | State |
| --- | --- | --- |
| 168 | Contract tests for model providers and MCP servers | planned |
| 169 | Load tests: many subagents and sessions at once | in review (#286) |
| 170 | Differential tests: the JVM and native event streams compared | in review (#287) |
| 178 | Supply chain: Maven artifacts pinned to checksums, reproducible jars, the install script checking the build attestation | in review (#285) |
| 180 | Edits through language servers' syntax trees (rename, organize imports, quick fixes) | planned |
| 181 | Model-based tests of the turn, question, queue, Esc and subagent flow, and a TLA+ model checked by TLC in CI | planned |
| 182 | An unused-code check, a formatter gate and golden tests for the event stream and TUI frames | planned |
| 183 | Deterministic simulation: a controllable clock and scheduler for session and TUI tests | planned |
| 184 | The macOS keychain blocked in the sandbox: tested first on the Mac, then shipped | planned |

## Related

- [../../findings/README.md](../../findings/README.md): the release test's findings format and files.
- [../../evals/README.md](../../evals/README.md): the eval tasks' layout.
- [../../SECURITY.md](../../SECURITY.md): reporting a vulnerability.
- [../../CONTRIBUTING.md](../../CONTRIBUTING.md): building, conventions and pull requests.
