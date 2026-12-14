# Property tests, fuzzing and mutation testing

Spec 103, D-136; property tests without jqwik since spec 157 (D-193). The index of every test type is [README.md](README.md).

| Kind | Runs | Where |
| --- | --- | --- |
| Property tests (plain JUnit over `Tries`, spec 157) | every `mvn test` | `*PropertiesTest` |
| Fuzz seeds (Jazzer `@FuzzTest`) | every `mvn test` replays them | `*FuzzTest`, seeds in `src/test/resources/…/<Test>Inputs/<method>/` |
| Fuzzing | nightly, 5 minutes per test | `nightly.yml` |
| Mutation testing (PIT) | nightly; fails below a module's `mutation.threshold`, so new code there needs tests that kill its mutants (spec 155) | `jharness-security`, `jharness-net`, part of `jharness-process` |
| Coverage (JaCoCo) | linux-amd64 CI job, in the job summary | report only |
| Soak test (spec 159, [soak-test.md](soak-test.md)) | nightly, 5 minutes on linux-amd64 and macos-aarch64; `soak-minutes` for a manual run | fails on memory, file descriptors, threads, child processes or temporary files that keep growing after warm-up, or anything left at exit |
| Native images with `--future-defaults=all` (spec 108) | nightly: build, smoke binary, a headless session, on CI's native smoke host setup (spec 155) | report only: each outcome in the job summary and as a warning, the job stays green; shows what the next GraalVM would break |

A failed property prints its try, seed and input; fix the bug, don't retry. `-Djharness.seed=N` runs the properties from another seed. Keep test dependencies that print instructions into build output out of the build (D-193). To fuzz, measure mutations or coverage locally:

```sh
JAZZER_FUZZ=1 mvn -pl jharness-config test -Dtest=SettingsFuzzTest
mvn -Pmutation -pl jharness-security,jharness-net,jharness-process org.pitest:pitest-maven:mutationCoverage
mvn -Pcoverage install && scripts/coverage-summary.py
```

A fuzz finding is saved as a file; copy it into the test's `Inputs` folder, then fix the bug, so it stays a regression test.
