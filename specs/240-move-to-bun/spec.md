# Spec 240 — JHarness goes on in TypeScript on Bun, in this repository

Status: In progress; approved by the user on 2026-12-27 · Phase: Bun · Created: 2026-12-27

## Summary

JHarness was ported to TypeScript on Bun in `canmogol/bun-jharness`. The port does what 0.0.6 does and is the version that goes on (D-310). This spec moves it here, with its history, and takes the Java code out. Nothing about how JHarness behaves changes.

| | Now | After |
| --- | --- | --- |
| The code on `master` | Java, 13 Maven modules | TypeScript: `src/`, `test/`, `compare/`, `assets/` |
| The Java code | On `master` | Branch `java`, and tag `v0.0.6` |
| Specs, decisions, findings, changelog, website, evals | Here | Here, unchanged but for new entries |
| What is right | A spec (Article XI) here; Java 0.0.6 in the port | A spec, for every change from here on. What 0.0.6 did stays right until a spec changes it |
| `canmogol/bun-jharness` | Where the port is developed | Archived, read only, with a link here |

## Roadmap items

- JHarness on Bun moves into this repository

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When I install or update JHarness, I use the same address, command and settings as before | D-306 |
| — | When I work on JHarness, there is one repository, one language and one set of rules | D-310 |

## Design

| Piece | What happens |
| --- | --- |
| One pull request | Made of commits that can be read one by one: Java out, the port's history in, files that both have, workflows, documents |
| History | The port's commits are merged in, not copied, so `git log` and `git blame` work for both. The merge is on this branch; the pull request merges it as any other |
| Files that both have | 905 paths are in both; 869 are the same. The other 36 are settled one by one (`plan.md`) |
| Specs 001 to 239 | Stay as they are. Their `spec.md` still says what JHarness does; their `plan.md` is about the Java code, and `specs/README.md` says so |
| `product/differences.md` | Closed on the day of the move: the record of where the port differs from 0.0.6. A later change is a spec, not a row |
| Comparisons with 0.0.6 | `compare/` stays and reads the original from tag `v0.0.6` of this repository |
| The local reviewer's helper | Stays the Java program from 0.0.6's release, taken by its checksum. A new one would be built from the `java` branch |
| Installing | The website, the README and the guide point at the installer of the latest release. Java 0.0.6 is that release until the first one on Bun, so nobody's install breaks in between |
| The live eval, the nightly runs | The live eval works on the Bun programs before the first release here. Nightly jobs that only make sense for Java stop; the others follow in the specs after this one |
| Open pull requests | #396 and #397 are closed. What the port lacks of specs 235 and 236 is compared first and goes into new specs |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `src/`, `test/`, `compare/`, `assets/`, `contracts/`, `evals/tasks/` and `examples/` hold what the port's `master` holds, byte for byte; every exception is listed in the pull request with its reason |
| AC-02 | The port's commits are in this repository's history, and so are all of the Java version's |
| AC-03 | Branch `java` exists at the last Java commit and builds; tag `v0.0.6` is untouched |
| AC-04 | No Java source, Maven file or script that only served them is left on `master`, apart from `compare/`, which needs Java to ask the original |
| AC-05 | All tests, the recorded evals, and the limit and escape checks pass on Linux x86-64, Linux ARM64 and macOS |
| AC-06 | The checks that don't depend on the language still run on each pull request: shell, workflow and Python lint, action pins, the website check, the testing docs check, the live eval guard, the TLA+ model |
| AC-07 | The release workflow, tried without publishing, makes the three archives, and the installer installs from them |
| AC-08 | The live eval runs on the Bun programs and gives a verdict for a cheap selection of tasks. Its guard takes only green builds of `master` and `release-*`, so this is shown right after the merge and before the first release; before the merge the whole path is tried against a stand-in for the provider |
| AC-09 | The install commands on the website, in the README and in the guide install 0.0.6 before the first Bun release, and that release after it |
| AC-10 | The constitution, CLAUDE.md, README, guide, SECURITY.md, CONTRIBUTING.md and `docs/testing/` describe the Bun version; no document says that JHarness is a Java program, but for history |
| AC-11 | A home folder written by 0.0.6 opens in the program built here, with nothing lost |
| AC-12 | `docs/testing/README.md` names each kind of check the Java version had and what became of it: here, planned (with its spec), or dropped (with the reason) |

## Out of scope

- Any change of behaviour, also for a mistake that is found on the way: it gets its own spec.
- New kinds of tests and checks: the specs after this one, below.
- Reformatting the code. It comes in the spec that adds a formatter, in a pull request of its own.
- JHarness in containers: its own spec, from the study that is under way.

## What follows

In this order; the numbers are given when each starts.

| Spec | What |
| --- | --- |
| First Bun release | 0.0.7. It also ends two serious faults of 0.0.6 |
| Containers | The agent's sandbox where Linux namespaces aren't to be had, such as a Kubernetes pod |
| CI on all systems | Tests in parallel parts on Linux x86-64, Linux ARM64 and macOS for each pull request with code |
| Code checks | Formatter, linter, a check for promises nobody awaits, unused code, an architecture test that can't be fooled, CodeQL |
| Test strength | Coverage floors, nightly fuzzing, mutation tests for the security code; tried first, as it isn't known how well the tools work with Bun |
| Nightly and weekly runs | Soak, load, Linux against macOS, live evals |
| Updates | Dependabot for actions and development packages, an alert for a new Bun version |
| Speed | Benchmarks with limits, and why a small turn takes 284 ms where Java took 130 |

Then the features of the roadmap.

## Questions, answered by the user on 2026-12-27

| ID | Question | Answer |
| --- | --- | --- |
| Q-1 | Which version is the first release here? | 0.0.7. It becomes the latest release, so installers, Homebrew and the website move on from 0.0.6 and its faults. 0.1.0 stays for the first version that isn't a preview |
| Q-2 | May the pull requests #396 and #397 be closed when the move is merged? | Yes. Their branches stay |
| Q-3 | May `canmogol/bun-jharness` be archived afterwards? | Yes. Its releases stay downloadable |
| Q-4 | Is D-310 right as it is written? | Yes |
