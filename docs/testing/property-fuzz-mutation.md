# Property tests, fuzzing and mutation testing

Spec 103, D-136; property tests without jqwik since spec 157 (D-193). The index of every test type is [README.md](README.md).

| Kind | Runs | Where |
| --- | --- | --- |
| Property tests (plain JUnit over `Tries`, spec 157) | every `mvn test` | `*PropertiesTest` |
| Fuzz seeds (Jazzer `@FuzzTest`) | every `mvn test` replays them | `*FuzzTest`, seeds in `src/test/resources/…/<Test>Inputs/<method>/` |
| Fuzzing | nightly, 5 minutes per test | `nightly.yml` |
| Mutation testing (PIT) | nightly; fails below a module's `mutation.threshold`, so new code there needs tests that kill its mutants (spec 155) | `jharness-security`, `jharness-net`, part of `jharness-process` |
| Coverage (JaCoCo) | linux-amd64 CI job, in the job summary | per module: report only. Spec 193 (D-225): the aggregate over every module's tests fails below a floor for `sandbox`, `process`, `net` and `security` (`scripts/coverage-floors.txt`, today's level minus a small margin) |
| Sandbox skips (spec 193, D-225) | every Linux and macOS CI job | fails when a test that needs the OS sandbox skipped (`scripts/sandbox-skips.py`), since those runners have one; also when there are no reports, or a module with tests has none. A skip for a missing tool (`needs npm` in `SessionBuildTest`, the build tools in `BuildToolsTest`) passes: the runner may not have the tool, and the sandbox reason is a separate check that still fails |
| Soak test (spec 159, [soak-test.md](soak-test.md)) | nightly, 5 minutes on linux-amd64 and macos-aarch64; `soak-minutes` for a manual run | fails on memory, file descriptors, threads, child processes or temporary files that keep growing after warm-up, or anything left at exit |
| Load test (spec 169, [load-test.md](load-test.md)) | nightly, 3 rounds on linux-amd64 and macos-aarch64; `load-rounds` for a manual run | fails on a cap that gives, a hang, a measurement over its bound (latency, typed-key echo, RSS, threads, file descriptors) or a failed check: subagent limit, viewers, MCP tools, plugins, leftovers |
| Differential tests (spec 170, [differential-tests.md](differential-tests.md)) | JVM vs native in every PR's `native jharness` job; Linux vs macOS nightly; old session logs in every `mvn test` (`SessionLogGoldenTest`) | fails on the first event that differs after normalising (allow-list: `scripts/differential-allow.json`), or on a golden file that changed |
| Native images with `--future-defaults=all` (spec 108) | nightly: build, smoke binary, a headless session, on CI's native smoke host setup (spec 155) | report only: each outcome in the job summary and as a warning, the job stays green; shows what the next GraalVM would break |

A failed property prints its try, seed and input; fix the bug, don't retry. `-Djharness.seed=N` runs the properties from another seed. Keep test dependencies that print instructions into build output out of the build (D-193). To fuzz, measure mutations or coverage locally:

```sh
JAZZER_FUZZ=1 mvn -pl jharness-config test -Dtest=SettingsFuzzTest
mvn -Pmutation -pl jharness-security,jharness-net,jharness-process org.pitest:pitest-maven:mutationCoverage
mvn -Pcoverage install && scripts/coverage-summary.py --floors scripts/coverage-floors.txt
```

Raise a floor when a package's coverage rises for good; lower one only with a reason in the pull request.

A fuzz finding is saved as a file; copy it into the test's `Inputs` folder, then fix the bug, so it stays a regression test.
