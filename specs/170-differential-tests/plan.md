# Plan 170 — Differential tests

Spec: `spec.md` · Status: Draft · Created: 2026-12-14

## Approach

- Headless `-p` runs for almost everything: each is deterministic with `--replay`, one per scenario, so a difference is named by its scenario. The TUI runs once, for the plugin (plugins don't load in `-p`), with turns spaced so the plugin's coalesced displays land before the next turn.
- The session log is the source of truth (Article VIII), so it is what is compared, not the screen. The step results the log doesn't hold go into it through `api.emit` (`custom.result`), so a wrong value (a charset that decodes differently) shows as a difference.
- No clock or id injection in the product: the normaliser replaces what differs between any two runs, and the `repeat` pair (the same build twice) proves it is enough before anything is compared across builds.
- Records are matched per agent, not by global position: agents and plugins run on their own threads. The TUI run compares each turn as a set for the same reason.
- The JVM side needs the CLI's class path; in CI the native build's Maven run also writes it (`dependency:build-classpath`), so no second Maven start. Locally `differential.py` asks Maven.
- Old logs come from the released binaries (0.0.1–0.0.3) and this branch, written once by `differential.py fixture` with neutral paths, and checked in; the test needs no old binary.
- The viewer's golden runs the shipped page in GraalJS on a small stand-in DOM, so it runs in the JVM tests (real browsers stay manual, D-086).

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Test scripts and a JVM test; nothing added to the product | Yes |
| II Host owns side effects | No host change; the scenarios act only through the `api` facade and its permissions | Yes |
| III Untrusted | No sandbox, limit, engine or context change; the limits scenario hits the configured limits, none removed | Yes |
| IV No shell | The product starts processes only through `ProcessRunner`; the script's own `git`, `mvn` and the builds it runs are test harness, with argv lists | Yes |
| V Proxy | `api.http` reaches the local server only through the egress proxy and a `network.rules` line; a blocked host is part of the run | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No approval, trust or secret change; test homes trust only their own workspace | Yes |
| VIII Events | No new action; the comparison reads the session log's events | Yes |
| IX Native first | No dependency; the native binary is compared with the JVM build in every PR and across Linux and macOS nightly | Yes |
| X Tested | The script's logic has its own tests; the example plugin fix has its regression test first | Yes |
| XI Spec first | This spec; every task names its AC | Yes |

## Design

| Piece | Where |
| --- | --- |
| Driver, normaliser, comparison, fixture writer | `scripts/differential.py` |
| Allow-list | `scripts/differential-allow.json` |
| Script tests | `scripts/differential-test.py`, `ci.yml`'s `lint` job |
| JVM vs native | `.github/workflows/build.yml`, `native jharness` job |
| Linux vs macOS | `.github/workflows/nightly.yml`, `soak` and `differential-os` jobs |
| Old logs | `jharness-cli/src/test/java/dev/jharness/cli/SessionLogGoldenTest.java`, `jharness-cli/src/test/resources/dev/jharness/cli/session-logs/`, `viewer-dom.js` |
| Example plugin fix | `examples/.jharness/plugins/changes/plugin.js`, `docs/extensions.md`, `PluginRunnerTest` |
| Docs | `docs/differential-tests.md`, `CONTRIBUTING.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `python3 -I scripts/differential-test.py`, `ruff check scripts/*.py`, `actionlint`, `python3 -I scripts/action-pins.py .`
- [x] The same native binary twice (`--pair repeat`): match
- [x] JVM vs native on Linux: match
- [x] `SessionLogGoldenTest` and the jharness-cli and jharness-agent tests
- [x] linux-amd64 against linux-aarch64 streams from CI (`--pair os`): match
- [x] JVM vs native on macOS arm64: the streams match (865 records, every scenario exit 0, 28 s for the JVM side), 2026-12-14
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A flaky field fails PRs | The `repeat` pair is run by hand before a new scenario goes in; a flaky field gets an allow-list entry for `repeat`, with its reason, or a normalising rule |
| The JVM run is slow on a runner | It's about 45 s locally; the job summary shows both runs' times in `run.json`; over 2 minutes it moves to the nightly (AC-04) |
| A golden is updated without a look | The test's failure says how to update; the diff of the golden files is in the PR for review |
| Linux and macOS differ in ways not yet listed | The first nightlies name them one at a time; each is either a bug or an allow-list entry with its reason |
