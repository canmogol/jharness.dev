# Plan 157 — Replace jqwik with plain JUnit tests

Spec: `spec.md` · Status: Draft · Created: 2026-12-12

## Approach

- Measure first: PIT on master with the nightly's command. Without `mvn install` the run uses the reactor: `mvn -Pmutation -pl jharness-security,jharness-net,jharness-process -am test-compile org.pitest:pitest-maven:mutationCoverage` (the `-am` modules `jharness-events` and `jharness-config` are mutated too, with threshold 0). The property tests' own classes elsewhere: `-pl jharness-config -am … -DtargetClasses=dev.jharness.config.Units -DtargetTests='dev.jharness.config.Units*'` and the same for `jharness-cli` with `TerminalSafe`.
- `Tries` in `jharness-events/src/test/java/dev/jharness/testing/`, shared through the existing test jar; `jharness-config` and `jharness-security` add it as a test dependency.
- Each `*PropertiesTest` keeps its class name (PIT's `targetTests` in `jharness-process` names `ToolArgs*`), its checks and its tries; `@Provide` arbitraries become static generator methods and edge-case lists; `@BeforeContainer`/`@AfterContainer` become `@BeforeAll`/`@AfterAll`.
- Bidi characters are built with `Tries.chars` (Error Prone's `UnicodeDirectionalityCharacters` refuses them in string literals).
- Remove jqwik from the root pom and `.gitignore`; check `mvn dependency:tree`.
- Measure again with the same commands.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Test code only; one dependency fewer | Yes |
| II Host owns side effects | No host change | Yes |
| III Untrusted | No isolate change; build output no longer carries a dependency's instructions | Yes |
| IV No shell | No process change | Yes |
| V Proxy | No network change | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No limit or threshold changed | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No library added; jqwik was test scope and never in the binary | Yes |
| X Tested | The same security properties, same or more tries, edge cases first; mutation scores measured before and after | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Helper | `jharness-events/src/test/java/dev/jharness/testing/Tries.java` |
| Tests | `TerminalSafePropertiesTest` (cli), `UnitsPropertiesTest` (config), `RangePropertiesTest` (net), `ToolArgsPropertiesTest` (process), `PathPropertiesTest` (security) |
| Build | `pom.xml`, `jharness-config/pom.xml`, `jharness-security/pom.xml`, `.gitignore` |
| Docs | `product/tech-stack.md`, `CONTRIBUTING.md`, `plan.md`, `specs/103-property-tests-and-fuzzing/` (notes), `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -pl jharness-config,jharness-security,jharness-net,jharness-process,jharness-cli -am test`
- [x] No jqwik in `mvn dependency:tree`
- [x] PIT before and after

PIT on 2026-12-12, this machine (Linux x86-64), master `25ae119` before, this branch after. "Nightly" is the nightly's command (all of a module's tests); "properties only" sets `-DtargetTests` to the one `*PropertiesTest`.

| Module | Threshold | Nightly, before | Nightly, after |
| --- | --- | --- | --- |
| `jharness-security` | 70 | 198 / 260 (76 %) | 198 / 260 (76 %) |
| `jharness-net` | 77 | 760 / 969 (78 %) | 760 / 969 (78 %) |
| `jharness-process` | 73 | 575 / 787 (73.1 %) | 575 / 787 (73.1 %) |
| `jharness-config` (`-am`, not in the nightly) | 0 | 629 / 767 (82 %) | 629 / 767 (82 %) |
| `jharness-events` (`-am`, not in the nightly) | 0 | 95 / 122 (78 %) | 95 / 122 (78 %) |
| `Units`, its tests | — | 7 / 17 (41 %) | 7 / 17 (41 %) |
| `TerminalSafe`, its tests | — | 60 / 64 (94 %) | 60 / 64 (94 %) |

| Properties only | Mutated classes | Before | After |
| --- | --- | --- | --- |
| `UnitsPropertiesTest` | `Units` | 7 / 17 | 7 / 17 |
| `PathPropertiesTest` | `Workspace*`, `FilePolicy*` | 16 / 83 | 16 / 83 |
| `RangePropertiesTest` | `Range` | 32 / 41 | 32 / 41 |
| `ToolArgsPropertiesTest` | `jharness-process`' nightly classes | 199 / 787 | 199 / 787 |
| `TerminalSafePropertiesTest` | `TerminalSafe` | 43 / 64 | 43 / 64 |

Killed and surviving mutants match one for one, except two `EgressProxy` mutants (lines 429, 431) that went from no coverage to survived: a timing-dependent path in the proxy, not touched by the property tests.

- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| The generators miss a case jqwik's found | Edge cases are written out per test; the scores show the tests still kill the same mutants |
| A fixed seed checks the same inputs every run | The same as a reproducible CI; `-Djharness.seed=N` explores other inputs |
| A failure is harder to read without shrinking | The inputs are short; the message shows the whole input with escapes |
