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
| How many nights? | Fourteen, so that each file has its day in two weeks. By what the first night took, all faults need 310,000 seconds of runs, and a night has 43,200: seven full ones. Twelve would do with 32 of 45 minutes for the fullest job; with fourteen most have 25, which leaves room for the controls and for estimates that are too low |
| Which files every night? | None. The first night had `src/security` and `src/engine`, and nine of the sixteen files had no turn |
| Is what is noticed true? | Controls say it: the code of the place in parentheses. Running the test once more without any change was the other way; a control is run as the fault is, with a file written and read again |
| How many controls? | One after a file's first noticed fault, then after every fifth, or every second for a quick test; every tenth after 22. They add about a quarter to the time of the runs that notice something, and nothing to survivors, which take the most |
| In which order are tests tried? | By faults noticed in a second. "Most noticed first" kept `beside.test.ts` in front, with 37 seconds of runs a fault, where `agentengine.test.ts` and `lock.test.ts` may have been enough |
| How is a night shared out? | A file of over 1,200 seconds is cut into four. In the first night one job was done after 20 minutes and three weren't after 45, as whole files went to the job with the least by estimate |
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
| Faults a night | 300 to 1,400 of about 11,500 |
| Expected on CI, after the first night | 10 to 32 minutes for the fullest job of each night, of 45, without the controls |
| Lines reached by all tests | security 98.8 %, net 93.3 %, process 97.2 %, engine 94.2 %. All tests pass while lines are counted, in 9 to 11 minutes a part, two parts side by side |
| `codeCoverageForFile` | 0.2 ms a file, so it is asked after 16 inputs for each file watched |

## The first night on CI (2026-12-29, run 52519640531)

| File | Tried of | Noticed | Survived | Seconds of runs | Expected for all |
| --- | --- | --- | --- | --- | --- |
| `src/engine/engine.ts` | 288 of 449 | 288 | 0 | 10,559 | 3,966 |
| `src/security/denylist.ts` | 260 of 284 | 223 | 37 | 10,681 | 3,078 |
| `src/security/filepolicy.ts` | 184 of 194 | 156 | 28 | 10,579 | 2,167 |
| `src/process/runner.ts` | 179 of 447 | 161 | 18 | 3,036 | 20,472 |
| `src/engine/seccomp.ts` | 20 of 20 | 15 | 5 | 442 | 174 |
| `src/security/hiddenhome.ts`, `operation.ts` | 12 of 12 | 12 | 0 | 149 | 684 |

- Nine files had no turn. The users, their sessions and the way of the results held.
- Not one survivor in `engine.ts` wasn't true. `beside.test.ts`, which noticed 164 there, and `memoryend.test.ts`, which noticed 115 in `runner.ts`, fail in 8 of 8 runs with nothing planted when four run
  side by side on two processors here, and pass alone. The first writes a gigabyte of copies within a limit of 5 seconds. The second looks for its programs among all processes of the machine and finds those of the
  run beside it. So no share was stored from this night.
- Six faults in seven are noticed by the first test asked. The time goes into survivors: about 370 seconds of runs each in `filepolicy.ts`.

## What can go wrong

| Case | Answer |
| --- | --- |
| A planted fault in the file rules lets a test really write or delete what it expects to be refused, in the home too | Outside CI each run is inside `bwrap`: everything read-only, its copy of the repository too, but for an empty `/tmp` and an empty home; processes and network of its own. Tests that need our sandbox can't run in there; they are left out and named, and CI has them. Without `bwrap` (macOS) the script refuses. Everywhere: a time limit and a memory limit |
| A planted fault in the code that ends processes ends all of the user's (`kill(-1)`, a check for the group's number turned round) | Faults in `src/process` and `src/engine`, and in any file that may call `process.kill`, are planted only on GitHub's own runners: the script refuses them unless `GITHUB_ACTIONS` is `true` and `RUNNER_ENVIRONMENT` is `github-hosted`, as a runner of our own may be somebody's computer. No option turns that off. There each run is a user of its own |
| A test that is unsteady makes a fault look noticed | The tests of a file first run without a fault; one that fails then is named and fails the result. One that fails now and then is found by the controls |
| A fault makes an endless loop | The time limit counts as noticed, and is reported apart |
| A download for the real tools changes | Pinned by checksum: the job fails and says which |
