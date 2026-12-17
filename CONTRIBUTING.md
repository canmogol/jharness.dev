# Contributing to JHarness

Thanks for helping. JHarness is planned with spec-driven development: the docs in this repository are the source of truth.

## Before you start

1. Read `product/constitution.md`. Every change must follow it.
2. Check `product/decisions.md`. Don't contradict an accepted decision (`D-NNN`); open an issue to propose a change instead.
3. Find or open an issue for the work, so it can be matched to a roadmap item in `product/roadmap.md`.

## How a change is made

1. Every feature has a spec folder `specs/NNN-<slug>/` with `spec.md`, `plan.md` and `tasks.md`. No production code without one (Article XI).
2. Work on a branch named after the spec (`NNN-<slug>`) and open a pull request to `master`.
3. Tick tasks in `tasks.md` as they are done; each task names the acceptance criteria (`AC-NN`) it proves.
4. Small fixes (typos, docs, a bug with a regression test) don't need a spec.

## Build and test

| Need | Version |
| --- | --- |
| JDK | Oracle GraalVM 25.x for Java 25 |
| Build tool | Maven 3.9+ |

Develop and run tests on the JVM. Native builds run in CI and before releases.

```sh
mvn -B install                                     # every module, with its tests
mvn -B -Pnative -pl jharness-cli -am package -DskipTests   # the jharness binary in jharness-cli/target/
NATIVE_IMAGE_OPTIONS=-Ob mvn -B -Pnative -pl jharness-cli package -DskipTests   # quick build: about a third faster, slower binary
```

CI runs in two workflows that call `build.yml` (spec 116, D-149): `ci` (lint, linux-amd64, linux-aarch64) and `ci-macos` (macos-aarch64). On a pull request, `ci-macos` is cancelled when no macOS runner takes the job within 5 minutes; the commit is then checked on a local macOS machine (`mvn verify`, plus a native build and `scripts/tui-pty-check.py` when the native build, its metadata or resources change), and may be merged with every other check green. A macOS job that ran and failed always blocks. Spec 138 (D-173): a run that got no macOS runner is started again by `ci-macos-rerun`, twice at most, before the local run is needed; the watchdog doesn't count time while this repository's other runs hold the five macOS slots GitHub allows at once.

Each target's checks run as parallel jobs (spec 138): the JVM tests, one job per native image, and the local reviewer with the release scripts and the candidate archive; the job named after the target passes only when every part passed. Pull requests build the smoke, `jharness` and model helper images with `-Ob` (specs 108 and 138); `master`, where release candidates come from, and releases build them fully optimized. Every job that uses Maven sets it up through `.github/actions/host-setup`, which restores the job's Maven cache and reads the build with `scripts/maven-resolve.sh`, retrying Maven Central's 429s. Spec 187 (D-223) cuts the requests that draw them:

| Part | What |
| --- | --- |
| Cache key | `maven-OS-ARCH-HASH`, `HASH` over `.mvn/checksums/checksums.sha256`, `.mvn/maven.config` and `.github/maven-settings.xml`: a pom edit that changes no pin keeps the cache. One job per OS and architecture saves it (`save-maven-cache` on the host setup: the `Maven pins` job on Linux x64, the JVM tests job elsewhere), after resolving what every job there needs; the others only restore. A miss restores the last cache of the OS and architecture |
| Mirror | The host setup installs `.github/maven-settings.xml` as the runner Maven's global settings (`conf/settings.xml`; not `~/.m2/settings.xml`, which JHarness's sandbox hides from the Maven its tests run): Maven reads Google's copy of Maven Central (as `central`) first and Central (`central-fallback`) when a file is missing there or the request fails. The pins hold whichever served it; `maven-pins.py selftest` shows a mirror's changed file fails the build. Local builds use Central (or your own settings) |
| Prefix list | `.mvn/maven.config` turns off Maven 3.10's download of `.meta/prefixes.txt` |
| Plugin versions | A goal called by prefix (`spotbugs:check`) makes Maven read each plugin group's metadata from Central to find the plugin, even one the root pom manages (five requests on Maven 3.9). Workflows and scripts call goals as `group:artifact:goal`, with the version in the root pom's `pluginManagement`, or as `group:artifact:version:goal`; the `lint` job's `scripts/maven-plugin-versions.py` warns early on the common forms of a prefix call or a missing version (best effort: it misses some, such as a prefix reaching `mvn` through a variable). Maven's metadata isn't pinned, so what holds is the host setup's guard: it fails a CI job whose build downloaded any `maven-metadata.xml`. Locally the short forms below are fine |

### What the build checks (spec 102, D-135)

| Check | Where | Fails on |
| --- | --- | --- |
| javac `-Xlint:all` (but `serial` and `processing`) | every compile | any warning |
| Error Prone | every compile | its errors, and the warnings the root `pom.xml` leaves on |
| `ArchitectureTest` | `jharness-testkit` tests | a process, HTTP client, socket, engine, context or event built outside its own file; an isolate widened; a shell named |
| shellcheck (`-S warning`) | CI `lint` job | `scripts/*.sh` |
| actionlint, with shellcheck on `run:` blocks | CI `lint` job | `.github/workflows/` |
| ruff (`ruff.toml`) | CI `lint` job | `scripts/*.py` |
| `scripts/action-pins.py` (spec 156) | CI `lint` job, after its own cases (`scripts/action-pins-test.py`) | a `uses:` in `.github/` not pinned to a full commit SHA with a `# vX.Y.Z` comment; local `./` actions are exempt |
| Maven trusted checksums (spec 178) | every Maven build (`.mvn/maven.config`); CI `Maven pins` job | an artifact missing from `.mvn/checksums/checksums.sha256` or not matching it |
| `scripts/reproducible-check.py` (spec 178) | CI `Maven pins` job, its comparison checked in `lint` (`scripts/reproducible-check-test.py`) | a jar that differs between two builds of the same commit |
| `scripts/install-check.sh` (spec 178) | CI `lint` job | `install.sh` installing after a failed attestation, or without one under `--require-attestation` |
| `scripts/perf-bench.py` (spec 158, `docs/benchmarks.md`) | `native smoke` and `native jharness` jobs, every target; its cases in the `lint` job | a start-up, isolate or replayed-turn median over 1.5× the target's baseline in `scripts/perf-baselines/` and more than its floor above it; start-up at 2 s or isolate creation at 300 ms |
| CodeQL `security-extended` | `codeql.yml` | a new alert on a pull request |
| Checkstyle (`config/checkstyle.xml`, spec 107) | `validate` in every module | tabs, trailing spaces, unused or star imports, empty statements, fall-through, code lines over 210 characters (not Javadoc, imports or URLs) and a few more |
| OWASP dependency-check (spec 107) | `dependencies.yml`: nightly, and on pull requests that change a pom | a dependency with a known vulnerability at CVSS 7 or higher |
| SpotBugs with FindSecBugs (spec 107; a gate since spec 160, D-196) | CI `spotbugs` job | any finding that `config/spotbugs-exclude.xml` doesn't name |

Reports that never fail a build: JaCoCo coverage (linux-amd64 CI job, spec 103). SonarQube Cloud ran as a report from spec 106 until spec 156 dropped it (D-192): its few real findings were fixed, and the rest is covered by the checks above.

A finding that is right in general but wrong in one place gets `@SuppressWarnings("Name")` with a comment that says why. A SpotBugs finding that isn't a bug gets a `<Match>` in `config/spotbugs-exclude.xml` naming the class, the methods or fields and the pattern, under a comment with the reason; never a package or a whole pattern. A dependency-check finding that doesn't apply goes in `config/dependency-check-suppressions.xml` with notes and an `until` date at most 90 days ahead. To run the linters locally, install shellcheck, actionlint and ruff, then:

```sh
shellcheck -S warning scripts/*.sh
SHELLCHECK_OPTS="-S warning" actionlint
ruff check scripts/*.py
python3 -I scripts/action-pins-test.py && python3 -I scripts/action-pins.py
python3 -I scripts/maven-pins-test.py && python3 -I scripts/reproducible-check-test.py && scripts/install-check.sh
python3 -I scripts/perf-bench-test.py
mvn -DskipTests package spotbugs:check && scripts/spotbugs-summary.py
NVD_API_KEY=… mvn -DskipTests package dependency-check:aggregate   # an NVD API key makes the first download minutes, not hours
```

### Pinned actions (spec 156, D-192)

Every `uses:` in `.github/workflows/` and `.github/actions/` that isn't a local `./` action names a full commit SHA, with its release as a comment: `uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`. A tag can be moved to other code; a commit can't. The `lint` job's `action pins` step fails on anything else.

Dependabot (`github-actions`, weekly, for `/` and `/.github/actions/*`) moves the SHA and the comment together. To update or add one by hand:

1. Find the release's tag, then its commit: `gh api repos/OWNER/REPO/git/ref/tags/vX.Y.Z --jq .object`.
2. If `type` is `tag` (an annotated tag), read the commit it points to: `gh api repos/OWNER/REPO/git/tags/SHA --jq .object.sha`.
3. Put the commit's 40-hex SHA after `@` and `# vX.Y.Z` after it, in every place that uses the action (`grep -rn OWNER/REPO .github`).
4. Run `python3 -I scripts/action-pins.py`.

### Pinned Maven artifacts (spec 178, D-214)

Every artifact Maven resolves (dependencies, plugins and their dependencies, POMs) must match its SHA-256 in `.mvn/checksums/checksums.sha256`. `.mvn/maven.config` turns this on for every build, local and CI, with Maven Resolver's trusted checksums; artifacts already in `~/.m2` are checked too. An artifact with no line fails the build (`Missing from summaryFile trusted checksum(s)`), and so does one whose file changed (`trusted checksum mismatch`). The `Maven pins` CI job names either, with what to do.

After a dependency or plugin change (a Dependabot pull request, a new dependency):

1. Check out the branch and run `python3 -I scripts/maven-pins.py update` (about 4 minutes). It runs what CI's builds run, records what they resolve in an empty folder, and adds the new lines. Maven 3.9 (CI's runners) and 3.10 read different POMs, and pins recorded with one miss what the other needs: always name both, `MVN=mvn:/path/to/maven-3.9/bin/mvn` (3.9.12, as CI), then run `check` with each (`MVN=/path/to/maven-3.9/bin/mvn python3 -I scripts/maven-pins.py check`).
2. For a change to `native-maven-plugin`, add `--native`: it also runs the three native builds (about 20 minutes in all), which fetch the reachability metadata only when they really build.
3. Read the added lines in `git diff`: each one trusts the file Maven Central serves now. Commit the file with the pom change.
4. If `update` says a pinned artifact changed, it wrote nothing. A released artifact never changes on Maven Central; find out why (a mirror, a corrupt file in `~/.m2`) before you delete its line.

`python3 -I scripts/maven-pins.py check` resolves CI's builds against the pins; `selftest` shows that a changed or missing pin fails a build. Old versions' lines stay until someone deletes them; they trust nothing the build uses. A one-off plugin that isn't in the build, such as `help:effective-pom`, has no pin: run it with `-Daether.artifactResolver.postProcessor.trustedChecksums=false`, never in CI. The spike (`spike/`) has its own empty `.mvn/maven.config` and isn't pinned.

### Third-party notices (spec 199, D-230)

`THIRD-PARTY-NOTICES.md` lists every library in the release binaries with its version, license and copyright, and carries each library's NOTICE file; `third-party-licenses/` holds the license texts and the license files the jars carry. `scripts/third-party-notices.py` writes the libraries part from the Maven build: `dependency:list` (runtime scope) for `jharness` on each release target and for `jharness-model-helper`, each POM's licenses (from its parents when it names none) and the jars' `META-INF` license and notice files. The `Maven pins` CI job runs `check`, which fails when the files are out of date or a library's license isn't in `config/license-allowlist.json`; a pull request that edits only `THIRD-PARTY-NOTICES.md` runs it too, and a release tag runs it before any build.

After a dependency change (a Dependabot pull request, a new dependency):

1. Run `python3 -I scripts/third-party-notices.py update` (it compiles the modules first; about a minute); add `--offline` when `~/.m2` already has all three targets' artifacts.
2. Read `git diff THIRD-PARTY-NOTICES.md third-party-licenses/` and commit it with the pom change.
3. If it says a license isn't mapped or allowed, don't add it to the allowlist yourself. Raise it in the pull request: a license joins the list only after it is checked as one an MIT project may ship in a free binary, with its text in `third-party-licenses/`.

The theme credits above the generated part and the license texts at the top of `third-party-licenses/` are kept by hand.

### Reproducible jars (spec 178, D-214)

Two builds of one commit give byte-identical jars. `project.build.outputTimestamp` in the root `pom.xml` fixes every entry's time (the jar plugin's own default did too); the jar plugin sorts the entries. The `Maven pins` CI job runs `python3 -I scripts/reproducible-check.py`: two `mvn package -DskipTests` builds in two copies of the commit, two seconds apart, and every `*/target/*.jar` compared; a jar that differs fails the job with each differing entry named (content, timestamp, order, in one build only). About 4 minutes; locally it checks `HEAD`, so commit first.

A change that breaks it usually writes the time, the build folder or a random value into a resource; take it from `project.build.outputTimestamp` or leave it out. Native images aren't byte-stable from build to build (GraalVM's image layout), so they aren't compared.

### Property tests, fuzzing and mutation testing (spec 103, D-136)

| Kind | Runs | Where |
| --- | --- | --- |
| Property tests (plain JUnit over `Tries`, spec 157) | every `mvn test` | `*PropertiesTest` |
| Fuzz seeds (Jazzer `@FuzzTest`) | every `mvn test` replays them | `*FuzzTest`, seeds in `src/test/resources/…/<Test>Inputs/<method>/` |
| Fuzzing | nightly, 5 minutes per test | `nightly.yml` |
| Mutation testing (PIT) | nightly; fails below a module's `mutation.threshold`, so new code there needs tests that kill its mutants (spec 155) | `jharness-security`, `jharness-net`, part of `jharness-process` |
| Coverage (JaCoCo) | linux-amd64 CI job, in the job summary | per module: report only. Spec 193 (D-225): the aggregate over every module's tests fails below a floor for `sandbox`, `process`, `net` and `security` (`scripts/coverage-floors.txt`, today's level minus a small margin) |
| Sandbox skips (spec 193, D-225) | every Linux and macOS CI job | fails when a test that needs the OS sandbox skipped (`scripts/sandbox-skips.py`), since those runners have one; also when there are no reports, or a module with tests has none. A skip for a missing tool (`needs npm` in `SessionBuildTest`, the build tools in `BuildToolsTest`) passes: the runner may not have the tool, and the sandbox reason is a separate check that still fails |
| Soak test (spec 159, [docs/soak-test.md](docs/soak-test.md)) | nightly, 5 minutes on linux-amd64 and macos-aarch64; `soak-minutes` for a manual run | fails on memory, file descriptors, threads, child processes or temporary files that keep growing after warm-up, or anything left at exit |
| Load test (spec 169, [docs/load-test.md](docs/load-test.md)) | nightly, 3 rounds on linux-amd64 and macos-aarch64; `load-rounds` for a manual run | fails on a cap that gives, a hang, a measurement over its bound (latency, typed-key echo, RSS, threads, file descriptors) or a failed check: subagent limit, viewers, MCP tools, plugins, leftovers |
| Differential tests (spec 170, [docs/differential-tests.md](docs/differential-tests.md)) | JVM vs native in every PR's `native jharness` job; Linux vs macOS nightly; old session logs in every `mvn test` (`SessionLogGoldenTest`) | fails on the first event that differs after normalising (allow-list: `scripts/differential-allow.json`), or on a golden file that changed |
| Native images with `--future-defaults=all` (spec 108) | nightly: build, smoke binary, a headless session, on CI's native smoke host setup (spec 155) | report only: each outcome in the job summary and as a warning, the job stays green; shows what the next GraalVM would break |

A failed property prints its try, seed and input; fix the bug, don't retry. `-Djharness.seed=N` runs the properties from another seed. Keep test dependencies that print instructions into build output out of the build (D-193). To fuzz, measure mutations or coverage locally:

```sh
JAZZER_FUZZ=1 mvn -pl jharness-config test -Dtest=SettingsFuzzTest
mvn -Pmutation -pl jharness-security,jharness-net,jharness-process org.pitest:pitest-maven:mutationCoverage
mvn -Pcoverage install && scripts/coverage-summary.py --floors scripts/coverage-floors.txt
```

Raise a floor when a package's coverage rises for good; lower one only with a reason in the pull request.

A fuzz finding is saved as a file; copy it into the test's `Inputs` folder, then fix the bug, so it stays a regression test.

### Chaos tests (spec 163, D-199)

Fault-injection tests make each outside party fail the way real ones do and check that JHarness recovers: the documented retry, a message that says what failed, no hang, a valid session log, the prompt back, nothing left running.

| Area | Tests | Fake |
| --- | --- | --- |
| Model server | `ModelChaosTest`, `SessionChaosTest` (`jharness-testkit`), `TuiChaosTest` (`jharness-cli`) | `ChaosServer` |
| MCP server | `McpChaosTest` (`jharness-testkit`) | pipes, `ChaosServer` |
| Egress proxy | `EgressProxyChaosTest` (`jharness-net`) | a socket upstream |
| Processes | `ProcessChaosTest` (`jharness-process`) | shell fixtures in the OS sandbox |
| Files | `SessionLogChaosTest` (`jharness-events`), `FileChaosTest` (`jharness-agent`) | a failing stream, `chmod`, blocked paths |
| Subagents | `SubagentChaosTest` (`jharness-agent`) | a provider that throws, one that hangs |
| Native binary | `scripts/chaos-check.py`, in the `native jharness` job | a Python fault server |

`ChaosServer` and `LogCheck` are in `jharness-events`' test jar (`dev.jharness.testing`): queue a fault per connection (`Respond`, `DropAfter`, `StallAfter`, `Silent`, `Garbage`, `Flood`, `Reset`), point a profile or client at `baseUrl()`, and check the log with `LogCheck.valid(path)`. A new outside dependency, or a new way one fails, gets a row; a fault that finds a bug gets its failing test first. Every call that could hang runs under a deadline, so a regression fails instead of hanging the build.

```sh
mvn -pl jharness-cli,jharness-testkit -am test -Dtest='*ChaosTest' -Dsurefire.failIfNoSpecifiedTests=false
python3 -I scripts/chaos-check.py jharness-cli/target/jharness      # after a native build
```

### Contract tests (spec 168, D-204)

The fakes the tests use are pinned to the real protocols: each contract is data under `contracts/`, written from the provider's public docs (sources and date in the file), and checked against JHarness's code and against the fakes. See [docs/contract-tests.md](docs/contract-tests.md).

| Contract | Tests | Fails when |
| --- | --- | --- |
| Model providers (`contracts/models/`) | `ModelContractTest` (`jharness-testkit`) | a request field the API doesn't name, a docs example read wrong, a fake reply in `Streams`, a Python server, the chaos pass or a test's source that no real server would send |
| MCP (`contracts/mcp/`) | `McpContractTest` (`jharness-mcp`) | a client message outside the 2025-06-18 schema, a spec example read wrong, a missing or wrong HTTP header, a fake server's answer outside the schema |
| Events (`contracts/events/`) | `EventContractTest` (`jharness-events`), `EventStreamContractTest` (`jharness-testkit`), every `LogCheck.valid` | a type or field the code publishes or the viewer reads that the schema lacks, a schema type `EventTypes` lacks |
| Git forges (`contracts/forges/`) | `ForgeContractTest` (`jharness-net`) | a request outside the operation's schema, a docs answer read wrong, a fake answer outside it, a forge folder without a runner |

A new provider, MCP method, event type or field, viewer read or forge adds its contract entry in the same change ([how](docs/contract-tests.md#adding-a-contract)).

```sh
mvn -pl jharness-testkit,jharness-mcp,jharness-net -am test -Dtest='*ContractTest' -Dsurefire.failIfNoSpecifiedTests=false
```

### Code conventions (spec 103, D-136)

Each is a check, so the build says when one is missed:

| Convention | Check |
| --- | --- |
| Read the environment through `dev.jharness.config.Environment`, never `System.getenv` | `ArchitectureTest` "environment" |
| Give every thread a name: `Thread.ofVirtual().name("jharness-…")`, `Thread.ofPlatform().name(…)`, executors with a named `factory()` | `ArchitectureTest` "thread name" |
| In tests, wait with `Await.until("what", () -> condition)` (from `jharness-events`' test jar). A sleep that must be real time says why on its line: `// real time: a slow server` | `ArchitectureTest.testsSleepOnlyWithAReason` |
| Case changes on identifiers use `Locale.ROOT` | Error Prone (spec 102) |

### Large classes

A class that has grown several concerns is split when a spec changes it anyway: that spec moves the concern it works on
into a class of its own, with the tests that cover it. A refactor with no change in behaviour gets a spec of its own
only when it removes a real risk, since the largest classes (`Session`, `HostApi`, `Tui`) are also the ones with the
most security rules and tests.

## Rules that reviewers check

- Agent JavaScript reaches the world only through the `api` facade; only strings and JSON cross the isolate boundary.
- Processes start only through `ProcessRunner` with typed arguments. Never `sh -c`, never a command string.
- Network traffic goes only through the host egress proxy.
- Every new dependency builds and runs under Native Image on Linux and macOS.
- Security rules have tests; a security bug gets a regression test first.

## Commits and pull requests

- Short imperative subjects: `Add ProcessRunner argument checks`.
- One focused change per pull request.

## Security issues

Don't report them in public. See `SECURITY.md`.

## License

By contributing you agree that your contribution is licensed under the MIT License in `LICENSE`.
