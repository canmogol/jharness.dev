# Plan 203 — Non-blocking file opens

Spec: `spec.md` · Status: Done · Created: 2026-12-18

## Approach

- Write the #312 D2 regression test first, against the `PlainFiles` stage hooks that exist on master, and tighten the
  FIFO swap tests to 3 s (below `BoundedOpen`'s 5 s wait); run them on master to see them fail.
- Prototype `openat` with `O_NONBLOCK`, `fstat` and the `/proc/self/fd` and `/dev/fd` folder bridge on Linux and macOS
  before writing the class: on macOS `stat` of `/dev/fd/N` reports another `st_dev`, so the bridge is checked against the
  descriptor's own `fstat`, not a `stat` of the bridge path.
- Keep the JDK's `SecureDirectoryStream` for everything that opens no existing name, so file keys stay the JDK's and the
  identity checks of spec 180 (`leadsTo`, `links`, `mode`, `ours`) keep comparing like with like.
- Move every caller to `NonBlockingFolder`, then delete `BoundedOpen` once nothing calls it.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new process or runtime; libc calls from the binary itself | Yes |
| II Host owns side effects | Host code only; the same writes, through the same checkpoints and permission questions | Yes |
| III Untrusted | No isolate, policy, engine or context change; no isolate limit touched | Yes |
| IV No shell | No process started (tests use `mkfifo` as before) | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No approval, trust or secret change. Every refusal kept and FIFOs, devices and sockets refused earlier. The 5 s wait and the 32-slot cap existed only for opens that could block; none can now (Q-3 notes the hung-network-drive case) | Yes |
| VIII Events | No new action; the same `file.changed` and `checkpoint.restored` events | Yes |
| IX Native first | No dependency; the FFM downcalls registered in `reachability-metadata.json`; CI's native jobs on all three targets run them | Yes |
| X Tested | Regression tests first (fail on master), a test per file type, the race tests, `ThreatModelTest` | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Design

| Piece | Where |
| --- | --- |
| libc calls and constants | `jharness-lsp/.../Posix.java` |
| Non-blocking folder | `jharness-lsp/.../NonBlockingFolder.java` (and its `ReadChannel`) |
| Native Image | `jharness-lsp/src/main/resources/META-INF/native-image/dev.jharness/jharness-lsp/reachability-metadata.json` |
| Callers | `jharness-lsp/.../WorkspaceEdits.java`, `jharness-sandbox/.../PlainFiles.java`, `jharness-sandbox/.../Checkpoints.java` |
| Removed | `jharness-lsp/.../BoundedOpen.java`, `BoundedOpenTest.java` |
| Tests | `NonBlockingFolderTest`, `PlainFilesTest`, `WorkspaceEditsTest`, `CheckpointsTest`, `UndoTest` |
| Docs | `product/tech-stack.md`, `docs/testing/threat-model.md`, `docs/user-guide.md`, `product/roadmap.md` |

| Constant | linux-amd64 | linux-aarch64 | macos-aarch64 |
| --- | --- | --- | --- |
| `AT_FDCWD` | -100 | -100 | -2 |
| `O_NONBLOCK` | 04000 | 04000 | 0x4 |
| `O_DIRECTORY` | 0200000 | 040000 | 0x100000 |
| `O_NOFOLLOW` | 0400000 | 0100000 | 0x100 |
| `O_CLOEXEC` | 02000000 | 02000000 | 0x1000000 |
| `O_NOCTTY` | 0400 | 0400 | 0x20000 |
| `struct stat` size | 144 | 128 | 144 |
| `st_dev` | 0, 64-bit | 0, 64-bit | 0, 32-bit |
| `st_ino` | 8 | 8 | 8 |
| `st_mode` | 24, 32-bit | 16, 32-bit | 4, 16-bit |
| `st_size` | 48 | 48 | 96 |
| `ELOOP` | 40 | 40 | 62 |

A wrong offset fails closed: the folder bridge's key check compares `st_dev` and `st_ino` with the JDK's, and a wrong
`st_mode` makes every file "not a plain file".

## Proof runs

Linux x86-64, Java 25 (Oracle GraalVM 25.0.5.1), and macOS on AArch64.

| Run | Result |
| --- | --- |
| Regression tests on master (`PlainFilesTest#fifosSwappedInAndRenamedOverNeverUseAnythingUp`, `#aFifoSwappedInRightBeforeAnOpenIsRefusedInTime`) | 2 of 2 failed: "round 0 / read ==> execution timed out after 3000 ms" |
| The same on this branch | pass |
| Prototype on macOS (`openat` file, FIFO, link, missing; `O_DIRECTORY` on FIFO and link; bridge) | regular `100000`, FIFO `010000` opened without blocking, link `ELOOP` (62), missing `ENOENT`, FIFO and link as folder `ENOTDIR`; bridge stream key equals the folder's |
| `NonBlockingFolderTest` on Linux and macOS | 14 of 14 pass on each |
| `mvn verify -pl jharness-lsp,jharness-sandbox,jharness-agent,jharness-testkit -am` (Checkstyle, Error Prone, tests; `ThreatModelTest`, `ArchitectureTest`) and the SpotBugs gate on those modules and `jharness-cli` | pass |

## Checks

- [x] `mvn -B -ntp verify -pl jharness-lsp,jharness-sandbox,jharness-agent,jharness-testkit -am`; `package spotbugs:check` on those and `jharness-cli`
- [x] `ThreatModelTest`, `ArchitectureTest`
- [x] The new and changed tests on macOS
- [x] CI green, the native jobs on all three targets

## Risks

| Risk | Response |
| --- | --- |
| A constant or offset wrong on one target | Each fails closed (key check, type check); CI's native and JVM jobs run on all three targets |
| `fstat` missing in an old glibc | The lookup fails and every open is refused, with the reason |
| `/proc` not mounted on Linux | The bridge fails and the open is refused (Q-5) |
| A hung network file system blocks an open | As for every other host file read (Q-3) |
