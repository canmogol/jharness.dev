# Tasks 203 — Non-blocking file opens

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-18

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 `PlainFilesTest#fifosSwappedInAndRenamedOverNeverUseAnythingUp` (#312 D2) and the 3 s bound in `PlainFilesTest`'s FIFO swap tests; both fail on master (AC-05, AC-06)

## Group 2 — Non-blocking opens
- [x] T002 `Posix`: `openat`, `fstat`, `fchmod`, `pread`, `close` through FFM with `errno` captured; per-platform constants for linux-amd64, linux-aarch64, macos-aarch64 (AC-07)
- [x] T003 `NonBlockingFolder`: `open`, `folder`, `forReading`, `setPermissions` with `O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC | O_NOCTTY` and an `fstat` check; the JDK folder stream on the same descriptor with its key checked; one name per call; `watchOpens` test hook (AC-01–AC-04)
- [x] T004 `NonBlockingFolderTest`: plain file, FIFO with no writer, race, device, socket, links, folder versus file, missing, permission denied, mode change, creates and renames, names, closed folder, constants (AC-01–AC-04, AC-07)
- [x] T005 [P] Native Image: the downcalls in `jharness-lsp`'s `reachability-metadata.json` (AC-07)

## Group 3 — Callers, then the cap removed
- [x] T006 `WorkspaceEdits.openPlain` and `PlainFiles` on `NonBlockingFolder`; `PlainFiles.Busy` gone, a FIFO is `NotPlain` (AC-06)
- [x] T007 `Checkpoints`: no one-pass wrappers or `Busy` handling; `CheckpointsTest`, `UndoTest`, `WorkspaceEditsTest` race tests on `watchOpens`, with the new outcomes (AC-06)
- [x] T008 `BoundedOpen` and `BoundedOpenTest` deleted once nothing calls them (AC-06)

## Group 4 — Docs and checks
- [x] T009 `product/tech-stack.md`, `docs/testing/threat-model.md` (T-68, T-69), `docs/user-guide.md`, roadmap row (AC-08)
- [x] T010 `mvn verify` on `jharness-lsp`, `jharness-sandbox`, `jharness-agent`, `jharness-testkit`; SpotBugs on those and `jharness-cli`; `ThreatModelTest`, `ArchitectureTest`; the new tests on macOS (AC-01–AC-08)
- [x] T012 #325 review F1, F2 (regression tests first, failing at 9b072d60): names passed as the JDK's bytes and refused when they don't round-trip; the opened descriptor's dev/ino checked against the key in `forReading`, `setPermissions` and `folder`; F4: `O_NONBLOCK` cleared on plain files; F3: docs say opens never block on a FIFO, device or socket, while network and FUSE file systems still can (AC-09, AC-08)
- [x] T011 CI green, the native jobs on all three targets (AC-07)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T003, T004, T010 |
| AC-02 | T003, T004, T010 |
| AC-03 | T003, T004, T010 |
| AC-04 | T003, T004, T010 |
| AC-05 | T001, T006 |
| AC-06 | T001, T006, T007, T008 |
| AC-07 | T002, T004, T005, T011 |
| AC-08 | T009, T010, T012 |
| AC-09 | T012 |
