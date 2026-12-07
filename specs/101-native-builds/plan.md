# Plan 101 — Native builds in the sandbox

Spec: `spec.md`

## Approach

- **What failed (2026-12-06).** Through JHarness, `maven -Pnative package` built the jar, then `native-image --version` failed: "Unable to create temp directory for prefix driverRoot-: Read-only file system". `native-image` ignores `TMPDIR`, `TMP` and `-Djava.io.tmpdir`. By hand, bubblewrap with `--tmpfs /tmp` built `jharness-model-helper` in 1 m 44 s. On macOS it writes `driverRoot-*` and `SVM-*` in `/var/folders/…/T`, and the C compiler it runs also writes temporary files there, so allowing only those prefixes isn't enough; the whole folder is.
- **Linux (AC-01).** `--tmpfs /tmp` right after `/proc`, before every bind, so the binds after it put the session's folders back. Maven's proxy settings sit next to the proxy socket (D-049), so with network that folder is bound read-only before the socket itself. The folder of a program under `/tmp` (a test's script, a tool unpacked there) and existing `/tmp` paths in its arguments (a mounted folder `rg` searches, D-115) are bound read-only, before the workspace's bind, so they never make the workspace read-only. Reading them was allowed before; writing stays refused. A path given through a link under `/tmp` is bound as given too, and so is a writable folder given that way: CI's local reviewer passes model weights through a test home under `/tmp` whose models folder links to the real one, and the first push failed there (regression test `pathsGivenThroughALinkUnderTmpStillWork`). The probe used to touch a file next to the session's temp folder, inside the private `/tmp` now, where it succeeds and vanishes. It now touches one in the workspace's read-only `.jharness/`.
- **Opt-in (AC-02).** `userTemp` is an operation key, like `serves`, and user-only like it (D-066). `Grants.userTemp` and `withUserTemp()`; `BuildOperations.grants(d, op, caches)`. `process.started` names it only when set, so other events don't change.
- **macOS (AC-03).** `ChildSandbox.userTemp(policy)` reads `java.io.tmpdir`, which the JDK and Native Image set from `confstr(_CS_DARWIN_USER_TEMP_DIR)`. It refuses `/`, a missing folder and any folder holding the home or the workspace. The profile adds it as one more `file-write*` subpath.
- **Tests.** `ChildSandboxTest` kept its fake home under `/tmp`, which the private `/tmp` hides; it moves to `target/`. The git test servers' CA files move next to the proxy socket. The security suite's worlds (home, workspace, outside folder) move from `/tmp` to `/var/tmp` on Linux, so ESC-04 still proves a write to the home is refused rather than lost.
- **Docs (AC-05).** D-134, Q145, roadmap, user guide, extensions.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Same binary | Yes |
| II Host owns side effects | Builds still run only through `ProcessRunner` after approval | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | Typed arguments; two operations in the shipped files | Yes |
| V Proxy | No network change; the socket's folder is read-only | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | Linux is stricter: builds no longer see or write the host's `/tmp`. On macOS only operations the user's or the shipped files mark get the temp folder, never the home or the workspace; projects can't set it | Yes |
| VIII Events | `process.started` carries `userTemp: true` | Yes |
| IX Native first | No dependency | Yes |
| X Tested | `ChildSandboxTest` (arguments, a live child with its own `/tmp`, the profile with and without the grant, the folder's limits), `ToolDefinitionTest`, `BuildOperationsTest`; native builds through JHarness on both machines | Yes |
| XI Spec first | This spec | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [x] Native build of `jharness-model-helper` through the native JHarness on Linux: `maven` `native`, bubblewrap, `userTemp: true` logged, 1 m 49 s; the executable runs; no `native-image` files in the host's `/tmp`
- [x] Native build of `jharness-model-helper` through the native JHarness on macOS: Seatbelt, 1 m 9 s; the executable runs; nothing left in the user's temp folder. Control: the same build as `package` with the `native` profile, without `userTemp`, still fails there
- [x] Locally on Linux with the rebuilt native binaries: release check, P3 gate, TUI pseudo-terminal check
- [x] CI on all targets (the first push failed at the native local reviewer on Linux; fixed in the second)
