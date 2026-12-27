# Benchmarks in CI

Spec 158, D-194. CI measures how long the built program takes to start, to start an engine and to do a short turn. **It only shows the
numbers: nothing fails on them yet.** Baselines and limits for the Bun program come with "Speed" in the
[roadmap](../../product/roadmap.md); the Java version's were removed, as they are for another program. P0's reference numbers
([p0-results.md](p0-results.md), D-030) are the Java version's too.

## Where they run

The `programs` job of `build.yml`, right after the build, on linux-amd64, linux-aarch64 and macos-aarch64:

| Command | Measures | Runs |
| --- | --- | --- |
| `scripts/perf-bench.py measure-cli` | `jharness --version` to its first output; a replayed one-step turn (`--replay`, `-p`) to exit, and its peak memory | 1 + 10 each |
| `scripts/perf-bench.py measure-isolates` with `test/support/bench.ts` | The start of an engine up to the answer of an empty block, the first one in the process, and one run (`api.readFile` in a fresh context). It runs the sources with the built engine | 1 + 20 |

The `lint` job runs the script's own tests (`scripts/perf-bench-test.py`). On the Linux VPS on 2026-12-27: start-up 33 to 41 ms, a
turn 254 to 296 ms and about 70 MB, where the Java version's baselines on CI were 8 ms, 47 ms and 134 MB (its quick build).

## Reading the table

The job puts a table in its summary (`### Benchmarks, <target>`) and uploads its results as `perf-<target>` (kept 14 days).

| Column | Meaning |
| --- | --- |
| Median | The median of the runs after the first; this is what's compared |
| First | The first run: cold file cache, first engine of the process; shown, not compared |
| Baseline | The median in `scripts/perf-baselines/<target>.json`, once there is one |
| Ratio | Median ÷ baseline |
| Fails above | The larger of 1.5 × baseline and baseline + the metric's floor |
| Limit | The product's hard limit, if the metric has one |
| Result | `ok`, `no baseline`, or **fail** with the reason |

A metric fails when its median is over **both** 1.5 × baseline and baseline + floor, or when it reaches its hard limit (with or without a baseline):

| Metric | Floor | Hard limit |
| --- | --- | --- |
| Start-up to first output | 50 ms | 2,000 ms |
| Replayed turn, start to exit | 250 ms | — |
| Peak RSS of the replayed turn | 64 MB | — |
| Engine start | 25 ms | 300 ms |
| First engine in the process | 100 ms | — |
| One run in an engine | 25 ms | — |

The factor, floors and limits are in `METRICS` and `FACTOR` in `scripts/perf-bench.py`.

With `--report-only`, as CI runs it, a failure is shown and the job stays green. Without a baseline only a hard limit can fail.

## Measuring locally

```sh
./build.sh
python3 -I scripts/perf-bench.py measure-cli bin/here/jharness --out work/perf-cli.json
python3 -I scripts/perf-bench.py measure-isolates test/support/bench.ts --out work/perf-isolates.json
python3 -I scripts/perf-bench.py compare --report-only --baseline work/baseline.json work/perf-cli.json work/perf-isolates.json
```

`update --baseline FILE RESULTS...` writes the medians as a baseline, so a change can be compared with the commit before it on the
same quiet machine: `scripts/quiet.py` waits until it is. Local numbers differ from a CI runner's.

## Once there are baselines

1. A run that fails is run again (`gh run rerun RUN_ID --failed`). One slow runner can pass the factor; if the second run passes, it was noise.
2. If it fails again, the change is slower. Fix it, or, if the cost is accepted, update the baseline in the same pull request and say why.
3. Baselines are files in the repository, one for each target, from CI runs only, and change only on purpose, in a reviewed diff:

```sh
gh run download RUN_ID -p "perf-TARGET*" -D work/perf
python3 -I scripts/perf-bench.py update --baseline FILE --source "CI run RUN_ID" work/perf/*/*.json
```
