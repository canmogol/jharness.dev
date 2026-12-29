# Spec 251 — Nightly bounds and a Bun alert

Status: Draft · Phase: Bun · Created: 2026-12-29

## Summary

The nightly soak and load tests still have the Java version's bounds. The Bun program needs a fraction of that, so a fault could make it ten times worse and stay green. And nothing says when a new Bun is out. JHarness's behaviour doesn't change.

| Question | Now | After |
| --- | --- | --- |
| Would the soak test see a slow leak? | Only one of over 130 KB a turn: a nightly run has some 500 turns to judge, and 64 MB may be gained in them | One of 32 KB a turn, in the same five minutes |
| What is measured as memory? | Resident memory, with the program's files and, on macOS, what it has given back and the system hasn't collected | What the collector leaves in use, and what only the program holds |
| Does the test itself hide or make growth? | The recorded model keeps every request, 6 KB a turn | It keeps none in the program |
| The load test's bounds | 3,500 MB where 250 are used, 450 threads where 19 are | About twice the most that was measured for memory and counts, about four times for times, on both systems |
| The engines, which are processes of their own | Written down, no bound | A bound each in the soak and the load test |
| A new version of Bun | Nobody is told | The nightly run says so, and fails once a newer one has been out for 30 days |

## Roadmap items

- Nightly and weekly runs: soak, load, Linux against macOS, live evals; bounds measured with the Bun programs, engines included
- An alert when a new Bun version is out

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | As a maintainer I see a leak or a jump in memory, threads or time the night after it came, and not when a user reports it | D-195, D-205 |
| — | As a maintainer I'm told of a new Bun, whose security fixes our programs only get when they are built with it | Article IX |

## Design

- **What is in use.** The soak test reads the collector's own log (`BUN_JSC_logGC`): what each full collection leaves in use. A slow leak in JavaScript shows there on every system, while the memory of a process moves by megabytes for other reasons.
- **Memory.** `scripts/soak.py` samples `memory_kb` for the host and for the engines: on Linux `RssAnon`, `RssShmem` and `VmSwap` from `/proc/PID/status`, as the engine's own watcher counts, on macOS `ri_phys_footprint`. That one hardly counts memory that Bun's allocator gave back and uses again (200 MB as 24), so on macOS both tests start the program with an allocator that gives nothing back (`MIMALLOC_PURGE_DELAY=-1`): the count is then the most that was ever in use, which a leak raises and a healthy session doesn't. Resident memory stays in the samples, to read, without a bound. The load test uses the same.
- **The recorded model.** `--replay` keeps no requests. Unit tests that look at them make the provider themselves.
- **Bounds.** Set from runs on GitHub's machines and ours, on both systems, written down in `docs/testing/soak-test.md` and `load-test.md` with the runs they come from.
- **Bun.** `scripts/bun-version.py` reads the pinned version and asks GitHub for Bun's releases. A job of the nightly run warns when there is a newer one, and fails when any newer one has been out for 30 days: Bun's latest is often younger than that, however old ours is. When GitHub can't be asked it warns and doesn't fail.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A five-minute soak run of a program that keeps 32 KB more each turn fails, on Linux and on macOS; the same run of the program as it is passes |
| AC-02 | On macOS memory that the program takes again after giving it back is counted |
| AC-03 | Engines that hold more from turn to turn fail the soak test; twice the most that they were measured to hold at once fails the load test |
| AC-04 | Each new bound is at least half as much again as the most that was measured on either system, and each fails in a test when it is passed |
| AC-05 | With the pinned version the latest one, the Bun check says so and passes; when the list doesn't have the pinned one it warns; with a newer one it warns; 30 days after the first newer release it fails; without an answer from GitHub it warns. Tests show all four without the network |
| AC-06 | Nothing changes for users: `--replay` plays as before, and no other code of `src` changes |

## Out of scope

- Limits for the benchmarks in CI: "Speed" in the roadmap.
- Taking a new Bun into use by itself: its programs go through every check first, by a pull request.
- A fault of Bun 1.5.0 that leaves some 200 bytes behind each time the terminal's input is paused and resumed at once, about once a turn: too little to change the terminal code for.
