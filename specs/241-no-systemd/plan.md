# Plan 241 — Agent code runs on Linux without systemd

Spec: `spec.md` · Status: In progress · Created: 2026-12-27

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, II, IV, V, VI, VII | Unchanged | Yes |
| III | The lock is the same: bubblewrap and both filters. Without systemd the hard memory limit is missing, which D-302 allows and the notice says | Yes |
| VIII | The notice is the existing one | Yes |
| IX | No package | Yes |
| X | A test starts an engine where the program is missing; it fails before the fix | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The plain start when the one through systemd throws, for the errors of a missing or broken program only | `Worker` in `src/engine/engine.ts` |
| The filter's file | `filterFile`, the same file |
| The cases in tests | `test/engine/lock.test.ts`: an option names another program than `systemd-run`, one that isn't there or a broken one, in a host process of its own whose first run counts. Hiding the real one would take a sandbox around the sandbox, which AppArmor forbids on some machines |

## What can go wrong

| Case | Answer |
| --- | --- |
| Starting fails for a passing reason, such as too many open files | It isn't taken for a missing systemd: the limit isn't given up, and the next start tries again |
| `systemd-run` is installed later, while JHarness runs | It stays without until the next start, as with a missing session |
| It is there and fails | The way of before: one plain try, then without |
| Someone puts a file in the way in `/tmp` | The name is random and the file is only made when there is none, readable by its owner alone |
