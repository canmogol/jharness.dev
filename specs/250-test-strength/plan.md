# Plan 250 — Test strength

Spec: `spec.md` · Status: Draft · Created: 2026-12-29

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I to VIII | Unchanged. A real fault that a check finds is fixed with a test that fails first | Yes |
| IX | No package: the syntax tree is the linter's, coverage is Bun's, the rest are scripts of ours | Yes |
| X | Each new check is shown to fail on a planted fault | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The list of skips | `scripts/test-skips.json`, read by `scripts/test-files.py`; cases in `scripts/test-files-test.py` |
| Real tools | The job `real-tools` in `.github/workflows/nightly.yml`; downloads pinned as in `.github/actions/host-setup` |
| Planted faults | `scripts/mutants.ts`, with the linter's plugin as `scripts/modules.ts` has it; reasons for harmless survivors in `scripts/mutant-reasons.json`, which the nightly run doesn't try again |
| Nights and shares | `scripts/mutant-nights.ts`: whose turn it is, what each job plants, and the result; shares and measured seconds in `scripts/mutant-shares.json`. Jobs `faults` (four) and `faults-result` |
| A user for each run on CI | `scripts/fault-users.ts` |
| Which tests to run | The imports that `scripts/modules.ts` reads, followed from each test file; times from `scripts/test-times-Linux.json`; of these the ones that come by the place, as Bun counts lines |
| Coverage | `scripts/coverage.ts` adds up the lcov files of the parts and holds the floors. Jobs `coverage` (four) and `coverage-result` |
| Guided input | `scripts/fuzz.ts`, with the rules that the `*FuzzTest`s check, taken out of those tests into `test/support/parsers.ts` so that both use them. Job `fuzz` |

## Decisions while building

| Question | Decision |
| --- | --- |
| What holds a planted `kill(-1)` on GitHub's machine? | A user of its own for each of the runs side by side, made by the script, which is root. A process namespace was the other way: in it `systemd-run --user`, which the tests' sandbox needs, would name processes by numbers that the user's systemd doesn't know, and JHarness itself looks at which namespace it is in. One user for all runs would let one fault end the run beside it, which would then count as noticed |
| How is that checked? | Before anything is planted each user sends signal 0, which does nothing, to every process there is. It must reach its own, and neither the script nor any other. A user who can become root is no wall |
| Shares by folder or by file? | By file: with turns, each night has other files of a folder. A large file is cut among the four jobs of one night, so that its share is whole |
| A test that fails without a fault, on CI | It is named, and fails the result; the other tests go on. Stopping at once would have hidden all others, and cost the night |
| The time | The first night has only estimates. No fault begins after 45 minutes, what wasn't tried is named, and the measured seconds are stored with the share for the next round |
| Which tests? | Those that fit into 60 seconds together, the nearest first; then for survivors the file's own, however long. All long tests for each survivor would take several nights for `src/process/runner.ts` alone |
| How many nights? | Fourteen, so that each file has its day in two weeks. Seven were enough before survivors had their second round. With it the fullest job would have 48 of its 45 minutes; with fourteen nights it has 38, and most have about 30, as the estimate may be too low |
| When does a run say nothing? | When Bun's own first line, `bun test v…`, isn't in what it said: it prints that before it loads a test, so a fault can't keep it back |
| How is a place named in the list of reasons? | By what is around it and its line's text, and which of how many alike. Line numbers would move with each change |

## Measured before (Bun 1.5.0, `22324db1`)

| What | Result |
| --- | --- |
| Places for a fault | security 541, engine 665, net 3,100, process 5,396 |
| Time for one fault | 0.1 to 0.3 s in three of the four files tried, four at a time |
| First sample, each file with one test file only | Survivors: permissions 3 of 40, networkrules 10 of 41, filepolicy about 13 of 40. Other tests may notice them |
| Lines reached by the tests of `net` and three of `security` | 95 to 100 % for most files; `net/html.ts` 77 %, `net/htmltokens.ts` 87.5 %, `net/jsonfields.ts` 83 % |
| `codeCoverageForFile` of `bun:jsc` | Answers inside a test with `--coverage`, and moves while the test runs. Its speed wasn't measured then |

## Measured while building (2026-12-29)

| What | Result |
| --- | --- |
| Places for a fault, all folders whole | security 655, engine 778 (233 of them only in the built engine), net 3,787, process 6,526 (45 only in the guard) |
| Eight files of `src/net` behind the wall, four faults at a time, those with a reason left out | 1,084 faults, 6,465 seconds of runs, 33 minutes. From 1 second of runs a fault (`networkrules.ts`) to 18 (`weburl.ts`, where 78 of 139 survived, and a survivor has every test run). `egressproxy.ts`: 363 faults in 12 minutes, where all with eight at a time took 17. The estimate for the eight was 7,764 seconds |
| The same with the second round | `networkrules.ts`: 140 faults, 116 seconds of runs. `httpclient.ts`: 193 faults, 2,443 seconds, of which 1,121 were expected: 39 survived there, twice as many as the estimate takes |
| Faults a night | 1,300 to 2,800 of about 11,500 |
| Expected on CI | 17 to 38 minutes for the fullest job of each night, of 45. Only a night there can say it |
| Lines reached by all tests | security 98.8 %, net 93.3 %, process 97.2 %, engine 94.2 %. All tests pass while lines are counted, in 9 to 11 minutes a part, two parts side by side |
| `codeCoverageForFile` | 0.2 ms a file, so it is asked after 16 inputs for each file watched |

## What can go wrong

| Case | Answer |
| --- | --- |
| A planted fault in the file rules lets a test really write or delete what it expects to be refused, in the home too | Outside CI each run is inside `bwrap`: everything read-only, its copy of the repository too, but for an empty `/tmp` and an empty home; processes and network of its own. Tests that need our sandbox can't run in there; they are left out and named, and CI has them. Without `bwrap` (macOS) the script refuses. Everywhere: a time limit and a memory limit |
| A planted fault in the code that ends processes ends all of the user's (`kill(-1)`, a check for the group's number turned round) | Faults in `src/process` and `src/engine`, and in any file that may call `process.kill`, are planted only on GitHub's own runners: the script refuses them unless `GITHUB_ACTIONS` is `true` and `RUNNER_ENVIRONMENT` is `github-hosted`, as a runner of our own may be somebody's computer. No option turns that off. There each run is a user of its own |
| A test that is unsteady makes a fault look noticed | The tests of a file first run without a fault; one that fails then is named and fails the result |
| A fault makes an endless loop | The time limit counts as noticed, and is reported apart |
| A download for the real tools changes | Pinned by checksum: the job fails and says which |
