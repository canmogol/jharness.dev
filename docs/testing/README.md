# Testing

Every kind of test and check JHarness has, in one place (spec 162, D-198): what each catches, where it runs, how to run
it locally, and its spec and decision. Then what isn't done and why, and the test work that is planned.

Commands run from the repository root. `BIN` is the built program, `bin/here/jharness`: `scripts/setup.sh`
fetches Bun once, `./build.sh` makes the programs, and `. ./env.sh` puts Bun on the PATH. Where a job name says "every target", it runs on
linux-amd64, linux-aarch64 and macos-aarch64 on every pull request and push to `master`.

## Test types

| Type | Catches | Tools | Where it runs | Local command | Spec, decision | Doc |
| --- | --- | --- | --- | --- | --- | --- |
| Unit tests | Wrong behaviour in each folder of `src/` | `bun test`; the parts are shared out by `scripts/test-times.json` | `tests (…)`, every target | `. ./env.sh && bun test ./test/FOLDER`; everything: `bun test ./test` | every spec (Article XI) | — |
| Architecture and code rules | A process, client, socket, engine or context built outside its file; a widened isolate; a shell; `System.getenv`; unnamed threads; sleeping tests | `ArchitectureTest` | `tests (…)`, every target | `bun test ./test/architecture.test.ts` | 102, 103; D-135, D-136 | [static-analysis.md](static-analysis.md) |
| Docs match the code | A guide that names a missing file or setting, an `api.md` out of date | `DocsTest`, `ApiReferenceTest` | `tests (…)`, every target | `bun test ./test/cli/docs.test.ts ./test/host/apidocs.test.ts` | 065 | — |
| Property tests | A rule that fails for some input: paths, file policy, ranges, escaping, units, tool arguments | `test/support/gen.ts` | `tests (…)`, every target | `bun test ./test -t PropertiesTest` | 103, 157; D-136, D-193 | [property-fuzz-mutation.md](property-fuzz-mutation.md) |
| Flaky test report | A test that failed and then passed in one run, when a job was run again (tests are never retried); a workflow, script, `package.json`, `bunfig.toml` or test that has Bun run a test again | `scripts/flaky-report.py`, its cases `scripts/flaky-report-test.py` | `tests (…)` on a job's later attempt, every target, in the job summary; `no-retries` and the cases in `lint` | `python3 -I scripts/flaky-report-test.py && python3 -I scripts/flaky-report.py no-retries .`; `python3 -I scripts/flaky-report.py report --earlier DIR --now .` | 202 | [#flaky-tests](#flaky-tests) |
| Every test file ran | A test file that no part of the tests took; the tests that were skipped are named in the job summary | `scripts/test-files.py`, its cases `scripts/test-files-test.py` | the job named after the target; cases in `lint` | `python3 -I scripts/test-files-test.py`; `python3 -I scripts/test-files.py ran REPORTS`; new times for the parts: `python3 -I scripts/test-files.py times REPORTS > scripts/test-times.json` | 240 | — |
| Types | A type error in `src/`, `test/` and `compare/` | `bun check` | `lint`, and every build (`./build.sh`) | `. ./env.sh && bun check` | 240 | — |
| Golden tests | A change to the event stream of fixed scripted runs, to the TUI's screen in fixed states, or to how old session logs read | `EventStreamGoldenTest`, `TuiFramesGoldenTest`, `SessionLogGoldenTest`, `test/support/golden.ts` | `tests (…)`, every target | `bun test ./test -t GoldenTest` | 170, 182; D-206, D-218 | [golden-tests.md](golden-tests.md) |
| CodeQL | New security alerts in the TypeScript and JavaScript | CodeQL `security-extended` | `codeql (javascript)`, pull requests, `master` and weekly | GitHub only | 102; D-135 | [static-analysis.md](static-analysis.md) |
| Script and workflow lint | Shell, workflow and Python mistakes in `scripts/` and `.github/` | shellcheck, actionlint, ruff | `lint` | `shellcheck -S warning scripts/*.sh scripts/demo/*.sh build.sh`; `SHELLCHECK_OPTS="-S warning" actionlint`; `ruff check scripts/*.py scripts/demo/*.py` | 102; D-135 | [static-analysis.md](static-analysis.md) |
| Action pins | A `uses:` not pinned to a full commit SHA with its release | `scripts/action-pins.py`, its cases `scripts/action-pins-test.py` | `lint` | `python3 -I scripts/action-pins-test.py && python3 -I scripts/action-pins.py` | 156; D-192 | [static-analysis.md](static-analysis.md#pinned-actions-spec-156-d-192) |
| SBOM of the archives | A bill of materials in an archive that isn't what this commit gives: another version, Bun or model helper | `scripts/sbom.py`, `test/release.test.ts` | `programs`, every target; `release.yml`'s `files` | `python3 -I scripts/sbom.py write TARGET`; `python3 -I scripts/sbom.py check FILE` | 178; D-214 | [../releasing.md](../releasing.md) |
| Installer | `install.sh` installing after a failed build attestation or one `gh` couldn't check, a message that takes one for the other, or without one under `--require-attestation`; another version than the one asked for; one program of two, also when an update of 0.0.6 or of a later version breaks off | `scripts/install-check.sh`, a stand-in `gh` | `lint`; `tests (…)`, every target | `scripts/install-check.sh` | 178; D-214 | [../releasing.md](../releasing.md) |
| Third-party notices | Notices that don't name the pinned Bun or a theme, or link to a file that isn't there | `test/release.test.ts` | `tests (…)`, every target | `bun test ./test/release.test.ts` | 199; D-230 | — |
| Security suites | Prompt injection, malicious repositories, sandbox escapes and runaway code that get out | `test/security/suite.test.ts`, real sessions | `tests (…)`, every target | `bun test ./test/security/suite.test.ts` | 018; D-056 | [security-suites.md](security-suites.md) |
| Limits and escapes on the built engine | Runaway code that isn't stopped in time, with a cgroup and without; a way out of the engine's process; a project folder whose `.env`, `bunfig.toml` or packages run code in the program | `test/engine/hostile.py`, `test/engine/escape.py`, `test/engine/project-attack.py` | `programs`, every target (without a cgroup: Linux) | `. ./env.sh && python3 test/engine/hostile.py --quick && python3 test/engine/escape.py && python3 test/engine/project-attack.py` | 240 | [security-suites.md](security-suites.md) |
| Canary leak test | A hidden file's name or text in anything that comes out of a session; a new `api` method, git operation or kind of process without a probe | `test/security/leaksuite.test.ts`, real sessions | `tests (…)`, every target | `bun test ./test/security/leaksuite.test.ts` | 220; D-250 | [canary-leak-test.md](canary-leak-test.md) |
| Threat model check | A threat whose named test is gone, a row with no test or gap, a suite case no threat names | `ThreatModelTest` | `tests (…)`, every target | `bun test ./test/threatmodel.test.ts` | 161; D-197 | [threat-model.md](threat-model.md) |
| Smoke | A command, a headless turn with agent code, the log, usage, tools, models or the viewer broken in the built program | `scripts/smoke.sh`, recorded model replies | `programs`, every target; on the installed files in `release.yml`'s `install`; before the key is used in `live-eval.yml`'s `eval` | `scripts/smoke.sh bin/here` | 240 | — |
| Benchmarks | Measured only, nothing fails: start-up, an engine's start and a run in it, a replayed turn's time and memory. Baselines and limits come with the speed spec | `scripts/perf-bench.py`, its cases `scripts/perf-bench-test.py` | `programs`, every target, in the job summary; cases in `lint` | `python3 -I scripts/perf-bench.py measure-cli BIN --out work/perf.json && python3 -I scripts/perf-bench.py compare --report-only --baseline work/baseline.json work/perf.json` | 158; D-194 (reference numbers: D-030) | [benchmarks.md](benchmarks.md) |
| TUI in a pseudo-terminal | The terminal UI's approval prompt, step, reply, `/help` and Ctrl-D broken in the binary; a closed window or SIGTERM that leaves the temp folder or the terminal's modes | `scripts/tui-pty-check.py` | `programs`, every target | `python3 -I scripts/tui-pty-check.py BIN` | 005, 228 | [manual-checks.md](manual-checks.md) |
| P3 gate | The shipped custom agent and hook stop working | `scripts/p3-gate.sh` | `programs`, every target | `scripts/p3-gate.sh BIN` | roadmap P3 | [p3-gate.md](p3-gate.md) |
| Chaos tests | Hangs, lost logs and swallowed errors when a model server, MCP server, proxy upstream, child, disk or subagent fails | `ChaosServer`, `LogCheck`, `*ChaosTest`, `scripts/chaos-check.py` | `tests (…)` and `programs`, every target | `bun test ./test -t ChaosTest`; `python3 -I scripts/chaos-check.py BIN` | 163; D-199 | [chaos.md](chaos.md) |
| Model-based tests | The terminal UI and session leaving the allowed states of turns, questions, the queue, Esc and subagents for some sequence of steps | `SessionFlowModelTest` (seeded random steps against the live `Tui` and `Session`, `GatedModel`), `InterruptRaceTest` | `tests (…)`, every target | `bun test ./test/cli/sessionflow.test.ts` | 181; D-217 | [model-based-tests.md](model-based-tests.md) |
| Deterministic simulation | A timing bound or an order of events that a fast or slow machine changes: the Esc window, a pause's drain bound, retry waits, a plugin's display gap | `HostClock`, `SimClock`, `SimReader`; `EscWatcherSimTest` (seeded key scripts against a model of the Esc watcher), `SimClockTest`, `TuiModelErrorsTest`, `PluginRunnerTest` | `tests (…)`, every target | `bun test ./test/cli -t Sim` | 183; D-219 | [deterministic-sim.md](deterministic-sim.md) |
| TLA+ model | A design of the session flow that breaks an invariant (one turn at a time, a queued message never lost or sent twice, one outcome per question, Esc stops only its own turn) or a liveness property | TLC, `tla/SessionFlow.tla`, `scripts/tlc-check.sh` | `TLA+ model` | `scripts/tlc-check.sh` | 181; D-217 | [model-based-tests.md](model-based-tests.md) |
| Contract tests | A request JHarness sends or a fake's answer that the published protocol (model providers, MCP, events, git forges) doesn't allow | `contracts/`, `*ContractTest`, `test/support/jsonschema.ts` | `tests (…)`, every target | `bun test ./test -t ContractTest` | 168; D-204 | [contract-tests.md](contract-tests.md) |
| Differential tests | An event that differs between two runs of the built program, or between Linux and macOS, past `scripts/differential-allow.json`; an old session log read differently | `scripts/differential.py`, its cases `scripts/differential-test.py`; `SessionLogGoldenTest` | `programs`, every target (twice the same); nightly `soak (…)` and `differential-os`; golden files in `tests (…)`; cases in `lint` | `python3 -I scripts/differential.py run --binary BIN --out A`, again with `B`, then `python3 -I scripts/differential.py compare A/stream.jsonl B/stream.jsonl --pair repeat` | 170; D-206 | [differential-tests.md](differential-tests.md) |
| Undo model test | An `/undo` or `/rewind` that runs and loses a text the user wrote between the agent's writes, moves and deletions, or that stops though nobody else changed a file | `UndoModelTest`: 2,500 random sequences from fixed seeds, each text of the user's a marker of its own | `tests (…)`, every target | `bun test ./test/host/undomodel.test.ts` | 231 | — |
| Comparison with plain git | `api.git` add, restore or unstaging of a folder leaving another index or other files than git does, or touching a hidden file | `GitDifferentialTest`: 25 random repositories from a fixed seed, and names that differ in case or accents | `tests (…)`, every target | `bun test ./test/process -t GitDifferentialTest` | 227 | — |
| Evals | A change that makes the agent worse with a real model (live, scored against the earlier runs); a broken task or runner (replay) | `scripts/eval.py`, 24 tasks in `evals/tasks/`, `scripts/live-eval.py` | replay: `programs`, every target; live: `live eval` weekly with Sonnet 5.6, and on `release-*` branches and by hand with Opus 5.6 too, $5 a Sonnet run and $8 an Opus run, $50 a month at most | `scripts/eval.py BIN --replay`; live: `scripts/eval.py BIN --model PROFILE --max-cost 5` | 051, 214; D-085, D-252 | [evals.md](evals.md) |
| Live eval guard | A trigger that would let a fork or a pull request run with the model key; the key in a second step or workflow; any other secret in that workflow, or secrets read any way but `secrets.NAME` anywhere; the `live-eval` environment named elsewhere in any form (read as YAML: a name or a mapping, any case, or built by `${{`); secrets in any letter case or quoting; the keyed job without the condition that its reservation is this run attempt's; its job with more than read rights (honest mistakes: the environment's branch rule is the real control). Also: the checks reaching nothing of the key; the key found in any common encoding; spend reserved at the run's handout before the key is used and replaced by the real ledgers (by artifact id, before any check) or left in place; unknown spend counted at the limit and reserve; a called workflow only if local and checked; malformed results dropped, never an error, and only each model's own file read; the reserve at the dearest reachable profile, the month's budget and its fail-closed history; re-runs that never use the key unreserved nor touch another attempt's reservation; a ref the environment would refuse stopped before the reservation; the least a model starts with; the regression rules, and no green run without a verdict on every model, whatever the agent left or a check did; tasks that no longer run named | `scripts/live-eval-check.py`, its cases and the runner's in `scripts/live-eval-test.py` (a stand-in binary, no model; `RealBinary` drives a real jharness with recorded replies) | `lint`; `RealBinary` in `native jharness`, every target | `python3 -I scripts/live-eval-test.py && python3 -I scripts/live-eval-check.py` | 214; D-252 | [evals.md](evals.md#the-live-eval-job) |
| Release scripts | `package.sh`, `install.sh` (good and tampered checksums) or the Homebrew formula broken | `scripts/release-check.sh` | `programs`, every target | `scripts/release-check.sh bin/here TARGET $(scripts/model-helper.sh TARGET work/helper)` | 062, 075; D-095 | [../releasing.md](../releasing.md) |
| Release trial | The release's own files not made, or not installing over 0.0.6, before a tag is pushed | `release.yml` started by hand, which attests and publishes nothing | by hand, before a release | `gh workflow run release --ref BRANCH -f systems=all` | 240 | [../releasing.md](../releasing.md#a-trial) |
| Local reviewer | The model helper, Laya's download through the proxy, or a review by it broken beside the built program | a session with recorded replies in the workflow, `scripts/model-helper.sh` | `programs`, every target | the step's commands in `.github/workflows/build.yml` | 075; D-108 | [../local-reviewer.md](../local-reviewer.md) |
| Soak test | Memory, file descriptors, threads, child processes, session log or temporary files that grow over a long session | `scripts/soak.py`, its analysis cases `scripts/soak-test.py` | nightly `soak (…)` on linux-amd64 and macos-aarch64, 5 minutes; cases in `lint` | `python3 -I scripts/soak.py run BIN --minutes 30 --out work/soak` | 159; D-195 | [soak-test.md](soak-test.md) |
| Load test | A cap that gives, a hang, latency, typed-key echo, memory, threads or file descriptors over their bounds under many subagents, viewers, MCP tools and plugins at once | `scripts/load.py`, its analysis cases `scripts/load-test.py` | nightly `load (…)` on linux-amd64 and macos-aarch64, 3 rounds; cases in `lint` | `python3 -I scripts/load.py run BIN --rounds 3 --out work/load` | 169; D-205 | [load-test.md](load-test.md) |
| Ubuntu npm 9 and pnpm 12 | Ubuntu's own npm 9, which sends no proxy credentials, failing to download through the egress proxy; pnpm 12, which reads other settings than pnpm 10 | `scripts/npm9-proxy-check.sh`, `BuildToolsTest` | `tests (1)` on the Linux targets | `scripts/npm9-proxy-check.sh DIR` (outside `/tmp`) | 118, 185; D-221 | — |
| macOS watchdog and rerun | The watchdog cancelling a run that got a runner, failing on an API error, or rerunning the wrong run | `scripts/macos-watchdog-check.sh`, a stand-in `gh` | `lint` | `scripts/macos-watchdog-check.sh` | 138, 162; D-173, D-198 | — |
| Website check | The jharness.dev page drifting from the repository (install command, theme names and colors, anchors, the `api` methods against `docs/api.md`), loading anything from another host, a stale CSP hash, a page over its size budget; a wrong canonical URL or link-preview tags, a preview image that isn't a greyscale 1200 × 630 PNG under 40 KB, a sitemap without the URL, a Copy button without its command, a broken `404.html` | `scripts/website-check.py`, its cases `scripts/website-check-test.py` | `lint` | `python3 -I scripts/website-check-test.py && python3 -I scripts/website-check.py` | 207, 211, 219; D-236, D-254 | [manual-checks.md](manual-checks.md#the-website-in-browsers) |
| Demo video scripts | The demo recording's clean setting leaking a user, home, machine or key; a take kept with a wrong end; videos over their size limits; VHS unpinned | `scripts/demo/demo-test.py` over `scripts/demo/clean-env.sh`, `scripts/demo/check.py`, `scripts/demo/make.sh`, `scripts/demo/tools.sh` | `lint` | `python3 -I scripts/demo/demo-test.py` | 208; D-237 | [manual-checks.md](manual-checks.md#the-demo-videos) |
| Testing docs check | A CI job, check script or test doc missing from this page, or an entry here that is gone | `scripts/testing-docs-check.py`, its cases `scripts/testing-docs-check-test.py` | `lint` | `python3 -I scripts/testing-docs-check-test.py && python3 -I scripts/testing-docs-check.py` | 162; D-198 | this page |
| Viewer in browsers | The web viewer's page, console, requests or Markdown broken in Chromium, Firefox, WebKit or Safari | `scripts/viewer-check.mjs`, Playwright | on request: after viewer changes and before each release, on Linux and macOS; never CI | `node scripts/viewer-check.mjs BIN` | 053; D-086 | [manual-checks.md](manual-checks.md) |
| Website in browsers | The jharness.dev page broken in Chrome, Firefox or Safari, in light or dark, at 360, 768 or 1440 px; clipped install commands, a header that crowds a phone, small tap targets | Playwright or the browsers by hand | on request: after changes under `website/` and before each release; never CI | the steps in [manual-checks.md](manual-checks.md#the-website-in-browsers) | 207, 219; D-236, D-254 | [manual-checks.md](manual-checks.md#the-website-in-browsers) |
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
| `ci.yml` | `lint` | lint | pull requests, `master` | script and workflow lint, types, action pins, benchmark, soak, load and differential analysis, install, test report scripts and no retries, macOS watchdog, website, live eval guard, demo video scripts and testing docs checks |
| `ci.yml` | `tla` | TLA+ model | pull requests, `master` | TLC on the session flow's TLA+ model, and on the flow before spec 181's fixes, which must fail (`scripts/tlc-check.sh`) |
| `ci.yml` | `build` | build (linux-amd64), build (linux-aarch64) | pull requests, `master` | `build.yml` for each Linux target |
| `ci-macos.yml` | `build` | build (macos-aarch64) | pull requests, `master` | `build.yml` for macOS |
| `ci-macos.yml` | `watchdog` | macOS runner watchdog | pull requests | cancels a run no macOS runner takes in 5 minutes (`scripts/macos-watchdog.sh`) |
| `ci-macos-rerun.yml` | `rerun` | rerun a macOS run that got no runner | after `ci-macos` | `scripts/macos-rerun.sh`, twice at most |
| `build.yml` | `tests` | tests (1) to tests (4) | each target | everything under `test/`, shared out by time: unit, architecture, docs, property, security suite, canary leak, threat model, chaos, contract, model-based, deterministic simulation, golden and release tests; the skipped tests by name; Ubuntu npm 9 and pnpm 12 on Linux; on a later attempt, the tests that failed before and pass now |
| `build.yml` | `programs` | programs | each target | on the built programs: benchmarks (measured only), smoke, evals replay, limits and escapes, project attack, P3 gate, TUI pseudo-terminal check, chaos check, recorded sessions twice, the local reviewer, release scripts; the candidate archive |
| `build.yml` | `result` | the target's name | each target | passes only when every part passed and every test file ran |
| `codeql.yml` | `analyze` | codeql (javascript) | pull requests, `master`, weekly | CodeQL |
| `nightly.yml` | `soak` | soak (…) | nightly | soak test and the differential stream on linux-amd64 and macos-aarch64 |
| `nightly.yml` | `differential-os` | differential (linux-amd64 vs macos-aarch64) | nightly | Linux vs macOS differential |
| `nightly.yml` | `load` | load (…) | nightly | load test on linux-amd64 and macos-aarch64 |
| `live-eval.yml` | `candidate` | candidate | weekly, `release-*` pushes, by hand | refuses a ref other than `master` and `release-*`, then finds the newest green candidate (a release branch's own commit); not a test |
| `live-eval.yml` | `reserve` | reserve spend | after `candidate` | the month's budget from the `eval-results` branch, and the run written down there at its handout (a pending file) before the key is used; fails if the budget lets nothing start; not a test |
| `live-eval.yml` | `eval` | live eval (linux-amd64) | after `reserve`, in the same run attempt | the jharness sessions against Claude, the only job with the key, within the month's budget; spend ledgers on every exit; the key scan |
| `live-eval.yml` | `record-spend` | record spend | after `reserve` and `eval`, on every exit | replaces the pending file with the keyed job's ledgers, downloaded by artifact id, or leaves it (fail closed); fails, touching nothing, in a re-run that kept an old reservation; not a test |
| `live-eval.yml` | `check` | live eval checks | after `record-spend` | the hidden checks on another runner without the key; the comparison with earlier runs in the summary, failing on a regression or without a verdict on each of the run's models |
| `live-eval.yml` | `record` | record results | after `check` | appends the sanitized results to the `eval-results` branch; not a test |
| `release.yml` | `check` | check the tag | a version tag; a trial by hand | the tag matches `package.json`; release notes exist |
| `release.yml` | `build` | build (…) | a version tag; a trial | `build.yml` for each target |
| `release.yml` | `files` | the release's files | a version tag; a trial | checksums, bills of materials, the Homebrew formula |
| `release.yml` | `install` | install (…) | a version tag; a trial | the release's files installed over 0.0.6 on each target, then the smoke check |
| `release.yml` | `attest` | attest the files | a version tag | build provenance attestation; not a test |
| `release.yml` | `release` | publish the release | a version tag | publishing; not a test |
| `release.yml` | `homebrew` | update the Homebrew tap | a version tag | the formula; not a test |

## Flaky tests

A test that fails and then passes is fixed at its cause, never retried (spec 202): no `--retry`, no `--rerun-each`
(the lint job's `no-retries` fails on any), and a test waits on an event, a latch or the fake's own timestamps, not on a sleep or a
millisecond bound. When a job is run again, its later attempt lists in the job summary, with a warning, each test that
failed in an earlier attempt and passed now: that list is the work. Spec 202's causes and fixes:

| Test | Cause | Fix |
| --- | --- | --- |
| `EgressProxyTest.closingEndsOpenConnectionsAndLogsNothingAfter` | The proxy's close cut the upstream socket first and the relay answered the client with a 502 | No answer once closing; upstream sockets close before the clients' (`EgressProxy`) |
| `PortForwardTest.closeStopsListening`, `BackgroundProcessesTest.aServedPortReachesTheServer` | The accepting virtual thread held the socket open after close until it ran again | Close waits for that thread (`PortForward`) |
| `LanguageServersTest.aServerThatNeverAnswersFailsItsStart` ("Failed to close extension context") | The failed start's restart was still running after close and made the cache folder in the deleted home | Close waits for a running start; a server stopped while starting kills its process (`LanguageServers`, `LspServer`) |
| `ModelHelperTest.theStartingThreadLivesAsLongAsTheHelper`, `tellsHowLongAReviewWaitedForTheOneBefore` | The fake's `PipedInputStream` failed once the thread that wrote a request ended | The fake uses OS pipes |
| `LspConnectionTest.errorsTimeoutsAndTheEnd` ("Write end dead", seen after spec 202) | The same fault in the fake language server: its thread ended before the connection read again | The fake uses OS pipes |
| `ModelHelperTest.tellsHowLongAReviewWaitedForTheLoad` and the other timing checks | Bounds came from the fake's sleeps (786 ms measured for 800) | Bounds come from the fake's timestamps and the order of requests |
| `SessionChaosTest.refusedConnection` ("header parser received no bytes"; its first cause, a port another test could get, was fixed before spec 202) | The proxy answered 502 and closed while the client was still sending its body, which reset the connection | After each answer of its own the proxy reads what the client still sends (`EgressProxy`, spec 239) |
| The differential sessions (spec 170) | See [differential-tests.md](differential-tests.md#timing-in-the-sessions-spec-202) | |

A wait on time itself (a retry's back-off, a display gap, the Esc window) reads `HostClock`, and a test moves a
simulated clock instead of sleeping (spec 183, [deterministic-sim.md](deterministic-sim.md)).

Seen on CI and fixed before spec 202: `TuiEventLevelsTest.followAllShowsEveryAgentTagged`.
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
