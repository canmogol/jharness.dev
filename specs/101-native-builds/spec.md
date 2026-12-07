# Spec 101 — Native builds in the sandbox

Status: Done · Phase: After v0.1 · Created: 2026-12-07

## Summary

The agent couldn't build a native executable through JHarness. `native-image` makes its temp folders in the system's temp folder whatever `TMPDIR` says: `/tmp` on Linux and the user's own temp folder (`/var/folders/…/T`) on macOS. The sandbox refused both, so the build failed with "Unable to create temp directory". Now every Linux child gets a private, empty `/tmp`, which also hides the host's `/tmp` from builds. On macOS, an operation that sets `"userTemp": true` may also write the user's temp folder. The shipped Maven gets a `native` operation and Gradle a `nativeCompile` one that set it.

## Roadmap items

- Native builds in the sandbox: a private `/tmp` on Linux, the user's temp folder on macOS for operations that opt in (D-134)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The agent builds my Java project as a native executable through JHarness, as I would on the command line | User, 2026-12-06 ("I think an agent cannot native build a java project, right? test building the jharness-model-helper from jharness") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | On Linux every sandboxed child has a private, empty `/tmp`. The workspace, the session's temp folder, the tool's caches and a served port's folder are bound back as before. With network, the proxy socket's folder, which holds Maven's proxy settings, is bound read-only. The folder of a program that lives under `/tmp`, and existing paths under `/tmp` that the arguments name (such as a folder `rg` searches), are bound read-only, both as given and where a link under `/tmp` leads; a writable folder given through such a link is bound where it was given too. The host's `/tmp` is neither read nor written. The sandbox probe still fails closed: it now checks that a write to the workspace's `.jharness/` is refused. |
| AC-02 | A tool operation may set `"userTemp": true`, only in the user's own and the shipped tool files; a project's file is refused, and so is a value that isn't true or false. The shipped Maven gets `native` (`-Pnative package`, with the module, skip-tests, profile and thread options) and Gradle `nativeCompile`, both with `userTemp`. `api.tools()` lists the operations that set it, and their `process.started` events carry `userTemp: true`. |
| AC-03 | On macOS, a `userTemp` run's Seatbelt profile adds write access to the user's temp folder (`java.io.tmpdir`, as a real path). The folder is never `/`, the home, the workspace or a folder holding them; then nothing is added. Other runs are unchanged. Linux ignores `userTemp`. |
| AC-04 | Through JHarness, `api.tool('maven', {op: 'native', module: 'jharness-model-helper', skipTests: true})` builds the native executable on Linux and macOS. |
| AC-05 | D-134 (amends D-048), Q145, the roadmap, the user guide (the tools table, the sandbox notes) and `docs/extensions.md` (the `operations` row) say so. |

## Out of scope

- A wider temp folder for operations that don't opt in.
- Native builds for Go or npm, and Quarkus's `-Dnative` or Spring Boot's `native:compile` goals; a user adds such an operation with `"userTemp": true` in their own tool file.
- Raising the default build time limit: a native build takes minutes, so the agent passes `timeoutMs` (up to 10 minutes).
