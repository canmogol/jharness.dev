# Benchmarks in CI

Spec 158, D-194. Every CI run measures start-up, isolates and a short turn in the native binaries of each target, and fails on a clear slowdown. These numbers catch regressions on CI runners; the reference numbers for P0 (`p0-results.md`, D-030) come from the reference Mac and are measured by hand.

## Where they run

| Job (`build.yml`) | Step | Measures | Runs |
| --- | --- | --- | --- |
| `native smoke` | Isolate benchmarks, after the smoke run | `jharness-smoke --bench 20`: isolate creation, the first isolate, one isolate run (`api.readFile` in a fresh context) | 1 + 20 |
| `native jharness` | Benchmarks, right after the build | `jharness --version` to its first output; a replayed one-step turn (`--replay`, `-p`) to exit, and its peak RSS | 1 + 10 each |

Both run on linux-amd64, linux-aarch64 and macos-aarch64, on pull requests (`-Ob` builds) and on `master` (fully optimized builds). The `lint` job runs the script's own tests (`scripts/perf-bench-test.py`).

## Reading the table

Each job puts a table in its summary (`### Benchmarks, <target>`) and uploads its results as `perf-<target>-isolates` or `perf-<target>-cli` (kept 14 days).

| Column | Meaning |
| --- | --- |
| Median | The median of the runs after the first; this is what's compared |
| First | The first run: cold file cache, first engine in the process; shown, not compared |
| Baseline | The median in `scripts/perf-baselines/<target>.json` |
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
| Isolate creation | 25 ms | 300 ms |
| First isolate in the process | 100 ms | — |
| One isolate run | 25 ms | — |

The factor, floors and limits are in `METRICS` and `FACTOR` in `scripts/perf-bench.py`.

## When a run fails

1. Open the job summary and see which metric failed and by how much.
2. Run the same step again (`gh run rerun RUN_ID --failed`). One slow runner can pass the factor; if the rerun passes, it was noise.
3. If it fails again, the change is slower. Fix it, or, if the cost is accepted, update the baseline in the same pull request and say why in its description.

## Updating a baseline

A baseline changes only on purpose, in a reviewed diff. Take the numbers from a CI run of the pull request, for each target that changed:

```sh
RUN=1234567890 TARGET=linux-amd64
gh run download "$RUN" -p "perf-$TARGET-*" -D "perf-$TARGET"
python3 scripts/perf-bench.py update --baseline "scripts/perf-baselines/$TARGET.json" --source "CI run $RUN" "perf-$TARGET"/*/*.json
```

The job summary prints the same two commands with its run and target filled in. `update` writes each measured median, keeps metrics the files don't hold and creates a missing baseline. macOS runs are in `ci-macos`, so their run ID differs from the Linux one.

To measure locally, build the binaries and run the steps' commands:

```sh
GRAALVM_QUICK_BUILD=true mvn -B -Pnative -pl jharness-testkit -am package -DskipTests
GRAALVM_QUICK_BUILD=true mvn -B -Pnative -pl jharness-cli -am package -DskipTests
python3 scripts/perf-bench.py measure-isolates jharness-testkit/target/jharness-smoke --out perf-isolates.json
python3 scripts/perf-bench.py measure-cli jharness-cli/target/jharness --out perf-cli.json
python3 scripts/perf-bench.py compare --baseline scripts/perf-baselines/linux-amd64.json perf-isolates.json perf-cli.json
```

Local numbers differ from a CI runner's; commit baselines from CI runs only.
