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
| Looking for the program before the first scope | `src/engine/engine.ts`, where a worker decides whether it gets a scope |
| The case in a test | An option that names another program than `systemd-run`; the test names one that isn't there. Hiding the real one would take a sandbox around the sandbox, which AppArmor forbids on some machines |

## What can go wrong

| Case | Answer |
| --- | --- |
| `systemd-run` is installed later, while JHarness runs | It stays without until the next start, as with a missing session |
| It lies in another folder | It wasn't found there before either: the engine's own environment names only those two folders |
| It is there and fails | The way of before: one plain try, then without |
