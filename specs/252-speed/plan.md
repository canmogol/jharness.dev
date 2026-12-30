# Plan 252 — Speed

Spec: `spec.md` · Status: Draft · Created: 2026-12-29

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, II | Unchanged: agent code runs in the locked process alone, and only once the session is ready for it | Yes |
| III, IV | The sandbox's checks and what follows from them stay; they only start at once. The engine's own lock is set by its process before it says it is ready, as before | Yes |
| V to VIII | No limit, permission, network or event changes | Yes |
| IX | No package | Yes |
| X | The refusals have tests, and each limit is shown to fail | Yes |
| XI | This spec | Yes |

## Measured before (`757809ff`, Bun 1.5.0)

| What | Result |
| --- | --- |
| Turn on GitHub's machines, middle of the medians, 315 runs with Bun and 263 with Java | amd64 185 against 76 ms, arm64 180 against 78, macOS 281 against 212 |
| The same on a Linux server, with 0.0.6 as released | 280 against 341 ms: 0.0.6's first engine took 230 ms there |
| Where the 283 ms go on that server | Program start 23, modules 19, settings 6, sandbox checks 52, tools 25, file policy 6, first engine 47, prompt 18, the turn 27, closing 5, the unused next engine 33, exit 8 |
| Results over 1.5 times the middle one, by milliseconds | Best of eleven: 1 of 122 on arm64 (a machine six times slower), 0 of 121 on amd64, 1 to 3 of 72 on macOS |
| The same, set against the machine's own speed (`--version` as the yardstick) | None on any system |

## Measured after

On GitHub's machines, each with the old and the new program, the new one twice (run 52629981030):

| Middle of the medians, small turn | Machines | Before | After |
| --- | --- | --- | --- |
| amd64 | 6 | 204 ms | 144 and 146 ms |
| arm64 | 6 | 177 ms | 147 and 148 ms |
| macOS | 5 | 268 ms | 221 and 211 ms |

Machine by machine the new program takes 0.83 (amd64) and 0.86 (arm64) of the old one's time in the middle. On the usual 185 and 180 ms that is
153 and 154, about twice what 0.0.6 took: thin. So a second step came with spec 253's pull request: the patterns of shipped tool files are built
when a field is first asked, and a program is looked for before its folder is checked. On the server: 285 ms before spec 252, 218 with its first step,
199 with the second, and 265 ms of processor time instead of 334.
On GitHub's machines, set against the fixed program, the second step takes another 11 (amd64) and 9 % (arm64) off, which makes about 138 ms.

All that now happens in one go had made the longest stretch without a pause longer: 39 ms instead of 25 on a Mac, and a test's limit of 100 was passed on
GitHub's. The opening gives others their turn in six places now: 24 ms there, and 50 to 72 instead of 75 to 93 on the server.

By the baselines from these runs all 34 results of the new program pass, and all 17 of one that sleeps 100 ms at its start fail.

## Design

| Piece | Where |
| --- | --- |
| Checks side by side | `src/process/childsandbox.ts` `detect` |
| The engine first, the tools during the checks | `src/agent/sessionopen.ts`; `src/engine/agentengine.ts` and `engine.ts` learn later why no engine can start |
| The yardstick, the limits, the second measurement | `scripts/perf-bench.py`, cases in `scripts/perf-bench-test.py` |
| Baselines | `scripts/perf-baselines/{linux-amd64,linux-aarch64,macos-aarch64}.json` |
| CI | `.github/workflows/build.yml`, step "Benchmarks" |
| Docs | `docs/testing/benchmarks.md` and `README.md` |
