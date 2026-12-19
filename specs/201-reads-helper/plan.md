# Plan 201 — `reads` paths bound by descriptor

Spec: `spec.md` · Status: Done · Created: 2026-12-19

## Approach

- Read F-13, T-20, D-048, D-213, D-227, D-232, D-242, specs 177, 197 and 203, `ChildSandbox`, `RootAllowlist` and
  `ProcessRunner`.
- Prototype on the VPS (Ubuntu 26.04, bubblewrap 0.11.1) before choosing (below).
- Regression tests first: add only the `beforeStart` hook, write `ReadsBindRaceTest`'s four swap tests, see them fail on
  master's code, then build the fix.
- `ReadsDescriptors` opens and holds the descriptors; `ChildSandbox.prepare` returns a `Launch`; `DescriptorSpawn` and
  `SpawnedProcess` start and track the child; `ProcessRunner` picks the `ProcessBuilder` or `DescriptorSpawn`.

## Helper or no helper

| Option | Closes F-13 | Cost | Chosen |
| --- | --- | --- | --- |
| A native helper (roadmap row): opens the paths, execs bubblewrap with the descriptors | Yes | A second shipped binary: Articles I and IV amended, a build for three targets, the installer and `jharness update` changed | No |
| `--ro-bind /proc/<jharness>/fd/N`: bubblewrap opens JHarness's descriptor through `/proc` | — | Refused: `Permission denied` inside any user namespace (the kernel's ptrace check across user namespaces), measured | No |
| Inherit descriptors through `ProcessBuilder` | — | Impossible: the JDK closes every descriptor above 2 in a child | No |
| Hard links into a private folder | Files only | No folders; only on the same file system | No |
| `posix_spawn` through FFM inside `ProcessRunner`, only for runs with these binds | Yes | A `Process` written for these runs; glibc 2.34+ and bubblewrap 0.8+ | Yes |

Prototype results (Python against bubblewrap 0.11.1, a file swapped for a link to a secret after the check):

| Bind | The child reads |
| --- | --- |
| `--ro-bind PATH` (master) | the secret |
| `--ro-bind /proc/<parent>/fd/N` | nothing: `Permission denied` |
| `--ro-bind /proc/self/fd/N`, descriptor inherited | the checked file; but bubblewrap keeps the descriptor open for the child, and a folder's descriptor would let it open `..` outside its root |
| `--ro-bind-fd N`, descriptor inherited | the checked file; bubblewrap closed the descriptor (the child's `/proc/self/fd` holds 0, 1, 2 only) |

macOS: Seatbelt checks each access against the path it resolves to; nothing is bound, so there is no race to close. The
race test runs there too and must show nothing hidden.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary, process type or runtime: the same bubblewrap child, started by the binary itself | Yes |
| II Host owns side effects | Host code only; no new side effect | Yes |
| III Untrusted | No isolate, policy, engine or context change; no limit touched | Yes |
| IV No shell | Processes still start only in `ProcessRunner` (`DescriptorSpawn` is its start path, package-private), with the same typed argv list and the same executables; no shell, no command string. `ArchitectureTest` refuses libc process starts elsewhere | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Tighter: a swapped `reads` path is refused or binds the checked file; no approval, trust or secret change. A descriptor never reaches the child | Yes |
| VIII Events | No new action; the same `process.started`, `process.completed`, and `process.refused` for a refused open | Yes |
| IX Native first | No dependency; the FFM downcalls registered in `reachability-metadata.json`; CI's native jobs build them | Yes |
| X Tested | Regression tests first (fail on master), the opener's and the spawn's own tests, `ArchitectureTest`, `ThreatModelTest` | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Design

| Piece | Where |
| --- | --- |
| libc calls, Linux constants | `jharness-process/.../Libc.java` |
| Opening the paths | `jharness-process/.../ReadsDescriptors.java` |
| Start and process | `jharness-process/.../DescriptorSpawn.java`, `SpawnedProcess.java` |
| Which binds | `ChildSandbox.prepare`, `ChildSandbox.bubblewrapArgs` (a `ReadsDescriptors` argument), `RootAllowlist.args` |
| Callers | `ProcessRunner.run`, `start`, `startBackground` |
| Native Image | `jharness-process/src/main/resources/META-INF/native-image/dev.jharness/jharness-process/reachability-metadata.json` |
| Tests | `ReadsBindRaceTest`, `ReadsDescriptorsTest`, `DescriptorSpawnTest`, `ArchitectureTest` |
| Docs | `docs/testing/threat-model.md` (T-20, F-13, F-14), `product/tech-stack.md`, `product/roadmap.md` |

| Constant | linux-amd64 | linux-aarch64 |
| --- | --- | --- |
| `O_PATH` | 010000000 | 010000000 |
| `O_DIRECTORY` | 0200000 | 040000 |
| `O_NOFOLLOW` | 0400000 | 0100000 |
| `O_CLOEXEC` | 02000000 | 02000000 |
| `F_DUPFD_CLOEXEC` | 1030 | 1030 |
| `struct stat` `st_mode` | 24, 32-bit | 16, 32-bit |
| `POSIX_SPAWN_SETSIGDEF`, `SETSIGMASK` | 0x04, 0x08 | 0x04, 0x08 |
| `P_PID`, `WEXITED`, `WNOWAIT` | 1, 4, 0x01000000 | 1, 4, 0x01000000 |
| `posix_spawn_file_actions_t`, `posix_spawnattr_t`, `sigset_t` | 80, 336, 128 bytes | 80, 336, 128 bytes |

Buffers are allocated larger than these sizes. Right before the spawn, each descriptor to bind that is numbered below
3 + their count is copied (`F_DUPFD_CLOEXEC`) to that number or above, so the `dup2` of each to 3, 4, ... never
overwrites one still to be copied. At most 2000 per run (`MAX_HIDDEN_FILES`), and only while 3 + 2 × count + 256 stays
within the open files soft limit; more refuses the run with the reason (review F3).

## Proof runs

Linux x86-64 (Ubuntu 26.04, bubblewrap 0.11.1), Java 25; macOS on AArch64 for the race tests.

| Run | Result |
| --- | --- |
| `ReadsBindRaceTest`'s four swap tests on master's code with only the hook (commit `Add the F-13 bind race regression tests`) | 4 of 4 failed: the child read `SECRET-PEM`, `SECRET-GH`, `SECRET-KEY`, `SECRET-KEY` |
| The same on this branch | pass; on Linux the checked file is what the child reads (or, when the bind's place was swapped too, bubblewrap stops: `Race condition binding dirfd`) |
| `ReadsBindRaceTest` on macOS (AArch64) | 7 pass, 1 skipped (Linux only); `ReadsDescriptorsTest` and `DescriptorSpawnTest` skip there |
| `mvn verify -pl jharness-process,jharness-testkit -am` (Checkstyle, Error Prone, tests, `ThreatModelTest`, `ArchitectureTest`); `package spotbugs:check` on both | pass |
| The smoke check on the JVM (`read-back by descriptor`) | pass |

## Review of PR #334

| Finding | Change |
| --- | --- |
| F1 | Threat model: F-13 fixed for read-backs and readable binds only; the hide binds by path in the writable workspace recorded as F-15; a roadmap row to bind them by descriptor |
| F2 | The descriptor checks (bubblewrap 0.8, glibc's `addclosefrom_np`) run once at start; where they fail, `processes.readable` is bound by path with a start-up notice (`session.log_notice`), while a tool's `reads` and read-backs are refused; minimum versions in tech-stack and the user guide |
| F3 | `MAX` = `MAX_HIDDEN_FILES` (2000); the open files soft limit checked (`getrlimit`) |
| F4 | The last name opened with `O_DIRECTORY` first, without it again only on `ENOTDIR` |
| F5 | `SpawnedProcess` closes its streams on `destroy`; when the child ends, what waits in its pipes is kept and the pipes closed, as the JDK does, unless a reader is in a read |
| F6 | `ArchitectureTest`: `fork`, `vfork`, `clone`, `clone3`, `system`, `syscall` and `execveat` lookups refused everywhere; `nativeLinker(` matched with or without `Linker.` |
| F7 | A child that can't be tracked once started is killed and reaped |
| F8 | The descriptor numbering above, as the code does it |

## Checks

- [x] `mvn -B -ntp verify -pl jharness-process,jharness-testkit -am`; `spotbugs:check` on those
- [x] `ThreatModelTest`, `ArchitectureTest`
- [x] The race tests on macOS
- [x] CI green, the native jobs on all three targets
