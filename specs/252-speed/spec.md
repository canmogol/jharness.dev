# Spec 252 — Speed

Status: Draft · Phase: Bun · Created: 2026-12-29

## Summary

On GitHub's Linux machines a small turn takes the Bun version 2.4 times as long as it took 0.0.6. Most of that is the opening of the session, whose steps wait for each other without need. And CI shows the benchmarks' numbers without ever failing on them. JHarness does the same as before, sooner.

| Question | Now | After |
| --- | --- | --- |
| A replayed turn of one step, GitHub's Linux machines | 180 and 185 ms; 0.0.6 took 78 and 76 | Less than twice 0.0.6's time |
| The three checks of the OS sandbox at the start | One after the other | Side by side |
| The first engine's process | Starts when all else is ready, and is waited for | Starts at the beginning of the opening |
| The tools' definitions | Read after the sandbox's checks | Read while these run |
| A change that makes JHarness clearly slower | Merged unseen | Fails the pull request's CI |

## Roadmap items

- Speed: benchmarks with limits, and a small turn that doesn't take twice as long as in 0.0.6

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | As a user I can type sooner after I start `jharness`, and a script that runs `jharness -p` many times is done sooner | D-194 |
| — | As a maintainer I see in the pull request that it makes the start, a turn or an engine slower | D-194 |

## Design

- **The sandbox's checks.** `/usr/bin/true` has to run in the sandbox, `/usr/bin/touch` outside the workspace has to fail there, and bubblewrap says what it offers. All three start at once. What each has to show, and what is said when it doesn't, stays as it is. Where the first finds that children must share the container's `/proc` (spec 247), the write is tried again under those conditions, and only that one counts.
- **The engine.** The main agent's engine is made right after `session.started`. Its process shuts itself in as always and waits; no agent code reaches it before the session knows what its sandbox can do. When the opening fails or is broken off, it ends with the rest.
- **The order of events.** Unchanged: `sandbox.os` comes before `tools.loaded`, and nothing new is said.
- **Limits.** The best of a metric's eleven runs counts, as a busy machine only ever makes a run slower. GitHub's machines differ by up to twice among themselves, so the job also measures a small fixed program, built with the pinned Bun, that sorts and writes 30,000 texts. The limits for times are as much longer or shorter as this machine takes for it than the baseline's did: with none shorter, a program that got slower would pass on a fast machine. A metric fails above 1.5 times its baseline. Before the job fails it measures once more, and only what fails both times counts.
- **Baselines.** One file for each system in `scripts/perf-baselines/`, from this spec's runs on GitHub's machines. Each names the Bun and the fixed program it holds for; with another one a test fails until there are new baselines.
- **The first engine of a process** is measured once a run, so it is shown and has no limit.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | On GitHub's Linux machines the middle one of at least five runs' medians for the replayed turn is under 150 ms |
| AC-02 | The sandbox is refused for each of the reasons as before, with the same words: one that starts nothing, one that allows the write outside, a `/proc` that isn't ours, a new `/proc` that is refused. The write's file is gone afterwards in each case, and no process of the checks is left |
| AC-03 | An opening that fails or is broken off leaves no engine process, whichever step it was in |
| AC-04 | The events of an opening are the same, in the same order, as before |
| AC-05 | In CI the benchmarks fail when a metric is over its limit twice; a program whose start is made 100 ms longer on purpose fails on each of at least five machines, on Linux and on macOS |
| AC-06 | With the limits' rule none of the 315 results that GitHub kept from the Bun version fails against their own middle value |
| AC-07 | Nothing that the engine or a child process may do changes: the security suites pass unchanged |

## Out of scope

- The end of a `-p` run whose model answers at once, as only a recorded one does: it waits up to 100 ms for an engine that has just been started for a next step. A real model takes longer than that start.
- The start of Bun itself (15 ms) and of the program's modules (19 ms).
