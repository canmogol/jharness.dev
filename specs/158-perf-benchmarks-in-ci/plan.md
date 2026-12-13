# Plan 158 — Performance benchmarks in CI

Spec: `spec.md` · Status: Draft · Created: 2026-12-13

## Approach

- Isolate times come from inside the process, so they don't include process start: a `--bench N` mode in the smoke binary, which already builds isolates with the product's `IsolateManager`. The P0 spike's `isolate --noop` and `--echo` probes went with `spike/`.
- CLI numbers come from outside: Python starts the `jharness` binary, times the first byte of `--version`'s output and a replayed turn's exit, and reads the child's peak RSS from `os.wait4` (kilobytes on Linux, bytes on macOS).
- Medians of 10 (CLI) and 20 (isolates) after one first run reported on its own; a regression needs both a factor (1.5×) and an absolute floor, so a 3 ms number that becomes 9 ms on a busy runner doesn't fail.
- The product limits (start-up < 2 s, isolate creation < 300 ms median) fail with or without a baseline.
- Baselines: linux-amd64 first from a quick-build (`-Ob`) native image on the development machine, then all three from this PR's CI runs (the runners the comparison runs on), with `perf-bench.py update`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary or dependency; `--bench` is a mode of the test kit's smoke binary, not of `jharness` | Yes |
| II Host owns side effects | `Bench` runs the product's `api` on a temporary workspace, as the smoke run does | Yes |
| III Untrusted | Isolates built with the default `main` profile: `UNTRUSTED` policy and limits unchanged | Yes |
| IV No shell | The script starts binaries with argument lists (`subprocess.Popen`), no shell | Yes |
| V Proxy | No network | Yes |
| VI Strings | The bench block returns a JSON string | Yes |
| VII Safe by default | No limit changed or removed; the product's limits become CI checks | Yes |
| VIII Events | No new product action | Yes |
| IX Native first | Standard library Python; the smoke binary builds as before on all three targets | Yes |
| X Tested | `BenchTest` on the JVM; `perf-bench-test.py` covers measure, compare, update and the checked-in baselines with stand-in binaries | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Bench mode | `jharness-testkit/src/main/java/dev/jharness/testkit/Bench.java`, `Smoke.main` (`--bench N`), `BenchTest` |
| Script and tests | `scripts/perf-bench.py`, `scripts/perf-bench-test.py` |
| Baselines | `scripts/perf-baselines/linux-amd64.json`, `linux-aarch64.json`, `macos-aarch64.json` |
| Workflows | `.github/workflows/build.yml` (`native smoke`, `native jharness`), `.github/workflows/ci.yml` (`lint`) |
| Docs | `docs/benchmarks.md`, `CONTRIBUTING.md`, `docs/p0-results.md` (a pointer), `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -pl jharness-testkit -am test`
- [x] `python3 -I scripts/perf-bench-test.py`, `ruff check scripts/*.py`, `actionlint`, `python3 -I scripts/action-pins.py`
- [x] Native smoke and `jharness` (`-Ob`) on this machine: `perf-bench.py measure-*` and `compare`
- [ ] CI green, with the baselines from its runs

## Risks

| Risk | Response |
| --- | --- |
| A noisy runner fails a PR | Medians, a factor and a floor per metric; the first run isn't compared. Widen a floor in the script if real runs show it's too tight |
| A slow change creeps in below the factor, PR after PR | Each baseline update is a reviewed diff; the hard limits hold whatever the baseline |
| The `-Ob` PR build and the optimized `master` build differ | Baselines come from `-Ob`; optimized builds are faster, so `master` passes with more headroom |
| macOS runners are slower and vary more | Their own baseline from their own runs |
