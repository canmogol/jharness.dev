# Property tests, fuzzing, planted faults and coverage

Spec 103, D-136; property tests on seeded input since spec 157 (D-193); planted faults, coverage and guided input since spec 250 (D-225). The index of every
test type is [README.md](README.md).

| Kind | Asks | When |
| --- | --- | --- |
| Property tests | Does a rule hold for any input? `*PropertiesTest` | On every run |
| Damaged input for four parsers | Does a parser break on input made from a seed? `*FuzzTest` | On every run |
| [New input, led by what it reaches](#new-input-led-by-what-it-reaches) | Does one break on input that nobody has tried? `scripts/fuzz.ts` | Nightly, five minutes a parser |
| [Planted faults](#planted-faults) | Would the tests notice a fault? `scripts/mutants.ts` | Nightly, by hand |
| [Coverage](#coverage) | Is any code reached by no test? `scripts/coverage.ts` | Nightly |

To run only the last three by hand: the workflow `nightly` with `strength`.

## Property tests and damaged input

| Test | File | What must hold |
| --- | --- | --- |
| `PathPropertiesTest` | `test/security/filepolicy.test.ts` | No path leaves the workspace or reaches a denied file |
| `RangePropertiesTest` | `test/net/rules.test.ts` | An address is in a range exactly when its bits say so |
| `UnitsPropertiesTest` | `test/config/values.test.ts` | A size or time is exact or refused |
| `ToolArgsPropertiesTest` | `test/process/tooldefinition.test.ts` | A value reaches a tool's arguments only when it matches its pattern |
| `TerminalSafePropertiesTest` | `test/cli/headless.test.ts` | No control or bidi character reaches the terminal |
| `SettingsFuzzTest` | `test/config/settings.test.ts` | Broken settings give a settings error, nothing else |
| `RulesFileFuzzTest` | `test/net/rules.test.ts` | The same for `network.rules` |
| `ToolDefinitionFuzzTest` | `test/process/tooldefinition.test.ts` | The same for tool definitions |
| `JsBlocksFuzzTest` | `test/agent/replies.test.ts` | Finding code in a reply never throws, and gives a part of the reply |

```sh
bun test ./test -t 'PropertiesTest|FuzzTest'                    # six seconds
JHARNESS_SEED=99 bun test ./test -t 'PropertiesTest|FuzzTest'   # other input for those that read it
```

- The parsers of the `*FuzzTest`s, their rules and what their input is made of are in `test/support/parsers.ts`, which the nightly search uses too.
- Input comes from `Gen` (`test/support/gen.ts`), or from `forAll` (`test/support/help.ts`), which tries every edge case first and names the try, the seed and the input of a failure.
- A seed is fixed, so each run asks the same. A failure is a bug: fix it, don't try again. The input becomes an edge case or a test of its own.
- Keep test dependencies that print instructions into build output out of the build (D-193).

## New input, led by what it reaches

`scripts/fuzz.ts` changes the inputs of `test/support/parsers.ts` and gives them to the parser. After every 16 inputs for each file that it watches, it asks Bun which
lines were never reached. When there are fewer than before, it keeps the inputs of that batch that were read, or refused with words not seen before, and
changes these further.

```sh
bun scripts/fuzz.ts --seconds 60                     # all four, side by side
bun scripts/fuzz.ts --seconds 60 --seed 7 rules      # one, from another seed; the night's seed is the date
```

- An input that breaks a parser, or takes it over 2 seconds, is shortened and printed as a JavaScript text. Paste it into a test of that parser, see it fail, then fix
  the parser. When a parser never comes back, the inputs under way are printed.
- What it costs, measured on 2026-12-29 with Bun 1.5.0: Bun's answer takes 0.2 ms a file, and an input 0.02 ms (network rules) to 0.3 ms (tool definitions). Asking takes
  8 to 33 % of the time.
- What it brings: `test/fuzz.test.ts` has a parser with a fault behind six conditions. The guided search finds it within 100,000 inputs, from each of eight seeds, and the same changes without
  guidance not within 200,000. For our four parsers the difference is small: in 40 seconds both reach the same lines but for some, as their words and first inputs
  already lead nearly everywhere. The gain there is the new input each night: 23 million in the first five minutes, which broke none.
- Bun counts lines, and only in `bun test --coverage`. So a condition in the middle of a line leads nowhere.

## Planted faults

`scripts/mutants.ts` lists the places in a file where a small fault can be made (a comparison, `&&`, `||`, `??`, `!`, `true`, `false`, `+`, `-`, the condition of an `if`), plants
one at a time in a copy of the repository and runs the tests that load the file, the nearest first, until one fails. A fault that no test notices has *survived*: a
hole in the tests, or a change that changes nothing.

```sh
bun scripts/mutants.ts src/net/address.ts            # behind the wall; --at 23 for one line
bun scripts/mutant-nights.ts plan                    # which files have which night
```

**Which tests are tried.** In a first round the nearest to the file, then the fastest, as many as fit into 60 seconds together (`WITHIN_MS`, by
`scripts/test-times-Linux.json`). What survives them has a second round with the file's own tests, however long they take: those that import it, are named for it, or are a
suite of its folder (`test/security/suite.test.ts`). Any other test that loads the file is never tried, so a survivor may be noticed by one of those. The night's result lists them by file.
A long test can fail by chance, which would look as if it had noticed the fault. So the first time one of the second round notices something in a file, it runs once more without the
fault; when it fails then too, it counts for nothing and the night is red. The result also says how many faults only such a test noticed.

**Survivors.** Write a test that notices it. When nobody could notice it, say why in `scripts/mutant-reasons.json`: that fault isn't tried at night any more. An entry is for exactly one
place, named by its file, the classes and functions around it (`in`) and its line's text, with the code between « and ». Where a function has several alike, `nth` says which of how many
(`2 of 2`). `test/mutantnights.test.ts` fails when an entry names no place, or more than one.

**Runs that say nothing.** A run counts as noticed when tests failed, when it ended early, or when a fault kept the test file from loading. When Bun never started, as the user's
systemd gave no scope, it is tried twice more, on CI in a new session, and then the job stops as broken. What it had done before is kept.

| Where | What may be planted there |
| --- | --- |
| A developer's machine, Linux | Files that can't start or end a process, behind a wall of bubblewrap's: everything read-only, also the copy; an empty home and `/tmp`; no network and no process of the machine. Tests that need our own sandbox can't run in there and are left out by name |
| A developer's Mac, or Linux without bubblewrap | Nothing |
| GitHub's own runners (`GITHUB_ACTIONS`, and `RUNNER_ENVIRONMENT` is `github-hosted`) | Every file. Each run is a user of its own |

No option changes this. One wrong sign in `src/process` can end every process of the user who runs the tests (`kill(-1)`), and with it the session.

**Users on CI** (`scripts/fault-users.ts`). Root plants the faults, and each of the four runs side by side belongs to another user, with a home and a systemd session of its own, so
that our sandbox works in it as for any user. What a fault ends is its own run. Before anything is planted, each user asks with signal 0, which does nothing, every process on the
machine: when it reaches one that isn't its own, or can become root, the job stops. After each run the script ends what is left of it and empties the home. It gives the user a new
session when a fault ended the old one, ended a part of it, stopped it or asked it to go.

**Nights** (`scripts/mutant-nights.ts`, jobs `planted faults (1)` to `(4)`).

- `src/security` and `src/engine` have their turn every night. The files of `src/net` and `src/process` share the fourteen nights of a round, by date: **every file once in two weeks**.
- Four jobs share a night's faults, four at a time each, for at most 45 minutes. A large file is cut among them, so its share is whole when the night is over. What a night takes is worked
  out from the number of places and the times of the tests until it is measured: 1,300 to 2,800 faults, and 17 to 38 minutes a job. `src/process/runner.ts` takes the most, as 19 of its own tests
  have their turn in the second round.
- A file whose faults weren't all tried is named, and has no share that night. It fails all the same when it couldn't reach its stored share even if all others were noticed. Store the seconds that are printed, and it gets more room. When a night gets too long,
  `test/mutantnights.test.ts` fails: raise `NIGHTS`.
- Six files run only in a built program (the engine's own, and the guard), which no planted fault reaches. The result names them each night.

**Shares** (`scripts/mutant-shares.json`, job `planted faults`). The share of a file is that of its faults that the tests noticed, without those that have a reason. It is held for
each file, not for each folder, as another part of a folder has its turn each night.

- A share below the stored one fails the job. The summary names every survivor by file and line.
- A file without a stored share fails nothing: the summary prints a line to paste, as it does for a better share. Nothing is stored by itself.
- With each share stands a sum over the names of the tests that were tried (`tests`). A new test or new times change that choice; the summary then says so, and prints the entry anew when the share didn't fall.
- A test that fails without a fault fails the job too, as it says nothing about one.

## Coverage

`scripts/coverage.ts` adds up what the four parts of the tests reached (jobs `coverage (1)` to `(4)`), and the job `coverage` fails below a floor, when a part is missing, or when a file of
the four folders is in no report.

| Folder | Measured on 2026-12-29 | Floor |
| --- | --- | --- |
| `src/security` | 98.8 % of 768 lines | 98 % |
| `src/net` | 93.3 % of 3,554 | 92 % |
| `src/process` | 97.2 % of 6,581 | 96 % |
| `src/engine` | 94.2 % of 586 | 93 % |

```sh
bun test ./test --shard=1/4 --timings=scripts/test-times-Linux.json --coverage --coverage-reporter=lcov --coverage-dir=work/coverage/1    # and 2 to 4
bun scripts/coverage.ts work/coverage 4
```

- Bun counts lines, not branches, and ours are long: a line counts when any of it ran. A floor says only that code isn't left out altogether; whether a test looks at
  what it did is what planted faults ask.
- The files that run only in a built program aren't counted. The script has their list.
- No test is left out of the counted run. All passed in it.
