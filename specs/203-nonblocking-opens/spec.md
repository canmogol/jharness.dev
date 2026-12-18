# Spec 203 — Non-blocking file opens

Status: Done · Phase: After v0.1 · Created: 2026-12-18

## Summary

Spec 180 opens each workspace file and folder relative to its parent folder, never following a link, so a server's
process or a build step can't redirect an `api.code` edit, an `api.fs` write's checkpoint, `/undo` or `/diff`. Java has
no `O_NONBLOCK`, so opening a FIFO swapped in for a file or a folder waits until the FIFO gets a writer. Spec 180 ran
each open on its own thread (`BoundedOpen`): the caller gave up after 5 s, and at most 32 opens could be stuck at once.
Review D2 of #312 showed that a racer who swaps a FIFO in and then renames a plain file over it leaves the parked thread
for good; about 300 writes filled all 32 slots, and then every write, `/undo` and `/diff` failed until a restart. The
user accepted that as a known risk (D-229, T-69) until this spec.

This spec opens every existing name with `openat(O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC | O_NOCTTY)` through the Foreign
Function and Memory API, checks the descriptor with `fstat`, and refuses anything that isn't a plain file (or a folder,
for a folder) before it is read. An open can't block, so `BoundedOpen`, its threads, its 5 s wait, its one-stuck-open
per step rule and its 32-slot cap go away.

## Roadmap items

- Non-blocking file opens via FFM (openat O_NONBLOCK + fstat, per-platform constants), removing BoundedOpen's stuck-open cap — D-229 / #312 D2

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A process racing my agent's writes with FIFOs can't make writes, `/undo` or `/diff` fail for the rest of the session | #312 review D2, D-229 known risk |
| — | A FIFO or a device in a file's place is refused at once, not after a 5 s wait | #312 review D2 |

## Design

| Piece | What it does |
| --- | --- |
| `Posix` (jharness-lsp) | `openat`, `fstat`, `fchmod`, `pread` and `close` through `Linker.nativeLinker()`, `errno` captured with `captureCallState`; `EINTR` retried |
| Per-platform constants | `Posix.Platform` for linux-amd64, linux-aarch64 and macos-aarch64: `AT_FDCWD`, `O_WRONLY`, `O_NONBLOCK`, `O_DIRECTORY`, `O_NOFOLLOW` (they differ between Linux x86-64 and AArch64), `O_CLOEXEC`, `O_NOCTTY`, `struct stat`'s size and its `st_dev`, `st_ino`, `st_mode` and `st_size` offsets and widths, `ELOOP` and `EOPNOTSUPP`. Any other OS or architecture: none, and the callers refuse as they did without `SecureDirectoryStream` |
| `NonBlockingFolder` (jharness-lsp) | A folder held as a descriptor. `open(root)` (the root followed, as `Files.newDirectoryStream` does, with `O_DIRECTORY`); `folder(name)` (type read first, then `openat` with `O_DIRECTORY`, so a FIFO is `ENOTDIR`); `forReading(name)` (a `pread` channel, only for `S_IFREG`); `setPermissions(name, perms)` (opened the same way, for writing without truncating when it can't be read, then `fchmod`) |
| The rest of a folder | Attributes without following a link, `CREATE_NEW` files, renames and deletes go through the JDK's `SecureDirectoryStream` on the same folder, opened through `/proc/self/fd/N` (Linux) or `/dev/fd/N` (macOS), which name the open descriptor itself, never a path. Its file key must equal the descriptor's `fstat` (`(dev=HEX,ino=DEC)`), or the folder is refused. None of these opens an existing name |
| Names | Only one plain name per call: separators, `.`, `..`, absolute paths and NUL are refused before any call. #325 review F1: the name is passed as the bytes the JDK uses (`sun.jnu.encoding`), and a name whose string doesn't give the same path back (a byte that isn't valid text, such as `%E9` in a `file:` URI) is refused, for the stream's calls too |
| Identity | #325 review F1, F2: the opened descriptor's `st_dev` and `st_ino` must be the key the caller checked (`forReading(name, key)`, `setPermissions(name, perms, key)`, and a folder against its type check), or it is refused (`NotTheFileChecked`) before it is read or `fchmod`ed |
| Blocking reads | #325 review F4: after `fstat` says plain file, `fcntl(F_SETFL)` clears `O_NONBLOCK`, so a FUSE file system can't answer a read with `EAGAIN` (`fcntl` registered with `firstVariadicArg`) |
| Callers | `WorkspaceEdits.openPlain` (planning reads), `PlainFiles` (`read`, `write`, `restore`, `delete`) and through it `Checkpoints` (`/undo`, `/rewind`, `/diff`, the checkpoint of every `api.fs` write and delete, `git restore`) |
| Removed | `BoundedOpen` and its tests; `PlainFiles.Busy`; the one-pass wrappers in `WorkspaceEdits.plan`, `Checkpoints.restore` and `Checkpoints.diff`. A FIFO swapped in is now "not a plain file" (`NotPlain`), named as what to move away, and the undone turns are kept as before |
| Native Image | The six downcall descriptors in `jharness-lsp`'s `reachability-metadata.json`, the five new ones with `captureCallState`, next to spec 166's `proc_pid_rusage` |
| Test hook | `NonBlockingFolder.watchOpens(Runnable)` runs right before each open of an existing name, replacing `BoundedOpen.watchCalls` for the race tests; not reachable from agent JavaScript or configuration |

Kept as they were: no link followed anywhere on the path; an existing file never opened for writing (replaced by a
`CREATE_NEW` file renamed over it); hard links and setuid/setgid refused; the before-and-after identity checks; a
missing folder made by path with its parent checked before and after; every `api.code` limit.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A FIFO with no writer is refused at once, as a file to read, a file whose mode is set and a folder; its mode is unchanged. A FIFO as the root is refused. Proof: `NonBlockingFolderTest#aFifoWithNoWriterIsRefusedWithoutBlocking` |
| AC-02 | A name swapped between a plain file (or folder) and a FIFO by renames as fast as they go never blocks an open: each returns the file or a refusal. Proof: `NonBlockingFolderTest#opensRacedWithAFifoNeverBlock`, `WorkspaceEditsTest#readsRacedWithAFifoNeverHang` |
| AC-03 | A device and a socket are refused without being read; a folder isn't read as a file; a file isn't opened as a folder; a missing name is `NoSuchFileException`; a name without permission is `AccessDeniedException`. Proof: `NonBlockingFolderTest#aDeviceIsRefused`, `#aSocketIsRefused`, `#aFolderIsNotAFileAndAFileIsNotAFolder`, `#aMissingNameIsNoSuchFile`, `#permissionDeniedIsAccessDenied` |
| AC-04 | Links behave as before: never followed for a file, a folder, a FIFO or a mode change, the root itself followed; creates, renames and deletes stay in the held folder; a name with a separator, `.` or `..` is refused. Proof: `NonBlockingFolderTest#linksAreNeverFollowed`, `#newFilesRenamesAndDeletesStayInTheFolder`, `#onlyOneNameIsOpened`, and spec 180's link tests unchanged |
| AC-05 | #312 review D2 is gone: 40 FIFOs swapped in right before an open and then renamed over each cost nothing, each refused within 3 s, and writes and reads still work. Written first: on master it fails at round 0 (the 5 s wait). Proof: `PlainFilesTest#fifosSwappedInAndRenamedOverNeverUseAnythingUp` |
| AC-06 | Every open in `PlainFiles`, `WorkspaceEdits` and `Checkpoints` is non-blocking: a FIFO swapped in right before an open (file, old text, folder on the way, temporary file's mode) is refused within 3 s, which fails on master; `/undo` with a folder swapped for a FIFO keeps the turns and names what is in the way. `BoundedOpen` has no caller and is deleted. Proof: `PlainFilesTest#aFifoSwappedInRightBeforeAnOpenIsRefusedInTime`, `#aTemporaryFileSwappedForAFifoBeforeItsModeIsSetIsRefusedInTime`, `WorkspaceEditsTest#aFifoSwappedInRightBeforeTheOpenIsRefusedInTime`, `CheckpointsTest#aFifoSwappedInForAFolderDuringUndoKeepsTheTurnAsItWas`, `UndoTest` |
| AC-07 | Each target has its own constants, chosen by OS and architecture; others get none. Native correctness: CI's `native jharness` job on linux-amd64, linux-aarch64 and macos-aarch64 renames a symbol and creates a file in a new folder through `PlainFiles` (`openat`, `fstat`, the folder bridge and its key check, `pread`). Proof: `NonBlockingFolderTest#eachTargetHasItsConstants`, CI |
| AC-09 | #325 review F1, F2: a name with a byte that isn't valid text is never opened as the file its string names, and a temporary file swapped for a hard link to a file elsewhere right before its mode is set leaves that file's mode alone. Written first; both fail at 9b072d60. Proof: `PlainFilesTest#aNameThatIsntValidTextIsNeverOpenedAsAnotherFile`, `#aTemporaryFileSwappedForAHardLinkBeforeItsModeIsSetChangesNothingElsewhere`, `WorkspaceEditsTest#aUriWithABadByteIsNeverReadAsAnotherFile`, `NonBlockingFolderTest#onlyTheFileCheckedIsReadOrChanged`, `#aNameThatIsntValidTextIsRefused` |
| AC-08 | `product/tech-stack.md`, `docs/testing/threat-model.md` (T-68, T-69) and `docs/user-guide.md` describe non-blocking opens; the roadmap row is ticked; `ThreatModelTest` and `ArchitectureTest` pass |

## Out of scope

- Making a missing folder with `mkdirat` instead of by path (spec 180 re-review N1's remaining race); see Q-2.
- Windows and macOS on x86-64: not targets; opens there are refused.
- Changing D-229's text: see Q-1.

## Open questions

| ID | Question | Default meanwhile |
| --- | --- | --- |
| Q-1 | D-229's "Writing" row and its Known risk describe `BoundedOpen` (5 s wait, wake, 32 slots, one stuck open per step). Should D-229 be updated to say opens are non-blocking (spec 203) and the known risk is closed? | D-229 unchanged; tech-stack, threat model and user guide describe the new behaviour |
| Q-2 | Now that `openat` is available, should a missing folder be made with `mkdirat` on the held folder, closing N1's race (an empty folder made where a swapped parent leads)? | Made by path with its parent checked before and after, as in spec 180 |
| Q-3 | A file on a hung network file system still blocks the calling thread in `openat` or `pread`, as every other host file read does; `BoundedOpen`'s 5 s wait bounded that too, for these opens only. Is that acceptable? | Accepted: `O_NONBLOCK` covers FIFOs and devices, the threat T-69 names |
| Q-4 | A device node raced in between the type check and the open is opened (never read, `O_NOCTTY` so it can't become the controlling terminal) before `fstat` refuses it. Creating one needs root or a hard link on the same file system. Worth Linux's `O_PATH` first? | Opened and closed at once, never read |
| Q-5 | On Linux the folder bridge needs `/proc` mounted. Without it every open is refused (fail closed). Should there be a fallback? | Refused, with the reason |

## Dependencies and assumptions

- No new dependency: `java.lang.foreign` in Java 25 and GraalVM 25 (`captureCallState` is in the reachability-metadata
  schema).
- glibc 2.33 or later exports `fstat` (the release runners build on Ubuntu 24.04, glibc 2.39). Where the symbol is missing
  the lookup fails and every open is refused.
- `jharness-sandbox` already depends on `jharness-lsp`, where `NonBlockingFolder` lives, as `BoundedOpen` did.
