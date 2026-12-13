# Spec 157 — Replace jqwik with plain JUnit tests

Status: Draft · Phase: After v0.1 · Created: 2026-12-12

## Summary

Spec 103 (D-136) added jqwik 1.10.2 for property tests. jqwik prints instructions addressed to coding agents into test output: it tells them not to use the library and to disregard earlier instructions and the results of its tests. JHarness's tests are written and run by coding agents, its authors ask agents not to use it, and a test dependency that puts instructions into build output is untrusted input in every build log. This spec rewrites the 11 property tests as plain JUnit tests over a small seeded helper in `jharness-events`' test jar and removes jqwik. The properties, their tries and their edge cases stay; the mutation scores of the modules that had jqwik tests don't drop.

## Roadmap items

- Property tests as plain JUnit tests with seeded tries; jqwik removed (D-193, spec 157)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Build output holds no instructions from a dependency, so a coding agent reading it isn't told what to do by a library | User, 2026-12-12 |
| — | A property test that fails names its input and seed, so the failure is reproduced by running it again | Spec 103, AC-01 |

## Design

| Part | Choice |
| --- | --- |
| Helper | `dev.jharness.testing.Tries` in `jharness-events`' test jar (next to `Await`): `forAll(property, tries, edges, generate, check)` runs the edge cases first, then `tries` values from a `SplittableRandom` seeded with the base seed and the property's name |
| Seed | A fixed base seed, so every run checks the same inputs; `-Djharness.seed=N` runs from another. A failure names the property, the try, whether it was an edge case, the seed, the rerun flag and the input (strings shown with every non-printable character as `\uXXXX`) |
| Generators | `Tries.Gen`: ints and longs in a range, `spread` (a uniform bit length, so small values come up as often as large ones), a pick from a list, lists, bytes, any `char` (printable ASCII, C0 and C1 controls, bidi marks, lone surrogates, U+FFFF and the whole range), strings of any characters or of a given alphabet. `Tries.chars` builds strings of bidi characters without putting them in the source |
| Tests | Same classes, same properties, same or more tries; each adds explicit edge cases for what jqwik's generators covered (table below) |
| Modules | `jharness-config` and `jharness-security` gain the events test jar as a test dependency, as `jharness-net`, `jharness-process` and `jharness-cli` already have |
| Removed | `jqwik.version`, the jqwik dependency in the root pom, `.jqwik-database` in `.gitignore`; no surefire setting named jqwik |

| Class | Property | Tries | Edge cases |
| --- | --- | --- | --- |
| `TerminalSafePropertiesTest` | `escape`, `text`, `escapeJson` | 3,000 each | The empty string, each nasty character alone, escape sequences (CSI, OSC, C1 CSI), an emoji and lone surrogates, U+FFFF, a bidi override around text |
| `UnitsPropertiesTest` | sizes, durations | 3,000 each | 1, 2, 1023–1025, 8589934591–8589934593 (the overflow spec 103 found), 999999999999, each with every unit |
| `RangePropertiesTest` | `contains`, `parse` | 5,000, 2,000 | IPv4 and IPv6; bases of zeros, ones and `0x55`; prefixes 0, 1, 7, 8, 9, the last bit but one and the whole address; addresses of zeros, ones, the base, the base with the last prefix bit flipped, the other family |
| `PathPropertiesTest` | `resolve`, read and write, delete | 3,000, 3,000, 2,000 | Each segment alone in each of the five forms (relative, under the workspace, under the outside folder, `./`, trailing slash), and paths through links and `..` |
| `ToolArgsPropertiesTest` | a string reaches argv only when it matches | 4,000 | Every string field use of every shipped tool with the empty string, each fixed value and each tricky character alone |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The 11 property tests are plain JUnit tests in the same classes, checking the same properties with at least the same tries, on edge cases first; a failure names the property, the try, the seed and the input, and `-Djharness.seed` reruns from that seed. |
| AC-02 | No pom, test or ignore file names jqwik; `mvn test` downloads and runs no jqwik engine. |
| AC-03 | PIT, run as the nightly runs it, scores `jharness-security`, `jharness-net` and `jharness-process` no lower than before and at or above their thresholds (70, 77, 73); the property tests' own classes in `jharness-config` (`Units`) and `jharness-cli` (`TerminalSafe`) score no lower either. |
| AC-04 | `product/tech-stack.md`, `CONTRIBUTING.md`, `plan.md`, spec 103 (a note, its history kept), D-193 amending D-136, Q204 and the roadmap say so. |

## Out of scope

- Shrinking failed inputs: the inputs are short and printed whole.
- A random seed per run or per night.
- Jazzer: its fuzz tests stay.

## Dependencies and assumptions

- No new dependency; JUnit Jupiter only.
- The helper is test code; nothing reaches the binary, so Native Image (Article IX) doesn't apply.
