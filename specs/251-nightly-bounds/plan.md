# Plan 251 — Nightly bounds and a Bun alert

Spec: `spec.md` · Status: Draft · Created: 2026-12-29

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I to VIII | Unchanged: no behaviour, permission, process or event changes | Yes |
| IX | No package. The Bun check says when security fixes wait | Yes |
| X | Each bound and each answer of the Bun check is shown to fail | Yes |
| XI | This spec | Yes |

## Measured before (`b998ae38`, Bun 1.5.0)

| Run | Result |
| --- | --- |
| Soak, 30 minutes, Linux | Resident memory grew 1.2 MB per 100 turns, over 4,720 turns |
| Soak, 30 minutes, macOS | 4.1 MB per 100 turns by `ps`, 364 MB at the end |
| Heap written down at turns 300 and 1,100 | 8 MB more, 5 of them the prompts in the recorded model's list of requests; without the list 2 MB |
| Resident memory against the footprint, macOS | 217 and 44 MB in a healthy session of 5 minutes, 269 and 50 in one that keeps 32 KB a turn, 19 MB in all: the footprint misses it |
| 200 MB taken, given back and taken again, macOS | Footprint 208, 5, 24 MB; with an allocator that gives nothing back 208, 208, 208 |
| Memory of the process, 5 minutes, healthy against 32 KB a turn | Linux up to 2.0 against 3.9 MB per 100 turns; macOS up to 8.0 against 7.4, no way to tell |
| What full collections leave, the same | Linux -0.2 to 0.4 in four sessions against 3.5; macOS 0.1 twice against 3.7 |
| Load, two nights on Linux, one on macOS, one here | Host 224 to 270 MB, engines 351 to 781 MB, 10 to 19 threads |

## Design

| Piece | Where |
| --- | --- |
| Sampling, bounds of the long session | `scripts/soak.py`, cases in `scripts/soak-test.py` |
| Bounds under load | `scripts/load.py`, cases in `scripts/load-test.py` |
| The recorded model | `src/llm/replay.ts`, `test/llm/replay.test.ts` |
| The Bun check | `scripts/bun-version.py`, `scripts/bun-version-test.py`, job `bun-version` in `nightly.yml` |
| The browser check's clean-up, which failed the first nightly run by hand | `scripts/viewer-check.mjs`: from the start each time, as Node 22's own retries only try the folder again |
| Docs | `docs/testing/README.md`, `soak-test.md`, `load-test.md` |
