# Plan 228 — macOS: keys out of a build's sight, and protected names in every spelling

Spec: `spec.md` · Status: Done (D-262 proposed) · Created: 2026-12-23

## Approach

- Measure first, with made-up keys: what macOS answers about another process, which Seatbelt rules change that, and which names APFS, HFS+, exFAT and FAT take for one.
- One place for each rule: `ProcessBlock`, `Spelling`, `HiddenHome`, `SessionTemp`.

## What was tried against F-M01

| Option | Result |
| --- | --- |
| Seatbelt rules for process information and for the system's settings by name, down to a profile that allows none | No effect: the question isn't put to the sandbox |
| Refusing the system call in the profile | Not enforced for this call |
| Marking the binary (hardened runtime, restricted segment) | No effect; with the `restrict` signing flag the environment is left out, the arguments aren't |
| Clearing the variables in the process's own memory, with a copy elsewhere | Works for both. Built |

## Design

| Piece | Where |
| --- | --- |
| `ProcessBlock` (new) | `jharness-config`; called first in `Main.main` and in `Smoke.main`; native access entry in `reachability-metadata.json`; `ArchitectureTest` names it |
| `Spelling` (new) | `jharness-security`; used by `FilePolicy`, `DenyList`, `MountStore`, `InstructionFiles`, `FolderInstructions`, `BuildOperations`, `ToolDefinition`, `GitOperations` |
| Git | The changed names that could be `.jharness` are listed with two fixed patterns (names that start with a dot, names with characters outside ASCII) and compared by `Spelling`; a list too long to read refuses the call |
| HFS+, exFAT | `ChildSandbox.projectFolderWhereNamesDiffer`, at `detect` |
| Hidden places | `HiddenHome` |
| `Ending` (new) | `jharness-cli`; installed by `Main` around a session, its opening included; `Tui.end`, `TerminalPrompter.endAsking`, `Session.stopWork` |
| `Opening` (new) | `jharness-agent`; passed to `Session.open` in `Access`; `ProcessRunner.end` kills what runs and refuses more |
| `SessionTemp` (new) | `jharness-agent`; used by `Session`, whose `close` runs once, a second caller waiting |
| `deleteTree`, `deleteFolder` | `NonBlockingFolder` (`jharness-lsp`); `PlainFiles.removeFolder` for `HostApi.deleteFolder` |

### Rejected alternatives

| Option | Why not |
| --- | --- |
| Start JHarness again without the key and hand it over a pipe | A second process start each time, and the first one keeps the key unless it is replaced; clearing does the same with less |
| Remove temp folders by age | A session may run for days |
| Remove leftovers at a later start, by a lock in the folder | Built first and taken out after the review: a build can write what such a pass trusts, for a low finding |
| Clean up in a shutdown hook | JLine's own hook closes the terminal at the same time, so it isn't left as a normal end leaves it |
| Compare `.jharness` by asking the file system | There is nothing to ask while the folder doesn't exist |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary, process type or runtime | Yes |
| II Host owns side effects | Host code only | Yes |
| III Untrusted | No isolate change; the policies only get stricter | Yes |
| IV No shell | No new process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Takes the start-up environment out of other processes' reach; what remains is in the spec and the threat model | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency; one native call signature registered | Yes |
| X Tested | Regression tests first | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Regression runs

Each on master's code, with the new classes there but unused; the exFAT row and the rows from `SessionTempTest` on, written after the reviews, on this branch with each fix taken out.

| Test | Without the fix | Seen on |
| --- | --- | --- |
| `ProcessBlockTest`, `MainProcessBlockTest`, `ESC-10` | The made-up key, or this process's variables, are there to read | macOS |
| `SpellingPolicyTest` (6) | The other spellings are open | Both |
| `SpellingApiTest` | `writeFile` writes the file | Both |
| `HostApiCodeTest#anEditOntoADeniedOrHiddenFileIsRefusedWhole` | The language server's edit is taken | Both |
| `GitSwitchUpdateTest#theQuestionForARestoreRefusesTheProjectFolderInAnotherSpelling`, with spec 227's restore | The question is asked as for any file | Linux |
| `GitSwitchUpdateTest` (2 others new), `GitNetworkTest` (pull) | The switch, restore and pull run | Both |
| `VolumeProjectFolderTest` | The child writes the file, on HFS+ and exFAT | macOS |
| `HomeCredentialsPolicyTest#keychainsAndAppStoreKeysAreOutOfReach`, `ToolDefinitionTest#protectedHomeFoldersAreRefusedInEverySpelling`, `MountsTest#aCredentialFolderIsNeverMounted` | Allowed | Both |
| `SessionTempTest#aFolderSwappedWhileItGoesTakesNothingOutside` | Files outside are deleted | Both |
| `PathSwapApiTest#anEmptiedFolderSwappedForALinkLeadsNowhere` | The empty folder elsewhere is deleted | Both |
| `MainEndingTest#aSignalEndsTheSessionInOrder` (4) | The turn doesn't end in order and the temp folder stays | Both |
| `MainEndingTest#aSignalBreaksASlowOpeningOff` (4), `#anOpeningThatFailsLeavesNoFolder`, `#aSignalStopsARunningCommand` | It waits its 8 s, or the folder stays | Both |
| `scripts/tui-pty-check.py`, the `end-` checks | With an older binary the temp folder stays, and SIGTERM leaves the terminal's modes on | Linux |

Never seen failing, as what they hold was right already: `OutsideProcessesTest` (both systems), `ESC-10` on Linux, `SessionTempTest#linksGoAndWhatTheyLeadToStays` (but for its read-only folder) and `#aFolderSwappedForALinkItselfStays`, `MainEndingTest#anIgnoredHangupStaysIgnored`.

## Checks

- [x] `mvn verify` on Linux and macOS, every module
- [x] The native `jharness` on macOS with a made-up key: a sandboxed `npm test` that asks about every process above it finds no key and no argument of JHarness; `ps` shows the program's path only; another spelling of `.jharness` is refused
- [x] The same binary in a real terminal multiplexer window, with a sandboxed `npm test` running: closing the window, with and without a shell in it, and SIGTERM end JHarness and its children in under a second and leave no temp folder; after `kill -9` the folder stays, as documented
- [x] `scripts/tui-pty-check.py` with that binary on macOS, and with the JVM build on Linux: closed window, SIGTERM and Ctrl-D
- [x] The native smoke binary on macOS, with the security suites (`ESC-10` included)
- [ ] CI green
