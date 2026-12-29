# Benchmarks in CI

Spec 158, D-194; limits by spec 252. CI measures how long the built program takes to start, to start an engine and to do a short turn,
and fails on a change that makes one of them clearly slower. P0's reference numbers ([p0-results.md](p0-results.md), D-030) are the
Java version's.

## Where they run

The `programs` job of `build.yml`, right after the build, on linux-amd64, linux-aarch64 and macos-aarch64: `scripts/perf-bench.py check`.

| Measured | How | Runs |
| --- | --- | --- |
| The machine itself | A small fixed program of the pinned Bun, built on the spot; half of its runs before the others, half after | 1 + 20 |
| Start-up | `jharness --version` to its first output | 1 + 10 |
| A turn | A replayed one-step turn (`--replay`, `-p`) to exit, and its peak memory | 1 + 10 |
| An engine | `test/support/bench.ts` with the built engine: its start up to the answer of an empty block, the first one in the process, and one run (`api.readFile` in a fresh context) | 1 + 20 |

The `lint` job runs the script's own tests (`scripts/perf-bench-test.py`).

## When it fails

| Rule | Why |
| --- | --- |
| The best run is over 1.5 times the baseline | A busy machine only ever makes a run slower, so the best one says most about the program |
| The limits for times follow the machine | GitHub's machines differ by up to twice. The fixed program tells how fast this one is: on one that takes 1.2 times as long for it they are 1.2 times as long, and shorter on a faster one |
| The median is at a limit of the product, with any baseline | 2,000 ms for the start-up, 300 ms for an engine's start |
| It fails twice | When something fails, all is measured once more, and only what fails again counts |
| A baseline is missing | Or a renamed file would switch the check off |

"First engine in the process" is measured once a run. It is shown and has no limit.

How well that works, by the 315 results that GitHub kept from the week before spec 252, against their own middle value, with the start-up
in the place of the fixed program, which wasn't measured then. So many fail for the turn, an engine's start or a run in it:

| The program | linux-amd64 | linux-aarch64 | macos-aarch64 |
| --- | --- | --- | --- |
| as it was | none | none | none |
| 1.6 times slower | 51 to 76 % | 86 to 95 % | 61 to 64 % |
| 1.8 times slower | 78 to 98 % | 98 to 99 % | 88 to 89 % |
| twice as slow | 97 to 100 % | 99 to 100 % | 96 to 99 % |

Each is one measurement, and CI only fails when two in a row do, so a little less is caught: of a turn made 1.6 times slower about two
thirds on those machines where it was measured twice, of one twice as slow all.

A change that costs less than half as much again passes: look at the ratios in the table when you work on something that every start or
step goes through.

## Reading the table

The job puts a table in its summary (`### Benchmarks, <target>`), two when it measured again, and uploads its results as
`perf-<target>` (kept 14 days).

| Column | Meaning |
| --- | --- |
| Best | The best run; this is what's compared |
| Median | The median of the runs after the first |
| First | The first run: cold file cache, first engine of the process |
| Baseline | The best run in `scripts/perf-baselines/<target>.json` |
| Ratio | Best ÷ baseline |
| Fails above | 1.5 × baseline × what this machine takes for the fixed program against the baseline's |
| Limit | The product's hard limit, if the metric has one |
| Result | `ok`, `shown only`, `no baseline`, or **fail** with the reason |

The factor and the metrics are `FACTOR` and `METRICS` in `scripts/perf-bench.py`.

## When the check fails for your change

1. The change is slower: two measurements said so. See which metric it is, and measure on your machine before and after.
2. Fix it, or, if the cost is accepted, take new baselines in the same pull request and say why.

## Taking a baseline

Baselines are files in the repository, one for each target, from CI runs only, and change only on purpose, in a reviewed diff. Take the
results of at least five runs, as machines differ; the middle one of their best runs is written:

```sh
for r in RUN_ID...; do gh run download $r -p "perf-TARGET" -D work/perf/$r; done
python3 -I scripts/perf-bench.py update --baseline scripts/perf-baselines/TARGET.json --source "5 CI runs of PR N" work/perf/*/*/*.json
```

A baseline names the Bun and the fixed program it holds for. With another Bun `scripts/perf-bench-test.py` fails in the `lint` job until
there are new baselines: a Bun that starts everything slower would make every limit longer unseen. `update` takes no results of another one, or without their Bun's name. The `programs` jobs of that pull
request measure them.

## Measuring locally

```sh
./build.sh
python3 -I scripts/perf-bench.py check bin/here/jharness test/support/bench.ts --bun "$(command -v bun)" --baseline work/base.json --out work/perf.json --report-only
python3 -I scripts/perf-bench.py update --baseline work/base.json work/perf.json
```

After the `update` the first command compares a change with the commit before it, on the same quiet machine: `scripts/quiet.py` waits
until it is. Local numbers differ from a CI runner's.
