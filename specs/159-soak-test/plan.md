# Plan 159 — Soak test

Spec: `spec.md` · Status: Draft · Created: 2026-12-13

## Approach

- One long TUI session, not many `-p` runs: a leak per turn only adds up in one process. The pseudo-terminal driving is `tui-pty-check.py`'s; the turn boundary is the session log's `turn.completed`, which is the source of truth (Article VIII) and doesn't depend on screen text.
- The recording is generated per run for at most 10 turns a second (it's read once, at start, so its size is constant memory). Each turn's replies are fixed: a code reply, then a text reply (four for a subagent turn), so a failed step doesn't shift the next turn's replies; failed steps are counted from `loop.result`.
- JHarness's `java.io.tmpdir` (and `TMPDIR`) is a new short folder from `tempfile.mkdtemp`: anything left there is JHarness's, and the session folder's Unix proxy socket stays under the 104-byte limit.
- The MCP test server is copied into the workspace, which the OS sandbox mounts.
- Bounds are set from the 30-minute run on this machine: every 450-turn window of it (a 5-minute run's window, at about 3 turns a second) was checked, and the floors are about twice its worst growth (RSS 34 MB, fds 7, threads 2). A first set (floors 32 MB, 4 fds) failed two of those windows. On 5 minutes a leak of about 150 KB a turn, 2 fds or 2 threads per 100 turns, or a child per 200 turns fails; on 30 minutes about 40 KB a turn.
- Children are matched by pid and start time, so a reused pid isn't a leftover.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | A test script; no process, server or runtime added to the product | Yes |
| II Host owns side effects | No host change; the turns go through the `api` facade and its permissions (`--mode auto`) | Yes |
| III Untrusted | No sandbox, limit, engine or context change; the soak exercises the per-run `Context` and per-agent `Engine` | Yes |
| IV No shell | The product starts processes only through `ProcessRunner` (git, `rg`, the MCP server from the user's config); the script's own `git init` and `ps`/`lsof` are test harness, with argv lists | Yes |
| V Proxy | `api.http` reaches the local server only through the egress proxy and a `network.rules` line; the script counts the hits | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No approval, trust or secret change; the test home trusts its own workspace | Yes |
| VIII Events | No new action; the driver reads the session log's events | Yes |
| IX Native first | No dependency; the soak runs the native binary on Linux and macOS | Yes |
| X Tested | The analysis has its own tests; the soak itself checks for leaked child processes and temporary files | Yes |
| XI Spec first | This spec; every task names its AC | Yes |

## Design

| Piece | Where |
| --- | --- |
| Driver, sampler, verdict | `scripts/soak.py` |
| Analysis tests | `scripts/soak-test.py`, run by `ci.yml`'s `lint` job |
| Nightly job | `.github/workflows/nightly.yml` (`soak`, input `soak-minutes`) |
| Docs | `docs/soak-test.md`, `CONTRIBUTING.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `python3 -I scripts/soak-test.py`, `ruff check scripts/*.py`, `actionlint`, `python3 -I scripts/action-pins.py .`
- [x] A short run (3 minutes, 560 turns) and a longer run (30 minutes, 5,426 turns) on Linux: both pass (spec, Findings)
- [x] A 10-minute run (1,990 turns) on macOS arm64: passes (spec)
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A slow runner finishes few turns in 5 minutes | Fewer than 30 turns or 6 samples in the window fails as "enough samples", never a silent pass |
| Heap growth up to the GC's limit looks like a leak | The first half is warm-up, and a failure also needs growth over the floor; a longer manual run tells a plateau from a leak |
| macOS runners are scarce | The job waits; a scheduled run isn't a pull request, so no watchdog cancels it |
| The recording and the turns get out of step | Fixed replies per turn; a failed step is counted and fails the run with its error in `result.json` |
