# Spec 250 — Test strength

Status: Draft · Phase: Bun · Created: 2026-12-29

## Summary

We have many tests, and nothing that says whether they would notice a fault. This spec measures that, and closes the holes that are known. Only tests, scripts and CI change, unless a check finds a real fault. No package is added.

| Question | Now | After |
| --- | --- | --- |
| Does a test run at all? | Skips are listed in a job summary. 13 tests run on none of our CI systems, among them all with real language servers and the one with a real browser | A skip without a reason on a list fails CI, and the tests that need real tools run every night |
| Would a test notice a fault? | Not known | Every night small faults are planted in the code of four folders, one at a time; the share that the tests notice of a file may not fall |
| Is code reached by no test? | Not known | Every night the lines reached are counted, with a floor for each of four folders |
| Does odd input break a parser? | The same seeded inputs on each run | Every night new inputs too, led by what they reach in the code |
| Do tests fail on a busy machine? | Some have limits of 40 to 100 ms by the clock | Those limits leave room, and each still finds its planted fault |

## Roadmap items

- Test strength

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | As a maintainer I'm told when a change to the security code leaves its tests unable to notice a fault | D-225 |
| — | As a maintainer I'm told when a test that should run is skipped | D-225 |

## Design

- **Skips.** `scripts/test-files.py` gets a list: test, the systems where it may be skipped, and the reason. CI fails on a skip that isn't on it, and on an entry whose test ran. Entries may name a whole describe block, as most skips on macOS are about Linux's sandbox.
- **Real tools.** A nightly job on Linux installs what these tests need, each download pinned by version and checksum: language servers, a JDK with Maven, and a browser. The tests with real models stay out, as they cost money or need a server (reason on the list). The comparison with the ids that the old Java helper gave stays: it needs only the ids stored beside it and the reviewer's weights, and the job `programs` runs it on every system.
- **Planted faults.** A script lists places in a file from the linter's syntax tree: comparisons, `&&`, `||`, `??`, `!`, `true`, `false`, `+`, `-` and conditions of `if`. It plants one at a time in a copy of the repository, and runs the test files that load the file and come by the place, the nearest first and as many as fit into 60 seconds together, until one fails. What survives is tried with the file's own tests too, however long they take: those that import it, are named for it, or are a suite of its folder. Other long tests are never tried, and the result names them. A fault that no test notices has survived. One that ends in a time-out was noticed. A run that never started says nothing: it is tried again, and then the job fails.
- **What is planted where.** The files of the four folders take turns by date, each once in fourteen nights: the first night showed that `src/security` and `src/engine` alone fill one. Four jobs share a night, each under an hour, and a fifth adds up. A large file is cut among the four, and small ones are packed together. The share of each file is held against a file of shares; it may rise, not fall. Held by file and not by folder, as each night has other files of a folder. A file without a stored share fails nothing, and the result prints the line to store. The share says with which tests it was measured, and the result says when that choice has changed.
- **Controls.** Some runs plant a change that changes nothing, in the same places and beside the same other runs: parentheses around the code. They go on through the night, more for a test that notices more: 22 for one that notices about a hundred faults, which finds a test that fails in one of ten runs with 90 %. A test that fails a control is named with how often, the night is red, and what it alone noticed doesn't count.
- **Not planted.** What runs only in a built program: the engine's own (`src/engine/jsbox.ts`, `src/engine/worker`) and `src/process/guard.ts`. The result names them each night.
- **Where it may run.** Faults in code that starts or ends processes are planted only on GitHub's own runners, never on a developer's machine or a runner of ours: one wrong sign there can end every process of the user. On GitHub's runners each run belongs to a user of its own, so that it can end nothing else; the job asks that first, with a signal that does nothing, and plants nothing when it isn't so. Other files may be tried on a Linux machine, inside a wall where nothing can be written, not even the copy, but an empty home and `/tmp`.
- **Survivors.** Those in `src/security`, and in `src/net` the files for rules and the proxy, are looked at one by one in this spec: a test is written, or a list (`scripts/mutant-reasons.json`) says why the fault changes nothing. An entry names exactly one place.
- **Coverage.** Bun counts lines, not branches, and our lines are long, so a floor says only that code isn't left out altogether. Floors for `src/security`, `src/net`, `src/process` and `src/engine` are set just below what is measured, and a file of theirs that no test loads fails too.
- **Guided input.** The four parsers of `*FuzzTest` get a nightly run of five minutes each. An input that reaches new code, as `bun:jsc` counts it, is kept and changed further. A failure prints the input, which becomes a test.
- **Limits by the clock.** Each limit of 100 ms or less in the tests is looked at: judged by CPU time or by steps where that is possible, else with room for a busy machine.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A skip that isn't on the list fails the target's last job; so does an entry whose test ran on a system named there. Both are shown with planted reports |
| AC-02 | Every entry has a reason; no security test is skipped on both Linux and macOS |
| AC-03 | The nightly job runs the tests with real language servers, a real JVM and Maven, and a real browser, and fails when one of them is skipped |
| AC-04 | The planting script finds a hole made on purpose: with one test taken out, the fault it alone noticed survives |
| AC-05 | Each night's result names the survivors by file and line; a file's share below the stored one fails the job, and a file without a stored share doesn't. A test that fails where nothing was changed fails the job too, by name and with how often, and what it alone noticed doesn't count |
| AC-06 | Each survivor in `src/security` and in the rules and proxy files of `src/net` has a test now, or a reason why it changes nothing |
| AC-07 | Coverage below a floor fails the nightly job; shown with a floor set too high |
| AC-08 | The guided run finds a fault planted behind a condition that the seeded inputs don't reach |
| AC-09 | No test has a limit of 100 ms or less by the clock without a reason beside it, and each limit that was changed still finds its planted fault |
| AC-10 | Pull requests don't get slower: the slow checks run at night only |
| AC-11 | The planting script refuses files that may start or end processes anywhere but on GitHub's own runners, whatever it is given; others run elsewhere only behind the wall, shown by a planted fault that writes to the home and doesn't get there. On GitHub's runners it plants nothing unless each run's user reaches no process but its own |

## Out of scope

- Planted faults in the other folders of `src`, and in what runs only in a built program: later, when these four hold.
- Soak, load, Linux against macOS and live evals: "Nightly and weekly runs" in the roadmap.
- Trying failed tests again: never (D-239).
