# Tasks 201 — `reads` paths bound by descriptor

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-19

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 `ProcessRunner.beforeStart` hook and `ReadsBindRaceTest`'s four swap tests; they fail on master's code (AC-01)

## Group 2 — Descriptors and the spawn
- [x] T002 `Libc`: `openat`, `fstat`, `fcntl`, `close`, `pipe2`, `kill`, `waitid`, `waitpid`, `posix_spawn` and its file actions and attributes through FFM, Linux constants for x86-64 and AArch64 (AC-03, AC-04)
- [x] T003 `ReadsDescriptors`: the no-follow open from `/`, folder or plain file only, a descriptor per bind, the bubblewrap version check; `ReadsDescriptorsTest` (AC-03, AC-06)
- [x] T004 `DescriptorSpawn` and `SpawnedProcess` (descriptors moved above the child's numbers before the copies); `DescriptorSpawnTest` (AC-04, AC-05, AC-06)
- [x] T005 [P] Native Image: the downcalls in `jharness-process`'s `reachability-metadata.json` (AC-07)

## Group 3 — Wiring
- [x] T006 `ChildSandbox.prepare` and `Launch`; `bubblewrapArgs` and `RootAllowlist.args` bind the `reads` paths, `processes.readable` folders and read-backs by descriptor (AC-01, AC-02)
- [x] T007 `ProcessRunner.run`, `start`, `startBackground` start a `Launch` with descriptors through `DescriptorSpawn`, refuse with `process.refused`; the rest of `ReadsBindRaceTest` (AC-01, AC-02, AC-03, AC-05)
- [x] T008 [P] `ArchitectureTest`: libc process starts only in `Libc`, native calls only where they already are; the native smoke reads a file back through `ProcessRunner` (AC-07)

## Group 4 — Docs and checks
- [x] T009 `docs/testing/threat-model.md` (T-20, F-13 fixed, F-14), `product/tech-stack.md`, roadmap row (AC-08)
- [x] T010 `mvn verify` on `jharness-process`, `jharness-testkit` and their dependants; SpotBugs; the race tests on macOS (AC-01–AC-08)
- [x] T011 CI green, the native jobs on all three targets (AC-07)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T006, T007, T010 |
| AC-02 | T006, T007, T010 |
| AC-03 | T002, T003, T007 |
| AC-04 | T002, T004 |
| AC-05 | T004, T007 |
| AC-06 | T003, T004 |
| AC-07 | T005, T008, T011 |
| AC-08 | T009, T010 |
