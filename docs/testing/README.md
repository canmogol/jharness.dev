# Testing

Every kind of test and check JHarness has, in one place (spec 162, D-198): what each catches, where it runs, how to run
it locally, and its spec and decision. Then [what became of the Java version's checks](#what-the-java-version-had-and-what-became-of-it),
what isn't done and why, and the test work that is planned.

Commands run from the repository root. `BIN` is the built program, `bin/here/jharness`: `scripts/setup.sh`
fetches Bun once, `./build.sh` makes the programs, and `. ./env.sh` puts Bun on the PATH. Where a job name says "every target", it runs on
linux-amd64, linux-aarch64 and macos-aarch64 on every pull request and push to `master`.

- Run suites and comparisons through `scripts/capped.sh`, which gives them a memory limit of their own, and keep the checkout outside `/tmp`, which the sandbox replaces.
- `-t NAME` picks tests by name. A name such as `EgressProxyTest` is a `describe` that keeps the name of the Java test class it came from; `grep -rl 'describe("EgressProxyTest' test` finds its file.
- The tests run the sources with the built engine. The built `jharness` is what the checks of the `programs` job run.

## Test types

| Type | Catches | Tools | Where it runs | Local command | Spec, decision | Doc |
| --- | --- | --- | --- | --- | --- | --- |
| Unit tests | Wrong behaviour in each folder of `src/` | `bun test`; the parts are shared out by the time each file took | `tests (…)`, every target | `. ./env.sh && scripts/capped.sh bun test ./test/FOLDER`; everything: `bun test ./test` | every spec (Article XI) | — |
| The Java version's tests, one by one | A test of 0.0.6 that has neither a counterpart of the same name here nor a reason in `test/not-ported.md` | `scripts/test-map.py`, which reads 0.0.6's source | by hand | `python3 scripts/test-map.py --missing` | 240; D-310 | — |
| Architecture and code rules | A process, client, socket, native call or evaluated code outside the files that may; a shell named; TLS checks turned off; the environment or the home read elsewhere; a folder that imports one above it; a package at run time | `ArchitectureTest`, patterns over the text of `src/` | `tests (…)`, every target | `bun test ./test/architecture.test.ts` | 102, 103; D-135, D-136 | [static-analysis.md](static-analysis.md) |
| Docs match the code | A guide that names a missing file or setting, an `api.md` out of date | `DocsTest`, `ApiReferenceTest` | `tests (…)`, every target | `bun test ./test/cli/docs.test.ts ./test/host/apidocs.test.ts` | 065 | — |
| Property tests | A rule that fails for some input: paths, file policy, ranges, escaping, units, tool arguments | `*PropertiesTest`, `test/support/gen.ts` | `tests (…)`, every target | `bun test ./test -t PropertiesTest`; another seed for some: `JHARNESS_SEED=N` | 103, 157; D-136, D-193 | [property-fuzz-mutation.md](property-fuzz-mutation.md) |
| Damaged input | A parser of settings, network rules, tool definitions or replies that throws something other than its own error. Seeded changes, not guided by coverage | `*FuzzTest` | `tests (…)`, every target | `bun test ./test -t FuzzTest` | 103; D-136 | [property-fuzz-mutation.md](property-fuzz-mutation.md) |
| Orders and races | A prompt, Esc, reload, switch or end of session that comes at a bad moment; two agents that change one file; a second process that swaps files for links while JHarness reads, writes or starts a run | `test/agent/orders.test.ts`, `test/host/together.test.ts`, `test/host/races.test.ts`, `test/process/hiderace.test.ts`, `test/process/readsbindrace.test.ts` | `tests (…)`, every target | `bun test ./test/agent/orders.test.ts`, more with `ORDERS=500`; `bun test ./test/host/races.test.ts`, longer with `JHARNESS_RACE_MS=5000` | 240 | — |
| Flaky test report | A test that failed and then passed in one run, when a job was run again (tests are never retried); a workflow, script, `package.json`, `bunfig.toml` or test that has Bun run a test again | `scripts/flaky-report.py`, its cases `scripts/flaky-report-test.py` | `tests (…)` on a job's later attempt, every target, in the job summary; `no-retries` and the cases in `lint` | `python3 -I scripts/flaky-report-test.py && python3 -I scripts/flaky-report.py no-retries .`; `python3 -I scripts/flaky-report.py report --earlier DIR --now .` | 202 | [#flaky-tests](#flaky-tests) |
| Every test file ran | A test file that no part of the tests took; the tests that were skipped are named in the job summary | `scripts/test-files.py`, its cases `scripts/test-files-test.py` | the job named after the target; cases in `lint` | `python3 -I scripts/test-files-test.py`; `python3 -I scripts/test-files.py ran REPORTS`; new times for the parts: `python3 -I scripts/test-files.py times REPORTS > scripts/test-times-Linux.json`, and `scripts/test-times-macOS.json` from a macOS run | 240 | — |
| Types | A type error in `src/`, `test/` and `compare/` | `bun check` | `lint`, and every build (`./build.sh`) | `. ./env.sh && bun check` | 240 | — |
| Golden tests | A change to the event stream of fixed scripted runs, to the TUI's screen in fixed states, to a section of the system prompt, or to how old session logs read | `EventStreamGoldenTest`, `TuiFramesGoldenTest`, `SessionLogGoldenTest`, `PromptBlocksTest`, `test/support/golden.ts` | `tests (…)`, every target | `bun test ./test -t "GoldenTest\|PromptBlocksTest"` | 170, 182, 245; D-206, D-218 | [golden-tests.md](golden-tests.md) |
| CodeQL | New security alerts in the TypeScript and JavaScript | CodeQL `security-extended` | `codeql (javascript)`, pull requests, `master` and weekly | GitHub only | 102; D-135 | [static-analysis.md](static-analysis.md) |
| Script and workflow lint | Shell, workflow and Python mistakes in `scripts/` and `.github/` | shellcheck, actionlint, ruff | `lint` | `shellcheck -S warning scripts/*.sh scripts/demo/*.sh build.sh`; `SHELLCHECK_OPTS="-S warning" actionlint`; `ruff check scripts/*.py scripts/demo/*.py` | 102; D-135 | [static-analysis.md](static-analysis.md) |
| Action pins | A `uses:` not pinned to a full commit SHA with its release | `scripts/action-pins.py`, its cases `scripts/action-pins-test.py` | `lint` | `python3 -I scripts/action-pins-test.py && python3 -I scripts/action-pins.py` | 156; D-192 | [static-analysis.md](static-analysis.md#pinned-actions-spec-156-d-192) |
| SBOM of the archives | A bill of materials in an archive that isn't what this commit gives: another version or Bun | `scripts/sbom.py`, `test/release.test.ts` | `programs`, every target; `release.yml`'s `files` | `python3 -I scripts/sbom.py write TARGET`; `python3 -I scripts/sbom.py check FILE` | 178; D-214 | [../releasing.md](../releasing.md) |
| Installer | `install.sh` installing after a failed build attestation or one `gh` couldn't check, a message that takes one for the other, or without one under `--require-attestation`; another version than the one asked for; one program of two, also when an update of 0.0.6 or of a later version breaks off; the old model helper left, or a file of its name that isn't ours removed | `scripts/install-check.sh`, a stand-in `gh` | `lint`; `tests (…)`, every target | `scripts/install-check.sh` | 178; D-214 | [../releasing.md](../releasing.md) |
| Third-party notices | Notices that don't name the pinned Bun, a theme or a part of the archive; a license text that is missing, a template, or of another Bun than the pinned one | `test/release.test.ts`; `scripts/bun-licenses.py` writes Bun's | `tests (…)`, every target | `bun test ./test/release.test.ts` | 199, 242; D-230 | [static-analysis.md](static-analysis.md#what-the-programs-are-made-of) |
| Security suites | Prompt injection, malicious repositories, sandbox escapes and runaway code that get out | `test/security/suite.test.ts`, real sessions | `tests (…)`, every target | `bun test ./test/security/suite.test.ts` | 018; D-056 | [security-suites.md](security-suites.md) |
| Limits and escapes on the built engine | Runaway code that isn't stopped in time, with a cgroup and without; a way out of the engine's process; a project folder whose `.env`, `bunfig.toml` or packages run code in the program | `test/engine/hostile.py`, `test/engine/escape.py`, `test/engine/project-attack.py` | `programs`, every target (without a cgroup: Linux) | `. ./env.sh && python3 test/engine/hostile.py --quick && python3 test/engine/escape.py && python3 test/engine/project-attack.py` | 240 | [security-suites.md](security-suites.md) |
| Container profile check | A seccomp file in `containers/` that isn't Docker's pinned default and the five names, byte for byte; another base | `scripts/seccomp-profile.py`, its cases `scripts/seccomp-profile-test.py` | `lint` | `python3 -I scripts/seccomp-profile-test.py && python3 -I scripts/seccomp-profile.py check` | 247 | — |
| JHarness in a container | With the two profiles of `containers/`: agent code, git or `rg` that don't work, one of the five system calls that nobody needs any more, a mount, socket or call that the default refuses and that got through, a wrong word or exit code where a profile is missing; and the security, leak and process tests, failing there or skipped only there | `scripts/container-check.py`, `scripts/in-container.sh` (the container), `scripts/test-files.py contained` | `container (…)`, both Linux targets | on a machine with Docker, with `sudo apparmor_parser -r containers/jharness.apparmor`: `scripts/container-check.py`; `. ./env.sh && scripts/in-container.sh bun test ./test/process` | 247 | — |
| Memory of a container | Another limit than the container's, or none, found; agent code that gets too much or too little of it; memory bombs in agent code, or builds that take memory at a set pace, that the system has to end instead of JHarness, or whose end has no reason; a session that doesn't go on. How fast the machine gives memory, and how builds without a pace end, is printed and fails nothing; that the watch is fast enough is `memorywatch.test.ts`'s, on a simulated clock | `scripts/memory-check.py`, the built program in containers of 200 MB to 2 GB; `test/events/memorylimit.test.ts` and `memorywatch.test.ts` (made-up containers), `test/process/memoryend.test.ts` | `container (…)`, both Linux targets | as above: `scripts/memory-check.py`; with `sudo`, as in a pod: `--group` | 247 | — |
| The image | Programs in it that aren't the archive's; a user, folder or right that a pod refuses; a Debian package without its license text; agent code, git or `rg` that don't work in it; ended processes that nobody collects; Ctrl-Z that stops JHarness where no shell can go on with it, or doesn't where one can; SIGTERM that doesn't end a session within 15 s with 143, or leaves a log that can't be resumed | `scripts/image.sh` (builds it from an archive), `scripts/image-check.sh`, `scripts/ctrl-z.py` (a real terminal) | `container (…)`, both Linux targets | as above: `scripts/package.sh bin/here linux-amd64 work/dist && scripts/image.sh work/dist/jharness-linux-amd64.tar.gz jharness:test && scripts/image-check.sh jharness:test work/dist/jharness-linux-amd64.tar.gz` | 247 | — |
| The profiles on a node | `containers/install-node.sh` that installs another file than the repository's, leaves a file half written, changes something when it runs again, misses what `--check` should find (a file, another version, a profile that isn't loaded, namespaces turned off), or takes a profile from under a running process | `scripts/node-check.sh`, which changes the machine and puts it back; `scripts/node-vm.sh`, which runs it and `scripts/container-check.py` in a virtual machine from Debian's or Ubuntu's own image | `container (…)`, both Linux targets; `node (…)`, nightly: Debian 12 and 13, Ubuntu 22.04 | on a machine nobody else uses: `sudo scripts/node-check.sh`; with KVM and QEMU: `scripts/node-vm.sh debian-12` | 247 | — |
| JHarness in pods | The examples of `containers/kubernetes/` that a namespace with the `restricted` standard refuses or that don't do what the guide says: a missing profile that isn't named, a wrong exit code, a build that fails or finds the key, a run that doesn't end within 15 s of SIGTERM or can't be resumed, a terminal, the browser view through `port-forward`, a build that the kernel ends instead of JHarness; a wrong answer of `containers/check.yaml`, which users run on their own clusters | `scripts/pod-check.py` on k3s (`scripts/k3s.sh`), a model that answers from a list | `pod`, both Linux targets, nightly and for releases and their trials; not for pull requests | on a machine nobody else uses, with Docker: the steps of the job `pod` in `.github/workflows/image.yml`; one part: `--only workspace` | 247 | — |
| Known vulnerabilities in the image | A package of Debian's in the image with a known hole rated high or critical that has a fix | `scripts/image-scan.sh` (Grype, by its checksum, with its database of the day) | `image`, nightly and for releases, where it fails; `published-image`, nightly, on the newest published image, where it warns | `scripts/image-scan.sh docker:jharness:test` | 247 | — |
| Canary leak test | A hidden file's name or text in anything that comes out of a session; a new `api` method, git operation or kind of process without a probe | `test/security/leaksuite.test.ts`, real sessions | `tests (…)`, every target | `bun test ./test/security/leaksuite.test.ts` | 220; D-250 | [canary-leak-test.md](canary-leak-test.md) |
| Threat model check | A threat whose named test is gone, a row with no test or gap, a suite case no threat names | `ThreatModelTest` | `tests (…)`, every target | `bun test ./test/threatmodel.test.ts` | 161; D-197 | [threat-model.md](threat-model.md) |
| Smoke | A command, a headless turn with agent code, the log, usage, tools, models or the viewer broken in the built program | `scripts/smoke.sh`, recorded model replies | `programs`, every target; on the installed files in `release.yml`'s `install`; before the key is used in `live-eval.yml`'s `eval` | `scripts/smoke.sh bin/here` | 240 | — |
| Benchmarks | Measured only, nothing fails: start-up, an engine's start and a run in it, a replayed turn's time and memory. Baselines and limits come with the speed spec | `scripts/perf-bench.py`, its cases `scripts/perf-bench-test.py` | `programs`, every target, in the job summary; cases in `lint` | `python3 -I scripts/perf-bench.py measure-cli BIN --out work/perf.json && python3 -I scripts/perf-bench.py compare --report-only --baseline work/baseline.json work/perf.json` | 158; D-194 (reference numbers: D-030) | [benchmarks.md](benchmarks.md) |
| TUI in a pseudo-terminal | The terminal UI's approval prompt, step, reply, `/help` and Ctrl-D broken in the binary; a closed window or SIGTERM that leaves the temp folder or the terminal's modes | `scripts/tui-pty-check.py` | `programs`, every target | `python3 -I scripts/tui-pty-check.py BIN` | 005, 228 | [manual-checks.md](manual-checks.md) |
| Terminals that forget | The prompt in the status line, or the status line gone, in a terminal that drops the scroll region or takes the bottom rows away, as xterm.js does at a resize; and any difference on a terminal that doesn't | `test/cli/region.test.ts`, `Vt` in `test/support/vt.ts` | `tests (…)`, every target | `bun test ./test/cli/region.test.ts` | 246 | — |
| P3 gate | The shipped custom agent and hook stop working | `scripts/p3-gate.sh` | `programs`, every target | `scripts/p3-gate.sh BIN` | roadmap P3 | [p3-gate.md](p3-gate.md) |
| Chaos tests | Hangs, lost logs and swallowed errors when a model server, MCP server, proxy upstream, child, disk or subagent fails | `ChaosServer`, `LogCheck`, `*ChaosTest`, `scripts/chaos-check.py` | `tests (…)` and `programs`, every target | `bun test ./test -t ChaosTest`; `python3 -I scripts/chaos-check.py BIN` | 163; D-199 | [chaos.md](chaos.md) |
| Model-based tests | The terminal UI and session leaving the allowed states of turns, questions, the queue, Esc and subagents for some sequence of steps | `SessionFlowModelTest` (seeded random steps against the live terminal UI and session, with `test/cli/gated.ts` as the model), `InterruptRaceTest` | `tests (…)`, every target | `bun test ./test/cli/sessionflow.test.ts`; one sequence: `JHARNESS_FLOW_SEED=S` | 181; D-217 | [model-based-tests.md](model-based-tests.md) |
| Deterministic simulation | A timing bound or an order of events that a fast or slow machine changes: the Esc window, a pause's drain bound, retry waits, a plugin's display gap, the viewer's pings | `HostClock`, `SimClock`; `EscWatcherSimTest` (seeded key scripts against a model of the Esc watcher), `SimClockTest`, `TuiModelErrorsTest`, `PluginRunnerTest` | `tests (…)`, every target | `bun test ./test/cli/terminal.test.ts ./test/events/clock.test.ts -t 'EscWatcherSimTest\|SimClockTest'` | 183; D-219 | [deterministic-sim.md](deterministic-sim.md) |
| TLA+ model | A design of the session flow that breaks an invariant (one turn at a time, a queued message never lost or sent twice, one outcome per question, Esc stops only its own turn) or a liveness property | TLC, `tla/SessionFlow.tla`, `scripts/tlc-check.sh` | `TLA+ model` | `scripts/tlc-check.sh` | 181; D-217 | [model-based-tests.md](model-based-tests.md) |
| Contract tests | A request JHarness sends or a fake's answer that the published protocol (model providers, MCP, events, git forges) doesn't allow | `contracts/`, `*ContractTest`, `test/support/jsonschema.ts` | `tests (…)`, every target | `bun test ./test -t ContractTest` | 168; D-204 | [contract-tests.md](contract-tests.md) |
| Differential tests | An event that differs between two runs of the built program, or between Linux and macOS, past `scripts/differential-allow.json`; an old session log read differently | `scripts/differential.py`, its cases `scripts/differential-test.py`; `SessionLogGoldenTest` | `programs`, every target (twice the same); nightly `soak (…)` and `differential-os`; golden files in `tests (…)`; cases in `lint` | `python3 -I scripts/differential.py run --binary BIN --out A`, again with `B`, then `python3 -I scripts/differential.py compare A/stream.jsonl B/stream.jsonl --pair repeat` | 170; D-206 | [differential-tests.md](differential-tests.md) |
| Undo model test | An `/undo` or `/rewind` that runs and loses a text the user wrote between the agent's writes, moves and deletions, or that stops though nobody else changed a file | `UndoModelTest`: 2,500 random sequences from fixed seeds, each text of the user's a marker of its own | `tests (…)`, every target | `bun test ./test/host/undomodel.test.ts`; more with `JHARNESS_UNDO_SEQUENCES=20000` | 231 | — |
| Comparison with 0.0.6 | A change that alters, unmeant, what the last Java version answered: random questions, sessions, commands and keys to its own classes or program and to ours | `compare/PART/run.sh`, 15 parts; 0.0.6's source from `scripts/setup.sh`, and a JDK 25 | by hand, for a change that touches what a part covers | `scripts/capped.sh compare/PART/run.sh work/compare-PART SEED SIZE` | 240; D-304, D-310 | [differential-tests.md](differential-tests.md#comparison-with-006) |
| Comparison with plain git | `api.git` add, restore or unstaging of a folder leaving another index or other files than git does, or touching a hidden file | `GitDifferentialTest`: 25 random repositories from a fixed seed, and names that differ in case or accents | `tests (…)`, every target | `bun test ./test/process/gitwork.test.ts -t GitDifferentialTest`; more with `JHARNESS_GIT_DIFFERENTIAL=300 JHARNESS_SEED=N` | 227 | — |
| Evals | A change that makes the agent worse with a real model (live, scored against the earlier runs); a broken task or runner (replay) | `scripts/eval.py`, 24 tasks in `evals/tasks/`, `scripts/live-eval.py` | replay: `programs`, every target; live: `live eval` weekly with Sonnet 5.6, and on `release-*` branches and by hand with Opus 5.6 too, $5 a Sonnet run and $8 an Opus run, $50 a month at most | `scripts/eval.py BIN --replay`; live: `scripts/eval.py BIN --model PROFILE --max-cost 5` | 051, 214; D-085, D-252 | [evals.md](evals.md) |
| Live eval guard | A trigger that would let a fork or a pull request run with the model key; the key in a second step or workflow; any other secret in that workflow, or secrets read any way but `secrets.NAME` anywhere; the `live-eval` environment named elsewhere in any form (read as YAML: a name or a mapping, any case, or built by `${{`); secrets in any letter case or quoting; the keyed job without the condition that its reservation is this run attempt's; its job with more than read rights (honest mistakes: the environment's branch rule is the real control). Also: the checks reaching nothing of the key; the key found in any common encoding; spend reserved at the run's handout before the key is used and replaced by the real ledgers (by artifact id, before any check) or left in place; unknown spend counted at the limit and reserve; a called workflow only if local and checked; malformed results dropped, never an error, and only each model's own file read; the reserve at the dearest reachable profile, the month's budget and its fail-closed history; re-runs that never use the key unreserved nor touch another attempt's reservation; a ref the environment would refuse stopped before the reservation; the least a model starts with; the regression rules, and no green run without a verdict on every model, whatever the agent left or a check did; tasks that no longer run named | `scripts/live-eval-check.py`, its cases and the runner's in `scripts/live-eval-test.py` (a stand-in binary, no model; `RealBinary` drives a real jharness with recorded replies) | `lint`; `RealBinary` in `programs`, every target | `python3 -I scripts/live-eval-test.py && python3 -I scripts/live-eval-check.py` | 214; D-252 | [evals.md](evals.md#the-live-eval-job) |
| Release scripts | `package.sh`, `install.sh` (good and tampered checksums) or the Homebrew formula broken | `scripts/release-check.sh` | `programs`, every target | `scripts/release-check.sh bin/here TARGET` | 062, 075; D-095 | [../releasing.md](../releasing.md) |
| Release trial | The release's own files not made, or not installing over 0.0.6, before a tag is pushed | `release.yml` started by hand, which attests and publishes nothing | by hand, before a release | `gh workflow run release --ref BRANCH -f systems=all` | 240 | [../releasing.md](../releasing.md#a-trial) |
| Local reviewer | Laya's download through the proxy, or a review by it in the sandbox, broken in the built program | a session with recorded replies in the workflow | `programs`, every target | the step's commands in `.github/workflows/build.yml` | 075, 244; D-108, D-311 | [../local-reviewer.md](../local-reviewer.md) |
| Stored reviewer cases | A score of the local reviewer that isn't the one 0.0.6 gave, on which its thresholds rest (D-109), to 1e-6, on any of the three systems: another order of additions, another Bun, another processor; a token id that changed | `scripts/reviewer-cases.py` with the 184 cases in `test/reviewer/cases.json`; `test/reviewer/tokenizer.test.ts` with `JHARNESS_LAYA` | `programs`, every target: 8 cases and the token ids, some seconds; all 184 nightly in `reviewer (…)`, 2 to 6 minutes a target | `python3 -I scripts/reviewer-cases.py BIN WEIGHTS`; `JHARNESS_LAYA=WEIGHTS bun test ./test/reviewer/tokenizer.test.ts` | 244; D-109, D-311 | [../local-reviewer.md](../local-reviewer.md) |
| Reviewer's model on small weights | A layer that computes something else than a plain implementation of the same steps, with one thread or several; a thread that fails or ends and holds the others up; a damaged weights file that is taken, answers like a sound one, hangs or costs memory; the protocol | `test/reviewer`, with a made-up model of 72 kB (`small.gguf`, from `small.ts`) whose answers the Java helper gave too | `tests (…)`, every target | `bun test ./test/reviewer` | 244; D-311 | — |
| Kernel check | A `kernel.wasm` that isn't what `kernel.c` gives | `scripts/kernel-check.sh`: Zig by its checksum, the module built again, the bytes compared | `lint` | `scripts/kernel-check.sh` | 244; D-311 | [static-analysis.md](static-analysis.md#the-local-reviewers-module) |
| Soak test | Memory, file descriptors, threads, child processes, session log or temporary files that grow over a long session | `scripts/soak.py`, its analysis cases `scripts/soak-test.py` | nightly `soak (…)` on linux-amd64 and macos-aarch64, 5 minutes; cases in `lint` | `python3 -I scripts/soak.py run BIN --minutes 30 --out work/soak` | 159; D-195 | [soak-test.md](soak-test.md) |
| Load test | A cap that gives, a hang, latency, typed-key echo, memory, threads or file descriptors over their bounds under many subagents, viewers, MCP tools and plugins at once | `scripts/load.py`, its analysis cases `scripts/load-test.py` | nightly `load (…)` on linux-amd64 and macos-aarch64, 3 rounds; cases in `lint` | `python3 -I scripts/load.py run BIN --rounds 3 --out work/load` | 169; D-205 | [load-test.md](load-test.md) |
| Ubuntu npm 9 and pnpm 12 | Ubuntu's own npm 9, which sends no proxy credentials, failing to download through the egress proxy; pnpm 12, which reads other settings than pnpm 10 | `scripts/npm9-proxy-check.sh`, `BuildToolsTest` | `tests (1)` on the Linux targets | `scripts/npm9-proxy-check.sh DIR` (outside `/tmp`) | 118, 185; D-221 | — |
| macOS watchdog and rerun | The watchdog cancelling a run that got a runner, failing on an API error, or rerunning the wrong run | `scripts/macos-watchdog-check.sh`, a stand-in `gh` | `lint` | `scripts/macos-watchdog-check.sh` | 138, 162; D-173, D-198 | — |
| Website check | The jharness.dev page drifting from the repository (install command, theme names and colors, anchors, the `api` methods against `docs/api.md`), loading anything from another host, a stale CSP hash, a page over its size budget; a wrong canonical URL or link-preview tags, a preview image that isn't a greyscale 1200 × 630 PNG under 40 KB, a sitemap without the URL, a Copy button without its command, a broken `404.html` | `scripts/website-check.py`, its cases `scripts/website-check-test.py` | `lint` | `python3 -I scripts/website-check-test.py && python3 -I scripts/website-check.py` | 207, 211, 219; D-236, D-254 | [manual-checks.md](manual-checks.md#the-website-in-browsers) |
| Demo video scripts | The demo recording's clean setting leaking a user, home, machine or key; a take kept with a wrong end; videos over their size limits; VHS unpinned | `scripts/demo/demo-test.py` over `scripts/demo/clean-env.sh`, `scripts/demo/check.py`, `scripts/demo/make.sh`, `scripts/demo/tools.sh` | `lint` | `python3 -I scripts/demo/demo-test.py` | 208; D-237 | [manual-checks.md](manual-checks.md#the-demo-videos) |
| Testing docs check | A CI job, check script or test doc missing from this page, or an entry here that is gone | `scripts/testing-docs-check.py`, its cases `scripts/testing-docs-check-test.py` | `lint` | `python3 -I scripts/testing-docs-check-test.py && python3 -I scripts/testing-docs-check.py` | 162; D-198 | this page |
| Viewer in browsers | The web viewer's page, console, requests or Markdown broken in Chromium, Firefox, WebKit or Safari | `scripts/viewer-check.mjs`, Playwright | on request: after viewer changes and before each release, on Linux and macOS; not in CI. `test/web/realbrowser.test.ts` does a short pass in Chromium on a machine that has Playwright, and is skipped elsewhere | `node scripts/viewer-check.mjs BIN` | 053; D-086 | [manual-checks.md](manual-checks.md) |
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
| `ci.yml` | `lint` | lint | pull requests, `master` | script and workflow lint, types, the reviewer's kernel check, the container profile check, action pins, benchmark, soak, load and differential analysis, install, test report scripts and no retries, macOS watchdog, website, live eval guard, demo video scripts and testing docs checks |
| `ci.yml` | `tla` | TLA+ model | pull requests, `master` | TLC on the session flow's TLA+ model, and on the flow before spec 181's fixes, which must fail (`scripts/tlc-check.sh`) |
| `ci.yml` | `build` | build (linux-amd64), build (linux-aarch64) | pull requests, `master` | `build.yml` for each Linux target |
| `ci.yml` | `container` | container (linux-amd64), container (linux-aarch64) | pull requests, `master`, after `build` | `scripts/node-check.sh`; then in a Docker container with the two profiles of `containers/`: `scripts/container-check.py --machine`, `scripts/memory-check.py --group`, the image from this run's archive (`scripts/image-check.sh`), on images from elsewhere that `scripts/ci-images.sh` keeps by their pins: when that step fails, a server didn't answer and nothing was checked, limits and escapes with the 30 s cases, `test/engine`, `test/security` and `test/process`; fails when a test that ran outside didn't run in it |
| `ci-macos.yml` | `build` | build (macos-aarch64) | pull requests, `master` | `build.yml` for macOS |
| `ci-macos.yml` | `watchdog` | macOS runner watchdog | pull requests | cancels a run no macOS runner takes in 5 minutes (`scripts/macos-watchdog.sh`) |
| `ci-macos-rerun.yml` | `rerun` | rerun a macOS run that got no runner | after `ci-macos` | `scripts/macos-rerun.sh`, twice at most |
| `build.yml` | `tests` | tests (1) to tests (4) | each target | everything under `test/`, shared out by time: unit, architecture, docs, property, security suite, canary leak, threat model, chaos, contract, model-based, deterministic simulation, golden and release tests; the skipped tests by name; Ubuntu npm 9 and pnpm 12 on Linux; on a later attempt, the tests that failed before and pass now |
| `build.yml` | `programs` | programs | each target | on the built programs: benchmarks (measured only), smoke, evals replay, limits and escapes, project attack, P3 gate, TUI pseudo-terminal check, chaos check, recorded sessions twice, the local reviewer and 8 of its stored cases, release scripts; the candidate archive |
| `build.yml` | `result` | the target's name | each target | passes only when every part passed and every test file ran |
| `image.yml` | `image` | image | each Linux target, nightly and for releases | the image from the archive (`scripts/image.sh`), `scripts/image-check.sh`, its bill of materials, known vulnerabilities; keeps it as an artifact |
| `image.yml` | `pod` | pod | after `image` | k3s and `scripts/pod-check.py` with that image |
| `codeql.yml` | `analyze` | codeql (javascript) | pull requests, `master`, weekly | CodeQL |
| `nightly.yml` | `soak` | soak (…) | nightly | soak test and the differential stream on linux-amd64 and macos-aarch64 |
| `nightly.yml` | `differential-os` | differential (linux-amd64 vs macos-aarch64) | nightly | Linux vs macOS differential |
| `nightly.yml` | `load` | load (…) | nightly | load test on linux-amd64 and macos-aarch64 |
| `nightly.yml` | `reviewer` | reviewer (…) | nightly | all stored reviewer cases on linux-amd64, linux-aarch64 and macos-aarch64 |
| `nightly.yml` | `container-base` | container profile's base | nightly | says when Docker's default seccomp profile has changed since the commit that `containers/jharness.seccomp.json` starts from (`scripts/seccomp-profile.py upstream`); never fails |
| `nightly.yml` | `image` | image (linux-amd64), image (linux-aarch64) | nightly | `image.yml` on programs of its own |
| `nightly.yml` | `node` | node (debian-12), node (debian-13), node (ubuntu-22.04) | nightly | `scripts/node-vm.sh`: the profiles and their script on that system's own kernel and AppArmor |
| `nightly.yml` | `published-image` | published image | nightly | `scripts/image-scan.sh` on the newest published image; warns, and fails nothing |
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
| `release.yml` | `image` | image (linux-amd64), image (linux-aarch64) | a version tag; a trial | `image.yml` on the release's own archives |
| `release.yml` | `publish-image` | publish the image | a version tag | pushes what `image` tested (`scripts/image-push.sh`), attests it, and checks the attestation as a user does |
| `release.yml` | `attest` | attest the files | a version tag | build provenance attestation; not a test |
| `release.yml` | `release` | publish the release | a version tag | publishing; not a test |
| `release.yml` | `homebrew` | update the Homebrew tap | a version tag | the formula; not a test |

## Flaky tests

A test that fails and then passes is fixed at its cause, never retried (spec 202): no `--retry`, no `--rerun-each`
(the lint job's `no-retries` fails on any). When a job is run again, its later attempt lists in the job summary, with a
warning, each test that failed in an earlier attempt and passed now: that list is the work.

Causes that were found, in the Java version and here, and what to do instead:

| Cause | Instead |
| --- | --- |
| A sleep that is meant to be long enough | `until` (`test/support/until.ts`) waits for what must become true |
| A bound taken from how long a fake sleeps: 786 ms were measured for 800 | Compare the fake's own timestamps, or the order of its requests |
| A wait for time itself, such as a retry's back-off or the Esc window | The code reads `HostClock`, and the test moves a simulated one ([deterministic-sim.md](deterministic-sim.md)) |
| A wait by `Date` in agent code, a hook, a plugin or a command file (`while (Date.now() - t < 700) {}`). Such code sees whole seconds only: it ends at the next full second, after 0 to 1,000 ms, and at times before the test saw it run | The test ends the wait: `runsUntilLetGo` and `letGo`, or `runsUntil` for a state (`test/support/agentwaits.ts`). Only a wait that is there to be stopped may name a time, of 3 seconds or more; `support.test.ts` refuses others |
| A free port that another test took before it was used | `refusedUrl` (`test/support/chaosserver.ts`) picks one outside the range that systems hand out |
| Looking twice at something that changes, such as "the engine's process" while the spare one starts | Keep the one that was seen |
| A moment that has to be hit by chance | Make the state that the moment has, and hold it (`test/process/guard.test.ts`) |
| Something that was still running after `close`, and wrote into a deleted folder | `close` waits for it; that is a fault of the program, not of the test |
| A time limit set on a fast machine | Starting Python takes seconds on a busy one, and GitHub's Macs are slow: the whole suite took one 45 minutes |
| The recorded sessions of the differential test | See [differential-tests.md](differential-tests.md#timing-in-the-sessions-spec-202) |

Still open from the Java version's nightly runs, not yet seen here: the load test's typed-key echo bound on macOS.

## What the Java version had, and what became of it

Every kind of check that 0.0.6 had (its own index is `docs/testing/README.md` at tag `v0.0.6`). "Here" means that it runs
as the tables above say. "Planned" names the row under "JHarness on Bun" in the [roadmap](../../product/roadmap.md).

| Check of 0.0.6 | Now | Where, or why not |
| --- | --- | --- |
| Unit and JVM tests | Here | Each of its 2,858 test methods has a counterpart in `test/` or a reason in `test/not-ported.md`; `scripts/test-map.py` counts them |
| Architecture test | Here | `test/architecture.test.ts` looks for patterns in the text of `src/`; for the code around the engine Java's read the compiled classes too. One that can't be fooled is planned: "Code checks for TypeScript". The rule that a sleep in a test names its reason is dropped (`test/not-ported.md`) |
| Docs match the code | Here | `test/cli/docs.test.ts`, `test/host/apidocs.test.ts`. `sync-guide.py` is dropped: the README no longer repeats the agent's guide |
| Property tests | Here | The same five, on seeded input |
| Fuzz tests, their seeds | Partly | The same four parsers get damaged input on every run, from a fixed seed. Jazzer's saved input files weren't taken along |
| Fuzzing, nightly | Planned | "Test strength". Until then nothing searches for new input |
| Mutation testing (PIT), nightly | Planned | "Test strength". Until then nothing measures whether the security tests would notice a fault |
| Coverage, with floors for four modules | Planned | "Test strength". Until then nothing reports coverage |
| Flaky test report, no retries | Here | `scripts/flaky-report.py`, on Bun's reports |
| Sandbox skips | Here, in another way | A test that needs the OS sandbox fails without one. `scripts/test-files.py` names every skipped test, and the job named after the target fails when a test file didn't run |
| Compiler warnings, Error Prone | Partly | `bun check` with strict settings finds type errors and unused locals. A linter and a check for promises nobody awaits are planned: "Code checks for TypeScript" |
| Checkstyle, Java format | Planned | "Code checks for TypeScript": formatter and linter |
| SpotBugs with FindSecBugs | Partly | CodeQL looks for security faults. The rest is planned: "Code checks for TypeScript" |
| Unused code | Partly | `bun check` finds unused locals and imports, not an unused export. Planned: "Code checks for TypeScript" |
| CodeQL | Here | On the TypeScript and JavaScript |
| Dependency vulnerabilities (OWASP) | Dropped | The programs hold no package, which `ArchitectureTest#noPackageAtRunTime` checks. They hold Bun: "An alert when a new Bun version is out" is planned, and until then nobody is told of one |
| Script and workflow lint, action pins | Here | As before |
| Maven pins | Dropped with Maven | In their place: `bun.lock` for the development packages, Bun's SHA-256 in `scripts/bun.sha256` and Zig's in `scripts/zig.sha256`, checked before either is used. The Bun that `./build.sh` fetches for another system isn't checked by us (F-36 in [threat-model.md](threat-model.md)); releases don't use it |
| Release version build | Dropped with Maven | It guarded against pins that a snapshot version skips. The release trial builds and installs the version that is to be released |
| Maven plugin versions, metadata guard | Dropped with Maven | Nothing takes their place; nothing resolves a version while it builds |
| SBOM in the binaries | Here, in another form | `sbom.cdx.json` lies in each archive, beside the programs instead of inside them (`scripts/sbom.py`) |
| Reproducible jars | Dropped | There are no jars. Two builds of the programs differ in some bytes, as native images did, so nobody can check one by building it again. Nothing takes its place but the release's attestation (F-37 in [threat-model.md](threat-model.md)) |
| Install attestation | Here | `scripts/install-check.sh`, with updates from 0.0.6 added |
| Third-party notices | Here, smaller | Written by hand, but for the texts of what is in Bun (`scripts/bun-licenses.py`); `test/release.test.ts` checks them. The license allowlist is dropped: it was for libraries |
| Security suites, canary leak test, threat model | Here | `test/security/`, `test/threatmodel.test.ts`. They run the sources with the built engine; Java also ran the two suites inside a native program. `test/engine/escape.py` attacks the built engine itself, which is new |
| Native smoke | Replaced | `scripts/smoke.sh`, `test/engine/hostile.py` and `test/engine/escape.py` on the built programs |
| Native end-to-end runs | Replaced | The workflow's long list of single commands is gone. The recorded sessions of `scripts/differential.py`, the replayed evals, the P3 gate and `scripts/smoke.sh` run the built program instead |
| Benchmarks, with baselines and limits | Partly | Measured, but nothing fails. Baselines and limits are planned: "Speed" |
| TUI in a pseudo-terminal, P3 gate | Here | The same scripts |
| Chaos tests | Here | The same test classes, and `scripts/chaos-check.py` |
| Model-based tests, TLA+ model | Here | `test/cli/sessionflow.test.ts`; the model in `tla/` is unchanged |
| Deterministic simulation | Here | `test/support/simclock.ts` |
| Contract tests | Here | All but the check that the browser's page reads only fields the contract has: the page is 0.0.6's own |
| Differential: JVM against native | Dropped | There is one kind of build. The built program is compared with itself, which shows what isn't stable |
| Differential: Linux against macOS, old session logs | Here | Nightly; `SessionLogGoldenTest` |
| Undo model test, comparison with plain git | Here | `test/host/undomodel.test.ts`, `test/process/gitwork.test.ts` |
| Golden tests | Here | The same three |
| Evals, live eval, live eval guard | Here | As before, on the Bun programs |
| Local reviewer case sets | Here | `test/reviewer/cases.json` holds them with the Java helper's scores, which the built program must give (spec 244) |
| Release scripts | Here | With a trial that installs over 0.0.6 added |
| Soak and load test | Here | Nightly, with the bounds of the Java version |
| Ubuntu npm 9, pnpm 12 | Here | As before |
| Next GraalVM defaults | Dropped with GraalVM | Nothing tries a coming Bun version |
| macOS watchdog, website check, demo scripts, testing docs check | Here | As before |
| The P0 spike's probes (`spike.yml`) | Dropped | The spike was about GraalVM. `test/engine/` holds what the engine must do |
| Browsers, terminal sizes, website and videos by hand | Here | [manual-checks.md](manual-checks.md) |
| Release test, adversarial review | Here | As before |

New since the move: the comparison with 0.0.6 (`compare/`), the tests of orders and races, and the attacks on the
built engine and program (`test/engine/`).

## Not done, and why

| Not done | Why |
| --- | --- |
| Exception or crash tracking (Sentry and the like) | Never, not even opt-in: the user doesn't want it. A crash writes a local report the user may paste into an issue (D-059) |
| Telemetry, canary releases, feature flags | No telemetry ever (D-033): nothing phones home, so there is no fleet to watch. Testing in production is the release test on clean machines (D-137) |
| Shadow traffic, A/B tests | Need a hosted service and user traffic; JHarness is a local program with no backend |
| Real-user monitoring (RUM) | Needs telemetry (D-033) |
| On-call and alerting | No service to page for; CI and the nightly are the alarms, and the nightly must stay green (D-191) |
| Formal proofs (Lean, Coq, Z3) | Not planned: the cost is far above what the code's risk needs. The session flow has a TLA+ model that TLC checks within bounds (spec 181, [model-based-tests.md](model-based-tests.md)) |
| A coverage gate on every folder | Rewards tests that run code without checking it (D-136). Floors are planned for the security code only, as Java had them (D-225) |
| Mutation testing on every pull request | Too slow: it was a nightly run (D-136), and is planned as one |
| Browser and tmux checks in CI | Browsers add minutes to every run, and tmux sizes need a real terminal; they run on request (D-086) |
| The comparison with 0.0.6 in CI | It needs a JDK and the Java version's libraries, and says less with each change that is meant. It is for the change that shouldn't alter behaviour |
| SonarQube Cloud | Dropped after a trial with the Java version: about 3 % of its findings were real, and its gate failed most pull requests on noise (D-192) |
| Windows | Comes after v0.1; no Windows runner or tests yet |

## Planned

From "JHarness on Bun" in the [roadmap](../../product/roadmap.md); the specs get their numbers when they start. A spec that adds a kind of
test writes its doc into `docs/testing/` and its rows into the tables above.

| Roadmap row | Test work |
| --- | --- |
| Code checks for TypeScript | Formatter, linter, promises nobody awaits, unused code, an architecture test that can't be fooled |
| Test strength | Coverage floors, nightly fuzzing, mutation tests for the security code. It isn't known yet how well the tools work with Bun |
| Speed | Baselines and limits for the benchmarks |
| An alert when a new Bun version is out | A Bun with a known fault is noticed |
| The file rules agree everywhere | A test that all places agree on what is hidden |
| One check for every word of git's that may name a hidden file | The word tables of spec 235's tests |


## Related

- [../../findings/README.md](../../findings/README.md): the release test's findings format and files.
- [../../evals/README.md](../../evals/README.md): the eval tasks' layout.
- [../../SECURITY.md](../../SECURITY.md): reporting a vulnerability.
- [../../CONTRIBUTING.md](../../CONTRIBUTING.md): building, conventions and pull requests.
