# Spec 201 — `reads` paths bound by descriptor

Status: Draft · Phase: After v0.1 · Created: 2026-12-19

## Summary

On Linux a user tool's `reads` entries, `processes.readable` and the deny-listed workspace files a tool reads back are
checked by JHarness and then bound into the child's root by bubblewrap, by path. bubblewrap follows links when it binds,
so a process that swaps a checked path for a link in the moment between the check and the bind makes bubblewrap bind
the link's target: a hidden file such as `~/.ssh/id_ed25519` shows up in the child at the `reads` path (threat-model gap
F-13). Inside one session only a child that writes the workspace can do this to a workspace file; another session's
children and processes outside JHarness can do it to a path in their workspace or in the home.

This spec opens each of those paths from `/` one folder at a time without following a link, refuses anything that isn't
a folder or a plain file, and hands bubblewrap the open descriptor (`--ro-bind-fd`) in place of the path. A link swapped
in before the open is refused; one swapped in after it changes nothing, since the descriptor already names the file.

The roadmap row asked for a small native helper, because the JDK closes every descriptor above 2 in a child. No helper is
needed: JHarness starts these bubblewrap runs itself with `posix_spawn` through the Foreign Function and Memory API (as
spec 203 calls `openat`), inside `ProcessRunner`, passing only the descriptors bubblewrap needs. No new binary, no new
process type, nothing else `ProcessRunner` may start.

## Roadmap items

- A small native helper opens a `reads` path without following links and hands bubblewrap the open descriptor, so a link swapped in between the check and the mount can't expose a hidden file; closes threat-model gap F-13 (spec 201)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A process that swaps my tool's `reads` path for a link while the run starts can't make a hidden file readable to the run | Threat model F-13 |
| — | Another session's build, writing its own workspace, can't use a path I read back to reach my keys | Threat model F-13 |

## Design

| Piece | What it does |
| --- | --- |
| Which binds | On Linux: a deny-listed workspace file read back read-only (`reads: [".env"]`), a home `reads` entry inside a hidden folder bound back, and each root folder that is, holds or lies in a tool's home `reads` entry or a `processes.readable` entry. All are real paths when checked (spec 177, 197). Other binds are unchanged (Q-4) |
| Open | `ReadsDescriptors.open(path)`: `openat` from `/`, each folder with `O_PATH | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC`, the last name with `O_PATH | O_NOFOLLOW | O_CLOEXEC`, then `fstat`; a link anywhere, a name that doesn't round-trip (spec 203's rule), or anything but a folder or a plain file refuses the run. Each descriptor is moved above the numbers the child gets (`F_DUPFD_CLOEXEC`) |
| bubblewrap | `--ro-bind-fd N PATH` in place of `--ro-bind PATH PATH`, at the same place among the arguments. bubblewrap binds the descriptor, checks that the mount is that file and closes it, so the child never holds it. bubblewrap 0.8 or later; an older one refuses these runs (Q-2) |
| Start | `DescriptorSpawn` (jharness-process, Linux only): `posix_spawn` of bubblewrap with the clean environment, stdin from `/dev/null` or a pipe, stdout and stderr as pipes (or stderr into stdout), the bind descriptors as 3, 4, ..., and every other descriptor closed (`posix_spawn_file_actions_addclosefrom_np`, glibc 2.34+; Q-3). Signals unblocked and set to their defaults. The pipes reach Java as `FileInputStream` and `FileOutputStream` through `/proc/self/fd/N`, opened while JHarness still holds both ends |
| Process | `SpawnedProcess extends Process`: `waitid(WNOWAIT)` on a named thread, then the exit status reaped under the lock `kill` takes, so a signal never reaches a reused pid; exit code as the JDK gives it (128 + N for signal N); `toHandle`, `children` and `descendants` from `ProcessHandle`, so `killTree` and spec 166's watch work unchanged |
| `ProcessRunner` | `run`, `start` and `startBackground` ask the sandbox for a `Launch` (argv and descriptors). Without descriptors (every macOS run and every Linux run without these binds) the `ProcessBuilder` starts it as before; with them `DescriptorSpawn` does. The descriptors are closed in JHarness once the child has them. A refused open publishes `process.refused` with the reason and runs nothing |
| macOS | Unchanged. Seatbelt decides on each access by the path the access resolves to, so a link swapped in after the profile was written leads to its target, and a hidden target stays denied (proved by the same race test) |
| Native Image | The new downcalls in `jharness-process`'s `reachability-metadata.json`; the native smoke binary runs a read-back through `ProcessRunner` |
| Architecture | `ArchitectureTest`: `posix_spawn`, `vfork` and `exec*` named only in `Libc`; `Linker.nativeLinker` only in the files that already call libc |
| Test hooks | `ProcessRunner.beforeStart(Runnable)` and `beforeOpen(Runnable)`, package-private: after the sandbox arguments (and descriptors) are made and right before the child starts, and right before each path is opened; tests swap a path there. Not reachable from agent JavaScript or configuration |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Regression, written first and failing on master: a deny-listed workspace file read back, a home `reads` entry inside a hidden folder, a home `reads` entry the root binds, and a `processes.readable` folder, each swapped for a link to a hidden key right before the child starts, show nothing of the key; on macOS the same swaps show nothing either. Proof: `ReadsBindRaceTest#aReadBackWorkspaceFileSwappedForALinkShowsNothingHidden`, `#aReadsEntryInAHiddenFolderSwappedForALinkShowsNothingHidden`, `#aReadsEntryInTheRootSwappedForALinkShowsNothingHidden`, `#aReadableFolderSwappedForALinkShowsNothingHidden` |
| AC-02 | Read-backs still work through descriptors: the file and folder contents are seen, read-only, and a run with none of these binds starts as before through the `ProcessBuilder`. Proof: `ReadsBindRaceTest#readBacksBoundByDescriptorAreSeenAndReadOnly`, `#aRunWithoutReadsHasNoDescriptors` |
| AC-03 | A link, a FIFO, a device or a socket on a path to be bound, at the end or on the way, is refused before anything starts, with `process.refused`; each bind gets its own descriptor, numbered 3, 4, ... in the child. Proof: `ReadsDescriptorsTest#linksAnywhereOnThePathAreRefused`, `#onlyFoldersAndPlainFilesAreOpened`, `#descriptorsAreHandedOnInOrderAndAPathTwiceIsOpenedTwice`, `ReadsBindRaceTest#aPathSwappedBeforeItsOpenRefusesTheRun` |
| AC-04 | A spawned child gets only stdin, stdout, stderr and the bind descriptors: a descriptor JHarness holds open without close-on-exec doesn't reach it; its environment and folder are the ones given. Proof: `DescriptorSpawnTest#onlyTheGivenDescriptorsReachTheChild`, `#environmentAndFolderAreTheOnesGiven` |
| AC-05 | `SpawnedProcess` behaves as the JDK's process for `ProcessRunner`'s uses: exit codes, 128 + N after signal N, `waitFor` with a timeout, `destroyForcibly`, `onExit`, stdin and stdout pipes for a server, stderr apart or merged, `descendants`; `run`, `start` and `startBackground` with a `reads` entry give their output, stdin and events as before. Proof: `DescriptorSpawnTest#exitCodesAndSignals`, `#pipesCarryInputAndOutput`, `#waitForTimesOutAndDestroyStops`, `ReadsBindRaceTest#serversAndBackgroundRunsWithReadsWork` |
| AC-06 | bubblewrap older than 0.8 or a C library without `posix_spawn_file_actions_addclosefrom_np` is found once at start and said in a start-up notice; a run with a tool's `reads` or a read-back is refused, with a message saying which; a `processes.readable` folder is then bound by path and every other run is unaffected (review F2). Also `ReadsBindRaceTest#aReadableFolderIsBoundByPathWhereDescriptorsArentSupported`. Proof: `ReadsDescriptorsTest#anOldBubblewrapIsNamed`, `DescriptorSpawnTest#anUnsupportedPlatformIsNamed` (the glibc case by review: no older glibc to test on) |
| AC-07 | No process starts through libc anywhere else: `ArchitectureTest` allows `posix_spawn`, `vfork` and `exec*` lookups only in `Libc`, and native calls only in the files that already make them. Native: the smoke binary on every target reads a deny-listed file back through `ProcessRunner` (on Linux by descriptor, through `posix_spawn`). Proof: `ArchitectureTest#rulesCatchViolations`, `ArchitectureTest#sideEffectsStayInTheirModules`, CI's native smoke |
| AC-08 | `docs/testing/threat-model.md` marks F-13 fixed, names the new tests under T-20 and records the binds still made by path as F-14; `product/tech-stack.md` describes descriptor binds; the roadmap row is ticked; `ThreatModelTest` and `ArchitectureTest` pass |

## Out of scope

- Binding every host folder by descriptor (system, toolchain and home-default folders): see Q-4 and F-14.
- The user-namespace step D-232 places in "spec 201's helper": see Q-1.
- macOS changes: Seatbelt has no bind step to race.
- Writable binds (the workspace, grants): a child already writes them.

## Open questions

| ID | Question | Default meanwhile |
| --- | --- | --- |
| Q-1 | D-232 puts the rootless containers' single-threaded user-namespace step in "the small native helper of spec 201". This spec ships no helper, and a JVM can't do that step itself (`unshare(CLONE_NEWUSER)` needs a single-threaded process). Should the containers spec bring its own helper, amending Articles I and IV, or revisit D-232? | D-232 unchanged; the containers spec decides (the review agrees) |
| Q-2 | bubblewrap before 0.8 has no `--ro-bind-fd` (Ubuntu 22.04 ships 0.6). Refuse the runs that need it, or fall back to binding by path with F-13's risk? | Checked once at start. `processes.readable` folders fall back to binding by path, said in one start-up notice that names the version and F-13's risk; a tool's `reads` and read-backs are refused with the reason (review F2; for the user to confirm) |
| Q-3 | A C library before glibc 2.34 has no `posix_spawn_file_actions_addclosefrom_np`, so JHarness's other open descriptors can't be kept from the child. Refuse, or fall back to binding by path? | Refused, reported at start in the same notice (review) |
| Q-4 | Should every read-only bind of a host folder (system, toolchain, home defaults such as `~/.gitconfig`) go by descriptor, which puts every Linux child on `DescriptorSpawn`? | Not every bind yet: only the `reads` paths, `processes.readable` and read-backs; the rest recorded as F-14 (the review agrees) |

## Dependencies and assumptions

- Spec 177 (read-backs), spec 197 (the root allowlist and its checks), spec 203 (FFM libc calls, name round-trip rule).
- bubblewrap 0.8+ for `--ro-bind-fd`; glibc 2.34+ for `addclosefrom_np`. Linux on x86-64 and AArch64.
- No new dependency: the Foreign Function and Memory API is part of the JDK.
