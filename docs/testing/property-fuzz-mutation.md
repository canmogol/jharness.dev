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

To run only the last three by hand, with the tests that need real tools: the workflow `nightly` with `strength`.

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
`scripts/test-times-Linux.json`). Their order goes by how many faults each notices in a second, so a slow test waits when a faster one notices as much. What survives them has a second round with the file's own tests, however long they take: those that import it, are named for it, or are a
suite of its folder (`test/security/suite.test.ts`). Any other test that loads the file is never tried, so a survivor may be noticed by one of those. The night's result lists them by file.
The result also says how many faults only a test of the second round noticed. A test that can't run beside another run of itself is never tried either: `NOT_BESIDE` in the script names it with the reason.

**Controls.** A test that fails by chance looks as if it had noticed the fault. So some runs change nothing: the same test, in the same copy, with the code of the same place put in
parentheses, beside the same other runs. In each job a test has one after the first fault that it notices in a file, then after every fifth, or every second when it takes under 3 seconds. From
22 on it has one after every tenth.

| Controls of a test in a night | One that fails in 1 of 20 runs is found | 1 of 10 | 1 of 5 |
| --- | --- | --- | --- |
| 5 | 22 % | 41 % | 67 % |
| 10 | 40 % | 65 % | 89 % |
| 22 | 67 % | 90 % | 99 % |
| 44 | 89 % | 99 % | 99 % |

A test that notices about a hundred faults in a night has 22. One that notices few has few, and little depends on it; it has more on other nights. When a test fails a control, the night is red and says which
test, in how many of how many controls. What it alone noticed doesn't count: the job asks the other tests about these faults, and what another job had from it is `Doubtful` in the table. A file
where that matters has no share that night. Then make the test steady with four side by side, each by another user on the same machine: no short limit by the clock, no look at all processes
of the machine, no large files written.

**Survivors.** Write a test that notices it. When nobody could notice it, say why in `scripts/mutant-reasons.json`: that fault isn't tried at night any more. An entry is for exactly one
place, named by its file, the classes and functions around it (`in`) and its line's text, with the code between « and ». Where a function has several alike, `nth` says which of how many
(`2 of 2`). `test/mutantnights.test.ts` fails when an entry names no place, or more than one.
What only macOS runs (`process.platform === "darwin"`) gets no reason: a test there may notice it, but faults are planted on Linux. It stays among the survivors and keeps
the file's share below 1.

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

- All files share the fourteen nights of a round, by date: **every file once in two weeks**. `src/security` with `src/engine` alone would fill a night. After a change to a file, run its night by
  hand: the workflow `nightly` with `strength` and a date of that night (`plan` numbers them; 2027-01-01 is night 2).
- Four jobs share a night's faults, four at a time each, for at most 45 minutes. A run still at work 8 minutes later is ended, and its fault counts as not tried. A file that takes over 20 minutes of runs is cut into a piece for each job, so its share is whole when the
  night is over, and all jobs have as much to do. Small files are packed together and come first; so it is a large one that isn't finished when the time was too short.
- What a file takes is stored once it was measured, and until then worked out from its places and the times of its tests: 300 to 1,400 faults a night, and 10 to 32 minutes for the fullest job.
- A file whose faults weren't all tried is named, and has no share that night. It fails all the same when it couldn't reach its stored share even if all others were noticed. Store the seconds that are printed, and it gets more room. When a night gets too long,
  `test/mutantnights.test.ts` fails: raise `NIGHTS`.
- Six files run only in a built program (the engine's own, and the guard), which no planted fault reaches. The result names them each night.

**Shares** (`scripts/mutant-shares.json`, job `planted faults`). The share of a file is that of its faults that the tests noticed, without those that have a reason. It is held for
each file, not for each folder, as another part of a folder has its turn each night.

- A share below the stored one fails the job. The summary names every survivor by file and line.
- A file without a stored share fails nothing: the summary prints a line to paste, as it does for a better share. Nothing is stored by itself.
- With each share stands a sum over the names of the tests that were tried (`tests`). A new test or new times change that choice; the summary then says so, and prints the entry anew when the share didn't fall.
- A test that fails without a fault, or in a control, fails the job too, as it says nothing about one.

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
