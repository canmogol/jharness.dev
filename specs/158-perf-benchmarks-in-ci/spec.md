# Spec 158 — Performance benchmarks in CI

Status: Draft · Phase: After v0.1 · Created: 2026-12-13

## Summary

The P0 numbers (start-up, isolate creation; `docs/p0-results.md`, D-030) were measured once, in the spike, and nothing fails when they get worse. This spec measures them on every CI run, in the native jobs of each target, and fails a run only on a clear slowdown: a median over 1.5× the target's checked-in baseline and more than a floor above it, or at the product's hard limits (start-up under 2 s, isolate creation under 300 ms median). The results go in the job summary as a table; a documented command takes a run's numbers as the new baseline. CI numbers catch regressions; the reference numbers for P0 stay the Mac's (D-030).

## Roadmap items

- Performance benchmarks in CI: start-up, isolate creation and run, a replayed turn's time and peak RSS against a baseline per target; fails on a clear regression or a product limit (D-194, spec 158)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A change that makes start-up, isolates or a turn clearly slower, or a turn use clearly more memory, fails its pull request, so it's seen before it's merged | User, 2026-12-13 |
| — | CI noise doesn't fail a pull request | User, 2026-12-13 |
| — | Each run's numbers are in the job summary, and a deliberate change updates the baseline with one command | User, 2026-12-13 |

## Design

| Part | Choice |
| --- | --- |
| Where | `build.yml`, every target: the `native smoke` job (isolates, after the smoke run) and the `native jharness` job (CLI, right after the build, before the other checks load the runner) |
| Isolates | `jharness-smoke --bench N` (new mode, `Bench` in `jharness-testkit`): `N + 1` isolates created with the default `main` profile, then one block (`api.readFile` and a little JSON) run `N + 1` times on one isolate, each in a fresh context; N = 20 |
| CLI | `jharness --version`, time to the first byte of output, 11 runs; a replayed one-step turn (`--replay`, `-p`, a fresh home each run: read a file, reply), its time to exit and its peak RSS (`wait4`'s `ru_maxrss`), 11 runs |
| Numbers | The first run on its own (cold caches, first engine), the median of the rest; the median is compared |
| Script | `scripts/perf-bench.py`: `measure-isolates`, `measure-cli`, `compare` (Markdown table, exit 1 on a failure), `update` (write the medians into a baseline). Tests: `scripts/perf-bench-test.py` in the `lint` job |
| Baselines | `scripts/perf-baselines/<target>.json`: one median per metric, the run they came from. Measured on pull request builds (`-Ob`); `master` builds fully optimized, so it compares with more headroom |
| Rule | Fail when median > 1.5× baseline **and** median > baseline + floor, or median ≥ the hard limit; a metric without a baseline is reported and passes the regression check, never the limit |
| Artifacts | `perf-<target>-isolates` and `perf-<target>-cli`, the results JSON, kept 14 days, so `update` can take them |

| Metric | Unit | Floor | Hard limit |
| --- | --- | --- | --- |
| `startup_ms`: start-up to first output | ms | 50 | 2,000 (mission, D-030) |
| `turn_ms`: replayed turn, start to exit | ms | 250 | — |
| `turn_rss_mb`: peak RSS of the replayed turn | MB | 64 | — |
| `isolate_create_ms`: isolate creation | ms | 25 | 300 (D-030) |
| `isolate_first_ms`: first isolate in the process | ms | 100 | — |
| `isolate_run_ms`: one isolate run, fresh context | ms | 25 | — |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `jharness-smoke --bench N` prints one JSON object with `N + 1` creation and `N + 1` run times in milliseconds; N < 1 is refused. |
| AC-02 | `perf-bench.py measure-cli` and `measure-isolates` run a binary repeatedly and write the first value and the median of the rest for each metric; a binary that exits non-zero or a turn that doesn't finish fails the measurement. |
| AC-03 | `perf-bench.py compare` prints a Markdown table (median, first, baseline, ratio, the value it fails above, limit, result) and exits 1 only when a median is over 1.5× its baseline and more than its floor above it, or at or over a hard limit; a missing baseline is reported and passes unless a limit is hit. |
| AC-04 | `perf-bench.py update` writes the results' medians into a target's baseline, keeping its other metrics, and creates a missing one. |
| AC-05 | The `native smoke` and `native jharness` jobs on every target measure, compare with `scripts/perf-baselines/<target>.json`, put the table in the job summary and upload the results; the `lint` job runs the script's tests. |
| AC-06 | `scripts/perf-baselines/` holds a baseline for linux-amd64, linux-aarch64 and macos-aarch64, from CI runs of this spec's pull request. |
| AC-07 | `docs/benchmarks.md` says where the benchmarks run, how to read the table and how to update a baseline, and that D-030's reference numbers stay the Mac's; `CONTRIBUTING.md`, D-194, Q205 and the roadmap say so. |

## Out of scope

- A benchmark history or trend chart across runs.
- Benchmarks of the model helper or the local reviewer.
- Replacing the reference numbers in `docs/p0-results.md`: those come from the reference Mac (D-030).
- Throughput benchmarks (many turns, large repositories).

## Dependencies and assumptions

- No new dependency: Python's standard library and the existing smoke binary.
- `Bench` is test-kit code in the smoke binary; it uses the product's `IsolateManager` and `ApiServices` as the smoke run does, so Article IX holds.
- CI runners vary run to run; the factor and floors leave room for that. They may need widening once more runs are seen.
