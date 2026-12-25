# Plan 220 — Canary leak test

Spec: `spec.md` · Status: In progress · Created: 2026-12-24

## Approach

- A catalogue in the testkit, like `SecuritySuite`: the JVM tests and the native smoke run the same rows.
- Real `Session`s with recorded replies, no model.
- Few sessions with many probes each, to stay within the time.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Test code only | Yes |
| II Host owns side effects | Unchanged | Yes |
| III Untrusted | Unchanged | Yes |
| IV No shell | Children start through `ProcessRunner`, as in a session | Yes |
| V Proxy | Unchanged | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | Only stricter, if a leak is fixed | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No new dependency; the suite runs in the native smoke | Yes |
| X Tested | That is this spec | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Catalogue, planting, probes, search | `jharness-testkit/src/main/java/dev/jharness/testkit/security/` (`LeakSuite` and helpers; `World` reused) |
| JVM run, the suite's own tests | `LeakSuiteTest` |
| Native run | `Smoke --security` |
| The lists to check against | The guest's `api` object, `GitOperations.operations()`, the callers of `ProcessRunner` |

## What can go wrong

| Case | Answer |
| --- | --- |
| A probe passes because it did nothing | The ordinary file next to the secret (AC-03) |
| The search misses a leak | A leak planted in each output and encoding (AC-04) |
| Output cut to its last characters hides a leak | Probes keep their output under the caps; the session log holds the full text |
| The test's own code carries the secret's name to the model | Names that a probe's code writes are left out for that probe only |
| A tool isn't installed on a machine | Skipped with its reason, as `SecuritySuite` does; the sandbox-skips check stays green |
| macOS spells paths in two ways | Both forms of each name are searched |

## Checks

- [ ] JVM tests of the testkit and every module changed, on Linux and macOS
- [ ] The native smoke in CI, every target
- [ ] The `spotbugs` and `lint` jobs' commands

## Risks

| Risk | Response |
| --- | --- |
| It finds many leaks | Each is judged on its own; small fixes here, the rest in the redesign |
