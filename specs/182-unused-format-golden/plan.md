# Plan 182 — Unused code, a formatter gate, golden tests

Spec: `spec.md` · Status: Draft · Created: 2026-12-20

## Approach

- Unused code: a JDK-only program over the compiled classes, not a new Maven plugin. PMD and SpotBugs see private members only (Error Prone already fails the compile on those); ProGuard's `-printusage` needs a keep-rule file for every entry point and reads Java 25 class files only in its newest releases; IntelliJ's inspection needs the IDE. `java.lang.classfile` is in the JDK since 24, so the check adds no dependency and no pin.
- Measure, then fix: `--list` on master, each finding read in the code. Remove what is dead, rerun until nothing new appears (constructor chains go one link per run), list what stays with its reason.
- Code used only by tests: measured (129 members, nearly all package-private hooks such as `Tui.idle()` or `Session.runner()`), reported in the job summary, not gated.
- Formatter: palantir-java-format, because it keeps the code's 4-space indent and its long lines closest (120 columns; google-java-format's 2 spaces and 100 columns would change every line). One opinionated style needs no config file. Spotless runs it from Maven; the `check` goal runs in CI's `spotbugs` job, which compiles the modules anyway.
- Format last: the commit that formats the whole codebase is made after merging `origin/master`, just before the pull request, so other open branches (spec 212, PR #339) conflict with as little as possible; the lead merges it at a quiet moment. Its hash goes in `.git-blame-ignore-revs`.
- Golden tests: a shared helper in the events test jar (as `Tries`, `Await` and `LogCheck` are), so the testkit and cli tests normalise and update the same way, with the flag `SessionLogGoldenTest` already uses (`-Djharness.golden.update=true`).
- Determinism: replies come from `ReplayProvider` (no HTTP, no port); the event stream's per-run values are replaced as the differential test replaces them (spec 170); each frame waits until the screen stopped changing. Each test is run five times on Linux and on the Mac before the pull request.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No product change; build plugins and test code only | Yes |
| II Host owns side effects | No host change; dead code removed only | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process change; the check is a Java program run by `java` in CI | Yes |
| V Proxy | No network change; the golden tests use no network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No limit changed; removed code was unreachable | Yes |
| VIII Events | No new action; the event stream is now pinned by golden files | Yes |
| IX Native first | Spotless and palantir-java-format are build plugins, never in the binary; they run on Linux and macOS; the check uses the JDK only | Yes |
| X Tested | The check's own cases, `GoldenTest`, the golden tests; the full test suite after formatting | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Unused-code check | `scripts/UnusedCode.java`, `scripts/UnusedCodeTest.java`, `config/unused-code-allowlist.txt` |
| Formatter | Root `pom.xml` (`spotless.version`, `palantir.java.format.version`, plugin management), `.git-blame-ignore-revs` |
| CI | `.github/workflows/ci.yml` `spotbugs` job: the class path files, the check's cases, the check, `spotless:check` |
| Pins | `.mvn/checksums/checksums.sha256`, `scripts/maven-pins.py` (`TOOLS` runs `spotless:check`) |
| Golden helper | `jharness-events/src/test/java/dev/jharness/testing/Golden.java`, `GoldenTest` |
| Golden tests | `jharness-testkit/src/test/java/dev/jharness/testkit/EventStreamGoldenTest.java` and `golden-events/`; `jharness-cli/src/test/java/dev/jharness/cli/TuiFramesGoldenTest.java` and `frames/` |
| Docs | `docs/testing/golden-tests.md`, `docs/testing/static-analysis.md`, `docs/testing/README.md`, `CONTRIBUTING.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [ ] `java scripts/UnusedCodeTest.java`, then `java scripts/UnusedCode.java` after `mvn -DskipTests package … build-classpath`
- [ ] `mvn com.diffplug.spotless:spotless-maven-plugin:check`
- [ ] `mvn -B -ntp -o verify` on the formatted tree
- [ ] The golden tests five times in a row, Linux and macOS
- [ ] `python3 -I scripts/maven-pins.py check` with Maven 3.9 and 3.10
- [ ] ruff, shellcheck, actionlint, the testing docs check
