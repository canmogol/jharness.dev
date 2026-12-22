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
| Coverage | Per module, nothing fails: a report of tested lines and branches. The aggregate fails when `sandbox`, `process`, `net` or `security` drops below its floor in `scripts/coverage-floors.txt` | JaCoCo, `scripts/coverage-summary.py` | `JVM tests` on linux-amd64, in the job summary | `mvn -Pcoverage install && scripts/coverage-summary.py --floors scripts/coverage-floors.txt` | 103, 193; D-136, D-225 | [property-fuzz-mutation.md](property-fuzz-mutation.md) |
| Flaky test report | A test that failed and then passed in one run, when a job was run again (tests are never retried); a pom, `.mvn/` or `.github/` file that names Surefire's reruns at all | `scripts/flaky-report.py`, its cases `scripts/flaky-report-test.py` | `JVM tests` on a job's later attempt, every target, in the job summary; `no-retries` and the cases in `lint` | `python3 -I scripts/flaky-report-test.py && python3 -I scripts/flaky-report.py no-retries .`; `python3 -I scripts/flaky-report.py report --earlier DIR --now .` | 202 | [#flaky-tests](#flaky-tests) |
| Sandbox skips | A test that needs the OS sandbox skipped on a runner that has one; a module with tests but no reports | `scripts/sandbox-skips.py`, the gates' cases `scripts/test-gates-test.py` | `JVM tests` on every Linux and macOS target; cases in `lint` | `python3 -I scripts/test-gates-test.py && python3 -I scripts/sandbox-skips.py .` after `mvn test` | 193; D-225 | [property-fuzz-mutation.md](property-fuzz-mutation.md) |
| Compiler and style checks | Warnings, Error Prone bugs, tabs, unused imports, long lines | javac `-Xlint:all`, Error Prone, Checkstyle | every compile, so every Maven job | `mvn -B -ntp -DskipTests verify` | 102, 107; D-135, D-141 | [static-analysis.md](static-analysis.md) |
| SpotBugs | Bug and security patterns in the bytecode | SpotBugs with FindSecBugs, `scripts/spotbugs-summary.py` | `spotbugs`, every pull request | `mvn -DskipTests package spotbugs:check && scripts/spotbugs-summary.py` | 107, 160; D-141, D-196 | [static-analysis.md](static-analysis.md) |
| Unused code | A class, method, constructor or field nothing uses and the allowlist doesn't name; a stale allowlist line. Test-only code is reported | `scripts/UnusedCode.java`, its cases in `scripts/UnusedCodeTest.java`, `config/unused-code-allowlist.txt` | `spotbugs`, every pull request | `mvn -DskipTests package dependency:build-classpath -Dmdep.outputFile=target/unused-code-classpath.txt && java scripts/UnusedCode.java` | 182; D-218 | [static-analysis.md](static-analysis.md) |
| Java format | A Java file not as palantir-java-format writes it | Spotless, palantir-java-format | `spotbugs`, every pull request | `mvn spotless:check`; to format: `mvn spotless:apply` | 182; D-218 | [static-analysis.md](static-analysis.md) |
| Golden tests | A change to the event stream of fixed scripted runs, to the TUI's screen in fixed states, or to how old session logs read | `EventStreamGoldenTest`, `TuiFramesGoldenTest`, `SessionLogGoldenTest`, `dev.jharness.testing.Golden` | `JVM tests`, every target | `mvn -B -ntp -pl jharness-testkit,jharness-cli -am test -Dtest='*GoldenTest' -Dsurefire.failIfNoSpecifiedTests=false`; update: add `-Djharness.golden.update=true` | 170, 182; D-206, D-218 | [golden-tests.md](golden-tests.md) |
| CodeQL | New security alerts in the Java code | CodeQL `security-extended` | `codeql (java)`, pull requests, `master` and weekly | GitHub only | 102; D-135 | [static-analysis.md](static-analysis.md) |
| Dependency vulnerabilities | A dependency with a known vulnerability at CVSS 7 or higher | OWASP dependency-check, `scripts/dependency-check-summary.py` | `dependency-check`: nightly, and on pull requests that change a pom | `NVD_API_KEY=… mvn -DskipTests package dependency-check:aggregate` | 107; D-141 | [static-analysis.md](static-analysis.md) |
| Script and workflow lint | Shell, workflow and Python mistakes in `scripts/` and `.github/` | shellcheck, actionlint, ruff | `lint` | `shellcheck -S warning scripts/*.sh scripts/demo/*.sh`; `SHELLCHECK_OPTS="-S warning" actionlint`; `ruff check scripts/*.py scripts/demo/*.py` | 102; D-135 | [static-analysis.md](static-analysis.md) |
| Action pins | A `uses:` not pinned to a full commit SHA with its release | `scripts/action-pins.py`, its cases `scripts/action-pins-test.py` | `lint` | `python3 -I scripts/action-pins-test.py && python3 -I scripts/action-pins.py` | 156; D-192 | [static-analysis.md](static-analysis.md#pinned-actions-spec-156-d-192) |
| Maven pins | An artifact Maven resolves that has no SHA-256 pin or doesn't match it; a pin change that doesn't fail a build | Maven Resolver trusted checksums, `scripts/maven-pins.py`, its cases `scripts/maven-pins-test.py` | every Maven build; `Maven pins` job; cases in `lint` | `python3 -I scripts/maven-pins-test.py && python3 -I scripts/maven-pins.py check` | 178; D-214 | [static-analysis.md](static-analysis.md#pinned-maven-artifacts-spec-178-d-214) |
| Release version build | A build that works only at a SNAPSHOT version; an artifact with no pin or a wrong one, or an outside one claiming `dev.jharness`, that gets in at a SNAPSHOT or a release version; a version script that leaves the poms mixed | `scripts/release-build-check.py`, its cases `scripts/release-build-check-test.py` | `Maven pins` job; cases in `lint` | `python3 -I scripts/release-build-check-test.py && python3 -I scripts/release-build-check.py` | 178; D-214 | [static-analysis.md](static-analysis.md#the-release-version-and-the-pins) |
| Reproducible jars | A jar that differs between two builds of the same commit | `scripts/reproducible-check.py`, its cases `scripts/reproducible-check-test.py` | `Maven pins` job; cases in `lint` | `python3 -I scripts/reproducible-check-test.py && python3 -I scripts/reproducible-check.py` | 178; D-214 | [static-analysis.md](static-analysis.md#reproducible-jars-spec-178-d-214) |
| Install attestation | `install.sh` installing after a failed build attestation, or without one under `--require-attestation` | `scripts/install-check.sh`, a stand-in `gh` | `lint` | `scripts/install-check.sh` | 178; D-214 | [static-analysis.md](static-analysis.md) |
| Maven plugin versions and metadata | A plugin goal called by prefix or without a version; a CI build that downloaded `maven-metadata.xml` | `scripts/maven-plugin-versions.py`, its cases `scripts/maven-plugin-versions-test.py`; the host setup's guard, its cases `scripts/maven-metadata-guard-check.sh` | `lint`; the guard in every CI job that uses Maven | `python3 -I scripts/maven-plugin-versions-test.py && python3 -I scripts/maven-plugin-versions.py`; `scripts/maven-metadata-guard-check.sh` | 187; D-223 | [../../CONTRIBUTING.md](../../CONTRIBUTING.md#build-and-test) |
| Third-party notices | A bundled library missing from `THIRD-PARTY-NOTICES.md` or `third-party-licenses/`, or a license not in `config/license-allowlist.json` | `scripts/third-party-notices.py`, its cases `scripts/third-party-notices-test.py` | `Maven pins` job; release `check the tag`; cases in `lint` | `python3 -I scripts/third-party-notices-test.py && python3 -I scripts/third-party-notices.py check` | 199; D-230 | [static-analysis.md](static-analysis.md#third-party-notices-spec-199-d-230) |
| Security suites | Prompt injection, malicious repositories, sandbox escapes and runaway code that get out | `SecuritySuite`, real sessions | `JVM tests` and `native smoke` (`jharness-smoke --security`), every target | `mvn -pl jharness-testkit test -Dtest=SecuritySuiteTest` | 018; D-056 | [security-suites.md](security-suites.md) |
| Threat model check | A threat whose named test is gone, a row with no test or gap, a suite case no threat names | `ThreatModelTest` | `JVM tests`, every target | `mvn -B -ntp -pl jharness-testkit -am test -Dtest=ThreatModelTest -Dsurefire.failIfNoSpecifiedTests=false` | 161; D-197 | [threat-model.md](threat-model.md) |
| Native smoke | Polyglot isolates, the sandbox, git over HTTPS and the security suites broken in a native image | `jharness-smoke` | `native smoke`, every target | `mvn -B -Pnative -pl jharness-testkit -am package -DskipTests && ./jharness-testkit/target/jharness-smoke` | 001, 017; D-030 | [p0-results.md](p0-results.md) |
| Native end-to-end runs | A command, hook, MCP server, compaction, resume, headless output, the viewer or the reviewer broken in the binary | recorded model replies (`--replay`) in the workflow | `native jharness` ("Run native jharness"), every target | the step's commands in `.github/workflows/build.yml` | the spec named on each line | — |
| Benchmarks | Slower start-up, isolate creation or run, a slower or larger replayed turn | `scripts/perf-bench.py`, its cases `scripts/perf-bench-test.py`, baselines in `scripts/perf-baselines/` | `native smoke` and `native jharness`, every target; cases in `lint` | `python3 -I scripts/perf-bench.py measure-cli BIN --out target/perf.json && python3 -I scripts/perf-bench.py compare --baseline scripts/perf-baselines/linux-amd64.json target/perf.json` | 158; D-194 (reference numbers: D-030) | [benchmarks.md](benchmarks.md) |
| TUI in a pseudo-terminal | The terminal UI's approval prompt, step, reply, `/help` and Ctrl-D broken in the binary | `scripts/tui-pty-check.py` | `native jharness`, every target | `python3 -I scripts/tui-pty-check.py BIN` | 005 | [manual-checks.md](manual-checks.md) |
| P3 gate | The shipped custom agent and hook stop working | `scripts/p3-gate.sh` | `native jharness`, every target | `scripts/p3-gate.sh BIN` | roadmap P3 | [p3-gate.md](p3-gate.md) |
| Chaos tests | Hangs, lost logs and swallowed errors when a model server, MCP server, proxy upstream, child, disk or subagent fails | `ChaosServer`, `LogCheck`, `*ChaosTest`, `scripts/chaos-check.py` | `JVM tests` and `native jharness`, every target | `mvn -pl jharness-cli,jharness-testkit -am test -Dtest='*ChaosTest' -Dsurefire.failIfNoSpecifiedTests=false`; `python3 -I scripts/chaos-check.py BIN` | 163; D-199 | [chaos.md](chaos.md) |
| Model-based tests | The terminal UI and session leaving the allowed states of turns, questions, the queue, Esc and subagents for some sequence of steps | `SessionFlowModelTest` (seeded random steps against the live `Tui` and `Session`, `GatedModel`), `InterruptRaceTest` | `JVM tests`, every target | `mvn -B -ntp -pl jharness-cli -am test -Dtest=SessionFlowModelTest -Dsurefire.failIfNoSpecifiedTests=false`; one sequence: `-Djharness.flow.seed=S` | 181; D-217 | [model-based-tests.md](model-based-tests.md) |
| Deterministic simulation | A timing bound or an order of events that a fast or slow machine changes: the Esc window, a pause's drain bound, retry waits, a plugin's display gap | `HostClock`, `SimClock`, `SimReader`; `EscWatcherSimTest` (seeded key scripts against a model of the Esc watcher), `SimClockTest`, `TuiModelErrorsTest`, `PluginRunnerTest` | `JVM tests`, every target | `mvn -B -ntp -pl jharness-cli -am test -Dtest='EscWatcherSimTest,SimClockTest' -Dsurefire.failIfNoSpecifiedTests=false`; one script: `-Djharness.sim.seed=S` | 183; D-219 | [deterministic-sim.md](deterministic-sim.md) |
| TLA+ model | A design of the session flow that breaks an invariant (one turn at a time, a queued message never lost or sent twice, one outcome per question, Esc stops only its own turn) or a liveness property | TLC, `tla/SessionFlow.tla`, `scripts/tlc-check.sh` | `TLA+ model` | `scripts/tlc-check.sh` | 181; D-217 | [model-based-tests.md](model-based-tests.md) |
| Contract tests | A request JHarness sends or a fake's answer that the published protocol (model providers, MCP, events, git forges) doesn't allow | `contracts/`, `*ContractTest`, `JsonSchema` | `JVM tests`, every target | `mvn -pl jharness-testkit,jharness-mcp,jharness-net -am test -Dtest='*ContractTest' -Dsurefire.failIfNoSpecifiedTests=false` | 168; D-204 | [contract-tests.md](contract-tests.md) |
| Differential tests | An event that differs between the JVM build and the native binary, or between the Linux and macOS binaries, past `scripts/differential-allow.json`; an old session log read differently | `scripts/differential.py`, its cases `scripts/differential-test.py`; `SessionLogGoldenTest` | `native jharness`, every target; nightly `soak (…)` and `differential-os`; golden files in `JVM tests`; cases in `lint` | `python3 -I scripts/differential.py jvm-vs-native BIN` | 170; D-206 | [differential-tests.md](differential-tests.md) |
| Evals | A change that makes the agent worse with a real model (live, scored against the earlier runs); a broken task or runner (replay) | `scripts/eval.py`, 24 tasks in `evals/tasks/`, `scripts/live-eval.py` | replay: `native jharness`, every target; live: `live eval` weekly with Sonnet 5.6, and on `release-*` branches and by hand with Opus 5.6 too, $5 a Sonnet run and $8 an Opus run, $50 a month at most | `scripts/eval.py BIN --replay`; live: `scripts/eval.py BIN --model PROFILE --max-cost 5` | 051, 214; D-085, D-252 | [evals.md](evals.md) |
| Live eval guard | A trigger that would let a fork or a pull request run with the model key; the key in a second step or workflow; any other secret in that workflow, or secrets read any way but `secrets.NAME` anywhere; the `live-eval` environment named elsewhere in any form (read as YAML: a name or a mapping, any case, or built by `${{`); secrets in any letter case or quoting; the keyed job without the condition that its reservation is this run attempt's; its job with more than read rights (honest mistakes: the environment's branch rule is the real control). Also: the checks reaching nothing of the key; the key found in any common encoding; spend reserved at the run's handout before the key is used and replaced by the real ledgers (by artifact id, before any check) or left in place; unknown spend counted at the limit and reserve; a called workflow only if local and checked; malformed results dropped, never an error, and only each model's own file read; the reserve at the dearest reachable profile, the month's budget and its fail-closed history; re-runs that never use the key unreserved nor touch another attempt's reservation; a ref the environment would refuse stopped before the reservation; the least a model starts with; the regression rules, and no green run without a verdict on every model, whatever the agent left or a check did; tasks that no longer run named | `scripts/live-eval-check.py`, its cases and the runner's in `scripts/live-eval-test.py` (a stand-in binary, no model; `RealBinary` drives a real jharness with recorded replies) | `lint`; `RealBinary` in `native jharness`, every target | `python3 -I scripts/live-eval-test.py && python3 -I scripts/live-eval-check.py` | 214; D-252 | [evals.md](evals.md#the-live-eval-job) |
| Local reviewer case sets | The model helper's verdicts drifting from the calibrated cases | `scripts/helper-case-sets.sh` | `native model helper`, every target | `scripts/helper-case-sets.sh jharness-model-helper/target/jharness-model-helper TARGET` | 075, 076, 119; D-108, D-109 | [../local-reviewer.md](../local-reviewer.md) |
| Release scripts | `package.sh`, `install.sh` (good and tampered checksums) or the Homebrew formula broken | `scripts/release-check.sh` | `local reviewer and package`, every target; release `build (…)` | `scripts/release-check.sh BIN TARGET` | 062, 075; D-095 | [../releasing.md](../releasing.md) |
| Soak test | Memory, file descriptors, threads, child processes, session log or temporary files that grow over a long session | `scripts/soak.py`, its analysis cases `scripts/soak-test.py` | nightly `soak (…)` on linux-amd64 and macos-aarch64, 5 minutes; cases in `lint` | `python3 -I scripts/soak.py run BIN --minutes 30 --out target/soak` | 159; D-195 | [soak-test.md](soak-test.md) |
| Load test | A cap that gives, a hang, latency, typed-key echo, memory, threads or file descriptors over their bounds under many subagents, viewers, MCP tools and plugins at once | `scripts/load.py`, its analysis cases `scripts/load-test.py` | nightly `load (…)` on linux-amd64 and macos-aarch64, 3 rounds; cases in `lint` | `python3 -I scripts/load.py run BIN --rounds 3 --out target/load` | 169; D-205 | [load-test.md](load-test.md) |
| Ubuntu npm 9 through the proxy | Ubuntu's own npm 9, which sends no proxy credentials, failing to download through the egress proxy | `scripts/npm9-proxy-check.sh`, `BuildToolsTest` | `JVM tests` on Linux targets | `scripts/npm9-proxy-check.sh DIR` (outside `/tmp`) | 185; D-221 | — |
| Next GraalVM defaults | Nothing fails: what `--future-defaults=all` would break | native builds and runs | nightly `native future defaults` | `NATIVE_IMAGE_OPTIONS=--future-defaults=all mvn -B -Pnative -pl jharness-cli -am package -DskipTests` | 108, 155; D-143, D-191 | — |
| macOS watchdog and rerun | The watchdog cancelling a run that got a runner, failing on an API error, or rerunning the wrong run | `scripts/macos-watchdog-check.sh`, a stand-in `gh` | `lint` | `scripts/macos-watchdog-check.sh` | 138, 162; D-173, D-198 | — |
| Website check | The jharness.dev page drifting from the repository (install command, theme names and colors, anchors, the `api` methods against `docs/api.md`), loading anything from another host, a stale CSP hash, a page over its size budget | `scripts/website-check.py`, its cases `scripts/website-check-test.py` | `lint` | `python3 -I scripts/website-check-test.py && python3 -I scripts/website-check.py` | 207, 211; D-236 | [manual-checks.md](manual-checks.md#the-website-in-browsers) |
| Demo video scripts | The demo recording's clean setting leaking a user, home, machine or key; a take kept with a wrong end; videos over their size limits; VHS unpinned | `scripts/demo/demo-test.py` over `scripts/demo/clean-env.sh`, `scripts/demo/check.py`, `scripts/demo/make.sh`, `scripts/demo/tools.sh` | `lint` | `python3 -I scripts/demo/demo-test.py` | 208; D-237 | [manual-checks.md](manual-checks.md#the-demo-videos) |
| Testing docs check | A CI job, check script or test doc missing from this page, or an entry here that is gone | `scripts/testing-docs-check.py`, its cases `scripts/testing-docs-check-test.py` | `lint` | `python3 -I scripts/testing-docs-check-test.py && python3 -I scripts/testing-docs-check.py` | 162; D-198 | this page |
| Viewer in browsers | The web viewer's page, console, requests or Markdown broken in Chromium, Firefox, WebKit or Safari | `scripts/viewer-check.mjs`, Playwright | on request: after viewer changes and before each release, on Linux and macOS; never CI | `node scripts/viewer-check.mjs BIN` | 053; D-086 | [manual-checks.md](manual-checks.md) |
| Website in browsers | The jharness.dev page broken in Chrome, Firefox or Safari, in light or dark, at 360, 768 or 1440 px | Playwright or the browsers by hand | on request: after changes under `website/` and before each release; never CI | the steps in [manual-checks.md](manual-checks.md#the-website-in-browsers) | 207; D-236 | [manual-checks.md](manual-checks.md#the-website-in-browsers) |
| Demo videos | The jharness.dev videos out of date with the UI | `scripts/demo/make.sh` (VHS, Playwright, ffmpeg, Claude) | on request and before a release whose UI changed; never CI (it needs a key and costs money) | `ANTHROPIC_API_KEY=… scripts/demo/make.sh` | 208; D-237, D-238 | [manual-checks.md](manual-checks.md#the-demo-videos) |
| TUI at terminal sizes | Wrapping, resizing and redraw faults at real terminal sizes | `scripts/tui-tmux-check.py`, tmux | on request: after TUI changes and before each release, on Linux and macOS; never CI | `scripts/tui-tmux-check.py BIN` | 053; D-083, D-086 | [manual-checks.md](manual-checks.md) |
| Release test | What a new user hits installing and using the candidate on clean machines, with a real model (required before a tag) | a separate tester, `scripts/release-candidate.sh`, `findings/` | before every tag and after batches of user-visible changes | the steps in [release-test.md](release-test.md) | 104, 214; D-137, D-156, D-252 | [release-test.md](release-test.md) |
| Adversarial review | What the author missed: security holes, wrong behaviour, missing tests, broken rules, in every pull request that changes code | a fresh reviewer agent that hasn't seen the author's notes | before each code pull request merges; findings in its Review section | — | D-224 | [adversarial-review.md](adversarial-review.md) |
| Phase gates | A phase's promise not kept end to end | the gate's scenario, by hand or scripted | once per phase (passed: P0–P3) | see each record | roadmap; D-030, D-045, D-056 | [p0-results.md](p0-results.md), [p1-gate.md](p1-gate.md), [p2-gate.md](p2-gate.md), [p3-gate.md](p3-gate.md) |

## CI jobs

Every job of every workflow and the test types it runs. `scripts/testing-docs-check.py` fails when a job is missing
here or a row names one that is gone.

| Workflow | Job | Name | When | Runs |
| --- | --- | --- | --- | --- |
| `ci.yml` | `lint` | lint | pull requests, `master` | script and workflow lint, action pins, benchmark, soak, load and differential analysis, install, Maven pins, release build, reproducible-check, plugin version, metadata guard, test gate, flaky test report and no retries, third-party notices, macOS watchdog, website, live eval guard, demo video scripts and testing docs checks |
| `ci.yml` | `maven-pins` | Maven pins | pull requests, `master` | Maven pins and their self-test, third-party notices, the release version build, reproducible jars; saves the Linux x64 Maven cache |
| `ci.yml` | `spotbugs` | spotbugs | pull requests, `master` | SpotBugs, the unused-code check and its cases, the Java format check |
| `ci.yml` | `tla` | TLA+ model | pull requests, `master` | TLC on the session flow's TLA+ model, and on the flow before spec 181's fixes, which must fail (`scripts/tlc-check.sh`) |
| `ci.yml` | `build` | build (linux-amd64), build (linux-aarch64) | pull requests, `master` | `build.yml` for each Linux target |
| `ci-macos.yml` | `build` | build (macos-aarch64) | pull requests, `master` | `build.yml` for macOS |
| `ci-macos.yml` | `watchdog` | macOS runner watchdog | pull requests | cancels a run no macOS runner takes in 5 minutes (`scripts/macos-watchdog.sh`) |
| `ci-macos-rerun.yml` | `rerun` | rerun a macOS run that got no runner | after `ci-macos` | `scripts/macos-rerun.sh`, twice at most |
| `build.yml` | `tests` | JVM tests | each target | unit, architecture, docs, property, fuzz seed, security suite, threat model, chaos, contract, model-based, deterministic simulation, event stream, TUI frame and session log golden tests; Ubuntu npm 9 on Linux; sandbox skips; coverage and its floors on linux-amd64; on a later attempt, the tests that failed before and pass now |
| `build.yml` | `smoke` | native smoke | each target | native smoke, security suites in the binary, isolate benchmarks |
| `build.yml` | `jharness` | native jharness | each target | benchmarks, native end-to-end runs, evals replay, P3 gate, TUI pseudo-terminal check, chaos check, JVM vs native differential |
| `build.yml` | `helper` | native model helper | each target | local reviewer case sets |
| `build.yml` | `package` | local reviewer and package | each target | the native local reviewer, release scripts, the candidate archive |
| `build.yml` | `result` | the target's name | each target | passes only when every part passed |
| `codeql.yml` | `analyze` | codeql (java) | pull requests, `master`, weekly | CodeQL |
| `dependencies.yml` | `dependency-check` | dependency-check | nightly, pom changes | dependency vulnerabilities |
| `nightly.yml` | `fuzz` | fuzz (…) | nightly | fuzzing, 5 minutes per test |
| `nightly.yml` | `mutation` | mutation | nightly | mutation testing |
| `nightly.yml` | `future-defaults` | native future defaults | nightly | next GraalVM defaults (report) |
| `nightly.yml` | `soak` | soak (…) | nightly | soak test and the differential stream on linux-amd64 and macos-aarch64 |
| `nightly.yml` | `differential-os` | differential (linux-amd64 vs macos-aarch64) | nightly | Linux vs macOS differential |
| `nightly.yml` | `load` | load (…) | nightly | load test on linux-amd64 and macos-aarch64 |
| `live-eval.yml` | `candidate` | candidate | weekly, `release-*` pushes, by hand | refuses a ref other than `master` and `release-*`, then finds the newest green candidate (a release branch's own commit); not a test |
| `live-eval.yml` | `reserve` | reserve spend | after `candidate` | the month's budget from the `eval-results` branch, and the run written down there at its handout (a pending file) before the key is used; fails if the budget lets nothing start; not a test |
| `live-eval.yml` | `eval` | live eval (linux-amd64) | after `reserve`, in the same run attempt | the jharness sessions against Claude, the only job with the key, within the month's budget; spend ledgers on every exit; the key scan |
| `live-eval.yml` | `record-spend` | record spend | after `reserve` and `eval`, on every exit | replaces the pending file with the keyed job's ledgers, downloaded by artifact id, or leaves it (fail closed); fails, touching nothing, in a re-run that kept an old reservation; not a test |
| `live-eval.yml` | `check` | live eval checks | after `record-spend` | the hidden checks on another runner without the key; the comparison with earlier runs in the summary, failing on a regression or without a verdict on each of the run's models |
| `live-eval.yml` | `record` | record results | after `check` | appends the sanitized results to the `eval-results` branch; not a test |
| `release.yml` | `check` | check the tag | a version tag | the tag matches the pom; release notes exist; third-party notices |
| `release.yml` | `build` | build (…) | a version tag | fully optimized native builds, a smoke check, release scripts |
| `release.yml` | `release` | publish the release | a version tag | checksums, build provenance attestation, publishing |
| `release.yml` | `homebrew` | update the Homebrew tap | a version tag | the formula; not a test |
| `spike.yml` | `native` | native (…) | changes under `spike/` | the P0 spike's native probes ([p0-results.md](p0-results.md)) |
| `spike.yml` | `model` | model | on request | the P0 spike's model probes |

## Flaky tests

A test that fails and then passes is fixed at its cause, never retried (spec 202): no Surefire reruns (the lint job's
`no-retries` fails on any), and a test waits on an event, a latch or the fake's own timestamps, not on a sleep or a
millisecond bound. When a job is run again, its later attempt lists in the job summary, with a warning, each test that
failed in an earlier attempt and passed now: that list is the work. Spec 202's causes and fixes:

| Test | Cause | Fix |
| --- | --- | --- |
| `EgressProxyTest.closingEndsOpenConnectionsAndLogsNothingAfter` | The proxy's close cut the upstream socket first and the relay answered the client with a 502 | No answer once closing; upstream sockets close before the clients' (`EgressProxy`) |
| `PortForwardTest.closeStopsListening`, `BackgroundProcessesTest.aServedPortReachesTheServer` | The accepting virtual thread held the socket open after close until it ran again | Close waits for that thread (`PortForward`) |
| `LanguageServersTest.aServerThatNeverAnswersFailsItsStart` ("Failed to close extension context") | The failed start's restart was still running after close and made the cache folder in the deleted home | Close waits for a running start; a server stopped while starting kills its process (`LanguageServers`, `LspServer`) |
| `ModelHelperTest.theStartingThreadLivesAsLongAsTheHelper`, `tellsHowLongAReviewWaitedForTheOneBefore` | The fake's `PipedInputStream` failed once the thread that wrote a request ended | The fake uses OS pipes |
| `ModelHelperTest.tellsHowLongAReviewWaitedForTheLoad` and the other timing checks | Bounds came from the fake's sleeps (786 ms measured for 800) | Bounds come from the fake's timestamps and the order of requests |
| The differential sessions (spec 170) | See [differential-tests.md](differential-tests.md#timing-in-the-sessions-spec-202) | |

A wait on time itself (a retry's back-off, a display gap, the Esc window) reads `HostClock`, and a test moves a
simulated clock instead of sleeping (spec 183, [deterministic-sim.md](deterministic-sim.md)).

Seen on CI and fixed before spec 202: `TuiEventLevelsTest.followAllShowsEveryAgentTagged`, `SessionChaosTest.refusedConnection`.
Still open: the macOS benchmark's replayed turn (about 3.3× its baseline on some runners), the load test's typed-key
echo bound on macOS, `TuiTest.followShowsABackgroundSubagentLive` (once on Linux, 2026-12-21: the
`▸ [sub-1] done after 1 step` line missing on a dumb terminal), and the tests in spec 202's open questions.

## Not done, and why

| Not done | Why |
| --- | --- |
| Exception or crash tracking (Sentry and the like) | Never, not even opt-in: the user doesn't want it. A crash writes a local report the user may paste into an issue (D-059) |
| Telemetry, canary releases, feature flags | No telemetry ever (D-033): nothing phones home, so there is no fleet to watch. Testing in production is the release test on clean machines (D-137) |
| Shadow traffic, A/B tests | Need a hosted service and user traffic; JHarness is a local binary with no backend |
| Real-user monitoring (RUM) | Needs telemetry (D-033) |
| On-call and alerting | No service to page for; CI and the nightly are the alarms, and the nightly must stay green (D-191) |
| Formal proofs (Lean, Coq, Z3) | Not planned: the cost is far above what the code's risk needs. The session flow has a TLA+ model that TLC checks within bounds (spec 181, [model-based-tests.md](model-based-tests.md)) |
| A coverage gate on every module | Rewards tests that run code without checking it; per module coverage stays a report and mutation testing measures the tests instead (D-136). Only the security packages have floors, set just under today's level, so a drop shows (D-225) |
| Mutation testing on every pull request | Too slow; it runs nightly on the security modules (D-136) |
| Browser and tmux checks in CI | Browsers add minutes to every run, and tmux sizes need a real terminal; they run on request (D-086) |
| SonarQube Cloud | Dropped after a trial: about 3 % of its findings were real, and its gate failed most pull requests on noise (D-192) |
| Windows | Comes after v0.1; no Windows runner or tests yet |

## Planned and in review

A spec that adds a kind of test writes its doc into `docs/testing/` and its rows into the tables above.

| Spec | Test work | State |
| --- | --- | --- |
| 168 | Contract tests for model providers, MCP, events and git forges | done ([contract-tests.md](contract-tests.md)) |
| 169 | Load tests: many subagents and viewers at once | done ([load-test.md](load-test.md)) |
| 170 | Differential tests: the JVM and native event streams compared | done ([differential-tests.md](differential-tests.md)) |
| 178 | Supply chain: Maven artifacts pinned to checksums, reproducible jars, the install script checking the build attestation | done ([static-analysis.md](static-analysis.md)) |
| 180 | Edits through language servers' syntax trees (rename, organize imports, quick fixes) | done |
| 181 | Model-based tests of the turn, question, queue, Esc and subagent flow, and a TLA+ model checked by TLC in CI | done ([model-based-tests.md](model-based-tests.md)) |
| 182 | An unused-code check, a formatter gate and golden tests for the event stream and TUI frames | done ([static-analysis.md](static-analysis.md), [golden-tests.md](golden-tests.md)) |
| 183 | Deterministic simulation: a controllable clock for session and TUI tests | done ([deterministic-sim.md](deterministic-sim.md)) |
| 184 | The macOS keychain blocked in the sandbox: tested first, then shipped | done |
| 202 | Flaky tests fixed at the cause, not retried; a report of tests that failed and then passed in one run | done ([#flaky-tests](#flaky-tests)) |
| 214 | A real-model signal: 24 eval tasks, a weekly live eval with a spend cap, a model step in the release test | done ([evals.md](evals.md)) |

## Related

- [../../findings/README.md](../../findings/README.md): the release test's findings format and files.
- [../../evals/README.md](../../evals/README.md): the eval tasks' layout.
- [../../SECURITY.md](../../SECURITY.md): reporting a vulnerability.
- [../../CONTRIBUTING.md](../../CONTRIBUTING.md): building, conventions and pull requests.
