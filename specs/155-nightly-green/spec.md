# Spec 155 — Nightly green again

Status: Draft · Phase: After v0.1 · Created: 2026-12-12

## Summary

The nightly workflow (`nightly.yml`, specs 103 and 108) has failed every night since 2026-12-09; the last good run was 2026-12-08. Two jobs failed. The `native future defaults` job, added on 2026-12-08 after that night's run, never passed: its own setup had no `npm` the smoke binary could use, so the "npm through the sandbox and the proxy" check failed, and the failing step turned the job red although spec 108's AC-02 makes it a report. The `mutation` job stopped at `jharness-security`: its score fell from 70 % (160 of 230 mutants killed) to 69 % (180 of 260) as specs 120, 128 and 132 added code to the permission gate whose mutants no test killed. This spec gives the future-defaults job CI's native smoke host setup, makes its native steps report instead of fail, and adds tests that assert the new gate behaviour. The thresholds stay.

## Roadmap items

- Nightly green again: the future-defaults job on CI's native smoke host setup, reporting each outcome; tests for the permission gate's newer code (D-191, spec 155)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The nightly run is green, so a red one means something new broke | User, 2026-12-12 (the nightly has failed every night since 2026-12-09) |
| — | The future-defaults report shows what the next GraalVM would break without failing anything | Spec 108, AC-02 |

## Causes

| Job | Since | Cause |
| --- | --- | --- |
| `native future defaults` | 2026-12-09, its first run (added in `1df0ded`, 2026-12-08 14:05, after that night's run) | It installed only ripgrep and bubblewrap. The runner's Node.js lives in `/usr/local`, writable by everyone, and JHarness refuses a tool others may swap (spec 015), so the smoke binary found no `npm`. CI's native smoke job runs `host-setup`, which makes npm owner-writable and adds Go |
| `native future defaults` | same | Its steps failed the job (job-level `continue-on-error` kept the run's result but the job showed red), and the headless session was skipped whenever the smoke run failed |
| `mutation` | 2026-12-09 | `jharness-security` at 69 % against its threshold of 70. New, untested mutants: `AnsweredBy` (spec 120), `Operation.yesNoOnly` and the subagent origin of permission events (spec 128), the rule event's `path`/`op` field, `PermissionGate.around` and `precheck` (spec 128), the skills save hint (spec 122). `jharness-net` and `jharness-process` weren't reached |
| `spotbugs` | 2026-12-09 only | Maven Central answered 429 for the SpotBugs plugin; green on 2026-12-10 and 2026-12-11. No change |

## Design

| Part | Choice |
| --- | --- |
| Host setup | The future-defaults job uses `./.github/actions/host-setup` with its defaults, as `build.yml`'s native smoke job does: GraalVM 25, the Maven cache and first read, ripgrep, bubblewrap, npm (and the image's Maven and Gradle) made owner-writable, Go 1.27.4 with the tool cache not writable by others |
| Future defaults | `NATIVE_IMAGE_OPTIONS=--future-defaults=all` on the two native build steps only |
| Report | The two native builds, the smoke run and the headless session carry `continue-on-error`; a run step runs when its build succeeded. The summary lists each outcome and the failed smoke checks, and a failed step adds a warning annotation. The job keeps its job-level `continue-on-error` for setup failures |
| Mutation | Tests that assert behaviour: who answered (`AnsweredBy`, `Decision.by`), a stale answer not carried over, a subagent's events carrying its name and the session's turn, a rule event naming `path` for writes and deletes and `op` for git, `yesNoOnly` and "always" saving no rule for such a question, nested `Caller` marks, `PermissionGate.around` and the default `precheck`, the skills save hint |
| Thresholds | Unchanged: 70 (security), 77 (net), 73 (process) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The nightly `native future defaults` job sets up the host with `./.github/actions/host-setup`, as CI's native smoke job does, so the smoke binary finds `npm`, `rg`, bubblewrap and `go`; no smoke check is skipped. |
| AC-02 | Under `--future-defaults=all`, a failing native build, smoke run or headless session is reported in the job summary (with the failed smoke checks) and as a warning, and doesn't fail the job; each run step runs when its build succeeded. |
| AC-03 | `jharness-security`'s mutation score is at least its threshold of 70 with new tests for the code added since 2026-12-08; `jharness-net` and `jharness-process` are at or above theirs. No threshold is lowered. |
| AC-04 | The spotbugs job is green. |
| AC-05 | `CONTRIBUTING.md`, D-191, Q202 and the roadmap say so; a nightly run after the merge is green. |

## Out of scope

- Raising the thresholds to the new scores.
- Mutants in code older than 2026-12-08.
- Making the nightly fail on a future-defaults finding.

## Dependencies and assumptions

- The nightly has `workflow_dispatch`, so it can be run by hand after the merge.
