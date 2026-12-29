# Contributing to JHarness

Thanks for helping. JHarness is planned with spec-driven development: the docs in this repository are the source of truth.

## Before you start

1. Read `product/constitution.md`. Every change must follow it.
2. Check `product/decisions.md`. Don't contradict an accepted decision (`D-NNN`); open an issue to propose a change instead.
3. Find or open an issue for the work, so it can be matched to a roadmap item in `product/roadmap.md`.

## How a change is made

1. Every feature has a spec folder `specs/NNN-<slug>/` with `spec.md`, `plan.md` and `tasks.md`. No production code without one (Article XI).
2. Work on a branch named after the spec (`NNN-<slug>`) and open a pull request to `master`.
3. Tick tasks in `tasks.md` as they are done; each task names the acceptance criteria (`AC-NN`) it proves.
4. Small fixes (typos, docs, a bug with a regression test) don't need a spec.

## Build and test

Linux x86-64, Linux ARM64 or macOS on Apple silicon, with Git, curl, unzip and Python 3; on Linux bubblewrap 0.5 or later and a systemd user session. Keep the checkout outside `/tmp`, which the sandbox replaces.

```sh
scripts/setup.sh                                  # the pinned Bun, and 0.0.6's source for the comparisons
. ./env.sh
bun check && ./build.sh                           # both programs, into bin/here
scripts/capped.sh bun test ./test                 # everything; in parts it takes a quarter of the time
python3 scripts/eval.py --replay bin/here/jharness
```

CI runs in two workflows that call `build.yml` (spec 116, D-149): `ci` (lint, TLA+, linux-amd64, linux-aarch64) and `ci-macos` (macos-aarch64). On a pull request, `ci-macos` is cancelled when no macOS runner takes the job within 5 minutes, and `ci-macos-rerun` starts it again, twice at most (spec 138, D-173); after that the commit is checked on a local macOS machine and may be merged with every other check green. A macOS job that ran and failed always blocks.

### Tests and checks

Every kind of test and check, what it catches, where it runs and how to run it locally is in [docs/testing/README.md](docs/testing/README.md), with what isn't done and why. A new kind of test writes its doc into `docs/testing/` and adds its row to the index; `scripts/testing-docs-check.py` (in the `lint` job) fails when a CI job, a `scripts/*-check*` script or a file in `docs/testing/` isn't named there, or when the index names one that is gone.

### Code conventions

- The rules of the one thread and of the folders are in [product/architecture.md](product/architecture.md); `test/architecture.test.ts` checks what may import what, and `bunfig.toml` says what each file may do. `scripts/code-checks.sh` runs these checks.
- In tests, wait with `until` for what must become true. A wait for time itself says why.
- A change to the event stream or the terminal's screen updates its golden files on purpose: `JHARNESS_GOLDEN_UPDATE=1`, then review the diff ([golden-tests.md](docs/testing/golden-tests.md)).

### Large files

A file that has grown several concerns is split when a spec changes it anyway. A refactor with no change in behaviour gets a spec of its own only when it removes a real risk.

## Rules that reviewers check

- Agent JavaScript reaches the world only through the `api` facade; only strings and JSON cross to the engine's process.
- Processes start only through the process runner with typed arguments. Never `sh -c`, never a command string.
- Network traffic goes only through the host egress proxy.
- No package at run time.
- Security rules have tests; a security bug gets a regression test first.

## Commits and pull requests

- Short imperative subjects: `Check a tool's arguments before it runs`.
- One focused change per pull request.

## Security issues

Don't report them in public. See `SECURITY.md`.

## License

By contributing you agree that your contribution is licensed under the MIT License in `LICENSE`.
